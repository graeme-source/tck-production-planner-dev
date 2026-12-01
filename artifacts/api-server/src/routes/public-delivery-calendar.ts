/**
 * GET /api/public/delivery-calendar — what the website's announcement bar
 * calls (tck-theme sections/announcement-bar.liquid) so its "until cutoff
 * for tomorrow's delivery" countdown hides itself when tomorrow is a
 * blackout day (Graeme, 1 Dec 2026). Rules: lib/delivery-calendar-days.ts.
 *
 * NO auth: it returns only which of the next three weeks' days can be
 * delivered on — what the checkout's date picker already shows anyone. It
 * takes no input. Mounted in app.ts BEFORE the app-wide CORS/session stack,
 * like the other public website endpoints: own CORS (the shop's origin
 * only, no credentials), own IP-keyed rate limit. Browsers may keep the
 * answer for five minutes; the calendar behind it is cached ten.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import cors from "cors";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import * as z from "zod";
import { validateQuery } from "../middleware/validate";
import { deliveryCalendarDays } from "../lib/delivery-calendar-days";
import { londonDateString } from "../lib/london-time";
import { loadDeliveryCalendar } from "../lib/next-delivery-calendar";
import { shopOrigin } from "../lib/shop-origin";

const router: IRouter = Router();

/** Three weeks: well past any countdown the bar would show. */
const DAYS = 21;

router.use(cors({
  credentials: false,
  origin: (origin, callback) => { callback(null, shopOrigin(origin)); },
}));

// One call per visitor every few minutes is the real traffic.
const limiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `delivery-calendar:${ipKeyGenerator(req.ip ?? "")}`,
  message: { error: "Too many requests" },
});

router.get("/", limiter, validateQuery(z.object({})), async (_req: Request, res: Response) => {
  try {
    const { calendar, zapiet } = await loadDeliveryCalendar();
    res.set("Cache-Control", "public, max-age=300");
    res.json({
      days: deliveryCalendarDays(londonDateString(), DAYS, calendar),
      // False when Zapiet couldn't be read: only our own closures are in it.
      blackoutsChecked: zapiet,
      generatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[delivery-calendar] failed:", err instanceof Error ? err.message : err);
    res.status(503).json({ error: "The delivery calendar isn't available right now." });
  }
});

export default router;
