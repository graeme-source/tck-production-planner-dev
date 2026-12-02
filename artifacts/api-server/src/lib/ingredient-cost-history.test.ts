import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { costDayForPeriod, describeCostHistory, ingredientCostsSource, type CostSnapshot } from "./ingredient-cost-history";

describe("which day a period is costed at (Graeme, 2 Dec 2026)", () => {
  it("a finished period uses the prices in force on its last day", () => {
    expect(costDayForPeriod("2026-11-30", "2026-12-02")).toBe("2026-11-30");
    expect(costDayForPeriod("2026-12-01", "2026-12-02")).toBe("2026-12-01");
  });
  it("a period still running, or ending today or later, uses live prices", () => {
    expect(costDayForPeriod("2026-12-02", "2026-12-02")).toBeNull();
    expect(costDayForPeriod("2026-12-31", "2026-12-02")).toBeNull();
  });
  it("nonsense dates fall back to live prices", () => {
    expect(costDayForPeriod("", "2026-12-02")).toBeNull();
  });
});

describe("where costings read prices from", () => {
  const render = (day?: string | null) => new PgDialect().sqlToQuery(ingredientCostsSource(day));
  it("live: the ingredients table itself", () => {
    expect(render().sql).toBe("ingredients");
    expect(render(null).sql).toBe("ingredients");
  });
  it("a past day: the recorded prices up to the end of that London day, the day as a parameter", () => {
    const q = render("2026-11-30");
    expect(q.sql).toContain("ingredient_cost_history");
    expect(q.sql).toContain("Europe/London");
    expect(q.sql).not.toContain("2026-11-30");
    expect(q.params).toEqual(["2026-11-30", "2026-11-30"]);
  });
});

describe("the price record, as shown", () => {
  const snap = (changedAt: string, costPerPack: number, over: Partial<CostSnapshot> = {}): CostSnapshot => ({
    changedAt, kind: "changed", costPerPack, secondaryCostPerPack: null, packWeight: 1000,
    processingRatio: null, shopifyUnitsPerPack: null, category: "dairy", ...over,
  });
  it("lists each change newest first with what moved and by how much", () => {
    const h = describeCostHistory([
      snap("2026-12-01T09:00:00Z", 8.4),
      snap("2026-10-01T09:00:00Z", 8, { kind: "baseline" }),
      snap("2026-12-15T09:00:00Z", 8.4, { packWeight: 1200 }),
    ]);
    expect(h.map(x => x.changedAt)).toEqual(["2026-12-15T09:00:00Z", "2026-12-01T09:00:00Z", "2026-10-01T09:00:00Z"]);
    expect(h[2]!.changes).toEqual([]);
    expect(h[2]!.unitCostChangePct).toBeNull();
    expect(h[1]!.changes).toEqual([{ field: "costPerPack", from: 8, to: 8.4 }]);
    expect(h[1]!.unitCostChangePct).toBe(5);
    // Same price for a bigger pack is a price cut per gram.
    expect(h[0]!.changes).toEqual([{ field: "packWeight", from: 1000, to: 1200 }]);
    expect(h[0]!.unitCostChangePct).toBe(-16.7);
  });
  it("no pack size: no per-unit cost, no percentage", () => {
    const h = describeCostHistory([snap("2026-10-01T09:00:00Z", 8, { packWeight: 0 }), snap("2026-11-01T09:00:00Z", 9, { packWeight: 0 })]);
    expect(h[0]!.costPerUnit).toBeNull();
    expect(h[0]!.unitCostChangePct).toBeNull();
  });
});
