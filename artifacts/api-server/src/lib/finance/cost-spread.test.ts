import { describe, expect, it } from "vitest";
import { addMonths, isValidSpread, monthlyShares, spendByMonth } from "./cost-spread";

describe("monthlyShares", () => {
  it("splits the Shopify annual fee into 12 even months from November, to the penny", () => {
    const parts = monthlyShares(3360.34, { kind: "prepayment", months: 12, from: "2026-11" });
    expect(parts).toHaveLength(12);
    expect(parts[0]).toEqual({ month: "2026-11", amount: 280.02 });
    expect(parts[11].month).toBe("2027-10");
    expect(Math.round(parts.reduce((s, p) => s + p.amount, 0) * 100) / 100).toBe(3360.34);
  });

  it("capital over 5 years runs 60 months", () => {
    const parts = monthlyShares(6000, { kind: "capital", months: 60, from: "2026-12" });
    expect(parts[59]).toEqual({ month: "2031-11", amount: 100 });
  });
});

describe("spendByMonth", () => {
  it("a spread line counts a share a month; an ordinary one in its own month", () => {
    const rows = spendByMonth([
      { date: "2026-11-28", category: "Dues and Subscriptions", net: 3360.34, spread: { kind: "prepayment", months: 12, from: "2026-11" } },
      { date: "2026-11-10", category: "Dues and Subscriptions", net: 9, spread: null },
    ], "2026-10", "2026-12");
    expect(rows).toEqual([
      { month: "2026-11", category: "Dues and Subscriptions", net: 289.02, count: 2 },
      { month: "2026-12", category: "Dues and Subscriptions", net: 280.02, count: 1 },
    ]);
  });

  it("only options on the list spread", () => {
    expect(isValidSpread({ kind: "prepayment", months: 12 })).toBe(true);
    expect(isValidSpread({ kind: "prepayment", months: 7 })).toBe(false);
  });

  it("adds months across the year end", () => {
    expect(addMonths("2026-11", 2)).toBe("2027-01");
  });
});
