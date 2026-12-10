/**
 * GET /filling-report?week=YYYY-MM-DD — the weekly leftover-filling report
 * (Graeme, 10 Dec 2026; Objectives C and F). `week` is any day in the week
 * wanted; left out, it is last week. Managers and admins.
 *
 * POST /filling-report/apply — "Action these changes": sets the suggested
 * Mix +g on one recipe's lines and records it. Admins only; it edits a recipe.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import * as z from "zod";
import { validate, validateQuery } from "../middleware/validate";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAdmin, requireManagerOrAdmin } from "../middleware/roles";
import { addDaysToDateString, londonDateString } from "../lib/london-time";
import { mondayOf } from "./morning-meetings";
import { applyMixExtraChanges, loadFillingReport } from "../services/filling-report";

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

export const ApplyBody = z.object({
  recipeId: z.number().int().positive(),
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  changes: z.array(z.object({
    key: z.string().regex(/^(ingredient|subRecipe):\d+$/),
    currentG: z.number().min(0).max(100_000),
    suggestedG: z.number().min(0).max(20_000),
  })).min(1).max(40),
});

router.post("/filling-report/apply", requireAdmin, validate(ApplyBody), async (req: Request, res: Response) => {
  const body = req.body as z.infer<typeof ApplyBody>;
  const userId = req.session.userId ?? null;
  try {
    const [user] = userId ? await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId)) : [];
    const result = await applyMixExtraChanges({ ...body, userId, userName: user?.name ?? null });
    if (!result.ok) { res.status(409).json({ error: result.reason }); return; }
    res.json(result);
    // Prep quantities follow Mix +g — refresh the stored requirements, as a recipe save does.
    import("./dpt-ingredient-requirements").then(m => m.recalculateDptRequirements()).catch(err =>
      console.error("[filling-report] DPT recalculation after apply failed:", err));
  } catch (err) {
    console.error("[filling-report] apply failed:", err);
    res.status(500).json({ error: "Couldn't change the recipe. Nothing was changed." });
  }
});

export default router;
