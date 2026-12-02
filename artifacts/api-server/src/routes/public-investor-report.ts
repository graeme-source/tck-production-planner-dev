/**
 * GET /api/public/investor-report/:token[/:name] — the investors' "Download
 * Report" link in the Klaviyo email (Graeme, 2 Dec 2026). Before, the PDF
 * was uploaded to Shopify Files by hand.
 *
 * NO sign-in: investors aren't Planner users. The token is 24 random bytes,
 * made when the report is finalised, so the link can't be guessed; it serves
 * only that report's final PDF — the one the email went out with. Mounted in
 * app.ts before the session stack, like the other public endpoints, with its
 * own IP-keyed rate limit. Objective I.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { reportFileName } from "../pdf/investor-report-pdf";

const router: IRouter = Router();

router.use(rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `investor-report:${ipKeyGenerator(req.ip ?? "")}`,
}));

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

async function serve(req: Request, res: Response) {
  const token = String(req.params["token"] ?? "");
  if (!TOKEN.test(token)) { res.status(404).send("Not found"); return; }
  const r = await db.execute<{ pdf: Buffer | null; period_from: string; period_to: string }>(sql`
    SELECT pdf, period_from, period_to FROM investor_reports WHERE public_token = ${token} AND pdf IS NOT NULL LIMIT 1`);
  const row = r.rows[0];
  if (!row?.pdf) { res.status(404).send("Not found"); return; }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${reportFileName({ from: row.period_from, to: row.period_to })}"`);
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.send(Buffer.from(row.pdf));
}

router.get("/:token", serve);
router.get("/:token/:name", serve);

export default router;
