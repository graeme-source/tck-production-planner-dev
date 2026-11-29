import { describe, expect, it } from "vitest";
import { monthDays, monthRevenue } from "./bonus-month-revenue";

const order = (id: number, total: string, over: object = {}) => ({
  id, total_price: total, financial_status: "paid", cancelled_at: null, refunds: [], ...over,
}) as never;

describe("monthDays", () => {
  it("covers a whole finished month", () => {
    expect(monthDays("2026-10", "2026-11-06")).toEqual({ from: "2026-10-01", to: "2026-10-31", complete: true });
    expect(monthDays("2026-02", "2026-11-06").to).toBe("2026-02-28");
  });

  it("stops at today while the month is running", () => {
    expect(monthDays("2026-11", "2026-11-06")).toEqual({ from: "2026-11-01", to: "2026-11-06", complete: false });
  });
});

describe("monthRevenue", () => {
  it("adds up the month's sales, counting an order once", () => {
    const one = order(1, "59.10");
    expect(monthRevenue([one, one, order(2, "40.90")])).toEqual({ total: 100, orders: 2 });
  });

  it("leaves out cancelled orders", () => {
    expect(monthRevenue([order(1, "50.00"), order(2, "50.00", { cancelled_at: "2026-11-02T10:00:00Z" })]).total).toBe(50);
  });
});

import { bestMonthBefore, monthlyRevenueTotals } from "./bonus-month-revenue";

describe("best-ever month (29 Nov 2026)", () => {
  const row = (id: number, month: string, total: string, over: object = {}) =>
    ({ id, month, total_price: total, financial_status: "paid", cancelled_at: null, refunds: [], ...over }) as never;
  const totals = monthlyRevenueTotals([
    row(1, "2025-09", "999999.00"),
    row(2, "2026-09", "148021.00"),
    row(3, "2026-10", "128471.00"),
    row(4, "2026-10", "50000.00", { cancelled_at: "2026-10-02T10:00:00Z" }),
    row(5, "2026-11", "160000.00"),
  ]);

  it("adds each month up by the bonus revenue rule", () => {
    expect(totals.get("2026-10")).toBe(128471);
  });

  it("is the best finished month BEFORE the one being worked out", () => {
    expect(bestMonthBefore(totals, "2026-11", "2025-09-23")).toEqual({ month: "2026-09", revenue: 148021 });
    // December sees November's record; November never sees its own.
    expect(bestMonthBefore(totals, "2026-12", "2025-09-23")).toEqual({ month: "2026-11", revenue: 160000 });
  });

  it("leaves out a month the order history only partly covers", () => {
    expect(bestMonthBefore(totals, "2026-11", "2025-09-23")?.month).not.toBe("2025-09");
    expect(bestMonthBefore(totals, "2026-11", "2025-09-01")?.month).toBe("2025-09");
  });

  it("is null with no earlier month", () => {
    expect(bestMonthBefore(totals, "2025-09", null)).toBeNull();
  });
});

import { runningMonth } from "./bonus-month-revenue";

describe("running month, for the projected bonus (29 Nov 2026)", () => {
  it("takes today's sales, the day of the month and the month's length", () => {
    const o = (id: number, at: string, total: string) =>
      ({ id, created_at: at, total_price: total, financial_status: "paid", cancelled_at: null, refunds: [] }) as never;
    const r = runningMonth([o(1, "2026-11-28T23:30:00Z", "50.00"), o(2, "2026-11-29T08:00:00Z", "40.00"), o(3, "2026-11-29T09:00:00Z", "10.00")],
      "2026-11-29", iso => iso.slice(0, 10));
    expect(r).toEqual({ todaySoFar: 50, dayCount: 29, daysInMonth: 30 });
  });
});
