import { describe, expect, it } from "vitest";
import {
  itemStandardMinutes, personMinutes, prepTasks, prepWork,
  type PrepStandards, type PrepWorkInput, type WeighedLine,
} from "./prep-work-left";
import type { PrepTick } from "./prep-progress";

// Recipes: 1 Margherita (a quick prep), 2 Balsamic (lots of slow items).
// Standards as the prep KPI learns them: minutes = fixed + per kg × kg.
const standards: PrepStandards = {
  items: {
    "ingredient:18": { kind: "kg", fixedMinutes: 2, perUnitMinutes: 4, countUnit: null },      // basil
    "ingredient:30": { kind: "kg", fixedMinutes: 5, perUnitMinutes: 6, countUnit: null },      // red onions
    "ingredient:40": { kind: "kg", fixedMinutes: 10, perUnitMinutes: 3, countUnit: null },     // raw chicken
    "sub_recipe:7": { kind: "per_prep", fixedMinutes: 25, perUnitMinutes: 0, countUnit: null }, // tomato base
    "ingredient:55": { kind: "count", fixedMinutes: 1, perUnitMinutes: 0.5, countUnit: "pieces" },
  },
  fallbackMinutes: 8,
  standardRatio: 0.5,
};

const line = (ingredientId: number, name: string, unit: string, recipes: Array<[number, string, number, number, number]>): WeighedLine => ({
  ingredientId, ingredientName: name, unit,
  recipes: recipes.map(([recipeId, recipeName, batchesTarget, tinCount, qtyForRecipe]) => ({ recipeId, recipeName, batchesTarget, tinCount, qtyForRecipe })),
});
const tick = (ingredientId: number, recipeId: number, tinNumber: number): PrepTick => ({ ingredientId, recipeId, tinNumber, isSubRecipe: false, subRecipeOriginId: null });

const input = (over: Partial<PrepWorkInput> = {}): PrepWorkInput => ({
  mainPrep: {
    ingredients: [
      line(18, "Fresh Basil", "g", [[1, "Margherita", 30, 1, 500]]),
      // Red onions for both recipes: 2 kg for Margherita, 8 kg (2 tins) for Balsamic.
      line(30, "Red Onions", "kg", [[1, "Margherita", 30, 1, 2], [2, "Balsamic", 20, 2, 8]]),
    ],
    completions: [],
    deferrals: [],
  },
  bases: {
    ingredients: [],
    completions: [],
    subRecipes: [{ subRecipeId: 7, subRecipeName: "Tomato Base", isBase: true, totalRequired: 40, yieldUnit: "kg" }],
    completedSubRecipeIds: [],
  },
  rawMeat: {
    recipes: [{ recipeId: 2, recipeName: "Balsamic", batchesTarget: 20, ingredients: [{ ingredientId: 40, ingredientName: "Chicken", isRawMeat: true, trayCount: 4, prepQty: 20, unit: "kg" }] }],
    completions: [],
  },
  ...over,
});

describe("itemStandardMinutes", () => {
  it("is fixed + per kg × the amount, whatever weight unit the screen uses", () => {
    expect(itemStandardMinutes("ingredient:18", 500, "g", standards)).toEqual({ minutes: 4, fitted: true });
    expect(itemStandardMinutes("ingredient:30", 10, "kg", standards)).toEqual({ minutes: 65, fitted: true });
  });
  it("uses a flat time for an item timed per prep, and counts for a counted one", () => {
    expect(itemStandardMinutes("sub_recipe:7", 40, "kg", standards)).toEqual({ minutes: 25, fitted: true });
    expect(itemStandardMinutes("ingredient:55", 12, "Pieces", standards)).toEqual({ minutes: 7, fitted: true });
  });
  it("falls back, and says so, for an item never timed or an amount it can't read", () => {
    expect(itemStandardMinutes("ingredient:999", 3, "kg", standards)).toEqual({ minutes: 8, fitted: false });
    expect(itemStandardMinutes("ingredient:30", 4, "pieces", standards)).toEqual({ minutes: 8, fitted: false });
    expect(itemStandardMinutes("ingredient:40", 0, "kg", standards)).toEqual({ minutes: 10, fitted: false });
  });
});

describe("prepWork", () => {
  it("weighs each recipe by the time its own items take, so Balsamic is heavier per batch than Margherita", () => {
    const w = prepWork(prepTasks(input()), standards);
    // Basil 4 · onions 5 + 6×10 = 65, shared 2:8 → 13 + 52 · chicken 10 + 3×20 = 70 · base 25.
    expect(w.totalMinutes).toBeCloseTo(4 + 65 + 70 + 25);
    const byName = Object.fromEntries(w.byRecipe.map(r => [r.name, r]));
    expect(byName.Margherita.minutes).toBeCloseTo(4 + 13);
    expect(byName.Balsamic.minutes).toBeCloseTo(52 + 70);
    expect(byName.Margherita.minutesPerBatch).toBeCloseTo(17 / 30);
    expect(byName.Balsamic.minutesPerBatch).toBeCloseTo(122 / 20);
    // Heaviest per batch first.
    expect(w.byRecipe.map(r => r.name)).toEqual(["Balsamic", "Margherita"]);
    // The base is made once for the plan: nobody's recipe.
    expect(w.shared.minutes).toBeCloseTo(25);
    expect(w.leftMinutes).toBeCloseTo(w.totalMinutes);
    expect(w.tasks).toBe(5);
    expect(w.guessedTasks).toBe(0);
  });

  it("charges an item's set-up once for the day, not once per recipe", () => {
    const w = prepWork(prepTasks(input()), standards);
    const onions = w.bySection.main_prep.minutes - 4; // main prep minus the basil
    expect(onions).toBeCloseTo(5 + 6 * 10);
  });

  it("finishing the raw meat moves the day on by what the raw meat is worth, not by one task", () => {
    const allTrays = [1, 2, 3, 4].map(t => tick(40, 2, t));
    const w = prepWork(prepTasks(input({ rawMeat: { ...input().rawMeat!, completions: allTrays } })), standards);
    // 1 task of 5 ticked, but 70 of 164 minutes gone.
    expect(w.tasksLeft).toBe(4);
    expect(w.leftMinutes).toBeCloseTo(164 - 70);
    expect(w.bySection.prep_meat.leftMinutes).toBe(0);
  });

  it("counts a part-ticked task by its tins, and a deferred tin as no longer today's work", () => {
    const base = input();
    const w = prepWork(prepTasks({
      ...base,
      mainPrep: { ...base.mainPrep!, completions: [tick(30, 2, 1)], deferrals: [tick(18, 1, 1)] },
    }), standards);
    // Balsamic's onions (52 min, 2 tins) half done; the basil (4 min) deferred.
    expect(w.leftMinutes).toBeCloseTo(164 - 26 - 4);
  });

  it("is nothing left once everything is ticked and the base is made", () => {
    const base = input();
    const w = prepWork(prepTasks({
      mainPrep: { ...base.mainPrep!, completions: [tick(18, 1, 1), tick(30, 1, 1), tick(30, 2, 1), tick(30, 2, 2)] },
      bases: { ...base.bases!, completedSubRecipeIds: [7] },
      rawMeat: { ...base.rawMeat!, completions: [1, 2, 3, 4].map(t => tick(40, 2, t)) },
    }), standards);
    expect(w.leftMinutes).toBeCloseTo(0);
    expect(w.tasksLeft).toBe(0);
  });

  it("says how many tasks are timed on a guess", () => {
    const base = input();
    const w = prepWork(prepTasks({ ...base, mainPrep: { ...base.mainPrep!, ingredients: [...base.mainPrep!.ingredients, line(999, "New thing", "kg", [[1, "Margherita", 30, 1, 1]])] } }), standards);
    expect(w.guessedTasks).toBe(1);
    expect(w.totalMinutes).toBeCloseTo(164 + 8);
  });
});

describe("personMinutes", () => {
  it("scales bench time up to paid time by the prep KPI's 100% line", () => {
    // Half a typical prep day is at the bench: 164 bench minutes ≈ 328 paid.
    expect(personMinutes(164, 0.5)).toBe(328);
  });
  it("is null until the 100% line is set", () => {
    expect(personMinutes(164, null)).toBeNull();
    expect(personMinutes(164, 0)).toBeNull();
  });
});
