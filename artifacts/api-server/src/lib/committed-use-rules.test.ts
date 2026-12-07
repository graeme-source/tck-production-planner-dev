import { describe, expect, it } from "vitest";
import {
  componentOutstanding,
  itemUseComponents,
  outstandingShare,
  type ItemUseInput,
  type StockFigureTime,
} from "./committed-use-rules";

const ONION = 50;
const CHICKEN = 7;
const MARINADE = 8;
const FLOUR = 98;
const MOZZ = 11;
const round2 = (n: number) => Math.round(n * 100) / 100;

const COUNT = 1_000_000;
const countYesterday: StockFigureTime = { atMs: COUNT, day: "2026-12-06", ledger: false };
const countToday: StockFigureTime = { atMs: COUNT, day: "2026-12-07", ledger: false };

function item(over: Partial<ItemUseInput> = {}): ItemUseInput {
  return {
    scope: { prepWhen: "today", inWindow: false, prepDay: "2026-12-07" },
    batches: 10,
    direct: [],
    subs: [],
    trayMeats: new Map(),
    ticks: () => new Map(),
    deferred: () => new Set(),
    mixingDone: [],
    buildDone: [],
    ...over,
  };
}
const total = (iid: number, input: ItemUseInput, at: StockFigureTime) =>
  round2(itemUseComponents(input).filter(c => c.ingredientId === iid).reduce((s, c) => s + componentOutstanding(c, at), 0));

describe("outstandingShare", () => {
  it("units: the long-standing tin rule", () => {
    const t = { kind: "units" as const, count: 4, tickedAtMs: new Map([[1, COUNT - 1], [2, COUNT + 1]]) };
    expect(outstandingShare(t, countToday)).toBe(0.75);
    expect(outstandingShare(t, { atMs: null, day: null, ledger: false })).toBe(1);
  });
  it("batches: completed at or before the figure are inside it, partial batches count their share", () => {
    const t = { kind: "batches" as const, batches: 4, done: [{ atMs: COUNT, fraction: 1 }, { atMs: COUNT - 5, fraction: 0.5 }, { atMs: COUNT + 5, fraction: 1 }] };
    expect(outstandingShare(t, countToday)).toBeCloseTo(2.5 / 4);
  });
  it("made: once ticked as made before the figure, nothing", () => {
    expect(outstandingShare({ kind: "made", atMs: COUNT - 1 }, countToday)).toBe(0);
    expect(outstandingShare({ kind: "made", atMs: COUNT + 1 }, countToday)).toBe(1);
  });
  it("prepDay: a count on or after the prep day already has it", () => {
    expect(outstandingShare({ kind: "prepDay", day: "2026-12-07" }, countToday)).toBe(0);
    expect(outstandingShare({ kind: "prepDay", day: "2026-12-07" }, countYesterday)).toBe(1);
    expect(outstandingShare({ kind: "prepDay", day: "2026-12-07" }, { atMs: null, day: null, ledger: false })).toBe(1);
  });
});

describe("itemUseComponents — direct lines (unchanged still-to-prep)", () => {
  it("a prep line splits over its tins; ticked-before-count tins are inside the count", () => {
    const input = item({
      direct: [{ ingredientId: ONION, channel: "prep", marinadeFor: null, rawQty: 6, tinCount: 3 }],
      ticks: () => new Map([[1, COUNT - 1], [2, COUNT + 1]]),
    });
    expect(total(ONION, input, countToday)).toBe(4);
  });

  it("a marinade goes with each tin of its meat", () => {
    const input = item({
      direct: [
        { ingredientId: CHICKEN, channel: "prep", marinadeFor: null, rawQty: 8, tinCount: 2 },
        { ingredientId: MARINADE, channel: "prep", marinadeFor: CHICKEN, rawQty: 1, tinCount: 0 },
      ],
      ticks: iid => (iid === CHICKEN ? new Map([[1, COUNT - 1]]) : new Map()),
    });
    expect(total(CHICKEN, input, countToday)).toBe(4);
    expect(total(MARINADE, input, countToday)).toBe(0.5);
  });

  it("mixing and building lines only count for plans produced inside the window", () => {
    const direct = [{ ingredientId: MOZZ, channel: "build" as const, marinadeFor: null, rawQty: 5, tinCount: 0 }];
    expect(total(MOZZ, item({ direct }), countToday)).toBe(0);
    const inWindow = item({ direct, scope: { prepWhen: "past", inWindow: true, prepDay: "2026-12-04" }, buildDone: [{ atMs: COUNT + 1, fraction: 1 }, { atMs: COUNT - 1, fraction: 1 }] });
    expect(total(MOZZ, inWindow, countToday)).toBe(4.5);
  });
});

describe("itemUseComponents — made-ahead sub-recipes (gap 2)", () => {
  const dough = { subRecipeId: 1, channel: "build" as const, madeOnProductionDay: false, madeAtMs: null, components: [{ ingredientId: FLOUR, rawQty: 20 }] };

  it("nothing ticked: used on the prep day, before that day's count", () => {
    expect(total(FLOUR, item({ subs: [dough] }), countYesterday)).toBe(20);
    expect(total(FLOUR, item({ subs: [dough] }), countToday)).toBe(0);
  });

  it("ticked as made: used at that moment; 0 batches made = nothing used", () => {
    expect(total(FLOUR, item({ subs: [{ ...dough, madeAtMs: COUNT + 1 }] }), countToday)).toBe(20);
    expect(total(FLOUR, item({ subs: [{ ...dough, madeAtMs: COUNT - 1 }] }), countYesterday)).toBe(0);
    expect(total(FLOUR, item({ subs: [{ ...dough, madeAtMs: COUNT + 1, madeBatches: 0 }] }), countToday)).toBe(0);
  });

  it("a past prep day's made-ahead sub-recipe isn't owed (missed tick, not future use)", () => {
    const input = item({ subs: [dough], scope: { prepWhen: "past", inWindow: false, prepDay: "2026-12-05" } });
    expect(total(FLOUR, input, countYesterday)).toBe(0);
  });

  it("made on the production day: only inside the window, by batches built", () => {
    const sub = { ...dough, madeOnProductionDay: true };
    expect(total(FLOUR, item({ subs: [sub] }), countYesterday)).toBe(0);
    const input = item({ subs: [sub], scope: { prepWhen: "past", inWindow: true, prepDay: "2026-12-06" }, buildDone: [{ atMs: COUNT - 1, fraction: 1 }] });
    expect(total(FLOUR, input, countYesterday)).toBe(18);
  });

  it("expected figure (ledger timing) inside the window: what's not yet built", () => {
    const input = item({
      subs: [{ ...dough, madeAtMs: COUNT - 10 }],
      scope: { prepWhen: "today", inWindow: true, prepDay: "2026-12-07" },
      buildDone: [{ atMs: COUNT - 1, fraction: 1 }],
    });
    // Physically made before the count → nothing; the ledger takes flour
    // off per built batch → 9 of 10 batches still to come off.
    expect(total(FLOUR, input, countToday)).toBe(0);
    expect(total(FLOUR, input, { ...countToday, ledger: true })).toBe(18);
  });
});
