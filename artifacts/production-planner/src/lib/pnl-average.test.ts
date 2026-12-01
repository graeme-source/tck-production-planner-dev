import { describe, expect, it } from "vitest";
import { monthlyAverage, monthsForAverage } from "./pnl-average";

// Graeme, 1 Dec 2026: a monthly average under each P&L headline total.
describe("P&L monthly averages", () => {
  const keys = ["2026-09", "2026-10", "2026-11", "2026-12"];
  const income = [147075.81, 127350.29, 149472.03, 0];

  it("leaves out the month we're in and months with no income", () => {
    expect(monthsForAverage(keys, income, "2026-12").indexes).toEqual([0, 1, 2]);
    expect(monthsForAverage(keys, [0, 10, 10, 0], "2026-12").indexes).toEqual([1, 2]);
  });

  it("averages over the months that count — Dec's spread estimate doesn't drag it down", () => {
    const m = monthsForAverage(keys, income, "2026-12");
    expect(monthlyAverage(income, m)).toBeCloseTo(141299.38, 2);
    expect(monthlyAverage([10, 20, 30, -3821.66], m)).toBe(20);
  });

  it("no months to count → null", () => {
    expect(monthlyAverage(income, monthsForAverage(["2026-12"], [0], "2026-12"))).toBeNull();
  });
});
