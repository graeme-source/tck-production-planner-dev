import { describe, expect, it } from "vitest";
import { bestProductForRecipe, normalizeForMatch } from "./shopify-name-claim";

const recipes = ["BBQ Pulled Pork", "BBQ Pulled Pork - Smoky Sauce Shop", "Margherita"].map(normalizeForMatch);
const n = normalizeForMatch;

describe("bestProductForRecipe", () => {
  // Regression (3 Dec 2026): the Smoky Sauce Shop recipe showed 187 going out
  // — every one of them a plain BBQ Pulled Pork order.
  it("doesn't hand a product to a longer-named recipe when another recipe is that product", () => {
    const sales = { "BBQ Pulled Pork": 187 };
    expect(bestProductForRecipe(n("BBQ Pulled Pork - Smoky Sauce Shop"), sales, recipes)).toEqual({ product: null, qty: 0 });
    expect(bestProductForRecipe(n("BBQ Pulled Pork"), sales, recipes)).toEqual({ product: "BBQ Pulled Pork", qty: 187 });
  });
  it("gives each recipe its own product when both are on sale", () => {
    const sales = { "BBQ Pulled Pork": 187, "BBQ Pulled Pork - Smoky Sauce Shop": 12 };
    expect(bestProductForRecipe(n("BBQ Pulled Pork"), sales, recipes).qty).toBe(187);
    expect(bestProductForRecipe(n("BBQ Pulled Pork - Smoky Sauce Shop"), sales, recipes).qty).toBe(12);
  });
  it("still matches a decorated shop title when no other recipe fits it better", () => {
    expect(bestProductForRecipe(n("Margherita"), { "Margherita Calzone": 40 }, recipes)).toEqual({ product: "Margherita Calzone", qty: 40 });
  });
});
