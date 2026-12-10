/**
 * GET /filling-report?week=YYYY-MM-DD — the weekly leftover-filling report
 * (Graeme, 10 Dec 2026; Objectives C and F). `week` is any day in the week
 * wanted; left out, it is last week. Managers and admins.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import * as z from "zod";
import { validateQuery } from "../middleware/validate";
import { requireManagerOrAdmin } from "../middleware/roles";
import { addDaysToDateString, londonDateString } from "../lib/london-time";
import { mondayOf } from "./morning-meetings";
import { loadFillingReport } from "../services/filling-report";

const router: IRouter = Router();

export const FillingReportQuery = z.object({
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

router.get("/filling-report", requireManagerOrAdmin, validateQuery(FillingReportQuery), async (req: Request, res: Response) => {
  const week = typeof req.query.week === "string" ? req.query.week : undefined;
  const weekStart = week ? mondayOf(week) : addDaysToDateString(mondayOf(londonDateString()), -7);
  try {
    res.json(await loadFillingReport(weekStart));
  } catch (err) {
    console.error("[filling-report] failed:", err);
    res.status(500).json({ error: "Couldn't build the filling report" });
  }
});

export default router;
