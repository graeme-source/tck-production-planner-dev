import { describe, it, expect } from "vitest";
import { batchCeilings, batchCeilingFor } from "./batch-ceiling";

// #305: Jane wanted the full-team ceiling at 100, not a hidden 110.
describe("batch ceiling follows the DPT daily batches", () => {
  const s = { dptDailyBatches: 100, legacyWithDoughPrep: 110 };

  it("full team (Dough Prep on) = the DPT figure, not the old 110", () => {
    expect(batchCeilingFor(true, s)).toBe(100);
  });
  it("DPT not set falls back to the old full-team setting, then 110", () => {
    expect(batchCeilingFor(true, { ...s, dptDailyBatches: 0 })).toBe(110);
    expect(batchCeilingFor(true, { dptDailyBatches: NaN, legacyWithDoughPrep: NaN })).toBe(110);
  });
});

// Graeme, 1 Dec 2026: the dough sheeter does the mixing now, so dough mixing
// is no longer the cap — no Dough Prep person on the rota no longer drops the
// day to 80.
describe("no dough-mixing cap", () => {
  it("a day with no Dough Prep gets the DPT figure, not 80", () => {
    expect(batchCeilingFor(false, { dptDailyBatches: 100, legacyWithDoughPrep: 110 })).toBe(100);
    expect(batchCeilings({ dptDailyBatches: 120, legacyWithDoughPrep: 110 })).toEqual({ withDoughPrep: 120, withoutDoughPrep: 120 });
  });
  it("DPT not set: no Dough Prep falls back the same way as a full team", () => {
    expect(batchCeilingFor(false, { dptDailyBatches: NaN, legacyWithDoughPrep: NaN })).toBe(110);
  });
});
