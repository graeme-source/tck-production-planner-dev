import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { londonDateString } from "./london-time";
import { mixExtraFor } from "./mix-extra";
import { resolveSubRecipeIngredients, type ResolvedIngredient } from "./ingredient-resolver";
import { lineRawQtyForItem, prepUnitCount, subRecipeLineChannel } from "./stock-usage-rules";
import { loadRawMeatRuns, type RawMeatRun } from "./raw-meat-trays";
import { lineChannel, loadRecipeShapes } from "./stock-ledger-data";
import {
  componentOutstanding,
  itemUseComponents,
  type ItemDirectLine,
  type ItemSubLine,
  type PlanScope,
  type StockFigureTime,
} from "./committed-use-rules";

// ── Outstanding prep (and other committed use), in raw ingredient units ──
//
// The ordering page predicts what a stock count will look like once the
// prep and production ahead of the selected plan are done: a shelf counted
// at 0 kg with 3 kg of red onions still to prep is effectively at −3 kg, so
// the order must cover the difference (Graeme, 2026-08-06). The stock-check
// flow itself is deliberately untouched — the team keeps counting what's
// physically there; only the ordering maths applies the deduction.
//
// What each plan item still takes, and when it leaves the shelf, is worked
// out by lib/committed-use-rules.ts (pure, tested); this file reads the
// inputs. In short:
//
// Timing rule (avoids double-counting): a tin ticked BEFORE an ingredient's
// stock check has already left the shelf and is inside the counted figure,
// so it doesn't deduct again. A tin still open at count time — or ticked
// after — will consume counted stock, so it does. An ingredient with no
// recorded check gets the full deduction.
//
// Deferred tins DEDUCT until they're completed (2026-08-13): a deferral is
// an IOU prepped the NEXT day from that day's counted stock. Plans from the
// last few prep days are swept for deferred-and-uncompleted tins; their
// other unticked tins stay excluded (an unticked tin from two days ago is a
// missed tick, not future consumption).
//
// Tins are the STATION's tins (#320 + #325): prepUnitCount in
// lib/stock-usage-rules.ts, shared with Main Prep and the Raw Meat station.
// Raw meat counts the Raw Meat station's trays for the meat's whole run,
// sub-recipes included (7 Dec 2026 — the diced beef in Red Wine Braised
// Beef). A marinade goes with each tin or tray of its meat.
//
// Made-ahead sub-recipes (7 Dec 2026): their ingredients go into the pot on
// the prep day without a tin of their own. With a tray-counted raw meat in
// the sub-recipe they're used in step with its trays; otherwise when the
// sub-recipe is ticked as made, or failing that on the prep day before that
// day's stock count. See committed-use-rules.ts. Stock-checked ingredients
// only — kanban-only items are ordered by their cards (Graeme, 7 Dec 2026).

export interface OutstandingPrep {
  /** Plans whose prep day is today (usually one; empty when none). Deferral
   *  backlog plans are NOT listed here — their inclusion is tin-level. */
  prepPlanIds: number[];
  /** Raw native units still to be consumed by outstanding prep. */
  byIngredient: Record<number, number>;
  /** Each plan's share of byIngredient, so the caller can exclude exactly
   *  the plan whose own requirement already counts that consumption. */
  byPlan: Record<number, Record<number, number>>;
  /** Production date (YYYY-MM-DD) of each plan in byPlan. */
  planDates: Record<number, string>;
}

const ms = (v: unknown): number => new Date(v as string).getTime();

export async function computeOutstandingPrepRaw(
  /** Latest stock check/entry timestamp per ingredient (ISO), from the
   *  orders merge — decides which completed tins are already inside the
   *  counted stock figure. */
  checkedAtByIngredient: Record<number, string | undefined>,
  /** Ingredients whose Orders figure is the running-stock EXPECTED one
   *  (their checked-at is "now"): sub-recipe use then follows the ledger's
   *  timing, so nothing it has already taken off comes off again. */
  ledgerTimingIds: ReadonlySet<number> = new Set(),
): Promise<OutstandingPrep> {
  const today = londonDateString();
  // Deferral look-back: how many prep days behind we sweep for deferred,
  // still-uncompleted tins. 5 covers a weekend plus a bank holiday.
  const backlogFrom = londonDateString(new Date(Date.now() - 5 * 86_400_000));

  // 'prep' and 'building' are legal mid-day statuses — a plan mustn't drop
  // out of the ordering maths the moment a station moves it forward.
  const plansRes = await db.execute(sql`
    SELECT id, COALESCE(prep_date, plan_date)::text AS prep_day, plan_date::text AS plan_date FROM production_plans
    WHERE status IN ('draft', 'active', 'prep', 'building')
      AND COALESCE(prep_date, plan_date) BETWEEN ${backlogFrom} AND ${today}
  `);
  const planRows = plansRes.rows as Array<{ id: number; prep_day: string; plan_date: string }>;
  const empty: OutstandingPrep = { prepPlanIds: [], byIngredient: {}, byPlan: {}, planDates: {} };
  if (planRows.length === 0) return empty;

  const scopes = new Map<number, PlanScope>();
  const planDates: Record<number, string> = {};
  for (const r of planRows) {
    const prepDay = String(r.prep_day).slice(0, 10);
    scopes.set(Number(r.id), {
      prepDay,
      prepWhen: prepDay === today ? "today" : prepDay < today ? "past" : "future",
      inWindow: false,
    });
    planDates[Number(r.id)] = String(r.plan_date).slice(0, 10);
  }
  const todayPlanIds = [...scopes].filter(([, s]) => s.prepWhen === "today").map(([id]) => id);
  const planIds = [...scopes.keys()];
  const idList = sql.join(planIds.map(id => sql`${id}`), sql`, `);

  const itemsRes = await db.execute(sql`
    SELECT pi.id, pi.plan_id, pi.recipe_id, pi.batches_target, pi.max_batches_per_tin, pi.mixing_tin_override
    FROM production_plan_items pi
    WHERE pi.plan_id IN (${idList}) AND pi.recipe_id IS NOT NULL AND pi.batches_target > 0
  `);
  const items = itemsRes.rows as Array<{ id: number; plan_id: number; recipe_id: number; batches_target: number; max_batches_per_tin: number | null; mixing_tin_override: number | null }>;

  const overridesRes = await db.execute(sql`
    SELECT plan_id, recipe_id, ingredient_id, tin_count
    FROM prep_tin_overrides
    WHERE plan_id IN (${idList})
  `);
  const overrideMap = new Map<string, number>();
  for (const ov of overridesRes.rows as any[]) {
    if (ov.ingredient_id != null) overrideMap.set(`${ov.plan_id}_${ov.recipe_id}_${ov.ingredient_id}`, ov.tin_count);
  }

  // A tin ticked under any sub-recipe origin counts once — keeping the
  // EARLIEST tick for the timing rule.
  const completionsRes = await db.execute(sql`
    SELECT plan_id, recipe_id, ingredient_id, tin_number, MIN(completed_at) AS completed_at
    FROM prep_completions
    WHERE plan_id IN (${idList}) AND ingredient_id IS NOT NULL
    GROUP BY plan_id, recipe_id, ingredient_id, tin_number
  `);
  const ticksByKey = new Map<string, Map<number, number>>();
  for (const c of completionsRes.rows as any[]) {
    const key = `${c.plan_id}_${c.recipe_id}_${c.ingredient_id}`;
    let m = ticksByKey.get(key);
    if (!m) { m = new Map(); ticksByKey.set(key, m); }
    m.set(Number(c.tin_number), ms(c.completed_at));
  }

  const deferralsRes = await db.execute(sql`
    SELECT plan_id, recipe_id, ingredient_id, tin_number
    FROM prep_deferrals
    WHERE plan_id IN (${idList})
  `);
  const deferredByKey = new Map<string, Set<number>>();
  const deferredPlanRecipes = new Set<string>();
  for (const d of deferralsRes.rows as any[]) {
    const key = `${d.plan_id}_${d.recipe_id}_${d.ingredient_id}`;
    let s = deferredByKey.get(key);
    if (!s) { s = new Set(); deferredByKey.set(key, s); }
    s.add(Number(d.tin_number));
    deferredPlanRecipes.add(`${d.plan_id}_${d.recipe_id}`);
  }

  const subMadeRes = await db.execute(sql`
    SELECT plan_id, sub_recipe_id, batches, completed_at FROM sub_recipe_completions WHERE plan_id IN (${idList})
  `);
  const subMade = new Map<string, { atMs: number; batches: number | null }>();
  for (const r of subMadeRes.rows as any[]) {
    subMade.set(`${r.plan_id}_${r.sub_recipe_id}`, { atMs: ms(r.completed_at), batches: r.batches != null ? Number(r.batches) : null });
  }

  const shapes = await loadRecipeShapes([...new Set(items.map(i => Number(i.recipe_id)))]);
  // Stock-checked ingredients: the only ones marinades and sub-recipe
  // ingredients count for (kanban-only items are ordered by their cards).
  const stockChecked = new Set(((await db.execute(sql`SELECT id FROM ingredients WHERE stock_check_enabled`)).rows as any[])
    .map(r => Number(r.id)));
  const subIds = [...new Set([...shapes.values()].flatMap(s => s.subs.map(x => x.subRecipeId)))];
  const madeOnDay = new Set<number>();
  if (subIds.length > 0) {
    const r = await db.execute(sql`
      SELECT id FROM sub_recipes WHERE made_on_production_day AND id IN (${sql.join(subIds.map(id => sql`${id}`), sql`, `)})
    `);
    for (const row of r.rows as any[]) madeOnDay.add(Number(row.id));
  }
  // One unit of each sub-recipe, resolved once (the ledger's estimate).
  const subUnitCache = new Map<number, Promise<ResolvedIngredient[]>>();
  const subPerUnit = (sid: number) => {
    let p = subUnitCache.get(sid);
    if (!p) { p = resolveSubRecipeIngredients(sid, 1, new Set()); subUnitCache.set(sid, p); }
    return p;
  };

  const byIngredient: Record<number, number> = {};
  const byPlan: Record<number, Record<number, number>> = {};
  const figureTime = new Map<number, StockFigureTime>();
  const figureFor = (iid: number): StockFigureTime => {
    let f = figureTime.get(iid);
    if (!f) {
      const at = checkedAtByIngredient[iid];
      const atMs = at ? new Date(at).getTime() : null;
      f = { atMs, day: atMs != null ? londonDateString(new Date(atMs)) : null, ledger: ledgerTimingIds.has(iid) };
      figureTime.set(iid, f);
    }
    return f;
  };

  for (const item of items) {
    const planId = Number(item.plan_id);
    const recipeId = Number(item.recipe_id);
    const scope = scopes.get(planId);
    const shape = shapes.get(recipeId);
    const batches = Number(item.batches_target) || 0;
    if (!scope || !shape || batches <= 0) continue;
    // Past prep days only ever contribute deferred tins — skip recipes with
    // no deferrals rather than resolving their whole ingredient tree.
    if (scope.prepWhen === "past" && !scope.inWindow && !deferredPlanRecipes.has(`${planId}_${recipeId}`)) continue;

    // A marinade line (new 7 Dec 2026) only for stock-checked ingredients:
    // kanban-only items are ordered by their cards.
    const direct: ItemDirectLine[] = shape.direct.filter(l => l.marinadeFor == null || stockChecked.has(l.ingredientId)).map(line => {
      const channel = lineChannel(line, shape);
      return {
        ingredientId: line.ingredientId,
        channel,
        marinadeFor: line.marinadeFor,
        rawQty: lineRawQtyForItem({
          quantityPerPortion: line.quantity,
          portionsPerBatch: shape.portionsPerBatch,
          batches,
          mixExtra: mixExtraFor(shape.mixExtras, "ingredient", line.lineId),
          processingRatio: line.ratio,
        }),
        // The station's own tins (#320 + #325): Main Prep's one-tin-per-
        // recipe setting, otherwise tins from batches and overrides. Tray-
        // counted meats use the Raw Meat station's trays instead.
        tinCount: channel === "prep" && line.marinadeFor == null
          ? prepUnitCount({
              batchesTarget: batches,
              maxBatchesPerTin: item.max_batches_per_tin ?? null,
              includeInFillingMix: line.includeInFillingMix,
              mixingTinOverride: item.mixing_tin_override ?? null,
              tinOverride: overrideMap.get(`${planId}_${recipeId}_${line.ingredientId}`) ?? null,
              oneTinPerRecipe: line.oneTinPerRecipe,
            })
          : 0,
      };
    });

    const subs: ItemSubLine[] = [];
    let subHasRawMeat = false;
    for (const s of shape.subs) {
      if ((await subPerUnit(s.subRecipeId)).some(c => c.category === "raw_meat")) subHasRawMeat = true;
      const scale = s.quantity * shape.portionsPerBatch * batches + mixExtraFor(shape.mixExtras, "subRecipe", s.lineId);
      if (!(scale > 0)) continue;
      // Stock-checked ingredients only (Graeme, 7 Dec 2026): a kanban-only
      // item is ordered by its card, not by the stock maths. Raw meat stays
      // in whatever its checking — its trays are the station's own.
      const inScope = (await subPerUnit(s.subRecipeId)).filter(c => stockChecked.has(c.ingredientId) || c.category === "raw_meat");
      const components = inScope.map(c => {
        const cooked = c.quantityPerBatch * scale;
        const ratio = Number(c.processingRatio) || 1;
        return { ingredientId: c.ingredientId, rawQty: ratio > 0 ? cooked / ratio : cooked };
      });
      subs.push({
        subRecipeId: s.subRecipeId,
        channel: subRecipeLineChannel(s.includeInFillingMix),
        madeOnProductionDay: madeOnDay.has(s.subRecipeId),
        madeAtMs: subMade.get(`${planId}_${s.subRecipeId}`)?.atMs ?? null,
        madeBatches: subMade.get(`${planId}_${s.subRecipeId}`)?.batches ?? null,
        components,
      });
    }

    // Raw Meat station runs (raw kg + trays), exactly as the station counts
    // them (#320) — when a raw meat line or a sub-recipe holds one.
    const meatRuns: Map<number, RawMeatRun> = shape.direct.some(l => l.category === "raw_meat") || subHasRawMeat
      ? await loadRawMeatRuns({ recipeId, portionsPerBatch: shape.portionsPerBatch, batchesTarget: batches })
      : new Map();

    const components = itemUseComponents({
      scope,
      batches,
      direct,
      subs,
      trayMeats: meatRuns,
      ticks: iid => ticksByKey.get(`${planId}_${recipeId}_${iid}`) ?? new Map(),
      deferred: iid => deferredByKey.get(`${planId}_${recipeId}_${iid}`) ?? new Set(),
      mixingDone: [],
      buildDone: [],
    });
    for (const c of components) {
      const qty = componentOutstanding(c, figureFor(c.ingredientId));
      if (!(qty > 0)) continue;
      byIngredient[c.ingredientId] = (byIngredient[c.ingredientId] ?? 0) + qty;
      const plan = (byPlan[planId] ??= {});
      plan[c.ingredientId] = (plan[c.ingredientId] ?? 0) + qty;
    }
  }

  const round = (rec: Record<number, number>) => {
    for (const k of Object.keys(rec)) rec[Number(k)] = Math.round(rec[Number(k)] * 100) / 100;
  };
  round(byIngredient);
  for (const plan of Object.values(byPlan)) round(plan);

  return { prepPlanIds: todayPlanIds, byIngredient, byPlan, planDates };
}
