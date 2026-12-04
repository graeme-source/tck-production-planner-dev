/**
 * Database side of the "day's production" checklist figure (issue #419).
 * Rules and the reasoning: plan-production-totals.ts. Reads only.
 */
import { asc, eq, gt } from "drizzle-orm";
import { db, productionPlanItemsTable, productionPlansTable, recipesTable } from "@workspace/db";
import {
  NEXT_DAY_PRODUCTION_TYPE, sumPlanProduction, type PlanProductionTotals,
} from "./plan-production-totals";

export interface PlanProductionFigure extends PlanProductionTotals {
  /** "next" = the plan after the one being worked; "today" = the one being worked. */
  which: "next" | "today";
  /** False when there is no such plan at all (e.g. tomorrow's not created yet). */
  planFound: boolean;
  planDate: string | null;
}

/**
 * The figure for a checklist item on plan `planId`.
 *
 * "Next day" is the next plan by date after the one being worked — the same
 * rule the Mozzarella Load check uses — so Friday's closing check shows
 * Monday's plan rather than an empty Saturday.
 */
export async function loadPlanProductionFigure(planId: number, type: string): Promise<PlanProductionFigure> {
  const which: "next" | "today" = type === NEXT_DAY_PRODUCTION_TYPE ? "next" : "today";
  const none: PlanProductionFigure = { which, planFound: false, planDate: null, hasProduction: false, batches: 0, packs: 0, byCategory: [] };

  const [current] = await db
    .select({ id: productionPlansTable.id, planDate: productionPlansTable.planDate })
    .from(productionPlansTable)
    .where(eq(productionPlansTable.id, planId))
    .limit(1);
  if (!current) return none;

  let target = current;
  if (which === "next") {
    const [next] = await db
      .select({ id: productionPlansTable.id, planDate: productionPlansTable.planDate })
      .from(productionPlansTable)
      .where(gt(productionPlansTable.planDate, current.planDate))
      .orderBy(asc(productionPlansTable.planDate))
      .limit(1);
    if (!next) return none;
    target = next;
  }

  const lines = await db
    .select({
      batchesTarget: productionPlanItemsTable.batchesTarget,
      portionsPerBatch: recipesTable.portionsPerBatch,
      packSize: recipesTable.packSize,
      category: recipesTable.category,
    })
    .from(productionPlanItemsTable)
    .leftJoin(recipesTable, eq(productionPlanItemsTable.recipeId, recipesTable.id))
    .where(eq(productionPlanItemsTable.planId, target.id));

  return { which, planFound: true, planDate: target.planDate, ...sumPlanProduction(lines) };
}
