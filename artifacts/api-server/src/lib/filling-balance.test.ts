import { describe, expect, it } from "vitest";
import { daysSinceChange, fillingAdvice, fillingDay, mixExtraChanges, quantile, reportWeekDue } from "./filling-balance";

const day = (over: Partial<Parameters<typeof fillingDay>[0]>) => fillingDay({
  batchesTarget: 10, portionsPerBatch: 10, packSize: 2, buildingBatches: 10, extraPacksBuilt: 0,
  leftoverGrams: 0, fillingGramsPerPortion: 130, ...over,
});

describe("fillingDay", () => {
  it("Graeme's example: 10 planned, 9 batches and 2 packs made = 6 portions short", () => {
    // The tenth batch is recorded as a batch of 2 packs: extras = 2 − 5 = −3.
    const d = day({ buildingBatches: 10, extraPacksBuilt: -3 })!;
    expect(d.shortPortions).toBe(6);
    expect(d.shortFillingG).toBe(6 * 130);
    expect(d.totalG).toBe(-780);
  });

  it("adds the filling in extra packs to the leftover weighed", () => {
    const d = day({ extraPacksBuilt: 2, leftoverGrams: 805 })!;
    expect(d.extraPortions).toBe(4);
    expect(d.extraFillingG).toBe(520);
    expect(d.totalG).toBe(1325);
  });

  it("a batch never built counts as short", () => {
    const d = day({ buildingBatches: 9, extraPacksBuilt: 4, leftoverGrams: null })!;
    expect(d.shortPortions).toBe(2);
    expect(d.totalG).toBe(-260);
    expect(d.leftoverMissing).toBe(true);
  });

  it("has no total when the plan was met and nobody weighed the leftover", () => {
    expect(day({ leftoverGrams: null })!.totalG).toBeNull();
  });

  it("is nothing at all when the recipe was never built", () => {
    expect(day({ buildingBatches: 0 })).toBeNull();
  });

  it("works for packs of one", () => {
    const d = day({ portionsPerBatch: 2, packSize: 2, batchesTarget: 15, buildingBatches: 15, extraPacksBuilt: 1, leftoverGrams: 0, fillingGramsPerPortion: 200 })!;
    expect(d.extraPortions).toBe(2);
    expect(d.totalG).toBe(400);
  });
});

describe("quantile", () => {
  it("finds the middle and the quarter-way point", () => {
    expect(quantile([0, 100, 200, 300, 400], 0.5)).toBe(200);
    expect(quantile([0, 100, 200, 300, 400], 0.25)).toBe(100);
    expect(quantile([], 0.5)).toBeNull();
  });
});

describe("fillingAdvice", () => {
  it("waits for five days before suggesting anything", () => {
    expect(fillingAdvice({ totals: [900, 900, 900, 900], mixExtraG: 475, averageBatches: 15 }).kind).toBe("not-enough-days");
  });

  it("a reliable kilo over comes off Mix +g first", () => {
    const a = fillingAdvice({ totals: [700, 805, 1000, 1100, 950, 900], mixExtraG: 475, averageBatches: 15 });
    expect(a.kind).toBe("make-less");
    // Reliable low ≈ 829 g → take 725 g off to leave about 100 g.
    expect(a.changeG).toBe(725);
    expect(a.fromMixExtraG).toBe(475);
    expect(a.beyondMixExtraG).toBe(250);
    expect(a.beyondPerBatchG).toBe(17);
  });

  it("one big day doesn't trigger a cut", () => {
    const a = fillingAdvice({ totals: [0, 0, 0, 0, 0, 1355], mixExtraG: 300, averageBatches: 14 });
    expect(a.kind).toBe("make-more");
    expect(a.changeG).toBe(100);
  });

  it("leaves a recipe alone when it's within 50 g of the target", () => {
    expect(fillingAdvice({ totals: [120, 90, 140, 130, 160, 110], mixExtraG: 0, averageBatches: 10 }).kind).toBe("about-right");
  });

  it("short some days and well over on others is a consistency problem, not a recipe one", () => {
    // Chicken & Chorizo, 30 Nov – 10 Dec 2026: 3 packs short on three days, 700 g–1 kg over on three.
    const a = fillingAdvice({ totals: [-882, 0, 0, -882, 1099, -588, 0, 700, 1000], mixExtraG: 475, averageBatches: 14 });
    expect(a.kind).toBe("inconsistent");
    expect(a.changeG).toBe(0);
  });

  it("running short most days means make more", () => {
    const a = fillingAdvice({ totals: [-390, -260, 0, -390, 0, -260], mixExtraG: 0, averageBatches: 20 });
    expect(a.kind).toBe("make-more");
    expect(a.changeG).toBe(450);
  });
});

describe("mixExtraChanges", () => {
  const lines = [
    { name: "Chicken", currentG: 50, recipeGramsPerPortion: 60 },
    { name: "Tomato base", currentG: 300, recipeGramsPerPortion: 36 },
    { name: "Peppers", currentG: 0, recipeGramsPerPortion: 15 },
  ];

  it("brings every Mix +g down in proportion", () => {
    expect(mixExtraChanges(lines, -175)).toEqual([
      { name: "Chicken", currentG: 50, suggestedG: 25 },
      { name: "Tomato base", currentG: 300, suggestedG: 150 },
    ]);
  });

  it("never goes below zero", () => {
    expect(mixExtraChanges(lines, -350).every(c => c.suggestedG === 0)).toBe(true);
  });

  it("with no Mix +g yet, shares an increase by recipe weight", () => {
    const none = lines.map(l => ({ ...l, currentG: 0 }));
    const out = mixExtraChanges(none, 111);
    expect(out.map(c => c.name)).toEqual(["Chicken", "Tomato base", "Peppers"]);
    expect(out[0]!.suggestedG).toBe(60);
  });
});

describe("applying a change", () => {
  it("carries the line's key through so the right line is changed", () => {
    const out = mixExtraChanges([{ key: "ingredient:7", name: "Sauce", currentG: 100, recipeGramsPerPortion: 45 }, { key: "ingredient:8", name: "Sauce", currentG: 100, recipeGramsPerPortion: 6 }], 100);
    expect(out.map(c => c.key)).toEqual(["ingredient:7", "ingredient:8"]);
  });
  it("days made before the change stop counting, so it isn't suggested twice", () => {
    const days = [{ date: "2026-12-08" }, { date: "2026-12-10" }, { date: "2026-12-11" }];
    expect(daysSinceChange(days, "2026-12-10")).toEqual([{ date: "2026-12-11" }]);
    expect(daysSinceChange(days, null)).toHaveLength(3);
  });
});

describe("reportWeekDue", () => {
  const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  it("not before 7am on Monday", () => {
    expect(reportWeekDue({ today: "2026-12-14", weekdayMon0: 0, hour: 6, mondayOfToday: "2026-12-14", addDays })).toBeNull();
  });
  it("from 7am Monday it is last week's", () => {
    expect(reportWeekDue({ today: "2026-12-14", weekdayMon0: 0, hour: 7, mondayOfToday: "2026-12-14", addDays })).toBe("2026-12-07");
  });
  it("still last week's if the server only woke up on Wednesday", () => {
    expect(reportWeekDue({ today: "2026-12-16", weekdayMon0: 2, hour: 3, mondayOfToday: "2026-12-14", addDays })).toBe("2026-12-07");
  });
});
