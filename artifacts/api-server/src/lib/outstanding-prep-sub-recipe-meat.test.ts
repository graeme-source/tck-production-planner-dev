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
import { rawMeatTrayCount } from "./stock-usage-rules";
import { chooseOrderStock } from "./stock-ledger";
import { orderShortfallQty } from "./order-line-stock";
import { componentOutstanding, itemUseComponents, type ItemUseInput, type StockFigureTime } from "./committed-use-rules";

const BEEF = 154;
const MUSHROOMS = 122;
const ONIONS = 50;
const beefPerBatch = 0.13 * 10 * (0.97 / 1.5278); // raw kg per batch of recipe 42
const round2 = (n: number) => Math.round(n * 100) / 100;

const countAt = Date.parse("2026-12-03T11:46:00Z");
const deliveredAt = Date.parse("2026-12-04T07:13:00Z");
const orderedAt = Date.parse("2026-12-04T14:33:00Z");
const trayTickedAt = Date.parse("2026-12-06T11:35:00Z");
const thursdayCount: StockFigureTime = { atMs: countAt, day: "2026-12-03", ledger: false };

/** Plan 242's recipe 42 item as the Orders page sees it on Fri 4 Dec. */
function plan242Item(over: Partial<ItemUseInput> = {}): ItemUseInput {
  const braiseKg = 0.13 * 10 * 7;
  const raw = round2(beefPerBatch * 7);
  return {
    scope: { prepWhen: "today", inWindow: false, prepDay: "2026-12-04" },
    batches: 7,
    direct: [],
    subs: [{
      subRecipeId: 76,
      channel: "build",
      madeOnProductionDay: false,
      madeAtMs: null,
      components: [
        { ingredientId: BEEF, rawQty: braiseKg * 0.97 / 1.5278 },
        { ingredientId: MUSHROOMS, rawQty: braiseKg * 0.65 / 1.5278 },
      ],
    }],
    trayMeats: new Map([[BEEF, { rawQty: raw, trays: rawMeatTrayCount({ meatKg: raw, marinadeKg: 0, capacityKg: 22 }) }]]),
    ticks: () => new Map(),
    deferred: () => new Set(),
    mixingDone: [],
    buildDone: [],
    ...over,
  };
}
const outstandingFor = (iid: number, input: ItemUseInput, at: StockFigureTime = thursdayCount) =>
  round2(itemUseComponents(input).filter(c => c.ingredientId === iid).reduce((s, c) => s + componentOutstanding(c, at), 0));

describe("still to prep includes raw meat inside sub-recipes (4 Dec beef)", () => {
  it("the station shows one 5.8 kg tray of beef for Monday's 7 batches", () => {
    expect(round2(beefPerBatch * 7)).toBeCloseTo(5.78, 2);
    expect(plan242Item().trayMeats.get(BEEF)?.trays).toBe(1);
  });

  it("an unticked tray (ticked only on Sunday) still comes off Friday's stock", () => {
    expect(outstandingFor(BEEF, plan242Item())).toBeCloseTo(5.78, 2);
    // Ordering on Friday, the Sunday tick hadn't happened yet.
    expect(outstandingFor(BEEF, plan242Item({ ticks: () => new Map([[1, trayTickedAt]]) }))).toBeCloseTo(5.78, 2);
  });

  it("a tray ticked before the count is already inside the count", () => {
    expect(outstandingFor(BEEF, plan242Item({ ticks: () => new Map([[1, countAt - 60_000]]) }))).toBe(0);
  });

  it("the braise's other ingredients go with the beef tray", () => {
    expect(outstandingFor(MUSHROOMS, plan242Item())).toBeCloseTo(3.87, 2);
    expect(outstandingFor(MUSHROOMS, plan242Item({ ticks: iid => new Map(iid === BEEF ? [[1, countAt - 60_000]] : []) }))).toBe(0);
  });

  it("Fri 4 Dec, ordering for plan 243: plan 242's braise mushrooms and onions come off too", () => {
    // 7 batches × 1.3 kg of braise = 9.1 kg; 0.65 and 0.30 kg per 1.5278 kg.
    const braiseKg = 0.13 * 10 * 7;
    const input = plan242Item({
      subs: [{
        subRecipeId: 76,
        channel: "build",
        madeOnProductionDay: false,
        madeAtMs: null,
        components: [
          { ingredientId: BEEF, rawQty: braiseKg * 0.97 / 1.5278 },
          { ingredientId: MUSHROOMS, rawQty: braiseKg * 0.65 / 1.5278 },
          { ingredientId: ONIONS, rawQty: braiseKg * 0.30 / 1.5278 },
        ],
      }],
    });
    // Last checked Thu 3 Dec; the beef tray wasn't ticked until Sunday.
    expect(outstandingFor(MUSHROOMS, input)).toBeCloseTo(3.87, 2);
    expect(outstandingFor(ONIONS, input)).toBeCloseTo(1.79, 2);
    // Counted again after the tray was ticked: already off the shelf.
    const afterTick = plan242Item({ ...input, ticks: iid => new Map(iid === BEEF ? [[1, trayTickedAt]] : []) });
    const sundayCount: StockFigureTime = { atMs: trayTickedAt + 60_000, day: "2026-12-06", ledger: false };
    expect(outstandingFor(MUSHROOMS, afterTick, sundayCount)).toBe(0);
    expect(outstandingFor(ONIONS, afterTick, sundayCount)).toBe(0);
  });

  it("a made-ahead sub-recipe with no raw-meat trays is still to use until a count on its prep day", () => {
    const input = plan242Item({
      trayMeats: new Map(),
      subs: [{ subRecipeId: 9, channel: "build", madeOnProductionDay: false, madeAtMs: null, components: [{ ingredientId: ONIONS, rawQty: 2 }] }],
    });
    expect(outstandingFor(ONIONS, input)).toBe(2);
    expect(outstandingFor(ONIONS, input, { atMs: orderedAt, day: "2026-12-04", ledger: false })).toBe(0);
  });

  it("a past prep day only counts its deferred trays", () => {
    const input = plan242Item({
      scope: { prepWhen: "past", inWindow: false, prepDay: "2026-12-03" },
      trayMeats: new Map([[BEEF, { rawQty: 8, trays: 2 }]]),
      subs: [],
      deferred: () => new Set([2]),
    });
    expect(outstandingFor(BEEF, input)).toBe(4);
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
    const prepOutstandingQty = outstandingFor(BEEF, plan242Item());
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
