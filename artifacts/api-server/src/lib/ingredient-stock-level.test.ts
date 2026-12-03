import { describe, expect, it } from "vitest";
import { stockLevel } from "./ingredient-stock-level";

const at = Date.parse("2026-12-03T15:00:00Z");

describe("stockLevel", () => {
  it("never counted: no figure", () => {
    expect(stockLevel(null)).toEqual({ stock: null, countedAt: null, workedOut: false });
  });

  it("nothing moved since the count: the count itself", () => {
    expect(stockLevel({ basedOn: { at, qty: 540 }, expected: 540 })).toEqual({ stock: 540, countedAt: "2026-12-03T15:00:00.000Z", workedOut: false });
  });

  it("deliveries and usage since the count are worked in", () => {
    const l = stockLevel({ basedOn: { at, qty: 12 }, expected: 12 + 25 - 4.337 });
    expect(l.stock).toBe(32.66);
    expect(l.workedOut).toBe(true);
  });

  it("never shows less than nothing", () => {
    expect(stockLevel({ basedOn: { at, qty: 3 }, expected: -2 }).stock).toBe(0);
  });

  it("a per-order supply takes the packaging check's figure", () => {
    const l = stockLevel({ basedOn: { at, qty: 540 }, expected: 900 }, { stock: 795, countedAt: "2026-12-03T15:00:00.000Z", countedQty: 540 });
    expect(l).toEqual({ stock: 795, countedAt: "2026-12-03T15:00:00.000Z", workedOut: true });
  });

  it("a per-order supply never counted falls back to the ledger", () => {
    expect(stockLevel(null, { stock: null, countedAt: null, countedQty: null }).stock).toBeNull();
  });
});
