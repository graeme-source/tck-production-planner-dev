/**
 * A plan's production in two numbers — total batches and total packs — for
 * checklist items that ask "have you got enough for the day?" (issue #419,
 * Dave Bewsey: the ovens "Restock panibois for next day production" check
 * didn't say how much tomorrow needs, so someone had to go and look it up).
 *
 * Two live checklist figures use it:
 *   next_day_production — the NEXT plan after the one being worked (closing)
 *   todays_production   — the plan being worked (opening)
 *
 * Pure and dependency-free so the sum can be unit tested; the database side
 * is plan-production-totals-data.ts. Objective F.
 *
 * Deliberately NO box count: how many panibois come in a box and how many a
 * batch uses are not confirmed (Graeme, 4 Dec 2026 — "don't guess either
 * number").
 */

export const NEXT_DAY_PRODUCTION_TYPE = "next_day_production";
export const TODAYS_PRODUCTION_TYPE = "todays_production";

export function isPlanProductionType(type: string): boolean {
  return type === NEXT_DAY_PRODUCTION_TYPE || type === TODAYS_PRODUCTION_TYPE;
}

export interface PlanProductionLine {
  batchesTarget: number | null;
  /** Portions (e.g. calzones) one batch makes. */
  portionsPerBatch: number | string | null;
  /** Portions in one pack. */
  packSize: number | string | null;
  /** The recipe's category, straight from the recipe record. */
  category: string | null;
}

export interface PlanProductionTotals {
  /** False when the plan has nothing planned — the screen must then say
   *  "no plan yet", never show a zero that reads as "nothing needed". */
  hasProduction: boolean;
  batches: number;
  packs: number;
  /** The same sum per recipe category, largest first — empty unless the
   *  plan spans more than one category. */
  byCategory: Array<{ category: string; batches: number; packs: number }>;
}

/** Packs one batch makes: 10 portions in 2-packs → 5. */
function packsPerBatch(portionsPerBatch: number | string | null, packSize: number | string | null): number {
  const ppb = Number(portionsPerBatch) > 0 ? Number(portionsPerBatch) : 10;
  const size = Number(packSize) > 0 ? Number(packSize) : 1;
  return ppb / size;
}

/** Total batches and packs across a plan's lines. Lines with no batches are
 *  ignored, so an empty or all-zero plan reports hasProduction = false. */
export function sumPlanProduction(lines: PlanProductionLine[]): PlanProductionTotals {
  const groups = new Map<string, { batches: number; packs: number }>();
  let batches = 0;
  let packs = 0;
  for (const line of lines) {
    const b = Math.max(0, Math.floor(Number(line.batchesTarget) || 0));
    if (b === 0) continue;
    const p = b * packsPerBatch(line.portionsPerBatch, line.packSize);
    batches += b;
    packs += p;
    const key = (line.category ?? "").trim() || "Other";
    const g = groups.get(key) ?? { batches: 0, packs: 0 };
    g.batches += b;
    g.packs += p;
    groups.set(key, g);
  }
  const byCategory = groups.size > 1
    ? [...groups.entries()]
        .map(([category, g]) => ({ category, batches: g.batches, packs: Math.round(g.packs) }))
        .sort((a, b) => b.packs - a.packs || a.category.localeCompare(b.category))
    : [];
  return { hasProduction: batches > 0, batches, packs: Math.round(packs), byCategory };
}
