import { describe, expect, it } from "vitest";
import { coverReport, weeksOfCover } from "./fried-chicken-cover";

// The freezer on 3 Dec 2026 (AI Jane's figures): stock and a normal week's sales.
const sold30 = (weekly: number) => (weekly / 7) * 30;
const freezer = [
  { recipeId: 1, name: "Buttermilk 400g", stockPacks: 165, soldInWindow: sold30(37.8), runPacks: 60 },
  { recipeId: 2, name: "Korean 500g", stockPacks: 231, soldInWindow: sold30(44), runPacks: 40 },
  { recipeId: 3, name: "Korean 1.2kg", stockPacks: 61, soldInWindow: sold30(9.6), runPacks: 0 },
  { recipeId: 4, name: "Buttermilk 1kg", stockPacks: 64, soldInWindow: sold30(9.8), runPacks: 0 },
];

describe("fried chicken cover", () => {
  it("gives weeks of sales per variant and the shortest as the headline", () => {
    const r = coverReport(freezer, 30, 3);
    expect(r.variants.map(v => v.weeksNow)).toEqual([4.4, 5.3, 6.4, 6.5]);
    expect(r.shortestNow).toEqual({ name: "Buttermilk 400g", weeks: 4.4 });
  });

  it("says a week can be skipped when even the shortest variant has enough", () => {
    expect(coverReport(freezer, 30, 3).verdict).toBe("can_skip");
    expect(coverReport(freezer, 30, 5).verdict).toBe("make");
  });

  it("shows where a run would leave each variant", () => {
    const r = coverReport(freezer, 30, 3);
    expect(r.variants[0]).toMatchObject({ stockAfterRun: 225, weeksAfterRun: 6 });
    expect(r.variants[2]).toMatchObject({ stockAfterRun: 61, weeksAfterRun: 6.4 });
    expect(r.shortestAfterRun).toEqual({ name: "Buttermilk 400g", weeks: 6 });
  });

  it("a variant that isn't selling has no weeks and never sets the headline", () => {
    const r = coverReport([{ recipeId: 9, name: "New one", stockPacks: 20, soldInWindow: 0, runPacks: 5 }, freezer[0]], 30, 3);
    expect(r.variants[0].weeksNow).toBeNull();
    expect(r.shortestNow?.name).toBe("Buttermilk 400g");
    expect(coverReport([{ recipeId: 9, name: "New one", stockPacks: 20, soldInWindow: 0, runPacks: 5 }], 30, 3).verdict).toBe("no_sales");
  });

  it("oversold stock counts as none left", () => {
    expect(weeksOfCover(-6, 10)).toBe(0);
  });
});
