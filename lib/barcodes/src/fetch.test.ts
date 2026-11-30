import { describe, expect, it } from "vitest";
import { shopifyFetchPlan, type FetchGroup, type FetchVariant } from "./index";

const v = (o: Partial<FetchVariant> & { variantId: string }): FetchVariant => ({
  differentInShopify: false, shopifyBarcode: null, managedByHand: false, archived: false, notInShopify: false, ...o,
});
const group = (variants: FetchVariant[], o: Partial<FetchGroup> = {}): FetchGroup => ({ kind: "pack", label: "Pack", pending: false, variants, ...o });

describe("Get from Shopify on one recipe", () => {
  it("takes Shopify's number when a listing differs", () => {
    const [step] = shopifyFetchPlan([group([v({ variantId: "1", differentInShopify: true, shopifyBarcode: "5065018206504" }), v({ variantId: "2" })])]);
    expect(step).toEqual({ kind: "pack", label: "Pack", action: "take", variantId: "1", code: "5065018206504" });
  });

  it("does nothing when everything already matches", () => {
    expect(shopifyFetchPlan([group([v({ variantId: "1", shopifyBarcode: "5065018206504" })])])[0]!.action).toBe("same");
  });

  it("lets a person choose when the group's listings hold different numbers in Shopify", () => {
    const [step] = shopifyFetchPlan([group([
      v({ variantId: "1", differentInShopify: true, shopifyBarcode: "5065018206504" }),
      v({ variantId: "2", differentInShopify: true, shopifyBarcode: "5065018206016" }),
    ])]);
    expect(step).toMatchObject({ action: "listings-differ", codes: ["5065018206504", "5065018206016"] });
  });

  it("treats the same number written two ways as one", () => {
    const [step] = shopifyFetchPlan([group([
      v({ variantId: "1", differentInShopify: true, shopifyBarcode: "5065018206504" }),
      v({ variantId: "2", differentInShopify: true, shopifyBarcode: "05065018206504" }),
    ])]);
    expect(step!.action).toBe("take");
  });

  it("never touches the Club Special, an archived product or a listing gone from Shopify", () => {
    const steps = shopifyFetchPlan([group([
      v({ variantId: "1", differentInShopify: true, shopifyBarcode: "5065018206504", managedByHand: true }),
      v({ variantId: "2", differentInShopify: true, shopifyBarcode: "5065018206504", archived: true }),
      v({ variantId: "3", differentInShopify: true, shopifyBarcode: "5065018206504", notInShopify: true }),
    ])]);
    expect(steps[0]!.action).toBe("same");
  });

  it("has nothing to fetch for a product with no Shopify listing yet", () => {
    expect(shopifyFetchPlan([group([], { pending: true })])[0]!.action).toBe("no-listing");
  });
});
