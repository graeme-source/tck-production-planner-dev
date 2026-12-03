// ── Prep, as time: how much is there, and how much is left? ────────────────
//
// Graeme, 3 Dec 2026: "we have an overall batches-per-hour KPI, but we know
// it takes longer to do balsamic than it does to do margherita … we just
// want to weight each recipe and then multiply that by how many batches of
// that recipe there are", and "if we started with raw and we've got that
// done, then we're going to be further ahead generally than if we're doing
// lots of quick items in the morning". Objectives C and G.
//
// So prep is weighed, not counted:
//   • every prep task (an item under a recipe, exactly as the stations list
//     them — lib/prep-progress.ts) carries the STANDARD minutes its item
//     takes at today's amount. The standards are the prep KPI's own, learned
//     from how long each item really took (api-server lib/prep-kpi.ts:
//     minutes = fixed + per kg × amount);
//   • a recipe's weight is the sum of its tasks ÷ its batches — heavy for a
//     recipe with lots of slow items, light for margherita;
//   • what's left is the weight of the tasks not yet ticked, so finishing the
//     raw meat moves the day on by what raw meat is worth, not by one tick.
//
// Those minutes are time AT THE BENCH. A prep day also holds set-up,
// fetching, cleaning and gaps, so bench time is scaled to paid time by the
// prep KPI's 100% line (a typical day's bench hours ÷ paid hours) — the
// zoomed-out standard. personMinutes() does that.
//
// Inputs are the same responses the prep stations render from; done-ness is
// read with prep-progress's own tick keys. Pure.
import { gramsOrNull } from "@workspace/units";
import {
  isBaseSubRecipe, isBasesSauceLine, tickKey, tickSet,
  type PrepSectionKey, type PrepTick, type PrepTinLine,
} from "./prep-progress";

// ── Inputs ──────────────────────────────────────────────────────────────────

/** A /main-prep `ingredients[]` row with the amounts the station shows. */
export interface WeighedLine extends Omit<PrepTinLine, "recipes"> {
  unit?: string | null;
  recipes: Array<PrepTinLine["recipes"][number] & {
    recipeName?: string | null;
    batchesTarget?: number | null;
    qtyForRecipe?: number | null;
  }>;
}

export interface PrepWorkInput {
  mainPrep: { ingredients: WeighedLine[]; completions: PrepTick[]; deferrals?: PrepTick[] } | null;
  bases: {
    /** /main-prep?station=prep_bases `ingredients[]` (unfiltered). */
    ingredients: WeighedLine[];
    completions: PrepTick[];
    /** /sub-recipe-requirements `subRecipes[]`. */
    subRecipes: Array<{ subRecipeId: number; subRecipeName?: string | null; isBase?: boolean | null; totalRequired?: number | null; yieldUnit?: string | null }>;
    completedSubRecipeIds: Iterable<number>;
  } | null;
  rawMeat: {
    /** /prep-requirements-by-recipe?station=prep_meat `recipes[]`. */
    recipes: Array<{
      recipeId: number;
      recipeName?: string | null;
      batchesTarget?: number | null;
      ingredients: Array<{ ingredientId: number; ingredientName?: string | null; isRawMeat: boolean; trayCount: number | null; prepQty?: number | null; unit?: string | null }>;
    }>;
    completions: PrepTick[];
  } | null;
}

/** The prep KPI's standards, as GET /api/finish-times/today sends them. */
export interface PrepStandard {
  kind: "kg" | "count" | "per_prep";
  fixedMinutes: number;
  perUnitMinutes: number;
  countUnit: string | null;
}
export interface PrepStandards {
  items: Record<string, PrepStandard>;
  /** Minutes for an item never timed: the typical prep. */
  fallbackMinutes: number;
  /** A typical day's bench hours ÷ paid hours; null until set. */
  standardRatio: number | null;
}

// ── Tasks ───────────────────────────────────────────────────────────────────

export interface PrepTask {
  section: PrepSectionKey;
  /** "ingredient:12" / "sub_recipe:4" — the prep KPI's item key. */
  itemKey: string;
  itemName: string;
  /** Null for work shared by the whole plan (a base made once for every recipe). */
  recipeId: number | null;
  recipeName: string | null;
  batches: number | null;
  /** What the task holds, in `unit` (0 when the response gave none). */
  amount: number;
  unit: string | null;
  /** Tins / trays (1 for a base), and how many are ticked or deferred. */
  units: number;
  unitsResolved: number;
}

const itemKeyOf = (line: { ingredientId: number; isSubRecipe?: boolean }) =>
  `${line.isSubRecipe ? "sub_recipe" : "ingredient"}:${line.ingredientId}`;

function lineTasks(section: PrepSectionKey, lines: WeighedLine[], completed: Set<string>, deferred: Set<string>): PrepTask[] {
  const out: PrepTask[] = [];
  for (const line of lines) {
    // One task per (row, parent recipe), as the station lists them.
    const byRecipe = new Map<number, PrepTask>();
    for (const r of line.recipes) {
      const t = byRecipe.get(r.recipeId) ?? {
        section, itemKey: itemKeyOf(line), itemName: line.ingredientName,
        recipeId: r.recipeId, recipeName: r.recipeName ?? null, batches: r.batchesTarget ?? null,
        amount: 0, unit: line.unit ?? null, units: 0, unitsResolved: 0,
      };
      t.amount += Math.max(0, Number(r.qtyForRecipe) || 0);
      for (let tn = 1; tn <= r.tinCount; tn++) {
        const k = tickKey(line.isSubRecipe, line.ingredientId, r.recipeId, r.subRecipeOriginId ?? null, tn);
        t.units++;
        // Deferred to the production day: not today's work any more.
        if (completed.has(k) || deferred.has(k)) t.unitsResolved++;
      }
      byRecipe.set(r.recipeId, t);
    }
    for (const t of byRecipe.values()) if (t.units > 0) out.push(t);
  }
  return out;
}

/** Every prep task on the plan, in the stations' own terms. */
export function prepTasks(input: PrepWorkInput): PrepTask[] {
  const out: PrepTask[] = [];
  if (input.mainPrep) {
    out.push(...lineTasks("main_prep", input.mainPrep.ingredients, tickSet(input.mainPrep.completions), tickSet(input.mainPrep.deferrals)));
  }
  if (input.bases) {
    out.push(...lineTasks("prep_bases", input.bases.ingredients.filter(isBasesSauceLine), tickSet(input.bases.completions), new Set()));
    const made = new Set(input.bases.completedSubRecipeIds);
    const seen = new Set<number>();
    for (const sr of input.bases.subRecipes.filter(isBaseSubRecipe)) {
      if (seen.has(sr.subRecipeId)) continue;
      seen.add(sr.subRecipeId);
      out.push({
        section: "prep_bases", itemKey: `sub_recipe:${sr.subRecipeId}`, itemName: sr.subRecipeName ?? "Base",
        recipeId: null, recipeName: null, batches: null,
        amount: Math.max(0, Number(sr.totalRequired) || 0), unit: sr.yieldUnit ?? null,
        units: 1, unitsResolved: made.has(sr.subRecipeId) ? 1 : 0,
      });
    }
  }
  if (input.rawMeat) {
    const done = tickSet(input.rawMeat.completions);
    for (const r of input.rawMeat.recipes) {
      for (const ing of r.ingredients) {
        if (!ing.isRawMeat || !ing.trayCount) continue;
        let resolved = 0;
        for (let tn = 1; tn <= ing.trayCount; tn++) if (done.has(tickKey(false, ing.ingredientId, r.recipeId, null, tn))) resolved++;
        out.push({
          section: "prep_meat", itemKey: `ingredient:${ing.ingredientId}`, itemName: ing.ingredientName ?? "Raw meat",
          recipeId: r.recipeId, recipeName: r.recipeName ?? null, batches: r.batchesTarget ?? null,
          amount: Math.max(0, Number(ing.prepQty) || 0), unit: ing.unit ?? null,
          units: ing.trayCount, unitsResolved: resolved,
        });
      }
    }
  }
  return out;
}

// ── Standard minutes ────────────────────────────────────────────────────────

/** Same normalising as the server's countUnitOf (lib/prep-usage.ts). */
const countUnitOf = (unit: string | null | undefined) => (unit ?? "each").trim().toLowerCase() || "each";

/** Standard minutes for one item prepped at one amount — the same rule as
 *  the prep KPI's standardMinutes (api-server lib/prep-kpi.ts). */
export function itemStandardMinutes(
  itemKey: string, amount: number, unit: string | null, set: Pick<PrepStandards, "items" | "fallbackMinutes">,
): { minutes: number; fitted: boolean } {
  const st = set.items[itemKey];
  if (!st) return { minutes: set.fallbackMinutes, fitted: false };
  if (st.kind === "per_prep") return { minutes: st.fixedMinutes, fitted: true };
  if (st.kind === "kg") {
    const grams = amount > 0 ? gramsOrNull(amount, unit) : null;
    if (grams != null && grams > 0) return { minutes: st.fixedMinutes + st.perUnitMinutes * (grams / 1000), fitted: true };
  } else if (amount > 0 && gramsOrNull(amount, unit) == null && countUnitOf(unit) === st.countUnit) {
    return { minutes: st.fixedMinutes + st.perUnitMinutes * amount, fitted: true };
  }
  // Timed, but today's amount is in another unit or missing.
  return { minutes: Math.max(st.fixedMinutes, set.fallbackMinutes), fitted: false };
}

// ── The day's prep, weighed ─────────────────────────────────────────────────

export interface RecipeWeight {
  recipeId: number;
  name: string;
  batches: number;
  /** Bench minutes for this recipe's prep today, and what's left of it. */
  minutes: number;
  leftMinutes: number;
  /** The weight: bench minutes of prep per batch. */
  minutesPerBatch: number | null;
}

export interface PrepWork {
  /** Bench minutes for the whole plan's prep, and what's left of it. */
  totalMinutes: number;
  leftMinutes: number;
  tasks: number;
  tasksLeft: number;
  /** Tasks timed on a guess (item never timed, or amount unreadable). */
  guessedTasks: number;
  /** Heaviest per batch first. */
  byRecipe: RecipeWeight[];
  /** Work not tied to one recipe (bases made once for the plan). */
  shared: { minutes: number; leftMinutes: number };
  bySection: Record<PrepSectionKey, { minutes: number; leftMinutes: number }>;
}

/**
 * Weigh the plan's prep. An item prepped for several recipes is ONE prep at
 * the bench (one set-up, the whole amount), so its standard is worked out on
 * the item's total for the section and shared between its tasks by amount —
 * not charged its fixed set-up time once per recipe.
 */
export function prepWork(tasks: readonly PrepTask[], set: Pick<PrepStandards, "items" | "fallbackMinutes">): PrepWork {
  const groups = new Map<string, PrepTask[]>();
  for (const t of tasks) {
    const k = `${t.section}|${t.itemKey}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const recipes = new Map<number, RecipeWeight>();
  const shared = { minutes: 0, leftMinutes: 0 };
  const bySection: PrepWork["bySection"] = {
    main_prep: { minutes: 0, leftMinutes: 0 }, prep_bases: { minutes: 0, leftMinutes: 0 }, prep_meat: { minutes: 0, leftMinutes: 0 },
  };
  let totalMinutes = 0, leftMinutes = 0, tasksLeft = 0, guessedTasks = 0;

  for (const group of groups.values()) {
    const first = group[0];
    const sameUnit = group.every(t => t.unit === first.unit);
    const amount = sameUnit ? group.reduce((s, t) => s + t.amount, 0) : 0;
    const std = itemStandardMinutes(first.itemKey, amount, first.unit, set);
    if (!std.fitted) guessedTasks += group.length;
    const tins = group.reduce((s, t) => s + t.units, 0);
    for (const t of group) {
      // By amount where there is one; else by tins.
      const share = amount > 0 ? t.amount / amount : tins > 0 ? t.units / tins : 1 / group.length;
      const minutes = std.minutes * share;
      const left = t.units > 0 ? minutes * (1 - Math.min(t.unitsResolved, t.units) / t.units) : 0;
      totalMinutes += minutes;
      leftMinutes += left;
      if (t.unitsResolved < t.units) tasksLeft++;
      bySection[t.section].minutes += minutes;
      bySection[t.section].leftMinutes += left;
      if (t.recipeId == null) {
        shared.minutes += minutes;
        shared.leftMinutes += left;
        continue;
      }
      const r = recipes.get(t.recipeId) ?? { recipeId: t.recipeId, name: t.recipeName ?? `Recipe ${t.recipeId}`, batches: 0, minutes: 0, leftMinutes: 0, minutesPerBatch: null };
      r.minutes += minutes;
      r.leftMinutes += left;
      if (t.batches != null && t.batches > r.batches) r.batches = t.batches;
      if (t.recipeName && r.name.startsWith("Recipe ")) r.name = t.recipeName;
      recipes.set(t.recipeId, r);
    }
  }
  const byRecipe = [...recipes.values()]
    .map(r => ({ ...r, minutesPerBatch: r.batches > 0 ? r.minutes / r.batches : null }))
    .sort((a, b) => (b.minutesPerBatch ?? 0) - (a.minutesPerBatch ?? 0) || a.name.localeCompare(b.name));
  return { totalMinutes, leftMinutes, tasks: tasks.length, tasksLeft, guessedTasks, byRecipe, shared, bySection };
}

/** Bench minutes → paid minutes for one person: ÷ the prep KPI's 100% line.
 *  Null until that line is set (too little history). */
export function personMinutes(benchMinutes: number, standardRatio: number | null | undefined): number | null {
  if (standardRatio == null || !(standardRatio > 0) || !Number.isFinite(benchMinutes)) return null;
  return benchMinutes / standardRatio;
}
