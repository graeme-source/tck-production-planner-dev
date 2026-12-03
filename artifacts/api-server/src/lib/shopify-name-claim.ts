/**
 * Which shop product a recipe's orders are read from when the recipe has no
 * Shopify variant link and falls back to its NAME (Objectives B and E).
 *
 * Graeme, 3 Dec 2026: the pack report said 187 "BBQ Pulled Pork - Smoky Sauce
 * Shop" were going out while that product wasn't on sale. The name rule
 * matched any product whose title sat inside the recipe's name, so the Smoky
 * Sauce Shop recipe was handed every "BBQ Pulled Pork" order — the same
 * orders the real BBQ Pulled Pork recipe was already counting.
 *
 * Rule: closest-length match as before, but a product belongs to the recipe
 * whose name fits it BEST. A recipe never takes a product that another
 * recipe's name fits more closely. Pure.
 */
export function normalizeForMatch(s: string): string {
  return s.toLowerCase().trim().replace(/[''`]/g, "'").replace(/&/g, "and").replace(/\s+/g, " ");
}

const fits = (a: string, b: string) => a.includes(b) || b.includes(a);

export function bestProductForRecipe(
  recipeNorm: string,
  salesMap: Readonly<Record<string, number>>,
  /** Every recipe name in the calculation, normalised (may include this one). */
  allRecipeNorms: readonly string[],
): { product: string | null; qty: number } {
  let bestProduct: string | null = null;
  let bestQty = 0;
  let bestLenDiff = Infinity;
  for (const [productTitle, qty] of Object.entries(salesMap)) {
    const productNorm = normalizeForMatch(productTitle);
    if (!fits(productNorm, recipeNorm)) continue;
    const lenDiff = Math.abs(productNorm.length - recipeNorm.length);
    const closerRival = allRecipeNorms.some(o => o !== recipeNorm && fits(productNorm, o) && Math.abs(productNorm.length - o.length) < lenDiff);
    if (closerRival) continue;
    if (lenDiff < bestLenDiff) {
      bestLenDiff = lenDiff;
      bestProduct = productTitle;
      bestQty = qty;
    }
  }
  return { product: bestProduct, qty: bestQty };
}
