import { describe, it, expect } from "vitest";
import { boxSizeCategory, currentOrderWeightGrams, declaredParcelWeightKg, isLargeBox, largeBoxThresholdFrom, LIGHT_SERVICE_MAX_KG, HEAVY_SERVICE_MAX_KG } from "./parcel-weight";

const THRESHOLD = 7001;

describe("isLargeBox", () => {
  it("routes by weight even when tagged Small Box", () => {
    // #133094: 8 packs, tagged "Small Box". The tag used to win, which sent a
    // large parcel on a light service — refusable at the depot, order binned.
    expect(isLargeBox("2026-08-22, dispatch, Saturday, Small Box", 8000, THRESHOLD)).toBe(true);
  });

  it("never demotes: a Small Box tag cannot force a big parcel small", () => {
    expect(isLargeBox("Small Box", 7001, THRESHOLD)).toBe(true);
    expect(isLargeBox("Small Box", 10000, THRESHOLD)).toBe(true);
  });

  it("still promotes on the tag, whatever the weight", () => {
    expect(isLargeBox("large box", 2000, THRESHOLD)).toBe(true);
    expect(isLargeBox("wholesale", 500, THRESHOLD)).toBe(true);
  });

  it("matches the tag whatever its case", () => {
    // Live data carries both "Large Box" and "large box".
    expect(isLargeBox("Large Box", 2000, THRESHOLD)).toBe(true);
    expect(isLargeBox("large box", 2000, THRESHOLD)).toBe(true);
  });

  it("leaves genuinely small boxes small", () => {
    // 6 packs: over the 5kg service ceiling but under the box threshold, so
    // it is a small box that simply declares 5kg.
    expect(isLargeBox("Small Box", 6000, THRESHOLD)).toBe(false);
    expect(isLargeBox("2026-08-22, dispatch, Small Box", 5000, THRESHOLD)).toBe(false);
  });

  it("handles a missing weight", () => {
    expect(isLargeBox("Small Box", null, THRESHOLD)).toBe(false);
    expect(isLargeBox("large box", null, THRESHOLD)).toBe(true);
  });
});

// Codes as configured on live (app_settings), 2026-08-21.
const LIGHT = ["LW16", "WL16"] as const;   // small: weekday, weekend
const HEAVY = ["ND16", "WD16"] as const;   // large: weekday, weekend
const HEAVY_WEEKEND = "WD16";

describe("declaredParcelWeightKg", () => {
  it("caps a light service at 5kg", () => {
    expect(declaredParcelWeightKg(6000, "WL16", LIGHT)).toBe(5);
    expect(declaredParcelWeightKg(8000, "WL16", LIGHT)).toBe(5);
    expect(declaredParcelWeightKg(6000, "LW16", LIGHT)).toBe(5);
  });

  it("leaves anything at or under the ceiling alone", () => {
    expect(declaredParcelWeightKg(5000, "WL16", LIGHT)).toBe(5);
    expect(declaredParcelWeightKg(4200, "WL16", LIGHT)).toBe(4.2);
    expect(declaredParcelWeightKg(2000, "WL16", LIGHT)).toBe(2);
  });

  it("caps the heavy services at 10kg", () => {
    expect(declaredParcelWeightKg(12000, HEAVY_WEEKEND, LIGHT, HEAVY)).toBe(10);
    expect(declaredParcelWeightKg(15000, "ND16", LIGHT, HEAVY)).toBe(10);
  });

  it("leaves heavy parcels at or under 10kg untouched", () => {
    // Every large box seen to date — the cap must be a no-op for these.
    expect(declaredParcelWeightKg(7200, HEAVY_WEEKEND, LIGHT, HEAVY)).toBe(7.2);
    expect(declaredParcelWeightKg(8400, HEAVY_WEEKEND, LIGHT, HEAVY)).toBe(8.4);
    expect(declaredParcelWeightKg(10000, HEAVY_WEEKEND, LIGHT, HEAVY)).toBe(10);
  });

  it("keeps the two ceilings independent", () => {
    // Same parcel, different service: 6kg is over the light limit but well
    // under the heavy one.
    expect(declaredParcelWeightKg(6000, "WL16", LIGHT, HEAVY)).toBe(5);
    expect(declaredParcelWeightKg(6000, "WD16", LIGHT, HEAVY)).toBe(6);
  });

  it("floors at 0.1kg — APC rejects a zero-weight parcel", () => {
    expect(declaredParcelWeightKg(0, "WL16", LIGHT, HEAVY)).toBe(0.1);
    expect(declaredParcelWeightKg(null, "WL16", LIGHT, HEAVY)).toBe(0.5); // 500g default
    expect(declaredParcelWeightKg(undefined, HEAVY_WEEKEND, LIGHT, HEAVY)).toBe(0.5);
  });

  it("follows the configured codes, not hard-coded names", () => {
    // If someone swaps a code in settings, the cap must move with it.
    expect(declaredParcelWeightKg(9000, "XX99", ["XX99"], HEAVY)).toBe(LIGHT_SERVICE_MAX_KG);
    expect(declaredParcelWeightKg(9000, "WL16", ["XX99"], HEAVY)).toBe(9);
    expect(declaredParcelWeightKg(12000, "YY88", LIGHT, ["YY88"])).toBe(HEAVY_SERVICE_MAX_KG);
  });

  it("ignores empty codes so an unset setting can't swallow everything", () => {
    // getAppSetting returns "" for a missing key; "" must not match a real
    // service code and silently cap every parcel.
    expect(declaredParcelWeightKg(9000, "", ["", "WL16"], HEAVY)).toBe(9);
    expect(declaredParcelWeightKg(12000, "", LIGHT, ["", "WD16"])).toBe(12);
  });

  it("sends an unrecognised service code through uncapped", () => {
    expect(declaredParcelWeightKg(12000, "ZZ00", LIGHT, HEAVY)).toBe(12);
  });

  // The regression this file exists for: the 2026-08-22 batch, where 13 of 44
  // orders were rejected as "NO Services available" purely on declared weight.
  it("would have let the 2026-08-22 failures through", () => {
    const failedNominals = [6000, 6000, 6000, 5200, 6000, 6000, 6000, 6000, 5400, 6000, 6000, 8000, 6000];
    for (const g of failedNominals) {
      expect(declaredParcelWeightKg(g, "WL16", LIGHT, HEAVY)).toBeLessThanOrEqual(LIGHT_SERVICE_MAX_KG);
    }
  });
});

// Regression: issue #424 (Grant Macleod, 2 Dec 2026). Order #141135 was
// tagged Small Box at checkout, grew to 9 "kg" with a post-purchase upsell,
// and was booked on a large-box label while every packing screen still filed
// it under Small boxes.
describe("boxSizeCategory — the packing screens agree with the label", () => {
  const LIMIT = 7001;
  it("files a small-tagged 9 kg order under large boxes", () => {
    expect(boxSizeCategory("2026-12-03, dispatch, Small Box, AfterSell Upsell", 9000, LIMIT)).toBe("large box");
  });
  it("always matches what label booking decides for a box-tagged order", () => {
    for (const [tags, grams] of [["Small Box", 9000], ["Small Box", 7001], ["Small Box", 7000], ["Small Box", 0], ["Large Box", 500]] as const) {
      expect(boxSizeCategory(tags, grams, LIMIT) === "large box").toBe(isLargeBox(tags, grams, LIMIT));
    }
  });
  it("leaves a genuinely small order under small boxes", () => {
    expect(boxSizeCategory("Small Box, dispatch", 4000, LIMIT)).toBe("small box");
    expect(boxSizeCategory("Small Box", null, LIMIT)).toBe("small box");
  });
  it("keeps wholesale and large-tagged orders where they were", () => {
    expect(boxSizeCategory("Wholesale, Small Box", 9000, LIMIT)).toBe("wholesale");
    expect(boxSizeCategory("Large Box", 2000, LIMIT)).toBe("large box");
  });
  it("leaves an order with no box-size tag as other, whatever it weighs", () => {
    expect(boxSizeCategory("dispatch", 9000, LIMIT)).toBe("other");
    expect(boxSizeCategory("", 0, LIMIT)).toBe("other");
  });
});

describe("largeBoxThresholdFrom", () => {
  it("reads the setting, and falls back to label booking's default when unset", () => {
    expect(largeBoxThresholdFrom("7001")).toBe(7001);
    expect(largeBoxThresholdFrom(null)).toBe(1000);
    expect(largeBoxThresholdFrom("")).toBe(1000);
  });
});

describe("currentOrderWeightGrams — the order as it is now, after edits", () => {
  const pack = (over: Record<string, unknown> = {}) => ({ grams: 1000, quantity: 1, current_quantity: 1, requires_shipping: true, ...over });

  it("#141083: an edited 5-pack Small Box order is small and books at 5kg on a light service", () => {
    // Edited in Shopify admin to apply a discount: each line removed and
    // re-added. total_weight stayed at 10000g (both sets); 5 packs are on it.
    const order = { tags: "2026-12-10, dispatch, Small Box", total_weight: 10000, line_items: [pack(), pack(), pack(), pack(), pack()] };
    const grams = currentOrderWeightGrams(order);
    expect(grams).toBe(5000);
    expect(isLargeBox(order.tags, grams, THRESHOLD)).toBe(false);
    expect(boxSizeCategory(order.tags, grams, THRESHOLD)).toBe("small box");
    expect(declaredParcelWeightKg(grams, "LW16", ["LW16", "WL16"], ["ND16", "WD16"])).toBe(5);
    // What it did before the fix, from Shopify's figure: large box.
    expect(isLargeBox(order.tags, order.total_weight, THRESHOLD)).toBe(true);
  });

  it("leaves out removed lines even when Shopify still lists them", () => {
    const order = { total_weight: 10000, line_items: [...Array.from({ length: 5 }, () => pack({ current_quantity: 0 })), ...Array.from({ length: 5 }, () => pack())] };
    expect(currentOrderWeightGrams(order)).toBe(5000);
  });

  it("counts what was ADDED by an edit, so a grown order still goes large", () => {
    const order = { tags: "Small Box", total_weight: 5000, line_items: Array.from({ length: 9 }, () => pack()) };
    expect(isLargeBox(order.tags, currentOrderWeightGrams(order), THRESHOLD)).toBe(true);
  });

  it("uses current_quantity for a part-removed line, and quantity when there is none", () => {
    expect(currentOrderWeightGrams({ total_weight: 4000, line_items: [pack({ quantity: 4, current_quantity: 3 })] })).toBe(3000);
    expect(currentOrderWeightGrams({ total_weight: 2000, line_items: [{ grams: 1000, quantity: 2 }] })).toBe(2000);
  });

  it("leaves out gift cards and anything that doesn't ship", () => {
    const order = { total_weight: 2500, line_items: [pack({ quantity: 2, current_quantity: 2 }), pack({ grams: 500, requires_shipping: false }), pack({ grams: 0, gift_card: true })] };
    expect(currentOrderWeightGrams(order)).toBe(2000);
  });

  it("falls back to Shopify's figure when the lines can't answer", () => {
    expect(currentOrderWeightGrams({ total_weight: 8000 })).toBe(8000);
    expect(currentOrderWeightGrams({ total_weight: 8000, line_items: [] })).toBe(8000);
    // A slimmed payload with no grams on a line: never guess a big parcel small.
    expect(currentOrderWeightGrams({ total_weight: 8000, line_items: [pack(), { quantity: 7, current_quantity: 7 }] })).toBe(8000);
    // Everything removed or digital: Shopify's figure stands.
    expect(currentOrderWeightGrams({ total_weight: 3000, line_items: [pack({ current_quantity: 0 })] })).toBe(3000);
  });

  it("an order with no weight anywhere still ships, at the 500g default", () => {
    expect(currentOrderWeightGrams({})).toBeNull();
    expect(currentOrderWeightGrams({ total_weight: null, line_items: null })).toBeNull();
    expect(declaredParcelWeightKg(currentOrderWeightGrams({}), "LW16", ["LW16"], ["ND16"])).toBe(0.5);
  });

  it("a product genuinely set to 0g counts as 0, as Shopify counts it (0.1kg floor at booking)", () => {
    const grams = currentOrderWeightGrams({ total_weight: 0, line_items: [pack({ grams: 0 })] });
    expect(grams).toBe(0);
    expect(declaredParcelWeightKg(grams, "LW16", ["LW16"], ["ND16"])).toBe(0.1);
  });
});
