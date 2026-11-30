import { describe, expect, it } from "vitest";
import { customWindow, periodWindow } from "./roas";
import { completeSpend, figuresUpToHour, percentChange, previousWindow } from "./period-compare";
import type { TrendFigures } from "./sales-trend-view";

// 30 Nov 2026, 14:30 London (GMT).
const NOW = new Date("2026-11-30T14:30:00Z");

function figs(over: Partial<TrendFigures> = {}): TrendFigures {
  return {
    revenue: 0, orders: 0, paidOrders: 0, aov: null, newCustomerRevenue: 0, newCustomerOrders: 0,
    newCustomerPaidOrders: 0, returningOrders: 0, newCustomerSharePercent: null, newCustomerRevenueSharePercent: null,
    recurringSubOrders: 0, newSubOrders: 0, subscriptionRevenue: 0, subscriptionOrders: 0,
    adSpend: null, spendDaysRecorded: 0, spendDays: 0, roasPercent: null, ...over,
  };
}

describe("previousWindow", () => {
  it("Last 30 days → the 30 days before that", () => {
    const w = previousWindow(periodWindow("last30", NOW), 14.5)!;
    // Last 30 = 31 Oct – 29 Nov.
    expect(w).toEqual({ from: "2026-10-01", to: "2026-10-30", dayCount: 30, cutAtHour: null });
  });

  it("Yesterday → the day before", () => {
    expect(previousWindow(periodWindow("yesterday", NOW), 14.5)).toMatchObject({ from: "2026-11-28", to: "2026-11-28", cutAtHour: null });
  });

  it("Today → yesterday, cut at the same time of day", () => {
    expect(previousWindow(periodWindow("today", NOW), 14.5)).toEqual({ from: "2026-11-29", to: "2026-11-29", dayCount: 1, cutAtHour: 14.5 });
  });

  it("Month to date → the same days of last month, cut at the same time", () => {
    expect(previousWindow(periodWindow("monthToDate", NOW), 14.5)).toEqual({ from: "2026-10-01", to: "2026-10-30", dayCount: 30, cutAtHour: 14.5 });
  });

  it("Month to date on 31 March clamps to the end of February", () => {
    const w = previousWindow(periodWindow("monthToDate", new Date("2027-03-31T12:00:00Z")), 12)!;
    expect(w.from).toBe("2027-02-01");
    expect(w.to).toBe("2027-02-28");
  });

  it("Last month → the calendar month before", () => {
    expect(previousWindow(periodWindow("lastMonth", NOW), 14.5)).toMatchObject({ from: "2026-09-01", to: "2026-09-30", dayCount: 30 });
  });

  it("Last 3 months → the 3 months before", () => {
    const cur = periodWindow("last3Months", NOW);
    const w = previousWindow(cur, 14.5)!;
    expect(w.to).toBe("2026-08-28");
    expect(w.from).toBe("2026-05-29");
  });

  it("a custom range → the same number of days straight before", () => {
    expect(previousWindow(customWindow("2026-11-10", "2026-11-16", NOW), 14.5)).toMatchObject({ from: "2026-11-03", to: "2026-11-09", dayCount: 7, cutAtHour: null });
  });
});

describe("percentChange", () => {
  it("is the change on the previous figure", () => {
    expect(percentChange(120, 100)).toBeCloseTo(20);
    expect(percentChange(80, 100)).toBeCloseTo(-20);
  });
  it("says nothing without an honest divisor", () => {
    expect(percentChange(50, 0)).toBeNull();
    expect(percentChange(50, null)).toBeNull();
    expect(percentChange(null, 50)).toBeNull();
  });
});

describe("figuresUpToHour", () => {
  const hour = (h: number, revenue: number, paid: number, nc = 0) =>
    ({ hourOfDay: h, ...figs({ revenue, orders: paid, paidOrders: paid, newCustomerRevenue: nc, newCustomerPaidOrders: nc ? 1 : 0, newCustomerOrders: nc ? 1 : 0 }) });

  it("counts the hours before the cut, and the share of the hour it falls in", () => {
    const f = figuresUpToHour(null, [hour(9, 100, 2), hour(14, 60, 2, 60), hour(15, 500, 5)], 14.5);
    expect(f.revenue).toBeCloseTo(130); // 100 + half of 60; nothing from 15:00
    expect(f.paidOrders).toBeCloseTo(3);
    expect(f.aov).toBeCloseTo(130 / 3);
    expect(f.newCustomerRevenueSharePercent).toBeCloseTo((30 / 130) * 100);
  });

  it("adds the finished days, and leaves spend and ROAS unknown", () => {
    const f = figuresUpToHour(figs({ revenue: 1000, paidOrders: 10, adSpend: 300, spendDays: 2, spendDaysRecorded: 2, roasPercent: 200 }), [hour(8, 50, 1)], 12);
    expect(f.revenue).toBe(1050);
    expect(f.paidOrders).toBe(11);
    expect(f.adSpend).toBeNull();
    expect(f.roasPercent).toBeNull();
  });
});

describe("completeSpend", () => {
  it("only when every day has a figure", () => {
    expect(completeSpend(figs({ adSpend: 500, spendDays: 7, spendDaysRecorded: 7 }))).toBe(500);
    expect(completeSpend(figs({ adSpend: 400, spendDays: 7, spendDaysRecorded: 5 }))).toBeNull();
  });
});
