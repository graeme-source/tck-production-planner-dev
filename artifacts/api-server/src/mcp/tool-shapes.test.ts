import { describe, expect, it } from "vitest";
import { assertNoSecrets, balanceHeadline, balanceSheetLines, groupDays, monthEnd, monthsBetween, pnlRows, secretValues, type BucketTotals, type DayFigures } from "./tool-shapes";
import { cappedExpiry, consentCsp, isAllowedRedirect, hashSecret, newSecret, redirectWith } from "./oauth-rules";

// Graeme, 2 Dec 2026: the read-only MCP connector for Claude.
describe("month ranges", () => {
  it("lists months, rejects bad or too-long ranges", () => {
    expect(monthsBetween("2025-11", "2026-02", 24)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(monthsBetween("2026-03", "2026-01", 24)).toBeNull();
    expect(monthsBetween("2026-13", "2026-14", 24)).toBeNull();
    expect(monthsBetween("2024-01", "2026-12", 24)).toBeNull();
    expect(monthEnd("2026-02")).toBe("2026-02-28");
  });
});

describe("get_pnl shape", () => {
  const z = [0, 0];
  const t: BucketTotals = {
    income: [100000, 120000], food: [30000, 33000], packaging: [5000, 6000], courier: [8000, 9000], payment_fees: [2000, 2400],
    production_labour: [15000, 16000], other_cost_of_sales: z, advertising: [10000, 14000], overhead: [12000, 12000], below_line: [1000, 1000],
  };
  it("revenue, cost of sales, gross margin, labour, ads, overheads, net", () => {
    const r = pnlRows(["2026-10", "2026-11"], t);
    expect(r.months[0]).toMatchObject({ revenue: 100000, cost_of_sales: 60000, gross_profit: 40000, gross_margin_pct: 40, production_labour: 15000, ad_spend: 10000, overheads: 12000, net_profit: 17000 });
    expect(r.total.revenue).toBe(220000);
    expect(r.total.net_profit).toBe(17000 + (120000 - 66400 - 14000 - 12000 - 1000));
    expect(r.summary).toMatch(/^2026-10 to 2026-11: revenue £220,000, gross margin/);
  });
});

describe("balance sheet parsing", () => {
  it("keeps sections and accounts with their amounts", () => {
    const rows = [{ Header: { ColData: [{ value: "ASSETS" }] }, Rows: { Row: [
      { Header: { ColData: [{ value: "Current Assets" }] }, Rows: { Row: [{ ColData: [{ value: "Business Account" }, { value: "12345.678" }] }] }, Summary: { ColData: [{ value: "Total Current Assets" }, { value: "12345.68" }] } },
    ] }, Summary: { ColData: [{ value: "Total Assets" }, { value: "50000" }] } }];
    expect(balanceSheetLines(rows)).toEqual([
      { name: "ASSETS", depth: 0, amount: 50000 },
      { name: "Current Assets", depth: 1, amount: 12345.68 },
      { name: "Business Account", depth: 2, amount: 12345.68 },
    ]);
  });
});

describe("no secrets ever go out", () => {
  const secrets = secretValues({ KLAVIYO_API_KEY: "pk_live_abcdefghijklmnop", NODE_ENV: "production", SHORT_KEY: "x", SESSION_SECRET: "s3cr3t-session-value" });
  it("collects key/secret/token-named values", () => {
    expect(secrets).toEqual(["pk_live_abcdefghijklmnop", "s3cr3t-session-value"]);
  });
  it("refuses output containing one, or a credential pattern", () => {
    expect(() => assertNoSecrets('{"a":"pk_live_abcdefghijklmnop"}', secrets)).toThrow(/secret/);
    expect(() => assertNoSecrets('{"a":"Bearer abcdefghijklmnopqrstuvwxyz123"}', secrets)).toThrow(/credential/);
    expect(() => assertNoSecrets('{"a":"postgres://u:p@host/db"}', secrets)).toThrow(/credential/);
    expect(() => assertNoSecrets('{"revenue":1200}', secrets)).not.toThrow();
  });
});

describe("OAuth rules", () => {
  it("only Claude's callback in production; localhost too on a test server", () => {
    expect(isAllowedRedirect("https://claude.ai/api/mcp/auth_callback", { production: true })).toBe(true);
    expect(isAllowedRedirect("https://claude.com/api/mcp/auth_callback", { production: true })).toBe(true);
    expect(isAllowedRedirect("https://evil.example/cb", { production: true })).toBe(false);
    expect(isAllowedRedirect("http://claude.ai/api/mcp/auth_callback", { production: true })).toBe(false);
    expect(isAllowedRedirect("https://claude.ai.evil.example/cb", { production: true })).toBe(false);
    expect(isAllowedRedirect("http://localhost:6274/oauth/callback", { production: true })).toBe(false);
    expect(isAllowedRedirect("http://localhost:6274/oauth/callback", { production: false })).toBe(true);
  });
  it("secrets are random and stored hashed; redirects carry the code and state", () => {
    const a = newSecret();
    expect(a).not.toBe(newSecret());
    expect(hashSecret(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(redirectWith("https://claude.ai/api/mcp/auth_callback", { code: "c1", state: "s1", error: undefined }))
      .toBe("https://claude.ai/api/mcp/auth_callback?code=c1&state=s1");
  });
});

// Regression (2 Dec 2026): Allow created the code but the Planner's
// form-action 'self' stopped the browser going back to claude.ai.
describe("consent page policy", () => {
  it("lets the Allow form hand back to Claude, and nowhere else on live", () => {
    const live = consentCsp({ production: true });
    expect(live).toMatch(/form-action 'self' https:\/\/claude\.ai https:\/\/claude\.com/);
    expect(live).not.toContain("localhost");
    expect(live).toContain("frame-ancestors 'none'");
    expect(consentCsp({ production: false })).toContain("http://localhost:*");
  });
});

// Regressions from the first live run (2 Dec 2026): November came back as 30
// rows (one per day, each labelled 2026-11), and the UK balance sheet's
// headline read "n/a".
describe("days add up into months and weeks", () => {
  const day = (key: string, revenue: number, paid: number, spend: number | null, nc = 0): DayFigures => ({
    key, revenue, orders: paid, paidOrders: paid, newCustomerRevenue: nc, newCustomerPaidOrders: nc ? 1 : 0, returningOrders: nc ? paid - 1 : paid,
    subscriptionOrders: 0, subscriptionRevenue: 0, adSpend: spend, spendDaysRecorded: spend == null ? 0 : 1, spendDays: 1,
  });
  const days = [day("2026-11-01", 100, 2, 10, 40), day("2026-11-02", 300, 4, 20, 50), day("2026-12-01", 50, 1, null)];
  it("one row per month, ratios from the sums", () => {
    const m = groupDays(days, "month");
    expect(m.map(r => r.period)).toEqual(["2026-11", "2026-12"]);
    expect(m[0]).toMatchObject({ revenue: 400, paidOrders: 6, aov: 66.67, adSpend: 30, roasPercent: 300 });
    expect(m[1]).toMatchObject({ adSpend: null, roasPercent: null });
  });
  it("weeks start on Monday", () => {
    expect(groupDays(days, "week").map(r => r.period)).toEqual(["2026-10-26", "2026-11-02", "2026-11-30"]); // Sun 1 Nov is the end of a week
  });
});

describe("balance sheet headline in the UK layout", () => {
  it("reads net assets, net current assets, cash and creditors", () => {
    const h = balanceHeadline([
      { name: "Fixed Asset", depth: 0, amount: 252783.41 },
      { name: "Cash at bank and in hand", depth: 0, amount: -67317.01 },
      { name: "Net current assets", depth: 0, amount: 51806.58 },
      { name: "Creditors: amounts falling due within one year", depth: 0, amount: 87853.54 },
      { name: "Net current assets (liabilities)", depth: 0, amount: -36046.96 },
      { name: "Total net assets (liabilities)", depth: 0, amount: 186788.45 },
      { name: "Capital and Reserves", depth: 0, amount: 186788.45 },
    ]);
    expect(h).toMatchObject({ fixed_assets: 252783.41, cash_at_bank: -67317.01, net_current_assets: -36046.96, creditors_within_one_year: 87853.54, total_net_assets: 186788.45, capital_and_reserves: 186788.45 });
  });
});

describe("tokens never outlive their approval", () => {
  it("an access or refresh token stops at the approval's end", () => {
    const now = Date.parse("2026-12-02T08:00:00Z");
    const grantEnd = new Date(now + 20 * 60_000);
    expect(cappedExpiry(3600, grantEnd, now)).toEqual(grantEnd); // 1 h token, 20 min of approval left
    expect(cappedExpiry(600, grantEnd, now)).toEqual(new Date(now + 600_000));
  });
});

import { pnlAccountRows } from "./tool-shapes";

describe("the accounts behind the P&L totals (Graeme, 4 Dec 2026)", () => {
  const acc = (name: string, amounts: number[], over: Record<string, unknown> = {}) =>
    ({ name, group: "COGS", bucket: "food", amounts, total: amounts.reduce((t, n) => t + n, 0), isLeaf: true, ...over });
  it("lists each account with money in it, month by month, with its group", () => {
    const out = pnlAccountRows([acc("Ingredients", [100.004, 200]), acc("Courier", [50, 60], { bucket: "courier" })], 2);
    expect(out).toEqual([
      { account: "Ingredients", section: "COGS", grouped_as: "food", by_month: [100, 200], total: 300 },
      { account: "Courier", section: "COGS", grouped_as: "courier", by_month: [50, 60], total: 110 },
    ]);
  });
  it("leaves out parent headings and accounts with nothing in the period", () => {
    const out = pnlAccountRows([acc("Cost of sales", [150, 260], { isLeaf: false }), acc("Unused", [0, 0]), acc("Packaging", [0, 5])], 2);
    expect(out.map(a => a.account)).toEqual(["Packaging"]);
  });
});

import { prepTimeRows } from "./tool-shapes";

describe("prep time per recipe (Graeme, 6 Dec 2026)", () => {
  const recipe = (name: string, prepMinutes: number, over: Record<string, unknown> = {}) => ({
    name, category: "calzone", isDraft: false, onMenu: true, packsPerBatch: 5, prepMinutes, prepLabour: prepMinutes / 60 * 17.05,
    prepConfidence: "settling", timedItems: 1, totalItems: 2, lineMinutes: 3.04, lineLabour: 3.456,
    lines: [{ name: "Onions", minutes: prepMinutes, status: "timed", confidence: "settling", grams: 812.4, count: null, countUnit: null },
      { name: "Basil", minutes: null, status: "not_measured", confidence: null, grams: null, count: 2, countUnit: "bunch" }],
    ...over,
  });
  it("slowest to prep first, with each prep item and what a batch uses", () => {
    const out = prepTimeRows([recipe("Margherita", 4.26), recipe("Meat Feast", 11.04)], []);
    expect(out.recipes.map(r => r.recipe)).toEqual(["Meat Feast", "Margherita"]);
    expect(out.recipes[1]).toMatchObject({ prep_minutes_per_batch: 4.3, prep_labour_per_batch: 1.21, prep_items_timed: 1, prep_items_total: 2 });
    expect(out.recipes[1]!.items).toEqual([
      { item: "Onions", minutes: 4.3, status: "timed", confidence: "settling", per_batch: "812 g" },
      { item: "Basil", minutes: null, status: "not_measured", confidence: null, per_batch: "2 bunch" },
    ]);
  });
  it("leaves out drafts and recipes with nothing to prep", () => {
    const out = prepTimeRows([recipe("Draft", 5, { isDraft: true }), recipe("Dip", 0, { totalItems: 0, lines: [] }), recipe("Margherita", 4)], []);
    expect(out.recipes.map(r => r.recipe)).toEqual(["Margherita"]);
  });
});
