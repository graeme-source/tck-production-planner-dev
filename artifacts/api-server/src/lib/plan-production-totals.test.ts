import { describe, expect, it } from "vitest";
import { isPlanProductionType, sumPlanProduction } from "./plan-production-totals";

// Issue #419 (Dave Bewsey): the ovens panibois checks show the day's total
// batches and packs. Regression test for the sum.
describe("sumPlanProduction", () => {
  it("adds batches and turns them into packs using each recipe's own batch and pack size", () => {
    const totals = sumPlanProduction([
      { batchesTarget: 13, portionsPerBatch: 10, packSize: 2, category: "Calzones" }, // 65 packs
      { batchesTarget: 7, portionsPerBatch: 10, packSize: 2, category: "Calzones" },  // 35 packs
      { batchesTarget: 2, portionsPerBatch: 12, packSize: 1, category: "Calzones" },  // 24 packs
    ]);
    expect(totals).toEqual({ hasProduction: true, batches: 22, packs: 124, byCategory: [] });
  });

  it("reads numbers stored as text, as the database returns them", () => {
    const totals = sumPlanProduction([{ batchesTarget: 4, portionsPerBatch: "10", packSize: "2", category: "Calzones" }]);
    expect(totals.batches).toBe(4);
    expect(totals.packs).toBe(20);
  });

  it("splits by category only when the plan has more than one", () => {
    const totals = sumPlanProduction([
      { batchesTarget: 10, portionsPerBatch: 10, packSize: 2, category: "Calzones" },
      { batchesTarget: 3, portionsPerBatch: 20, packSize: 1, category: "Mac Cheese" },
      { batchesTarget: 1, portionsPerBatch: 10, packSize: 2, category: null },
    ]);
    expect(totals.batches).toBe(14);
    expect(totals.packs).toBe(115);
    expect(totals.byCategory).toEqual([
      { category: "Mac Cheese", batches: 3, packs: 60 },
      { category: "Calzones", batches: 10, packs: 50 },
      { category: "Other", batches: 1, packs: 5 },
    ]);
  });

  it("says there is no production rather than reporting zero, for an empty or all-zero plan", () => {
    expect(sumPlanProduction([]).hasProduction).toBe(false);
    expect(sumPlanProduction([
      { batchesTarget: 0, portionsPerBatch: 10, packSize: 2, category: "Calzones" },
      { batchesTarget: null, portionsPerBatch: 10, packSize: 2, category: "Calzones" },
    ])).toEqual({ hasProduction: false, batches: 0, packs: 0, byCategory: [] });
  });

  it("falls back to 10 portions a batch and single packs when a recipe has neither set", () => {
    expect(sumPlanProduction([{ batchesTarget: 2, portionsPerBatch: null, packSize: null, category: "Calzones" }]).packs).toBe(20);
  });
});

describe("isPlanProductionType", () => {
  it("recognises the two live checklist figures and nothing else", () => {
    expect(isPlanProductionType("next_day_production")).toBe(true);
    expect(isPlanProductionType("todays_production")).toBe(true);
    expect(isPlanProductionType("mozzarella_load")).toBe(false);
  });
});
