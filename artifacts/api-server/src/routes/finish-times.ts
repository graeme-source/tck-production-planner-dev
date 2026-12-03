/**
 * GET /api/finish-times/today?planId= — the facts behind the "Est. finish"
 * line on the dashboard's Core Production tiles: what time each station
 * finishes at the standard rate (Graeme, 3 Dec 2026; Objective G).
 *
 * FOUNDER ONLY for now — "show these numbers only to me to start with … so I
 * can assess them and get them accurate before we publish them to the rest
 * of the team". Opening it to the team is a change to this guard and to the
 * dashboard hook's own check (hooks/use-finish-times.ts), nothing else.
 *
 * Read only. Logic: services/finish-times.ts, lib/finish-times.ts and
 * @workspace/production-schedule finish-time.ts (pure, tested).
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { requireFounder } from "../middleware/founder-access";
import { validateQuery } from "../middleware/validate";
import { finishTimesFacts } from "../services/finish-times";

const router: IRouter = Router();

const query = z.object({
  /** Today's production plan (the dashboard knows which); none = no line figures. */
  planId: z.coerce.number().int().positive().optional(),
});

router.get("/today", requireFounder, validateQuery(query), async (_req: Request, res: Response) => {
  const { planId } = res.locals["query"] as z.infer<typeof query>;
  try {
    res.json(await finishTimesFacts(planId ?? null));
  } catch (err) {
    console.error("[finish-times] failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't work out the finish times." });
  }
});

export default router;
