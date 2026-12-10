/**
 * Weekly leftover-filling report — reads the week and the look-back, and
 * turns the sums in lib/filling-balance.ts into a report with advice in
 * words (Graeme, 10 Dec 2026; Objectives C and F).
 *
 * Filling per portion is the recipe as it stands TODAY (filling-mix lines,
 * marinades left out — the same lines the building table's scoop weight
 * uses). A recipe changed mid-period is measured with its new weights.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { gramsOrNull, convertQuantity, effectivePackSize } from "@workspace/units";
import { addDaysToDateString } from "../lib/london-time";
import {
  FILLING_TARGET_G, MIN_DAYS_FOR_ADVICE, daysSinceChange, fillingAdvice, fillingDay, mixExtraChanges,
  type FillingAdvice, type FillingDay, type MixExtraChange, type MixExtraLine,
} from "../lib/filling-balance";

/** The advice looks at the report week plus the three before it. */
const LOOKBACK_WEEKS = 4;

export interface FillingReportDay extends FillingDay { date: string; batchesTarget: number; comment: string | null }
export interface FillingReportRecipe {
  recipeId: number;
  name: string;
  fillingGramsPerPortion: number;
  mixExtraG: number;
  days: FillingReportDay[];
  week: { leftoverG: number; extraG: number; shortG: number; totalG: number; daysMade: number; daysWeighed: number };
  advice: FillingAdvice & { mixChanges: MixExtraChange[]; biggestLines: string[]; words: string[] };
  /** The last time Mix +g was changed from this report, if ever. */
  lastChange: { on: string; byName: string | null; lines: Array<{ name: string; beforeG: number; afterG: number }> } | null;
}
export interface FillingReport {
  weekStart: string;
  weekEnd: string;
  targetG: number;
  lookbackFrom: string;
  totals: { leftoverG: number; extraG: number; shortG: number; totalG: number; recipeDays: number; notWeighed: number };
  recipes: FillingReportRecipe[];
}

const g = (n: number) => (Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 2).replace(/0$/, "")} kg` : `${Math.round(n)} g`);

function adviceWords(a: FillingAdvice, mixChanges: MixExtraChange[], biggestLines: string[]): string[] {
  const amount = (n: number) => (n < 0 ? `${g(-n)} short` : `${g(n)} over`);
  const basis = `Over the last ${a.days} days made, the middle day was ${amount(a.typicalG ?? 0)} and the low days (one in four) were ${amount(a.reliableLowG ?? 0)} or worse.`;
  if (a.kind === "not-enough-days") return [`Only ${a.days} day${a.days === 1 ? "" : "s"} with a figure in the last ${LOOKBACK_WEEKS} weeks — not enough to change the recipe on. Weigh the leftover every day it's made.`];
  if (a.kind === "about-right") return [basis, "That is within 50 g of the 100 g goal. Leave the recipe as it is."];
  if (a.kind === "inconsistent") {
    return [
      basis,
      `But the high days (one in four) were ${amount(a.highG ?? 0)} or more. Short on some days and well over on others can't be fixed with a recipe number: making more adds waste on the good days, making less makes the short days worse.`,
      `Find what differs between those days first${biggestLines.length ? ` — the cooked yield and prep weights of ${biggestLines.join(", ")}` : ""}, who prepped and mixed, and the scoop weight at the building table. Open "Day by day" below to see which days were which.`,
    ];
  }
  const changes = mixChanges.map(c => `${c.name}: Mix +g ${g(c.currentG)} → ${g(c.suggestedG)}`);
  if (a.kind === "make-more") {
    return [
      basis,
      `Make about ${g(a.changeG)} more a day so the reliable day ends on 100 g. Do it with Mix +g, which adds filling without changing what goes in each calzone:`,
      ...changes,
    ];
  }
  const out = [basis, `About ${g(a.changeG)} a day can come off and still leave 100 g on a normal day.`];
  if (a.fromMixExtraG > 0) out.push(`Take ${g(a.fromMixExtraG)} off Mix +g:`, ...changes);
  if (a.beyondMixExtraG > 0) {
    out.push(
      `${a.fromMixExtraG > 0 ? "After that there is still" : "There is no Mix +g on this recipe, so the whole"} ${g(a.beyondMixExtraG)} a day (about ${g(a.beyondPerBatchG)} a batch) ${a.fromMixExtraG > 0 ? "more" : "is"} being made than the recipe asks for. Lowering the recipe weights would not fix that — the calzones would just get lighter. It means prep is yielding more than the recipe expects: check the cooked-yield figure and the prep rounding on the biggest lines${biggestLines.length ? ` (${biggestLines.join(", ")})` : ""}, and check the scoop weight at the building table.`,
    );
  }
  return out;
}

export async function loadFillingReport(weekStart: string): Promise<FillingReport> {
  const weekEnd = addDaysToDateString(weekStart, 6);
  const lookbackFrom = addDaysToDateString(weekStart, -7 * (LOOKBACK_WEEKS - 1));

  const itemRes = await db.execute(sql`
    SELECT p.plan_date::text AS date, i.recipe_id, r.name, r.portions_per_batch, r.pack_size,
           i.batches_target, i.extra_packs_built, i.leftover_filling_grams, i.leftover_filling_comment,
           (SELECT COUNT(*)::int FROM batch_completions b
             WHERE b.plan_item_id = i.id AND b.station_type LIKE 'building%') AS building_batches
    FROM production_plan_items i
    JOIN production_plans p ON p.id = i.plan_id
    JOIN recipes r ON r.id = i.recipe_id
    WHERE p.plan_date BETWEEN ${lookbackFrom}::date AND ${weekEnd}::date
      AND COALESCE(r.exclude_from_kpis, FALSE) = FALSE
    ORDER BY p.plan_date
  `);
  const items = itemRes.rows as Array<{
    date: string; recipe_id: number; name: string; portions_per_batch: number | null; pack_size: string | null;
    batches_target: number; extra_packs_built: number; leftover_filling_grams: number | null;
    leftover_filling_comment: string | null; building_batches: number;
  }>;

  const lineRes = await db.execute(sql`
    SELECT 'ingredient' AS kind, ri.id AS line_id, ri.recipe_id, g.name, g.unit, ri.quantity, ri.mixing_overage
    FROM recipe_ingredients ri JOIN ingredients g ON g.id = ri.ingredient_id
    WHERE ri.include_in_filling_mix AND ri.marinade_for_ingredient_id IS NULL
    UNION ALL
    SELECT 'subRecipe', rs.id, rs.recipe_id, s.name, s.yield_unit, rs.quantity, rs.mixing_overage
    FROM recipe_sub_recipes rs JOIN sub_recipes s ON s.id = rs.sub_recipe_id
    WHERE rs.include_in_filling_mix AND rs.marinade_for_ingredient_id IS NULL
  `);
  const linesByRecipe = new Map<number, MixExtraLine[]>();
  for (const l of lineRes.rows as Array<{ kind: string; line_id: number; recipe_id: number; name: string; unit: string | null; quantity: string; mixing_overage: string | null }>) {
    const line: MixExtraLine = {
      key: `${l.kind}:${l.line_id}`,
      name: l.name,
      recipeGramsPerPortion: gramsOrNull(Number(l.quantity) || 0, l.unit) ?? 0,
      currentG: gramsOrNull(Number(l.mixing_overage) || 0, l.unit) ?? 0,
    };
    const list = linesByRecipe.get(Number(l.recipe_id));
    if (list) list.push(line); else linesByRecipe.set(Number(l.recipe_id), [line]);
  }

  const byRecipe = new Map<number, { name: string; all: Array<FillingReportDay & { batches: number }> }>();
  for (const it of items) {
    const lines = linesByRecipe.get(Number(it.recipe_id)) ?? [];
    const perPortion = lines.reduce((s, l) => s + l.recipeGramsPerPortion, 0);
    if (!(perPortion > 0)) continue; // no filling mix (macaroni, fried chicken…)
    const d = fillingDay({
      batchesTarget: Number(it.batches_target) || 0,
      portionsPerBatch: Number(it.portions_per_batch) || 1,
      packSize: effectivePackSize(it.pack_size),
      buildingBatches: Number(it.building_batches) || 0,
      extraPacksBuilt: Number(it.extra_packs_built) || 0,
      leftoverGrams: it.leftover_filling_grams == null ? null : Number(it.leftover_filling_grams),
      fillingGramsPerPortion: perPortion,
    });
    if (!d) continue;
    const rec = byRecipe.get(Number(it.recipe_id)) ?? { name: it.name.trim(), all: [] };
    rec.all.push({ ...d, date: it.date.slice(0, 10), batchesTarget: Number(it.batches_target) || 0, comment: it.leftover_filling_comment, batches: Number(it.batches_target) || 0 });
    byRecipe.set(Number(it.recipe_id), rec);
  }

  // The newest change made from this report, per recipe.
  const actionRes = await db.execute(sql`
    SELECT a.recipe_id, (a.applied_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/London')::date::text AS on_day,
           a.applied_by_name, a.item_name, a.before_grams, a.after_grams
    FROM filling_report_actions a
    WHERE a.applied_at = (SELECT MAX(b.applied_at) FROM filling_report_actions b WHERE b.recipe_id = a.recipe_id)
  `);
  const lastChangeByRecipe = new Map<number, NonNullable<FillingReportRecipe["lastChange"]>>();
  for (const a of actionRes.rows as Array<{ recipe_id: number; on_day: string; applied_by_name: string | null; item_name: string; before_grams: string; after_grams: string }>) {
    const c = lastChangeByRecipe.get(Number(a.recipe_id)) ?? { on: a.on_day, byName: a.applied_by_name, lines: [] };
    c.lines.push({ name: a.item_name, beforeG: Number(a.before_grams), afterG: Number(a.after_grams) });
    lastChangeByRecipe.set(Number(a.recipe_id), c);
  }

  const recipes: FillingReportRecipe[] = [];
  for (const [recipeId, rec] of byRecipe) {
    const lines = linesByRecipe.get(recipeId) ?? [];
    const mixExtraG = lines.reduce((s, l) => s + l.currentG, 0);
    const days = rec.all.filter(d => d.date >= weekStart).map(({ batches: _b, ...d }) => d);
    if (days.length === 0) continue;
    const lastChange = lastChangeByRecipe.get(recipeId) ?? null;
    const usable = daysSinceChange(rec.all, lastChange?.on ?? null).filter(d => d.totalG != null);
    const advice = fillingAdvice({
      totals: usable.map(d => d.totalG as number),
      mixExtraG,
      averageBatches: usable.length ? usable.reduce((s, d) => s + d.batches, 0) / usable.length : 0,
    });
    const mixChanges = advice.kind === "make-less" ? mixExtraChanges(lines, -advice.fromMixExtraG)
      : advice.kind === "make-more" ? mixExtraChanges(lines, advice.changeG) : [];
    const biggestLines = [...lines].sort((a, b) => b.recipeGramsPerPortion - a.recipeGramsPerPortion).slice(0, 3).map(l => l.name);
    recipes.push({
      recipeId, name: rec.name,
      fillingGramsPerPortion: Math.round(lines.reduce((s, l) => s + l.recipeGramsPerPortion, 0)),
      mixExtraG: Math.round(mixExtraG),
      days,
      week: {
        leftoverG: days.reduce((s, d) => s + (d.leftoverG ?? 0), 0),
        extraG: days.reduce((s, d) => s + d.extraFillingG, 0),
        shortG: days.reduce((s, d) => s + d.shortFillingG, 0),
        totalG: days.reduce((s, d) => s + (d.totalG ?? 0), 0),
        daysMade: days.length,
        daysWeighed: days.filter(d => !d.leftoverMissing).length,
      },
      advice: {
        ...advice, mixChanges, biggestLines,
        words: lastChange && advice.kind === "not-enough-days"
          ? [`Mix +g was changed from this report on ${lastChange.on}${lastChange.byName ? ` by ${lastChange.byName}` : ""}. ${advice.days} day${advice.days === 1 ? "" : "s"} made since then; the next suggestion comes after ${MIN_DAYS_FOR_ADVICE}, so the change is judged on its own results.`]
          : adviceWords(advice, mixChanges, biggestLines),
      },
      lastChange,
    });
  }
  // Biggest problem first, over or short.
  recipes.sort((a, b) => Math.abs(b.week.totalG) - Math.abs(a.week.totalG));

  return {
    weekStart, weekEnd, targetG: FILLING_TARGET_G, lookbackFrom,
    totals: {
      leftoverG: recipes.reduce((s, r) => s + r.week.leftoverG, 0),
      extraG: recipes.reduce((s, r) => s + r.week.extraG, 0),
      shortG: recipes.reduce((s, r) => s + r.week.shortG, 0),
      totalG: recipes.reduce((s, r) => s + r.week.totalG, 0),
      recipeDays: recipes.reduce((s, r) => s + r.week.daysMade, 0),
      notWeighed: recipes.reduce((s, r) => s + (r.week.daysMade - r.week.daysWeighed), 0),
    },
    recipes,
  };
}

/**
 * Monday's to-do for the founder: "review last week's leftover filling
 * report", linking to it. One per person per week (matched on the link), and
 * none for a week with no production.
 */
export async function ensureFillingReportTodo(weekStart: string, founderEmails: readonly string[], weekLabel: string): Promise<number> {
  if (founderEmails.length === 0) return 0;
  const weekEnd = addDaysToDateString(weekStart, 6);
  const url = `/filling-report?week=${weekStart}`;
  const res = await db.execute(sql`
    INSERT INTO todo_tasks (assignee_id, created_by, created_by_name, title, notes, url, priority, due_date, status)
    SELECT u.id, NULL, 'Leftover filling report',
           ${`Review the leftover filling report: ${weekLabel}`},
           ${"Last week's leftover, extra and short filling for every recipe, with the recipe changes it suggests. Open it, decide what to change, then tick this off."},
           ${url}, 'normal', CURRENT_DATE, 'open'
    FROM app_users u
    WHERE u.is_active = TRUE
      AND u.email IN (${sql.join(founderEmails.map(e => sql`${e}`), sql`, `)})
      AND NOT EXISTS (SELECT 1 FROM todo_tasks t WHERE t.assignee_id = u.id AND t.url = ${url})
      AND EXISTS (
        SELECT 1 FROM batch_completions b
        JOIN production_plan_items i ON i.id = b.plan_item_id
        JOIN production_plans p ON p.id = i.plan_id
        WHERE p.plan_date BETWEEN ${weekStart}::date AND ${weekEnd}::date AND b.station_type LIKE 'building%')
  `);
  return res.rowCount ?? 0;
}

export interface ApplyChange { key: string; currentG: number; suggestedG: number }
export type ApplyResult =
  | { ok: true; changed: number }
  | { ok: false; reason: string };

/**
 * "Action these changes": set Mix +g on the named recipe lines, in one
 * transaction, and record each one. Refuses the whole lot — nothing changed —
 * if any line is no longer on the recipe or no longer holds the figure the
 * report showed (someone edited the recipe in between).
 */
export async function applyMixExtraChanges(args: {
  recipeId: number; weekStart: string; changes: readonly ApplyChange[]; userId: number | null; userName: string | null;
}): Promise<ApplyResult> {
  return db.transaction(async (tx): Promise<ApplyResult> => {
    const planned: Array<{ kind: "ingredient" | "subRecipe"; lineId: number; name: string; beforeG: number; afterG: number; stored: number }> = [];
    for (const c of args.changes) {
      const [kind, idText] = c.key.split(":");
      const lineId = Number(idText);
      if ((kind !== "ingredient" && kind !== "subRecipe") || !Number.isInteger(lineId)) return { ok: false, reason: "That change doesn't name a recipe line." };
      const res = kind === "ingredient"
        ? await tx.execute(sql`
            SELECT g.name, g.unit, ri.mixing_overage FROM recipe_ingredients ri JOIN ingredients g ON g.id = ri.ingredient_id
            WHERE ri.id = ${lineId} AND ri.recipe_id = ${args.recipeId} AND ri.include_in_filling_mix AND ri.marinade_for_ingredient_id IS NULL
            FOR UPDATE OF ri`)
        : await tx.execute(sql`
            SELECT s.name, s.yield_unit AS unit, rs.mixing_overage FROM recipe_sub_recipes rs JOIN sub_recipes s ON s.id = rs.sub_recipe_id
            WHERE rs.id = ${lineId} AND rs.recipe_id = ${args.recipeId} AND rs.include_in_filling_mix AND rs.marinade_for_ingredient_id IS NULL
            FOR UPDATE OF rs`);
      const row = res.rows[0] as { name: string; unit: string | null; mixing_overage: string | null } | undefined;
      if (!row) return { ok: false, reason: "The recipe has been edited since this report was opened. Reload the report and try again." };
      const nowG = gramsOrNull(Number(row.mixing_overage) || 0, row.unit);
      const stored = convertQuantity(c.suggestedG, "g", row.unit);
      if (nowG == null || stored == null) return { ok: false, reason: `${row.name} isn't measured by weight, so its Mix +g can't be set in grams.` };
      if (Math.abs(nowG - c.currentG) > 1) return { ok: false, reason: `${row.name}'s Mix +g is now ${Math.round(nowG)} g, not the ${Math.round(c.currentG)} g this report showed. Reload the report and try again.` };
      planned.push({ kind, lineId, name: row.name, beforeG: nowG, afterG: c.suggestedG, stored });
    }
    for (const p of planned) {
      if (p.kind === "ingredient") await tx.execute(sql`UPDATE recipe_ingredients SET mixing_overage = ${p.stored} WHERE id = ${p.lineId}`);
      else await tx.execute(sql`UPDATE recipe_sub_recipes SET mixing_overage = ${p.stored} WHERE id = ${p.lineId}`);
      await tx.execute(sql`
        INSERT INTO filling_report_actions (recipe_id, week_start, line_kind, item_name, before_grams, after_grams, applied_by_user_id, applied_by_name)
        VALUES (${args.recipeId}, ${args.weekStart}::date, ${p.kind}, ${p.name}, ${p.beforeG}, ${p.afterG}, ${args.userId}, ${args.userName})`);
    }
    return { ok: true, changed: planned.length };
  });
}
