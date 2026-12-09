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
    for (const m of marinades) {
      if (!m.prepAtMain || m.marinadeIngredientId == null) continue;
      lines.push({
        recipeId: item.recipeId,
        recipeName: item.recipeName ?? `Recipe #${item.recipeId}`,
        ingredientId: m.marinadeIngredientId,
        grams: m.totalGrams,
        viaSubRecipeId: m.viaSubRecipeId,
        viaSubRecipeName: m.viaSubRecipeName,
      });
    }
  }
  if (lines.length === 0) return;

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
