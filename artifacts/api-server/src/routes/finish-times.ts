/**
 * GET /api/finish-times/today?planId= — the facts behind the "Est. finish"
 * line on the dashboard's Core Production tiles: what time each station
 * finishes (Graeme, 3 Dec 2026; Objective G).
 *
 * For every signed-in user (the router's own sign-in guard). It was Graeme's
 * alone while he checked the numbers; on 3 Dec 2026 he had it opened: "push
 * these estimated finish times on the dashboard to all users".
 *
 * Logic: services/finish-times.ts, lib/finish-times.ts and
 * @workspace/production-schedule finish-time.ts (pure, tested).
 *
 * POST /api/finish-times/morning — keep the morning's estimates (Graeme,
 * 3 Dec 2026: "keep a record every morning of the estimated finish times
 * before we start anything"). The dashboard sends the day's totals; the
 * server works out the estimates and keeps the first of the day.
 * GET /api/finish-times/record?from=&to= — the comparison report: each
 * day's estimates against the actual finish. Managers and admins.
 * Logic: services/finish-time-record.ts, lib/finish-time-record.ts.
 *
 * GET /api/finish-times/finished?stations=line,packing — for the stations the
 * dashboard says are finished: the time each really finished and what the
 * morning predicted (Graeme, 3 Dec 2026). Every signed-in user.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { requireManagerOrAdmin } from "../middleware/roles";
import { validate, validateQuery } from "../middleware/validate";
import { finishTimesFacts } from "../services/finish-times";
import { finishTimeReport, finishedToday, recordMorningEstimates } from "../services/finish-time-record";
import { RECORD_STATIONS, isRecordStation } from "../lib/finish-time-record";

const router: IRouter = Router();

const query = z.object({
  /** Today's production plan (the dashboard knows which); none = no line figures. */
  planId: z.coerce.number().int().positive().optional(),
});

router.get("/today", validateQuery(query), async (_req: Request, res: Response) => {
  const { planId } = res.locals["query"] as z.infer<typeof query>;
  try {
    res.json(await finishTimesFacts(planId ?? null));
  } catch (err) {
    console.error("[finish-times] failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't work out the finish times." });
  }
});

const total = z.number().finite().min(0).max(100_000).nullable().optional();
const morningBody = z.object({
  /** Today's plan on the line; its batches are read from the plan itself. */
  planId: z.number().int().positive().nullable().optional(),
  ordersTotal: total,
  packsTotal: total,
  prepBatches: total,
});

router.post("/morning", validate(morningBody), async (req: Request, res: Response) => {
  const b = req.body as z.infer<typeof morningBody>;
  try {
    res.json(await recordMorningEstimates(
      { planId: b.planId ?? null, ordersTotal: b.ordersTotal ?? null, packsTotal: b.packsTotal ?? null, prepBatches: b.prepBatches ?? null },
      req.session.userId ?? null,
    ));
  } catch (err) {
    console.error("[finish-times] morning record failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't keep this morning's finish times." });
  }
});

const finishedQuery = z.object({
  /** Comma-separated: line, packing, wrapping, prep. */
  stations: z.string().max(60).transform(v => [...new Set(v.split(",").map(x => x.trim()).filter(isRecordStation))])
    .refine(v => v.length > 0, { message: `stations must name at least one of ${RECORD_STATIONS.join(", ")}` }),
});

router.get("/finished", validateQuery(finishedQuery), async (_req: Request, res: Response) => {
  const { stations } = res.locals["query"] as z.infer<typeof finishedQuery>;
  try {
    res.json(await finishedToday(stations));
  } catch (err) {
    console.error("[finish-times] finished failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't load today's finish times." });
  }
});

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const recordQuery = z.object({ from: isoDay, to: isoDay }).refine(q => q.from <= q.to, { message: "from must not be after to" });
/** The most days one report reads. */
const RECORD_MAX_DAYS = 366;

router.get("/record", requireManagerOrAdmin, validateQuery(recordQuery), async (_req: Request, res: Response) => {
  const { from, to } = res.locals["query"] as z.infer<typeof recordQuery>;
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (!(span < RECORD_MAX_DAYS)) { res.status(400).json({ error: "Pick a range of a year or less." }); return; }
  try {
    res.json(await finishTimeReport(from, to));
  } catch (err) {
    console.error("[finish-times] record failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't load the finish times record." });
  }
});

export default router;
