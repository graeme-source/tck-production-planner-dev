import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { londonDateString } from "./london-time";
import { mixExtraFor } from "./mix-extra";
import { loadRecipeMixExtras } from "./mix-extra-loader";
import { directLineChannel, lineRawQtyForItem, outstandingLineQty, prepUnitCount, trayMeatOutstanding } from "./stock-usage-rules";
import { loadRawMeatRuns, type RawMeatRun } from "./raw-meat-trays";

// ── Outstanding prep for TODAY, in raw ingredient units ────────────────────
//
// The ordering page predicts what a stock count will look like once today's
// prep is done: a shelf counted at 0 kg with 3 kg of red onions still to
// prep is effectively at −3 kg, so the order must cover the difference
// (Graeme, 2026-08-06). The stock-check flow itself is deliberately
// untouched — the team keeps counting what's physically there; only the
// ordering maths applies the deduction.
//
// Timing rule (avoids double-counting): a tin ticked BEFORE an ingredient's
// stock check has already left the shelf and is inside the counted figure,
// so it doesn't deduct again. A tin still open at count time — or ticked
// after — will consume counted stock, so it does. An ingredient with no
// recorded check gets the full non-deferred deduction (its baseline is
// yesterday's stock by definition).
//
// Deferred tins DEDUCT until they're completed (2026-08-13). They were
// originally excluded ("won't be prepped today"), but a deferral is an IOU:
// the tin gets prepped the NEXT day, from that day's counted stock — and by
// then its plan's prep day is yesterday, so the old logic couldn't see it
// from either direction. Real case: no beef on Wednesday → Thursday's beef
// trays deferred → 19 kg prepped Thursday morning was invisible, the orders
// page said 1.36 kg left to prep and suppressed the order. Plans from the
// last few prep days are now swept for deferred-and-uncompleted tins;
// non-deferred tins of past prep days stay excluded (an unticked tin from
// two days ago is a missed tick, not future consumption).
//
// Tins are the STATION's tins (#320 + #325, 22 Oct 2026): prepUnitCount in
// lib/stock-usage-rules.ts, shared with Main Prep and the Raw Meat station.
// A raw meat with a tray capacity counts the Raw Meat station's trays (meat
// + marinade kg ÷ kg per tray), and an ingredient set to "one tin per
// recipe" counts one tin — before this, a Carnizone chicken tin and half of
// every basil tin could never be ticked, so finished prep held orders up.
//
// Scope: tin-tracked prep only (main prep, veg and raw meat stations — the
// direct-ingredient reconstruction the old /prep-progress endpoint used,
// plus raw_meat; that endpoint was retired 2026-10-13). Base/sauce
// sub-recipe production and dough are out: their raw consumption isn't
// tin-tracked, so there's nothing reliable to deduct from.
//
// Raw meat is the exception (7 Dec 2026): the Raw Meat station shows and
// ticks trays for a meat's WHOLE run, sub-recipes included (diced beef in
// Red Wine Braised Beef), so tray-counted meats are taken from the same
// resolved run the station uses (loadRawMeatRuns → trayMeatOutstanding),
// not from direct recipe lines alone. Before this, 5.8 kg of beef still to
// prep on Fri 4 Dec read as available and Tuesday's order came out short.

export interface OutstandingPrep {
  /** Plans whose prep day is today (usually one; empty when none). Deferral
   *  backlog plans are NOT listed here — their inclusion is tin-level. */
  prepPlanIds: number[];
  /** Raw native units still to be consumed by outstanding prep. */
  byIngredient: Record<number, number>;
  /** Each plan's share of byIngredient, so the caller can exclude exactly
   *  the plan whose own requirement already counts that consumption. */
  byPlan: Record<number, Record<number, number>>;
}

export async function computeOutstandingPrepRaw(
  /** Latest stock check/entry timestamp per ingredient (ISO), from the
   *  orders merge — decides which completed tins are already inside the
   *  counted stock figure. */
  checkedAtByIngredient: Record<number, string | undefined>,
): Promise<OutstandingPrep> {
  const today = londonDateString();
  // Deferral look-back: how many prep days behind we sweep for deferred,
  // still-uncompleted tins. 5 covers a weekend plus a bank holiday.
  const backlogFrom = londonDateString(new Date(Date.now() - 5 * 86_400_000));

  // 'prep' and 'building' are legal mid-day statuses — a plan mustn't drop
  // out of the ordering maths the moment a station moves it forward.
  const plansRes = await db.execute(sql`
    SELECT id, COALESCE(prep_date, plan_date) AS prep_day FROM production_plans
    WHERE status IN ('draft', 'active', 'prep', 'building')
      AND COALESCE(prep_date, plan_date) BETWEEN ${backlogFrom} AND ${today}
  `);
  const planRows = plansRes.rows as Array<{ id: number; prep_day: string }>;
  const todayPlanIds = planRows.filter(r => String(r.prep_day).slice(0, 10) === today).map(r => r.id);
  const backlogPlanIds = new Set(planRows.filter(r => String(r.prep_day).slice(0, 10) !== today).map(r => r.id));
  const planIds = planRows.map(r => r.id);
  if (planIds.length === 0) return { prepPlanIds: [], byIngredient: {}, byPlan: {} };

  const idList = sql.join(planIds.map(id => sql`${id}`), sql`, `);

  // portions_per_batch is essential: recipe_ingredients.quantity is PER
  // PORTION, so a batch consumes quantity × portionsPerBatch — same as
  // resolveRecipeIngredients. Multiplying by batches alone understated every
  // deduction 10× (the 2026-08-13 burger beef bug: 19 kg of prep reported
  // as 1.36 kg outstanding, which suppressed the order suggestion).
  const itemsRes = await db.execute(sql`
    SELECT pi.plan_id, pi.recipe_id, pi.batches_target, pi.max_batches_per_tin,
           pi.mixing_tin_override, COALESCE(r.portions_per_batch, 10) AS portions_per_batch
    FROM production_plan_items pi
    LEFT JOIN recipes r ON r.id = pi.recipe_id
    WHERE pi.plan_id IN (${idList}) AND pi.recipe_id IS NOT NULL AND pi.batches_target > 0
  `);

  const overridesRes = await db.execute(sql`
    SELECT plan_id, recipe_id, ingredient_id, tin_count
    FROM prep_tin_overrides
    WHERE plan_id IN (${idList})
  `);
  const overrideMap = new Map<string, number>();
  for (const ov of overridesRes.rows as any[]) {
    if (ov.ingredient_id != null) overrideMap.set(`${ov.plan_id}_${ov.recipe_id}_${ov.ingredient_id}`, ov.tin_count);
  }

  // A tin ticked under any sub-recipe origin counts once — mirror
  // the old /prep-progress dedupe, keeping the EARLIEST tick for the timing rule.
  const completionsRes = await db.execute(sql`
    SELECT plan_id, recipe_id, ingredient_id, tin_number, MIN(completed_at) AS completed_at
    FROM prep_completions
    WHERE plan_id IN (${idList}) AND ingredient_id IS NOT NULL
    GROUP BY plan_id, recipe_id, ingredient_id, tin_number
  `);
  const completedAtByTin = new Map<string, Date>();
  for (const c of completionsRes.rows as any[]) {
    completedAtByTin.set(`${c.plan_id}_${c.recipe_id}_${c.ingredient_id}_${c.tin_number}`, new Date(c.completed_at));
  }

  // Recipes with any sub-recipe line: a raw meat can hide inside one, so
  // their raw meat runs are loaded even without a direct raw meat line.
  const subRecipeUsersRes = await db.execute(sql`
    SELECT DISTINCT recipe_id FROM recipe_sub_recipes
    WHERE recipe_id IN (SELECT recipe_id FROM production_plan_items WHERE plan_id IN (${idList}))
  `);
  const recipesWithSubRecipes = new Set((subRecipeUsersRes.rows as any[]).map(r => Number(r.recipe_id)));

  const deferralsRes = await db.execute(sql`
    SELECT plan_id, recipe_id, ingredient_id, tin_number
    FROM prep_deferrals
    WHERE plan_id IN (${idList})
  `);
  const deferredTins = new Set<string>();
  const deferredPlanRecipes = new Set<string>();
  for (const d of deferralsRes.rows as any[]) {
    deferredTins.add(`${d.plan_id}_${d.recipe_id}_${d.ingredient_id}_${d.tin_number}`);
    deferredPlanRecipes.add(`${d.plan_id}_${d.recipe_id}`);
  }

  const byIngredient: Record<number, number> = {};
  const byPlan: Record<number, Record<number, number>> = {};

  for (const item of itemsRes.rows as any[]) {
    const isBacklog = backlogPlanIds.has(item.plan_id);
    // Backlog plans only ever contribute deferred tins — skip recipes with
    // no deferrals at all rather than resolving their whole ingredient tree.
    if (isBacklog && !deferredPlanRecipes.has(`${item.plan_id}_${item.recipe_id}`)) continue;
    const batches = Number(item.batches_target) || 0;
    if (batches <= 0) continue;

    const rowsRes = await db.execute(sql`
      SELECT ri.id AS line_id, ri.ingredient_id, ri.quantity, ri.include_in_filling_mix, ri.is_topping,
             i.name AS ingredient_name, i.category, i.processing_ratio,
             COALESCE(i.prep_one_tin_per_recipe, false) AS one_tin_per_recipe
      FROM recipe_ingredients ri
      LEFT JOIN ingredients i ON ri.ingredient_id = i.id
      WHERE ri.recipe_id = ${item.recipe_id}
        AND ri.marinade_for_ingredient_id IS NULL
    `);
    // Main prep makes each recipe's Mix +g once a day (lib/mix-extra.ts).
    const mixExtras = await loadRecipeMixExtras(item.recipe_id);
    // Raw Meat station runs (raw kg + trays), counted exactly as the station
    // counts them (#320) — loaded when this recipe has a raw meat line or a
    // sub-recipe a raw meat could sit in.
    const hasDirectRawMeat = (rowsRes.rows as any[]).some(r => r.category === "raw_meat");
    const meatRuns: Map<number, RawMeatRun> = hasDirectRawMeat || recipesWithSubRecipes.has(Number(item.recipe_id))
      ? await loadRawMeatRuns({
          recipeId: item.recipe_id,
          portionsPerBatch: Number(item.portions_per_batch) || 10,
          batchesTarget: batches,
        })
      : new Map();
    const addQty = (ingredientId: number, qty: number) => {
      byIngredient[ingredientId] = (byIngredient[ingredientId] ?? 0) + qty;
      (byPlan[item.plan_id] ??= {})[ingredientId] = ((byPlan[item.plan_id] ?? {})[ingredientId] ?? 0) + qty;
    };
    const tinKeyFor = (ingredientId: number, tin: number) => `${item.plan_id}_${item.recipe_id}_${ingredientId}_${tin}`;

    for (const row of rowsRes.rows as any[]) {
      // Only lines weighed into prep tins (lib/stock-usage-rules.ts — the
      // same rule the running-stock ledger uses): toppings and dough are
      // consumed on the production day, base/sauce ingredients go straight
      // into the mix or onto the build, topping mozzarella isn't prepped.
      if (directLineChannel({
        isTopping: !!row.is_topping,
        includeInFillingMix: !!row.include_in_filling_mix,
        category: row.category ?? null,
        ingredientName: row.ingredient_name ?? null,
      }) !== "prep") continue;

      // A tray-counted meat is done below, from its whole run.
      if (row.category === "raw_meat" && meatRuns.get(row.ingredient_id)?.trays != null) continue;

      // The station's own tins/trays (#320 + #325): the Raw Meat station's
      // trays for a meat with a tray capacity, Main Prep's one-tin-per-
      // recipe setting, otherwise tins from batches and overrides.
      const tinCount = prepUnitCount({
        batchesTarget: batches,
        maxBatchesPerTin: item.max_batches_per_tin ?? null,
        includeInFillingMix: row.include_in_filling_mix ?? false,
        mixingTinOverride: item.mixing_tin_override ?? null,
        tinOverride: overrideMap.get(`${item.plan_id}_${item.recipe_id}_${row.ingredient_id}`) ?? null,
        oneTinPerRecipe: !!row.one_tin_per_recipe,
      });
      if (tinCount <= 0) continue;

      const rawQty = lineRawQtyForItem({
        quantityPerPortion: Number(row.quantity) || 0,
        portionsPerBatch: Number(item.portions_per_batch) || 10,
        batches,
        mixExtra: mixExtraFor(mixExtras, "ingredient", row.line_id),
        processingRatio: row.processing_ratio != null ? Number(row.processing_ratio) : null,
      });
      if (rawQty <= 0) continue;

      const checkedAtStr = checkedAtByIngredient[row.ingredient_id];
      const tinKey = (tin: number) => tinKeyFor(row.ingredient_id, tin);
      const tickedAtMs = new Map<number, number>();
      for (let tin = 1; tin <= tinCount; tin++) {
        const doneAt = completedAtByTin.get(tinKey(tin));
        if (doneAt) tickedAtMs.set(tin, doneAt.getTime());
      }
      // Backlog plans: only tins the team explicitly deferred are still
      // owed. Today's plans: every tin counts, deferred included — a
      // deferred tin is prepped tomorrow from stock counted today, so the
      // order still has to cover it.
      let only: Set<number> | undefined;
      if (isBacklog) {
        only = new Set<number>();
        for (let tin = 1; tin <= tinCount; tin++) if (deferredTins.has(tinKey(tin))) only.add(tin);
      }
      const qty = outstandingLineQty({
        unitCount: tinCount,
        rawQty,
        tickedAtMs,
        checkedAtMs: checkedAtStr ? new Date(checkedAtStr).getTime() : null,
        only,
      });
      if (!(qty > 0)) continue;
      addQty(row.ingredient_id, qty);
    }

    // Tray-counted raw meats: the station's whole run (direct lines and
    // sub-recipes), the station's trays, the same timing and deferral rules.
    const meatQty = trayMeatOutstanding({
      meats: meatRuns,
      tickedAtMs: iid => {
        const m = new Map<number, number>();
        const trays = meatRuns.get(iid)?.trays ?? 0;
        for (let tin = 1; tin <= trays; tin++) {
          const doneAt = completedAtByTin.get(tinKeyFor(iid, tin));
          if (doneAt) m.set(tin, doneAt.getTime());
        }
        return m;
      },
      checkedAtMs: iid => {
        const at = checkedAtByIngredient[iid];
        return at ? new Date(at).getTime() : null;
      },
      only: isBacklog
        ? iid => {
            const set = new Set<number>();
            const trays = meatRuns.get(iid)?.trays ?? 0;
            for (let tin = 1; tin <= trays; tin++) if (deferredTins.has(tinKeyFor(iid, tin))) set.add(tin);
            return set;
          }
        : undefined,
    });
    for (const [iid, qty] of meatQty) addQty(iid, qty);
  }

  for (const k of Object.keys(byIngredient)) {
    byIngredient[Number(k)] = Math.round(byIngredient[Number(k)] * 100) / 100;
  }
  for (const plan of Object.values(byPlan)) {
    for (const k of Object.keys(plan)) {
      plan[Number(k)] = Math.round(plan[Number(k)] * 100) / 100;
    }
  }

  return { prepPlanIds: todayPlanIds, byIngredient, byPlan };
}
