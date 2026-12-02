import express, { type Express } from "express";
import cors from "cors";
import helmet from "helmet";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import path from "path";
import router from "./routes";
import { mountMcp } from "./mcp/index";
import { BIG_BODY_JSON_ROUTES } from "./lib/big-body-routes";
import { CSP_DIRECTIVES } from "./lib/csp";
import publicSurveysRouter from "./routes/public-surveys";
import publicAbRouter from "./routes/public-ab";
import publicDeliveryCalendarRouter from "./routes/public-delivery-calendar";
import publicInvestorReportRouter from "./routes/public-investor-report";

const sessionSecret = process.env["SESSION_SECRET"];
if (!sessionSecret) {
  throw new Error("SESSION_SECRET environment variable is required but not set. Refusing to start.");
}

const PgSession = connectPgSimple(session);

const app: Express = express();

app.set("trust proxy", 1);

// Public survey API for the Shopify feedback widget. Mounted ahead of the
// app-wide CORS/session/limiter stack because it has a different audience:
// the router carries its own CORS (Shopify origin, no credentials), its own
// stricter rate limits and its own body parser. Everything else on /api is
// untouched — requests that don't match this prefix fall through as before.
app.use("/api/public/surveys", publicSurveysRouter);
// The website A/B snippet's visit/add-to-cart pings — same reasoning (routes/public-ab.ts).
app.use("/api/public/ab", publicAbRouter);
// Which days can be delivered on, for the website's cut-off countdown (routes/public-delivery-calendar.ts).
app.use("/api/public/delivery-calendar", publicDeliveryCalendarRouter);
// The investors' "Download Report" link: the final PDF by its random token (routes/public-investor-report.ts).
app.use("/api/public/investor-report", publicInvestorReportRouter);

const allowedOrigin = process.env["ALLOWED_ORIGIN"] ?? `https://${process.env["REPLIT_DEV_DOMAIN"]}`;

app.use(cors({
  credentials: true,
  origin: (origin, callback) => {
    if (!origin) {
      callback(null, true);
      return;
    }
    const devDomain = process.env["REPLIT_DEV_DOMAIN"];
    const extraOrigins = (process.env["ALLOWED_ORIGIN"] ?? "")
      .split(",")
      .map(s => s.trim())
      .filter(Boolean);
    const allowed = [
      allowedOrigin,
      ...(devDomain ? [`https://${devDomain}`] : []),
      ...extraOrigins,
    ];
    // Also allow any *.replit.app or *.railway.app domain
    const isReplitApp = /^https:\/\/[a-z0-9-]+\.replit\.app$/.test(origin);
    const isRailwayApp = /^https:\/\/[a-z0-9-]+\.up\.railway\.app$/.test(origin);
    if (allowed.includes(origin) || isReplitApp || isRailwayApp) {
      callback(null, true);
    } else {
      callback(new Error(`CORS: origin '${origin}' not allowed`));
    }
  },
}));

app.use(helmet({
  // Helmet's default is `no-referrer`, which breaks embedded YouTube with
  // "Video player configuration error / Error 153": the player has to know
  // which site is embedding it before it will configure itself, and with no
  // Referer header and no origin parameter it has nothing to check. It only
  // ever showed on production, because in dev Vite serves the page without
  // Helmet and the referrer flows normally.
  //
  // strict-origin-when-cross-origin is the browsers' own default: YouTube is
  // told the origin (https://…), never the path, so nothing about which
  // meeting or which page anyone is on leaves the building.
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  contentSecurityPolicy: { directives: CSP_DIRECTIVES },
}));

// Some routes take base64 images as JSON and need more than the global 1 MB
// cap. Their bigger parsers MUST mount here, path-scoped, BEFORE the global
// one — express.json skips a body another parser already consumed, so a
// router-level parser never runs. The map (and the regression test guarding
// this trap) lives in lib/big-body-routes.ts.
for (const [path, limit] of Object.entries(BIG_BODY_JSON_ROUTES)) {
  app.use(path, express.json({ limit }));
}
app.use(express.json({ limit: "1mb" }));
app.use(express.text({ limit: "10mb", type: "text/plain" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// Session middleware runs BEFORE the rate limiter so each iPad's sessionID
// is available to the limiter's keyGenerator. Kitchens behind a single NATed
// public IP would otherwise pool all iPads against one IP-keyed bucket,
// which is what surfaced the 429 storms. Per-session keying gives every
// device its own budget.
app.use(
  session({
    store: new PgSession({
      conString: process.env["DATABASE_URL"],
      createTableIfMissing: true,
      tableName: "sessions",
    }),
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: process.env["NODE_ENV"] === "production",
      sameSite: "lax",
      maxAge: 30 * 24 * 60 * 60 * 1000,
    },
  }),
);

// Rate limit per-session (with IP fallback for unauthenticated traffic).
// Reads (GET / HEAD / OPTIONS) skip the limiter entirely — they're the bulk
// of the traffic and idempotent. Mutations still fall under the cap so abuse
// protection stays where it matters. The cap is generous because legitimate
// kitchen usage at peak (multiple stations polling + manual actions) easily
// fans out to thousands of requests per session per 15 min.
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS",
  // Prefer sessionID so each iPad/browser gets its own budget; fall back to
  // the library's IP key generator for pre-session traffic (login, health
  // checks) so IPv6 addresses are normalised correctly. The "rl:" prefix
  // keeps the namespace obvious in any future redis-backed store.
  keyGenerator: (req, res) => req.sessionID
    ? `rl:sess:${req.sessionID}`
    : `rl:ip:${ipKeyGenerator(req.ip ?? "")}`,
  message: { error: "Too many requests, please try again later." },
});

app.use("/api", generalLimiter);

// Desktop machines get a short-lived rolling session so shared PCs don't
// carry one user's login into the next shift. Mobile/tablet keeps the 30-day
// cookie (iPads are per-station, not shared between staff). The client sets
// `tck_device=desktop|mobile` at boot based on touch capability; if the
// header is missing (first request of a brand-new session), we fall back to
// the 30-day default, and the next request self-corrects once the client has
// set the cookie.
const DESKTOP_SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
app.use((req, _res, next) => {
  const cookieHeader = req.headers.cookie ?? "";
  const isDesktop = /(?:^|;\s*)tck_device=desktop(?:;|$)/.test(cookieHeader);
  if (isDesktop && req.session?.cookie) {
    req.session.cookie.maxAge = DESKTOP_SESSION_MAX_AGE_MS;
  }
  next();
});

// The read-only MCP connector for Claude (2 Dec 2026; src/mcp): OAuth at the
// root, the consent page, and /mcp. Needs the session (consent sign-in).
mountMcp(app);

app.use("/api", router);

// In production, serve the built frontend
if (process.env["NODE_ENV"] === "production") {
  const frontendDist = path.resolve(import.meta.dirname, "../../production-planner/dist/public");
  app.use(express.static(frontendDist));
  // SPA fallback — serve index.html for all non-API routes
  app.get("/{*splat}", (_req, res) => {
    res.sendFile(path.resolve(frontendDist, "index.html"));
  });
}

export default app;
