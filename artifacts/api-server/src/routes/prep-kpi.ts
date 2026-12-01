// The prep KPI (Graeme, 1 Dec 2026; services/prep-kpi.ts, lib/prep-kpi.ts).
// Seen by the team (the prep screens) and managers (Analytics → Production
// KPIs). Read only, except the founder's "reset the standards". Objectives C and E.
import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { requireFounder } from "../middleware/founder-access";
import { validate } from "../middleware/validate";
import { isFounderEmail } from "../lib/founder-email";
import { londonDateString } from "../lib/london-time";
import { addDaysIso } from "../lib/team-efficiency-labour";
import { describedStandards, prepKpiDays, prepKpiToday, prepPositions, prepStandards, recalibratePrepKpi } from "../services/prep-kpi";

const router: IRouter = Router();

// GET / — the last six weeks (newest first), today so far, and the standards.
router.get("/", async (req: Request, res: Response) => {
  if (!req.session.userId) { res.status(401).json({ error: "Not authenticated" }); return; }
  try {
    const today = londonDateString();
    const [days, todayDay, set, standards, positions, me] = await Promise.all([
      prepKpiDays(addDaysIso(today, -42), addDaysIso(today, -1)),
      prepKpiToday().catch(err => { console.warn("[prep-kpi] today failed:", err instanceof Error ? err.message : err); return null; }),
      prepStandards(),
      describedStandards(),
      prepPositions(),
      db.execute<{ email: string | null }>(sql`SELECT email FROM app_users WHERE id = ${req.session.userId} LIMIT 1`),
    ]);
    res.json({
      days, today: todayDay, standards, positions,
      standardRatio: set.standardRatio, setOn: set.setOn, fallbackMinutes: set.fallbackMinutes,
      canEdit: isFounderEmail(me.rows[0]?.email),
    });
  } catch (err) {
    console.error("[prep-kpi] read failed:", err);
    res.status(500).json({ error: "Couldn't work out the prep score" });
  }
});

// GET /today — today so far, for the prep screens.
router.get("/today", async (req: Request, res: Response) => {
  if (!req.session.userId) { res.status(401).json({ error: "Not authenticated" }); return; }
  try {
    res.json({ today: await prepKpiToday() });
  } catch (err) {
    console.error("[prep-kpi] today failed:", err);
    res.status(500).json({ error: "Couldn't work out today's prep score" });
  }
});

// POST /recalibrate — rebuild the standards and the 100% line (founder).
router.post("/recalibrate", requireFounder, validate(z.object({})), async (_req: Request, res: Response) => {
  try {
    const set = await recalibratePrepKpi();
    res.json({ ok: true, standardRatio: set.standardRatio, items: Object.keys(set.items).length });
  } catch (err) {
    console.error("[prep-kpi] recalibrate failed:", err);
    res.status(500).json({ error: "Couldn't reset the standards — nothing was changed." });
  }
});

export default router;
