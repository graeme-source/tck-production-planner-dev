/**
 * Regression: diced beef reached only through a sub-recipe was never taken
 * off the Orders page's stock figure as "still to prep" (4 Dec 2026).
 *
 * Diced Beef (raw_meat, 2.5 kg packs, 22 kg trays, checked daily) sits
 * only inside sub-recipe "Red Wine Braised Beef with Mushrooms" (0.97 kg
 * beef per 1.5278 kg yield), which recipe 42 uses at 0.13 kg per portion,
 * 10 portions a batch — about 0.825 kg of raw beef a batch.
 *
 *  - Thu 3 Dec 11:46 counted 2.5 kg; Fri 4 Dec 07:13 5 kg delivered.
 *  - Plan 242 (Mon) had 7 batches → ~5.8 kg still to prep on Friday; its
 *    one beef tray was only ticked Sun 6 Dec 11:35.
 *  - Fri 4 Dec 14:33 ordering for plan 243 (Tue, 15 batches ≈ 12.4 kg):
 *    the page treated 7.5 kg as available and suggested too little. Sunday's
 *    count was 1.7 kg (= 7.5 − 5.8).
 */
import { describe, expect, it } from "vitest";
import { trayMeatOutstanding, rawMeatTrayCount } from "./stock-usage-rules";
import { chooseOrderStock } from "./stock-ledger";
import { orderShortfallQty } from "./order-line-stock";

const BEEF = 154;
const beefPerBatch = 0.13 * 10 * (0.97 / 1.5278); // raw kg per batch of recipe 42
const round2 = (n: number) => Math.round(n * 100) / 100;

const countAt = Date.parse("2026-12-03T11:46:00Z");
const deliveredAt = Date.parse("2026-12-04T07:13:00Z");
const orderedAt = Date.parse("2026-12-04T14:33:00Z");
const trayTickedAt = Date.parse("2026-12-06T11:35:00Z");

describe("still to prep includes raw meat inside sub-recipes (4 Dec beef)", () => {
  // Plan 242's beef run, as the Raw Meat station shows it (loadRawMeatRuns).
  const plan242Raw = round2(beefPerBatch * 7);
  const plan242Trays = rawMeatTrayCount({ meatKg: plan242Raw, marinadeKg: 0, capacityKg: 22 });

  it("the station shows one 5.8 kg tray of beef for Monday's 7 batches", () => {
    expect(plan242Raw).toBeCloseTo(5.78, 2);
    expect(plan242Trays).toBe(1);
  });

  it("an unticked tray (ticked only on Sunday) still comes off Friday's stock", () => {
    const out = trayMeatOutstanding({
      meats: new Map([[BEEF, { rawQty: plan242Raw, trays: plan242Trays }]]),
      tickedAtMs: () => new Map([[1, trayTickedAt]]),
      checkedAtMs: () => countAt,
    });
    expect(out.get(BEEF)).toBeCloseTo(5.78, 2);
  });

  it("a tray ticked before the count is already inside the count", () => {
    const out = trayMeatOutstanding({
      meats: new Map([[BEEF, { rawQty: plan242Raw, trays: plan242Trays }]]),
      tickedAtMs: () => new Map([[1, countAt - 60_000]]),
      checkedAtMs: () => countAt,
    });
    expect(out.has(BEEF)).toBe(false);
  });

  it("a meat with no tray capacity is left to the old tin rule", () => {
    const out = trayMeatOutstanding({
      meats: new Map([[BEEF, { rawQty: plan242Raw, trays: null }]]),
      tickedAtMs: () => new Map(),
      checkedAtMs: () => null,
    });
    expect(out.size).toBe(0);
  });

  it("a backlog plan only counts its deferred trays", () => {
    const out = trayMeatOutstanding({
      meats: new Map([[BEEF, { rawQty: 8, trays: 2 }]]),
      tickedAtMs: () => new Map(),
      checkedAtMs: () => countAt,
      only: () => new Set([2]),
    });
    expect(out.get(BEEF)).toBe(4);
  });

  it("Friday's order for Tuesday: ~1.7 kg available and 6 packs (15 kg) suggested", () => {
    // Daily-checked: last check + deliveries since (usage left out).
    const stock = chooseOrderStock({
      snapshotStock: 7.5,
      stockCheckEnabled: true,
      checkedDaily: true,
      lastCountDate: "2026-12-03",
      today: "2026-12-04",
      expected: {
        basedOn: { at: countAt, qty: 2.5 },
        receipts: 5,
        usage: 0,
        usageBySource: {},
        usageByPlan: {},
        expected: 7.5,
      },
      coverage: "estimated",
      selectedPlanId: 243,
    });
    expect(stock.basis).toBe("last-check");
    expect(stock.stockOnHand).toBe(7.5);
    expect(deliveredAt).toBeGreaterThan(countAt);
    expect(orderedAt).toBeLessThan(trayTickedAt);

    // Plan 242's share (not the selected plan's) of still-to-prep.
    const prepOutstandingQty = trayMeatOutstanding({
      meats: new Map([[BEEF, { rawQty: plan242Raw, trays: plan242Trays }]]),
      tickedAtMs: () => new Map(),
      checkedAtMs: () => countAt,
    }).get(BEEF) ?? 0;
    expect(round2(stock.stockOnHand - prepOutstandingQty)).toBeCloseTo(1.72, 2);

    const totalRequired = round2(beefPerBatch * 15); // plan 243
    expect(totalRequired).toBeCloseTo(12.38, 2);
    const surplusTarget = 0.2 * totalRequired; // 20% DPT surplus
    const packWeight = 2.5;
    const packs = Math.ceil(orderShortfallQty({ totalRequired, surplusTarget, prepOutstandingQty, stockOnHand: stock.stockOnHand, inboundQty: 0 }) / packWeight);
    expect(packs).toBe(6);
    expect(packs * packWeight).toBe(15);

    // What it said before the fix (no sub-recipe beef in still-to-prep).
    const before = Math.ceil(orderShortfallQty({ totalRequired, surplusTarget, prepOutstandingQty: 0, stockOnHand: stock.stockOnHand, inboundQty: 0 }) / packWeight);
    expect(before).toBeLessThanOrEqual(3);
  });
});
