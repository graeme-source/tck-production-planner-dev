/**
 * Shopify's "cost per item" from the recipe (Graeme, 1 Dec 2026: "the cost
 * of the slow-braised beef: can you update that into Shopify as well,
 * because I think that we might have an inaccurate costing on that").
 *
 * Every Shopify listing linked to a recipe — its main, wonky and F2F
 * 2-packs, its 8-pack bag, and the Calzone Club Special while it's the
 * current special — gets the cost Order Analysis uses for it: food for the
 * pack plus the pack's packaging (lib/pnl-calculator.ts). Read first, shown
 * beside Shopify's figure; written only when a manager presses the button,
 * and only from the live app (setVariantUnitCost's guard). Objective I.
 */
import { db, recipesTable, skuBarcodesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { isClubSpecialTitle } from "@workspace/barcodes";
import { eightPackBagUnitCost, loadRecipeCosts } from "./pnl-calculator";
import { eightPackBagCosting, recipePackCosting } from "./finance/profit-tracker";
import { EIGHT_PACK_SIZE, isEightPackLine } from "./eight-pack-bags";
import { shopifyCostString } from "./variant-cost-rules";
import { getVariantCosts, setVariantUnitCost, ShopifyWritesBlockedError } from "../services/shopify";

export interface CostTarget {
  variantId: string;
  /** "2-pack", "Wonky 2-pack", "F2F 2-pack", "8-pack bag", "Calzone Club Special 2-pack". */
  label: string;
  /** What the app costs it at (food + packaging), to the penny. */
  cost: string | null;
  /** Shopify's cost per item now; null when it has none or couldn't be read. */
  shopifyNow: number | null;
}

export async function recipeShopifyCostTargets(recipeId: number): Promise<{ recipeName: string; targets: CostTarget[] } | null> {
  const [recipe] = await db.select({ id: recipesTable.id, name: recipesTable.name, f2f: recipesTable.f2fVariantId, special: recipesTable.isCurrentSpecial })
    .from(recipesTable).where(eq(recipesTable.id, recipeId)).limit(1);
  if (!recipe) return null;
  const c = (await loadRecipeCosts([recipeId])).get(recipeId);
  if (!c) return { recipeName: recipe.name, targets: [] };
  const pack = recipePackCosting(c);
  const bagCost = await eightPackBagUnitCost();
  const bag = eightPackBagCosting({
    recipeName: c.name, costPerPortion: c.servings > 0 ? c.rawMaterialCostPerBatch / c.servings : 0,
    portionsPerBag: EIGHT_PACK_SIZE, bagCost, portionsPerPack: c.packSize,
  });
  const packCost = shopifyCostString(pack.food + pack.packaging);
  const bagUnitCost = shopifyCostString(bag.food + bag.packaging);

  const list: Array<Omit<CostTarget, "shopifyNow">> = [];
  const seen = new Set<string>();
  const add = (variantId: string | null | undefined, label: string, cost: string | null) => {
    if (!variantId || seen.has(variantId)) return;
    seen.add(variantId);
    list.push({ variantId, label, cost });
  };
  const maps = await db.execute<{ shopify_variant_id: string | null; wonky_variant_id: string | null; eight_pack_variant_id: string | null }>(sql`
    SELECT shopify_variant_id, wonky_variant_id, eight_pack_variant_id FROM recipe_shopify_mappings WHERE recipe_id = ${recipeId}
  `);
  for (const m of maps.rows) {
    add(m.shopify_variant_id, "2-pack", packCost);
    add(m.wonky_variant_id, "Wonky 2-pack", packCost);
    add(m.eight_pack_variant_id, "8-pack bag", bagUnitCost);
  }
  add(recipe.f2f, "F2F 2-pack", packCost);
  // The Club Special delivers this recipe while it's the special.
  if (recipe.special) {
    const club = await db.select({ variantId: skuBarcodesTable.variantId, productTitle: skuBarcodesTable.productTitle, variantTitle: skuBarcodesTable.variantTitle })
      .from(skuBarcodesTable);
    for (const v of club.filter(r => isClubSpecialTitle(r.productTitle))) {
      const isBag = isEightPackLine({ variant_title: v.variantTitle });
      add(v.variantId, `Calzone Club Special ${isBag ? "8-pack bag" : "2-pack"}`, isBag ? bagUnitCost : packCost);
    }
  }
  let now = new Map<string, number>();
  try { now = await getVariantCosts(list.map(t => t.variantId)); } catch (err) {
    console.warn("[recipe-shopify-cost] couldn't read Shopify costs:", err instanceof Error ? err.message : err);
  }
  return { recipeName: recipe.name, targets: list.map(t => ({ ...t, shopifyNow: now.get(t.variantId) ?? null })) };
}

export interface CostWrite { variantId: string; label: string; cost: string | null; status: "written" | "same" | "skipped" | "blocked" | "failed"; message?: string }

/** Write each listing's cost to Shopify. One failure never stops the rest. */
export async function pushRecipeShopifyCosts(recipeId: number, by: string): Promise<{ recipeName: string; results: CostWrite[] } | null> {
  const plan = await recipeShopifyCostTargets(recipeId);
  if (!plan) return null;
  const results: CostWrite[] = [];
  for (const t of plan.targets) {
    if (!t.cost) { results.push({ ...t, status: "skipped", message: "No cost worked out for it" }); continue; }
    if (t.shopifyNow != null && t.shopifyNow.toFixed(2) === t.cost) { results.push({ ...t, status: "same" }); continue; }
    try {
      await setVariantUnitCost(t.variantId, t.cost);
      results.push({ ...t, status: "written" });
      console.log(`[recipe-shopify-cost] ${by}: ${plan.recipeName} ${t.label} (variant ${t.variantId}) cost per item £${t.shopifyNow ?? "none"} → £${t.cost}`);
    } catch (err) {
      if (err instanceof ShopifyWritesBlockedError) results.push({ ...t, status: "blocked", message: "Shopify writes only happen on the live app" });
      else {
        console.error(`[recipe-shopify-cost] write failed for variant ${t.variantId}:`, err);
        results.push({ ...t, status: "failed", message: err instanceof Error ? err.message.slice(0, 160) : "unknown error" });
      }
    }
  }
  return { recipeName: plan.recipeName, results };
}
