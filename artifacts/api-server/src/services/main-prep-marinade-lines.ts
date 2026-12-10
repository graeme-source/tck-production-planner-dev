/**
 * Loads the plan's marinade lines ticked "prep at Main Prep" (migration
 * 0431) and adds them to the Main Prep list. Rules and the why are in
 * lib/main-prep-marinade-lines.ts. The weights are the SAME ones the Raw
 * Meat screen shows — both read loadRawMeatMarinades — so the two screens
 * cannot disagree. Objective B.
 */
import { db, ingredientsTable } from "@workspace/db";
import { inArray } from "drizzle-orm";
import { loadRawMeatMarinades } from "../lib/raw-meat-marinades";
import { loadRawMeatTrays } from "../lib/raw-meat-trays";
import {
  mergeMarinadeLinesIntoMainPrep,
  type MainPrepEntry,
  type MainPrepIngredientInfo,
  type MarinadeLineForMainPrep,
} from "../lib/main-prep-marinade-lines";

/** The plan's "prep at Main Prep" marinade lines, added to the Main Prep
 *  list in place. No such lines (the usual case) = no change and one cheap
 *  read per recipe. */
export async function addMarinadeLinesPreppedAtMain(
  map: Map<number, MainPrepEntry>,
  planItems: Array<{ recipeId: number | null; recipeName: string | null; batchesTarget: unknown; portionsPerBatch: unknown }>,
): Promise<void> {
  const lines: MarinadeLineForMainPrep[] = [];
  /** The meat each line goes onto, to look up whether it is split in trays. */
  const meatOf = new Map<MarinadeLineForMainPrep, number>();
  for (const item of planItems) {
    const batchesTarget = Number(item.batchesTarget) || 0;
    if (!item.recipeId || batchesTarget === 0) continue;
    const marinades = await loadRawMeatMarinades({
      recipeId: item.recipeId,
      portionsPerBatch: Number(item.portionsPerBatch) || 10,
      batchesTarget,
      includeMixExtra: true,
      // The old grams-per-kg table has no "prep at Main Prep" lines.
      legacyRawMeatKgFor: () => 0,
    });
    const atMain = marinades.filter(m => m.prepAtMain && m.marinadeIngredientId != null);
    if (atMain.length === 0) continue;
    // The trays the Raw Meat screen shows for each meat in this run — the
    // same loader, so Main Prep's tins match its trays.
    const trays = await loadRawMeatTrays({
      recipeId: item.recipeId,
      portionsPerBatch: Number(item.portionsPerBatch) || 10,
      batchesTarget,
    });
    for (const m of atMain) {
      if (m.marinadeIngredientId == null) continue;
      const line: MarinadeLineForMainPrep = {
        recipeId: item.recipeId,
        recipeName: item.recipeName ?? `Recipe #${item.recipeId}`,
        ingredientId: m.marinadeIngredientId,
        grams: m.totalGrams,
        viaSubRecipeId: m.viaSubRecipeId,
        viaSubRecipeName: m.viaSubRecipeName,
        trays: trays.get(m.rawMeatIngredientId) ?? null,
      };
      lines.push(line);
      meatOf.set(line, m.rawMeatIngredientId);
    }
  }
  if (lines.length === 0) return;

  // A meat set to "all in one" (not broken down into trays) on Raw Meat is
  // one tin here too.
  const meatIds = [...new Set(meatOf.values())];
  const meatRows = await db
    .select({ id: ingredientsTable.id, breakdown: ingredientsTable.meatPortionBreakdown })
    .from(ingredientsTable)
    .where(inArray(ingredientsTable.id, meatIds));
  const notSplit = new Set(meatRows.filter(r => r.breakdown === false).map(r => r.id));
  for (const line of lines) {
    if (notSplit.has(meatOf.get(line)!)) line.trays = null;
  }

  const ids = [...new Set(lines.map(l => l.ingredientId))];
  const rows = await db
    .select({
      id: ingredientsTable.id,
      name: ingredientsTable.name,
      unit: ingredientsTable.unit,
      category: ingredientsTable.category,
      stockCheckEnabled: ingredientsTable.stockCheckEnabled,
      stockCheckFrequency: ingredientsTable.stockCheckFrequency,
      stockCheckDay: ingredientsTable.stockCheckDay,
      isBottle: ingredientsTable.isBottle,
      bottleSize: ingredientsTable.bottleSize,
      stockInPacks: ingredientsTable.stockInPacks,
      packWeight: ingredientsTable.packWeight,
    })
    .from(ingredientsTable)
    .where(inArray(ingredientsTable.id, ids));
  const infoById = new Map<number, MainPrepIngredientInfo>();
  for (const r of rows) {
    const isBottle = r.isBottle ?? false;
    const packWeight = r.packWeight != null ? Number(r.packWeight) : null;
    const bottleSize = r.bottleSize ? Number(r.bottleSize) : packWeight;
    infoById.set(r.id, {
      ingredientName: r.name,
      unit: r.unit ?? "g",
      category: r.category ?? null,
      stockCheckEnabled: r.stockCheckEnabled ?? false,
      stockCheckFrequency: r.stockCheckFrequency ?? "daily",
      stockCheckDay: r.stockCheckDay ?? null,
      isBottle,
      bottleSize: isBottle ? bottleSize : null,
      stockInPacks: (r.stockInPacks ?? false) && packWeight != null && packWeight > 0,
      packWeight,
    });
  }
  mergeMarinadeLinesIntoMainPrep(map, lines, infoById);
}
