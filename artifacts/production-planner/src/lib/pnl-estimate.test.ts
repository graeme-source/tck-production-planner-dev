import { describe, expect, it } from "vitest";
import { applyUnpostedEstimate, type PnlLine } from "./pnl-estimate";

const months = [{ key: "2026-10" }, { key: "2026-11" }];
const acct = (key: string, name: string, group: string, amounts: number[], depth = 1): PnlLine =>
  ({ key, name, accountId: null, depth, kind: "account", group, amounts, total: amounts[0] + amounts[1], children: [] });
const section = (name: string, group: string, children: PnlLine[], depth = 0): PnlLine => {
  const amounts = [0, 1].map(i => children.reduce((s, c) => s + c.amounts[i], 0));
  return { key: `/${name}`, name, accountId: null, depth, kind: "section", group, amounts, total: amounts[0] + amounts[1], children };
};
const total = (name: string, group: string, amounts: number[]): PnlLine =>
  ({ key: `/${name}`, name, accountId: null, depth: 0, kind: "total", group, amounts, total: amounts[0] + amounts[1], children: [] });

function pnl(): PnlLine[] {
  return [
    section("Income", "Income", [acct("/Income/Sales", "Sales", "Income", [1000, 1000])]),
    section("Cost of Sales", "COGS", [acct("/COS/Food", "Food Purchases TCK Delivered", "COGS", [300, 300])]),
    total("Gross Profit", "GrossProfit", [700, 700]),
    section("Expenses", "Expenses", [
      section("Dues and Subscriptions", "Expenses", [acct("/Exp/Dues/(own)", "Dues and Subscriptions", "Expenses", [50, 50], 2)], 1),
      acct("/Exp/Ads", "Advertising", "Expenses", [200, 200]),
    ]),
    total("Net Operating Income", "NetOperatingIncome", [450, 450]),
    total("Net Income", "NetIncome", [450, 450]),
  ];
}

const find = (ls: PnlLine[], name: string): PnlLine | undefined => {
  for (const l of ls) { if (l.name === name) return l; const c = find(l.children, name); if (c) return c; }
  return undefined;
};

describe("applyUnpostedEstimate", () => {
  it("adds unposted spend to its account by name and carries it up to the totals", () => {
    const r = applyUnpostedEstimate(months, pnl(), [
      { month: "2026-11", category: "Food Purchases  TCK Delivered", net: 100, count: 2 },
      { month: "2026-11", category: "Advertising", net: 40, count: 1 },
    ]);
    expect(find(r.lines, "Food Purchases TCK Delivered")!.amounts).toEqual([300, 400]);
    expect(find(r.lines, "Cost of Sales")!.amounts).toEqual([300, 400]);
    expect(find(r.lines, "Gross Profit")!.amounts).toEqual([700, 600]);
    expect(find(r.lines, "Expenses")!.amounts).toEqual([250, 290]);
    expect(find(r.lines, "Net Operating Income")!.amounts).toEqual([450, 310]);
    expect(find(r.lines, "Net Income")!.estimate).toEqual([0, -140]);
    expect(r.added).toBe(140);
  });

  it("finds a parent account's own line inside its section", () => {
    const r = applyUnpostedEstimate(months, pnl(), [{ month: "2026-10", category: "Dues and Subscriptions", net: 10, count: 1 }]);
    expect(find(r.lines, "Dues and Subscriptions")!.amounts).toEqual([60, 50]); // the section
    expect(find(r.lines, "Expenses")!.amounts[0]).toBe(260);
  });

  it("no matching account, or no category: its own 'Not posted yet' line under Expenses", () => {
    const r = applyUnpostedEstimate(months, pnl(), [
      { month: "2026-11", category: "Factory Equip non capital", net: 30, count: 1 },
      { month: "2026-11", category: null, net: 20, count: 1 },
    ]);
    expect(find(r.lines, "Not posted yet — Factory Equip non capital")!.amounts).toEqual([0, 30]);
    expect(find(r.lines, "Not posted yet — no category")!.amounts).toEqual([0, 20]);
    expect(find(r.lines, "Net Operating Income")!.amounts).toEqual([450, 400]);
    expect(r.unmatched.sort()).toEqual(["Factory Equip non capital", "no category"]);
  });

  it("leaves the original report untouched, and months outside the range alone", () => {
    const original = pnl();
    applyUnpostedEstimate(months, original, [{ month: "2026-11", category: "Advertising", net: 40, count: 1 }, { month: "2026-12", category: "Advertising", net: 99, count: 1 }]);
    expect(find(original, "Advertising")!.amounts).toEqual([200, 200]);
  });
});
