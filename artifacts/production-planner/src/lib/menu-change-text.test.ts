import { describe, it, expect } from "vitest";
import { packsText, qtyText, whenText, whyText, type AdviceLineText } from "./menu-change-text";

const line = (over: Partial<AdviceLineText>): AdviceLineText => ({
  name: "Wine", unit: "l", reason: "more", timing: "order-now", perProduction: 3.39, total: 13.56,
  normalPerProductionDay: 2, riskFree: true, otherRecipes: ["Slow Beef"], shelfLifeDays: 365,
  packs: 7, packName: "box", deliverOn: null, supplierName: "Wine Co", ...over,
});

describe("menu change wording", () => {
  it("rounds quantities sensibly", () => {
    expect(qtyText(3.39, "l")).toBe("3.39 l");
    expect(qtyText(13.56, "l")).toBe("13.6 l");
    expect(qtyText(240.4, "kg")).toBe("240 kg");
  });

  it("pluralises pack names", () => {
    expect(packsText(1, "box")).toBe("1 box");
    expect(packsText(7, "box")).toBe("7 boxes");
    expect(packsText(3, "pack")).toBe("3 packs");
  });

  it("says a shared long-life ingredient is no risk to order now", () => {
    expect(whyText(line({}))).toBe("We'll use an extra 3.39 l a production day (normally 2 l) — 13.6 l more in all.");
    expect(whenText(line({}))).toBe("Order extra now — about 7 boxes. No risk: it keeps, and Slow Beef uses it anyway.");
  });

  it("tells you to give notice for a short-life ingredient", () => {
    const l = line({ name: "Sausage", unit: "kg", reason: "unusual", timing: "give-notice", riskFree: false, otherRecipes: [], shelfLifeDays: 5, packs: 10, packName: "pack", deliverOn: "2026-12-11", supplierName: "The Butcher", perProduction: 6, total: 24, normalPerProductionDay: 0 });
    expect(whyText(l)).toBe("Not used by anything else on the menu. Needs 6 kg a production day, 24 kg in all.");
    expect(whenText(l)).toBe("Short shelf life (5 days), so don't order early. Give notice from The Butcher now, for delivery Fri 11 Dec — about 10 packs.");
  });

  it("tells you to run down what only a leaving recipe uses", () => {
    const l = line({ reason: "only-here", timing: "run-down", riskFree: false, otherRecipes: [], total: null });
    expect(whenText(l)).toBe("Run the stock down so nothing is left over.");
  });
});
