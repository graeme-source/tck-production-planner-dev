/**
 * Ingredient and supply prices as they stood on a past day (migration 0417,
 * `ingredient_cost_history`; Graeme, 2 Dec 2026 — "accurate costings and
 * margins ... for previous periods, even if the prices have changed since").
 *
 * Every costing reads its prices through `ingredientCostsSource(asOfDay)`:
 * with no day it is the live `ingredients` table; with a day it is the same
 * columns with the cost fields swapped for the last recorded change on or
 * before the end of that London day. A day before history began uses the
 * earliest price on record (the baseline) — the oldest price we know.
 * Objective I.
 */
import { sql, type SQL } from "drizzle-orm";

/** yyyy-mm-dd, London. */
export type CostDay = string;

/**
 * The day to cost a period at: null (live prices) while the period is still
 * running or ends today; otherwise its last day — the prices in force when
 * the period closed.
 */
export function costDayForPeriod(to: string, today: string): CostDay | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  return to < today ? to : null;
}

/** Use as `FROM ${ingredientCostsSource(day)} i` — an `ingredients` stand-in
 *  with id, name, shopify_variant_id and the six cost fields. */
export function ingredientCostsSource(asOfDay?: CostDay | null): SQL {
  if (!asOfDay) return sql`ingredients`;
  return sql`(
    SELECT live.id, live.name, live.shopify_variant_id,
           CASE WHEN h.id IS NULL THEN live.cost_per_pack ELSE h.cost_per_pack END AS cost_per_pack,
           CASE WHEN h.id IS NULL THEN live.secondary_cost_per_pack ELSE h.secondary_cost_per_pack END AS secondary_cost_per_pack,
           CASE WHEN h.id IS NULL THEN live.pack_weight ELSE h.pack_weight END AS pack_weight,
           CASE WHEN h.id IS NULL THEN live.processing_ratio ELSE h.processing_ratio END AS processing_ratio,
           CASE WHEN h.id IS NULL THEN live.shopify_units_per_pack ELSE h.shopify_units_per_pack END AS shopify_units_per_pack,
           CASE WHEN h.id IS NULL THEN live.category ELSE h.category END AS category
      FROM ingredients live
      LEFT JOIN LATERAL (
        SELECT x.* FROM ingredient_cost_history x
         WHERE x.ingredient_id = live.id
         ORDER BY (x.changed_at < ((${asOfDay}::date + 1)::timestamp AT TIME ZONE 'Europe/London')) DESC,
                  CASE WHEN x.changed_at < ((${asOfDay}::date + 1)::timestamp AT TIME ZONE 'Europe/London') THEN x.changed_at END DESC,
                  x.changed_at ASC
         LIMIT 1
      ) h ON TRUE
  )`;
}

// ── The record itself, for showing ─────────────────────────────────────────

export interface CostSnapshot {
  changedAt: string;
  kind: string;
  costPerPack: number;
  secondaryCostPerPack: number | null;
  packWeight: number;
  processingRatio: number | null;
  shopifyUnitsPerPack: number | null;
  category: string | null;
}

export type CostField = "costPerPack" | "secondaryCostPerPack" | "packWeight" | "processingRatio" | "shopifyUnitsPerPack" | "category";
const FIELDS: readonly CostField[] = ["costPerPack", "secondaryCostPerPack", "packWeight", "processingRatio", "shopifyUnitsPerPack", "category"];

export interface CostChange {
  changedAt: string;
  kind: string;
  /** The price per pack from this moment. */
  costPerPack: number;
  packWeight: number;
  /** Cost per unit of pack size (per g, ml or each); null with no pack size. */
  costPerUnit: number | null;
  /** What moved, against the entry before. Empty for the first entry. */
  changes: Array<{ field: CostField; from: number | string | null; to: number | string | null }>;
  /** % move in cost per unit against the entry before; null when unknown. */
  unitCostChangePct: number | null;
}

const perUnit = (s: CostSnapshot) => (s.packWeight > 0 ? s.costPerPack / s.packWeight : null);

/** Snapshots (any order) → what changed each time, newest first. */
export function describeCostHistory(rows: readonly CostSnapshot[]): CostChange[] {
  const sorted = [...rows].sort((a, b) => a.changedAt.localeCompare(b.changedAt));
  const out: CostChange[] = [];
  sorted.forEach((s, i) => {
    const prev = i > 0 ? sorted[i - 1]! : null;
    const changes = prev ? FIELDS.filter(f => prev[f] !== s[f]).map(f => ({ field: f, from: prev[f], to: s[f] })) : [];
    const now = perUnit(s);
    const was = prev ? perUnit(prev) : null;
    out.push({
      changedAt: s.changedAt, kind: s.kind, costPerPack: s.costPerPack, packWeight: s.packWeight,
      costPerUnit: now,
      changes,
      unitCostChangePct: now != null && was != null && was > 0 ? Math.round((now / was - 1) * 1000) / 10 : null,
    });
  });
  return out.reverse();
}
