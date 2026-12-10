/**
 * Marinade lines that are prepped at Main Prep instead of on the Raw Meat
 * screen (Graeme, 9 Dec 2026; migration 0431; Objective B).
 *
 * A line linked to a raw meat normally shows only on the Raw Meat screen.
 * The chestnut mushrooms in the slow beef are veg prep, though — the team
 * finished veg prep and found them still to do when they reached raw meat.
 * A line ticked "prep at Main Prep" in the recipe editor is listed here, on
 * the Main Prep list, as its own tin to prep and tick. Raw Meat still shows
 * it, as something already prepped to add in.
 *
 * Pure rules here; the reads are in services/main-prep-marinade-lines.ts,
 * which GET /production-plans/:id/main-prep calls once (that router is
 * frozen by the charter, so the logic lives outside it).
 */
import { convertQuantity } from "@workspace/units";

/** One recipe's share of an ingredient on the Main Prep list — the shape
 *  GET /production-plans/:id/main-prep has always answered with. */
export interface MainPrepRecipeShare {
  recipeId: number;
  recipeName: string;
  batchesTarget: number;
  qtyForRecipe: number;
  tinSize: string | null;
  maxBatchesPerTin: number | null;
  tinCount: number;
  qtyPerTin: number;
  isOverridden: boolean;
  isFillingMix: boolean;
  subRecipeOriginId?: number | null;
  subRecipeOriginName?: string | null;
}

export interface MainPrepEntry {
  ingredientId: number;
  ingredientName: string;
  unit: string;
  category: string | null;
  stockCheckEnabled: boolean;
  stockCheckFrequency: string;
  stockCheckDay: string | null;
  isBottle: boolean;
  bottleSize: number | null;
  stockInPacks: boolean;
  packWeight: number | null;
  totalQty: number;
  recipes: MainPrepRecipeShare[];
}

/** What the list needs to know about an ingredient it doesn't hold yet. */
export type MainPrepIngredientInfo = Omit<MainPrepEntry, "ingredientId" | "totalQty" | "recipes">;

export interface MarinadeLineForMainPrep {
  recipeId: number;
  recipeName: string;
  ingredientId: number;
  /** Whole grams across the run — what the Raw Meat screen shows. */
  grams: number;
  /** The sub-recipe the line sits inside, when it came from one. */
  viaSubRecipeId: number | null;
  viaSubRecipeName: string | null;
  /** The trays the Raw Meat screen splits this line's meat into (Graeme,
   *  10 Dec 2026: "follow whatever the raw section says with the tin number
   *  and the split"). Null/absent/0 = the meat isn't split: one tin. */
  trays?: number | null;
}

/** An amount already in the ingredient's unit, rounded as the list rounds. */
function roundInUnit(qty: number, unit: string): number {
  const u = unit.toLowerCase();
  return u === "kg" || u === "l" ? Math.round(qty * 1000) / 1000 : Math.round(qty);
}

/** The meat's trays when it is split into trays, else 0. */
function traysOf(line: MarinadeLineForMainPrep): number {
  const n = Math.floor(Number(line.trays) || 0);
  return n > 0 ? n : 0;
}

/** Grams in the ingredient's own unit, rounded the way the list rounds. A
 *  unit grams can't be turned into (a count) keeps the gram figure rather
 *  than dropping the line: a prep job shown is better than one hidden. */
export function gramsInUnit(grams: number, unit: string): number {
  const q = convertQuantity(grams, "g", unit);
  if (q == null) return Math.round(grams);
  const u = unit.toLowerCase();
  return u === "kg" || u === "l" ? Math.round(q * 1000) / 1000 : Math.round(q);
}

/**
 * Adds each line to the Main Prep list, in place. Pure.
 *
 * - One share per (recipe, sub-recipe it came through), so its tick is its
 *   own: the same ingredient used elsewhere in the recipe stays separate.
 * - Two lines for the same recipe and origin (the ingredient linked to two
 *   meats) are one prep job: their weights add up.
 * - A line whose ingredient is unknown, or that weighs nothing, is left out.
 * - One tin per tray of the meat it goes onto, each holding that tray's
 *   share — the same number and the same weight Raw Meat shows per tray, so
 *   it can be prepped straight into the tins that go on the trays.
 */
export function mergeMarinadeLinesIntoMainPrep(
  map: Map<number, MainPrepEntry>,
  lines: MarinadeLineForMainPrep[],
  infoById: Map<number, MainPrepIngredientInfo>,
): void {
  const added = new Map<string, MainPrepRecipeShare>();
  /** Per share: trays of its split meats, and whether an unsplit meat (one
   *  tin, however many such meats) is in it too. */
  const tinParts = new Map<string, { trays: number; unsplit: boolean }>();
  for (const line of lines) {
    if (!(line.grams > 0)) continue;
    let entry = map.get(line.ingredientId);
    if (!entry) {
      const info = infoById.get(line.ingredientId);
      if (!info) continue;
      entry = { ...info, ingredientId: line.ingredientId, totalQty: 0, recipes: [] };
      map.set(line.ingredientId, entry);
    }
    const qty = gramsInUnit(line.grams, entry.unit);
    if (!(qty > 0)) continue;
    entry.totalQty += qty;
    const key = `${line.ingredientId}:${line.recipeId}:${line.viaSubRecipeId ?? 0}`;
    const trays = traysOf(line);
    const parts = tinParts.get(key) ?? { trays: 0, unsplit: false };
    parts.trays += trays;
    if (trays === 0) parts.unsplit = true;
    tinParts.set(key, parts);
    const tins = parts.trays + (parts.unsplit ? 1 : 0);
    const share = added.get(key);
    if (share) {
      // The same ingredient on a second meat: its trays are more tins.
      share.qtyForRecipe += qty;
      share.tinCount = tins;
      share.qtyPerTin = roundInUnit(share.qtyForRecipe / share.tinCount, entry.unit);
      continue;
    }
    const fresh: MainPrepRecipeShare = {
      recipeId: line.recipeId,
      recipeName: line.recipeName,
      batchesTarget: 0,
      qtyForRecipe: qty,
      tinSize: null,
      maxBatchesPerTin: null,
      tinCount: tins,
      qtyPerTin: tins > 1 ? gramsInUnit(line.grams / tins, entry.unit) : qty,
      isOverridden: false,
      isFillingMix: false,
      subRecipeOriginId: line.viaSubRecipeId,
      subRecipeOriginName: line.viaSubRecipeName,
    };
    added.set(key, fresh);
    entry.recipes.push(fresh);
  }
}
