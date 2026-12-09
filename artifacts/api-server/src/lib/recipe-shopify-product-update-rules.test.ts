import { describe, it, expect } from "vitest";
import { MF, type RecipeContent } from "./test-box-shopify-rules";
import { assessTags, chosenTags, updateChecks, updateMetafieldPlan, updatePhotoLine, updatePrice, updateTags } from "./recipe-shopify-product-update-rules";

describe("updateTags", () => {
  it("sets the new-product tags and removes old ones", () => {
    const t = updateTags(["Christmas", "Pork"], ["xmas-2025", "show", "limited"]);
    expect(t.next).toEqual(["show", "no-wholesale", "Christmas", "Pork"]);
    expect(t.added).toEqual(["no-wholesale", "Christmas", "Pork"]);
    expect(t.removed).toEqual(["xmas-2025", "limited"]);
    expect(t.kept).toEqual([]);
  });

  it("never takes a live product off the menu: placement tags it has are kept", () => {
    const t = updateTags(["Beef"], ["Meals", "current-special", "old"]);
    expect(t.next).toEqual(["show", "no-wholesale", "Beef", "Meals", "current-special"]);
    expect(t.kept).toEqual(["Meals", "current-special"]);
    expect(t.removed).toEqual(["old"]);
  });

  it("does not ADD placement tags the recipe carries, and drops the planner's Draft tag", () => {
    const t = updateTags(["Meals", "Draft", "Beef"], ["Draft"]);
    expect(t.next).toEqual(["show", "no-wholesale", "Beef"]);
    expect(t.removed).toEqual(["Draft"]);
  });

  it("leaves no-wholesale off a product that is in the wholesale collection", () => {
    const t = updateTags([], ["wholesale-g", "show"]);
    expect(t.next).toEqual(["show", "wholesale-g"]);
  });
});

// Graeme, 9 Dec 2026: last year's Christmas Dinner product still had the
// clearance tag, which applies the wonky clearance discount automatically.
describe("assessTags", () => {
  const rows = assessTags(["Christmas"], ["Clearance", "Meals", "show", "xmas-2025"]);
  const row = (t: string) => rows.find(r => r.tag === t)!;

  it("removes a clearance tag and calls it out", () => {
    expect(row("Clearance")).toMatchObject({ action: "remove", important: true });
    expect(row("Clearance").reason).toContain("full price");
  });

  it("explains every other tag: added, kept, kept in place, removed", () => {
    expect(row("Christmas")).toMatchObject({ action: "add", reason: "One of the recipe's tags" });
    expect(row("show")).toMatchObject({ action: "keep", important: false });
    expect(row("no-wholesale").action).toBe("add");
    expect(row("Meals")).toMatchObject({ action: "keep", important: true });
    expect(row("xmas-2025")).toMatchObject({ action: "remove", important: false });
  });

  it("lets the ticks keep an old tag or drop a new one, but never invent one", () => {
    expect(chosenTags(rows, ["show", "xmas-2025", "christmas"])).toEqual(["show", "xmas-2025", "Christmas"]);
    expect(chosenTags(rows, ["show", "free-shipping"])).toBeNull();
  });
});

describe("updatePrice", () => {
  const two = { id: "1", title: "2 Pack", price: "17.95" };
  const eight = { id: "2", title: "8 Pack Bag", price: "60.00" };

  it("sets the RRP on the 2 Pack only", () => {
    const p = updatePrice("19.95", [eight, two]);
    expect(p).toMatchObject({ variantId: "1", price: "19.95" });
    expect(p.summary).toContain("was £17.95");
    expect(p.summary).toContain("Other variants keep their prices");
  });

  it("uses the only variant whatever it is called", () => {
    expect(updatePrice(19.95, [{ id: "9", title: "Default Title", price: "10.00" }])).toMatchObject({ variantId: "9", price: "19.95" });
  });

  it("changes nothing when the price is already right, there's no RRP, or no 2 Pack", () => {
    expect(updatePrice("17.95", [two]).price).toBeNull();
    expect(updatePrice(null, [two]).price).toBeNull();
    expect(updatePrice("19.95", [eight, { id: "3", title: "4 Pack", price: "30.00" }]).price).toBeNull();
  });
});

describe("updateMetafieldPlan", () => {
  const content: RecipeContent = { description: "Turkey, stuffing and gravy", packSize: 2, deckDocument: "{\"type\":\"root\"}", deckSummary: "Turkey, Wheat" };
  const existing = [
    { namespace: "custom", key: "ingredient_deck", type: "rich_text_field", value: "old" },
    { namespace: "custom", key: "nutritional_info", type: "file_reference", value: "gid://shopify/MediaImage/1" },
    { namespace: "custom", key: "cooking_instructions", type: "rich_text_field", value: "cook it" },
    { namespace: "reviews", key: "rating", type: "rating", value: "{}" },
    { namespace: "global", key: "title_tag", type: "string", value: "SEO" },
    { namespace: "custom_fields", key: "recipe", type: "string", value: "old" },
  ];

  it("never removes reviews, SEO or the nutrition table from an existing product", () => {
    const plan = updateMetafieldPlan(content, existing, "standard", { willAttach: false, summary: "x" });
    expect(plan.remove.map(m => `${m.namespace}.${m.key}`)).toEqual(["custom_fields.recipe"]);
    const nutrition = plan.lines.find(l => l.field === `${MF.nutrition.namespace}.${MF.nutrition.key}`)!;
    expect(nutrition.action).toBe("keep");
    expect(nutrition.summary).toContain("NOT replaced");
  });

  it("writes the deck, description and per-pack, and says the nutrition table is replaced", () => {
    const plan = updateMetafieldPlan(content, existing, "standard", { willAttach: true, summary: "new" });
    expect(plan.set.map(m => `${m.namespace}.${m.key}`)).toEqual(expect.arrayContaining(["custom.ingredient_deck", "custom.product_recipe", "custom.per_recipe"]));
    expect(plan.set.some(m => m.key === "cooking_instructions")).toBe(false);
    expect(plan.lines.find(l => l.field === "custom.nutritional_info")!.summary).toContain("Replaced");
  });
});

describe("updateChecks", () => {
  const ok = {
    productFound: true, productStatus: "DRAFT", listingDescription: "A festive calzone", recipeDescription: "Turkey", deckComplete: true, deckMissing: [],
    nutritionComplete: true, nutritionMissing: [], productHasNutrition: true, hasPhoto: true, recipeArchived: false,
  };

  it("passes a complete recipe with nothing to say", () => {
    expect(updateChecks(ok)).toEqual({ warnings: [], blocking: [] });
  });

  // An old product keeps its OLD deck if the new one can't be written — that
  // could hide an allergen, so the update refuses.
  it("refuses while the ingredient deck is incomplete", () => {
    const r = updateChecks({ ...ok, deckComplete: false, deckMissing: ["Sage Sausage Meat"] });
    expect(r.blocking[0]).toContain("Sage Sausage Meat");
  });

  it("refuses without a listing description or a linked product", () => {
    expect(updateChecks({ ...ok, listingDescription: " " }).blocking).toHaveLength(1);
    expect(updateChecks({ ...ok, productFound: false }).blocking).toHaveLength(1);
  });

  it("warns that a live product changes straight away, and about an old nutrition table", () => {
    const r = updateChecks({ ...ok, productStatus: "ACTIVE", nutritionComplete: false });
    expect(r.blocking).toEqual([]);
    expect(r.warnings[0]).toContain("LIVE");
    expect(r.warnings[1]).toContain("left as it is");
  });
});

describe("updatePhotoLine", () => {
  it("says the old pictures stay behind the new one", () => {
    expect(updatePhotoLine({ width: 2000, height: 1500 }, 2).summary).toContain("2 old pictures stay");
    expect(updatePhotoLine({ width: 2000, height: 1500 }, 0).willAttach).toBe(true);
    expect(updatePhotoLine(null, 3).willAttach).toBe(false);
  });
});
