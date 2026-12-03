/**
 * GET /api/finish-times/today?planId= — the facts behind the "Est. finish"
 * line on the dashboard's Core Production tiles: what time each station
 * finishes (Graeme, 3 Dec 2026; Objective G).
 *
 * For every signed-in user (the router's own sign-in guard). It was Graeme's
 * alone while he checked the numbers; on 3 Dec 2026 he had it opened: "push
 * these estimated finish times on the dashboard to all users".
 *
 * Read only. Logic: services/finish-times.ts, lib/finish-times.ts and
 * @workspace/production-schedule finish-time.ts (pure, tested).
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { validateQuery } from "../middleware/validate";
import { finishTimesFacts } from "../services/finish-times";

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

export default router;
