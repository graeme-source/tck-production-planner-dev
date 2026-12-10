import { describe, it, expect } from "vitest";
import {
  gramsInUnit,
  mergeMarinadeLinesIntoMainPrep,
  type MainPrepEntry,
  type MainPrepIngredientInfo,
} from "./main-prep-marinade-lines";

const info = (name: string, unit = "kg"): MainPrepIngredientInfo => ({
  ingredientName: name, unit, category: "vegetable",
  stockCheckEnabled: false, stockCheckFrequency: "daily", stockCheckDay: null,
  isBottle: false, bottleSize: null, stockInPacks: false, packWeight: null,
});

// The case that started this: chestnut mushrooms inside the slow beef's
// sub-recipe, linked to the diced beef, so only the Raw Meat screen had them.
const MUSHROOMS = 501;
const beefLine = { recipeId: 42, recipeName: "12-Hour Beef & Mushroom", ingredientId: MUSHROOMS, grams: 4500, viaSubRecipeId: 76, viaSubRecipeName: "Red Wine Braised Beef" };

describe("gramsInUnit", () => {
  it("turns grams into the ingredient's own unit", () => {
    expect(gramsInUnit(4500, "kg")).toBe(4.5);
    expect(gramsInUnit(4500, "g")).toBe(4500);
    expect(gramsInUnit(1234.4, "g")).toBe(1234);
  });
  it("keeps the gram figure for a unit grams can't become", () => {
    expect(gramsInUnit(300, "each")).toBe(300);
  });
});

describe("mergeMarinadeLinesIntoMainPrep", () => {
  it("lists a moved line at Main Prep as its own tin, tagged with its sub-recipe", () => {
    const map = new Map<number, MainPrepEntry>();
    mergeMarinadeLinesIntoMainPrep(map, [beefLine], new Map([[MUSHROOMS, info("Chestnut Mushrooms")]]));
    const entry = map.get(MUSHROOMS)!;
    expect(entry.ingredientName).toBe("Chestnut Mushrooms");
    expect(entry.totalQty).toBe(4.5);
    expect(entry.recipes).toEqual([expect.objectContaining({
      recipeId: 42, qtyForRecipe: 4.5, qtyPerTin: 4.5, tinCount: 1,
      subRecipeOriginId: 76, subRecipeOriginName: "Red Wine Braised Beef",
    })]);
  });

  it("adds to an ingredient already on the list without touching its other tins", () => {
    const existing: MainPrepEntry = {
      ...info("Chestnut Mushrooms"), ingredientId: MUSHROOMS, totalQty: 2,
      recipes: [{ recipeId: 7, recipeName: "Mushroom Calzone", batchesTarget: 4, qtyForRecipe: 2, tinSize: null, maxBatchesPerTin: null, tinCount: 2, qtyPerTin: 1, isOverridden: false, isFillingMix: false }],
    };
    const map = new Map([[MUSHROOMS, existing]]);
    mergeMarinadeLinesIntoMainPrep(map, [beefLine], new Map());
    expect(existing.totalQty).toBe(6.5);
    expect(existing.recipes).toHaveLength(2);
    expect(existing.recipes[0]).toMatchObject({ recipeId: 7, qtyForRecipe: 2, tinCount: 2 });
    expect(existing.recipes[1]).toMatchObject({ recipeId: 42, qtyForRecipe: 4.5, subRecipeOriginId: 76 });
  });

  it("makes one prep job of the same ingredient linked to two meats in a recipe", () => {
    const map = new Map<number, MainPrepEntry>();
    mergeMarinadeLinesIntoMainPrep(map, [beefLine, { ...beefLine, grams: 500 }], new Map([[MUSHROOMS, info("Chestnut Mushrooms")]]));
    const entry = map.get(MUSHROOMS)!;
    expect(entry.recipes).toHaveLength(1);
    expect(entry.recipes[0]).toMatchObject({ qtyForRecipe: 5, qtyPerTin: 5, tinCount: 1 });
    expect(entry.totalQty).toBe(5);
  });

  // Graeme, 10 Dec 2026: Raw Meat split the beef into two trays but Main
  // Prep showed the mushrooms as one total. Main Prep follows the trays.
  it("splits a line into one tin per tray of its meat, each the tray's share", () => {
    const map = new Map<number, MainPrepEntry>();
    mergeMarinadeLinesIntoMainPrep(map, [{ ...beefLine, trays: 2 }], new Map([[MUSHROOMS, info("Chestnut Mushrooms")]]));
    const entry = map.get(MUSHROOMS)!;
    expect(entry.totalQty).toBe(4.5);
    expect(entry.recipes[0]).toEqual(expect.objectContaining({ qtyForRecipe: 4.5, tinCount: 2, qtyPerTin: 2.25 }));
  });
  it("gives each tin the same whole-gram share Raw Meat shows per tray", () => {
    const map = new Map<number, MainPrepEntry>();
    mergeMarinadeLinesIntoMainPrep(map, [{ ...beefLine, grams: 1000, trays: 3 }], new Map([[MUSHROOMS, info("Chestnut Mushrooms")]]));
    expect(map.get(MUSHROOMS)!.recipes[0]).toEqual(expect.objectContaining({ tinCount: 3, qtyPerTin: 0.333 }));
  });
  it("stays one tin when the meat is not split into trays", () => {
    for (const trays of [null, 0, undefined]) {
      const map = new Map<number, MainPrepEntry>();
      mergeMarinadeLinesIntoMainPrep(map, [{ ...beefLine, trays }], new Map([[MUSHROOMS, info("Chestnut Mushrooms")]]));
      expect(map.get(MUSHROOMS)!.recipes[0]).toEqual(expect.objectContaining({ tinCount: 1, qtyPerTin: 4.5 }));
    }
  });
  it("adds up the tins when the ingredient goes onto two meats", () => {
    const map = new Map<number, MainPrepEntry>();
    mergeMarinadeLinesIntoMainPrep(map, [{ ...beefLine, trays: 2 }, { ...beefLine, grams: 1500, trays: 1 }], new Map([[MUSHROOMS, info("Chestnut Mushrooms")]]));
    expect(map.get(MUSHROOMS)!.recipes[0]).toEqual(expect.objectContaining({ qtyForRecipe: 6, tinCount: 3, qtyPerTin: 2 }));
  });

  it("keeps two recipes' lines apart", () => {
    const map = new Map<number, MainPrepEntry>();
    mergeMarinadeLinesIntoMainPrep(
      map,
      [beefLine, { ...beefLine, recipeId: 43, recipeName: "Other beef", viaSubRecipeId: null, viaSubRecipeName: null }],
      new Map([[MUSHROOMS, info("Chestnut Mushrooms")]]),
    );
    expect(map.get(MUSHROOMS)!.recipes.map(r => [r.recipeId, r.subRecipeOriginId])).toEqual([[42, 76], [43, null]]);
  });

  it("leaves out a line that weighs nothing or whose ingredient is unknown", () => {
    const map = new Map<number, MainPrepEntry>();
    mergeMarinadeLinesIntoMainPrep(map, [{ ...beefLine, grams: 0 }, { ...beefLine, ingredientId: 999 }], new Map([[MUSHROOMS, info("Chestnut Mushrooms")]]));
    expect(map.size).toBe(0);
  });

  it("changes nothing when no line is moved", () => {
    const map = new Map<number, MainPrepEntry>();
    mergeMarinadeLinesIntoMainPrep(map, [], new Map());
    expect(map.size).toBe(0);
  });
});
