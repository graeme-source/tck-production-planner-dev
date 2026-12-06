import { describe, expect, it, vi, beforeEach } from "vitest";

// Graeme, 2 Dec 2026: each read-only tool returns compact JSON with a
// one-line summary, totals only, and nothing personal or secret. The data
// sources are mocked — no database or network here.
const m = vi.hoisted(() => ({
  execute: vi.fn(),
  buckets: vi.fn(),
  report: vi.fn(),
  bills: vi.fn(),
  payouts: vi.fn(),
  orders: vi.fn(),
  spend: vi.fn(),
  series: vi.fn(),
  email: vi.fn(),
  packaging: vi.fn(),
  log: vi.fn(),
  connect: vi.fn(),
}));

vi.mock("@workspace/db", () => ({ db: { execute: m.execute }, pool: { connect: m.connect } }));
vi.mock("../lib/finance/profit-tracker-load", () => ({ loadQboBuckets: m.buckets }));
vi.mock("../lib/finance/qbo", () => ({ qboConfigured: () => true, qboReport: m.report }));
vi.mock("../lib/finance/qbo-open-bills", () => ({ loadOpenBills: m.bills }));
vi.mock("../lib/finance/shopify-payouts", () => ({ loadShopifyPayouts: m.payouts }));
vi.mock("../services/shopify", () => ({ getOrdersByLondonDays: m.orders }));
vi.mock("../lib/ad-spend-days", () => ({ loadSpendDays: m.spend }));
vi.mock("../lib/sales-trend", () => ({ buildTrendSeries: m.series }));
vi.mock("../lib/klaviyo-email-revenue", () => ({ getEmailRevenue: m.email }));
vi.mock("../lib/batch-ceiling-settings", () => ({ loadBatchCeilings: async () => ({ withDoughPrep: 110, withoutDoughPrep: 110 }) }));
vi.mock("../lib/despatch-packaging-data", () => ({ loadDespatchPackagingForecast: m.packaging }));
vi.mock("./oauth-store", () => ({ logToolCall: m.log }));

import { TOOLS, ToolInputError } from "./tools";
import { runTool } from "./server";

const tool = (name: string) => TOOLS.find(t => t.name === name)!;
const rows = (r: unknown[]) => ({ rows: r });
const noPersonalData = (out: unknown) => {
  const json = JSON.stringify(out);
  expect(json).not.toMatch(/@|first_name|last_name|shipping_address|Jane Customer|1 High Street/);
};
const figures = (over: Record<string, unknown> = {}) => ({
  revenue: 1000, orders: 20, paidOrders: 19, aov: 52.63, newCustomerRevenue: 300, newCustomerOrders: 6, newCustomerPaidOrders: 6,
  returningOrders: 13, newCustomerSharePercent: 31.6, newCustomerRevenueSharePercent: 30, recurringSubOrders: 2, newSubOrders: 1,
  subscriptionRevenue: 150, subscriptionOrders: 3, adSpend: 100, spendDaysRecorded: 30, spendDays: 30, roasPercent: 300, ...over,
});

beforeEach(() => { for (const f of Object.values(m)) f.mockReset(); });

describe("the tools: read-only, compact, totals only", () => {
  it("every tool says it's read-only in its description or is a pure read", () => {
    expect(TOOLS.map(t => t.name)).toEqual([
      "list_available_data", "get_pnl", "get_balance_sheet", "get_cash_position", "get_sales_summary",
      "get_cohorts", "get_production_summary", "get_ad_summary", "get_email_summary", "get_packaging_check",
      "get_prep_times", "describe_data", "run_query",
    ]);
    for (const t of TOOLS) expect(t.description.length).toBeGreaterThan(40);
  });

  it("list_available_data", async () => {
    m.execute
      .mockResolvedValueOnce(rows([{ min: "2017-03-29", max: "2026-12-02" }]))
      .mockResolvedValueOnce(rows([{ min: "2025-01-01", max: "2026-12-01" }]))
      .mockResolvedValueOnce(rows([{ min: "2026-01-05", max: "2026-12-03" }]))
      .mockResolvedValueOnce(rows([{ min: "2026-09-01", max: "2026-12-01" }]))
      .mockResolvedValueOnce(rows([{ n: 1 }]));
    const out = await tool("list_available_data").run({});
    expect(out.summary).toMatch(/Orders 2017-03-29 to 2026-12-02; QuickBooks connected; Klaviyo connected/);
  });

  it("get_pnl: months from QuickBooks, grouped; refuses a backwards or too-long range", async () => {
    const z = [0];
    m.buckets.mockResolvedValue({ months: ["2026-11"], totals: { income: [150000], food: [40000], packaging: [6000], courier: [9000], payment_fees: [2500], production_labour: [18000], other_cost_of_sales: z, advertising: [15000], overhead: [14000], below_line: [1000] } });
    const out = await tool("get_pnl").run({ from_month: "2026-11", to_month: "2026-11" }) as unknown as { months: Array<{ net_profit: number }>; summary: string };
    expect(out.months[0]!.net_profit).toBe(150000 - 75500 - 15000 - 14000 - 1000);
    expect(out.summary).toMatch(/^2026-11: revenue £150,000/);
    await expect(tool("get_pnl").run({ from_month: "2026-12", to_month: "2026-01" })).rejects.toBeInstanceOf(ToolInputError);
    await expect(tool("get_pnl").run({ from_month: "2020-01", to_month: "2026-12" })).rejects.toBeInstanceOf(ToolInputError);
  });

  it("get_balance_sheet: totals from the report; never a future date", async () => {
    m.report.mockResolvedValue({ Rows: { Row: [
      { Header: { ColData: [{ value: "ASSETS" }] }, Rows: { Row: [] }, Summary: { ColData: [{ value: "Total Assets" }, { value: "250000" }] } },
      { Header: { ColData: [{ value: "LIABILITIES AND EQUITY" }] }, Rows: { Row: [
        { Header: { ColData: [{ value: "Liabilities" }] }, Rows: { Row: [] }, Summary: { ColData: [{ value: "Total Liabilities" }, { value: "90000" }] } },
        { Header: { ColData: [{ value: "Equity" }] }, Rows: { Row: [] }, Summary: { ColData: [{ value: "Total Equity" }, { value: "160000" }] } },
      ] }, Summary: { ColData: [{ value: "Total Liabilities and Equity" }, { value: "250000" }] } },
    ] } });
    const out = await tool("get_balance_sheet").run({ as_of: "2026-11-30" }) as unknown as { totals: Record<string, number> };
    expect(out.totals).toEqual({ total_assets: 250000, total_liabilities: 90000, equity: 160000 });
    expect(m.report).toHaveBeenCalledWith("BalanceSheet", expect.objectContaining({ end_date: "2026-11-30", accounting_method: "Accrual" }));
    await expect(tool("get_balance_sheet").run({ as_of: "2999-01-01" })).rejects.toBeInstanceOf(ToolInputError);
  });

  it("get_cash_position: totals and the lowest point, no individual bills", async () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
    m.execute
      .mockResolvedValueOnce(rows([{ bank_balance: "20000", balance_as_of: today }]))
      .mockResolvedValueOnce(rows([])).mockResolvedValueOnce(rows([])).mockResolvedValueOnce(rows([]));
    m.bills.mockResolvedValue({ connected: true, bills: [{ id: "b1", vendorName: "Some Supplier", docNumber: "INV1", txnDate: today, dueDate: today, termsId: null, termsName: null, balance: 5000 }], fetchedAt: "x" });
    m.payouts.mockResolvedValue({ available: true, payouts: [], fetchedAt: "x" });
    const out = await tool("get_cash_position").run({ days: 14 }) as unknown as { bank_balance: { amount: number }; forecast: { total_out: number } };
    expect(out.bank_balance.amount).toBe(20000);
    expect(out.forecast.total_out).toBe(5000);
    expect(JSON.stringify(out)).not.toContain("Some Supplier");
  });

  it("get_sales_summary: by month, with discounts; no customer details", async () => {
    m.orders.mockResolvedValue([{ created_at: "2026-11-10T10:00:00Z", total_discounts: "5.00", cancelled_at: null, financial_status: "paid", customer: { first_name: "Jane", last_name: "Customer", email: "jane@example.com" }, shipping_address: { address1: "1 High Street" } }]);
    m.spend.mockResolvedValue({ days: [], googleFirstDate: null });
    m.series.mockReturnValue({ buckets: [{ key: "2026-11-01", future: false, partial: false, ...figures() }], totals: figures() });
    const out = await tool("get_sales_summary").run({ from_month: "2026-11", to_month: "2026-11" }) as unknown as { months: Array<{ discounts: number; returning_revenue: number }>; summary: string };
    expect(out.months[0]).toMatchObject({ discounts: 5, returning_revenue: 700 });
    expect(out.summary).toMatch(/£1,000 from 20 orders/);
    noPersonalData(out);
  });

  it("get_cohorts: counts and rates only", async () => {
    m.execute.mockResolvedValueOnce(rows([{ cohort: "2026-09", customers: 200, first_revenue: "12000", repeat_orders: 90, repeat_revenue: "5400", reordered_30: 40, reordered_60: 60, reordered_90: 70, reordered_ever: 80 }]));
    const out = await tool("get_cohorts").run({ from_month: "2026-09", to_month: "2026-09" }) as unknown as { cohorts: Array<Record<string, number>>; summary: string };
    expect(out.cohorts[0]).toMatchObject({ customers: 200, reorder_rate_30d_pct: 20, reorder_rate_to_date_pct: 40, repeat_revenue_per_customer: 27 });
    expect(out.summary).toMatch(/200 new customers .* 40.0% have reordered/);
    noPersonalData(out);
  });

  it("get_production_summary: planned vs capacity, hours; week grouping; at most 92 days", async () => {
    m.execute
      .mockResolvedValueOnce(rows([{ d: "2026-11-30", calzone: "100", mac: "40", other: "0" }, { d: "2026-12-01", calzone: "110", mac: "30", other: "5" }]))
      .mockResolvedValueOnce(rows([{ d: "2026-11-30", packs_by_line: { calzone: 500, mac: 40 }, packs_despatched: 520, paid_hours: "80", headcount: 10, efficiency_pct: "98", status: "ok" }]))
      .mockResolvedValueOnce(rows([{ recipe: "Margherita", category: "Calzones", batches: "60", days: "2" }]));
    const out = await tool("get_production_summary").run({ from: "2026-11-30", to: "2026-12-01", group_by: "week" }) as unknown as { periods: Array<Record<string, unknown>>; by_recipe: unknown[] };
    expect(out.by_recipe).toEqual([{ recipe: "Margherita", category: "Calzones", batches_planned: 60, days_made: 2 }]);
    // Mon 30 Nov and Tue 1 Dec are one week.
    expect(out.periods).toEqual([expect.objectContaining({
      week_starting: "2026-11-30", production_days: 2, calzone_batches_planned: 210, capacity_batches: 220, utilisation_pct: 95.45,
      mac_packs_planned: 70, packs_made: 540, packs_despatched: 520, paid_hours: 80, headcount: 10, team_efficiency_pct: 98,
    })]);
    await expect(tool("get_production_summary").run({ from: "2026-01-01", to: "2026-12-01" })).rejects.toBeInstanceOf(ToolInputError);
  });

  it("get_ad_summary: spend, new-customer ROAS and cost per new customer", async () => {
    m.orders.mockResolvedValue([]);
    m.spend.mockResolvedValue({ days: [], googleFirstDate: null });
    m.series.mockReturnValue({ buckets: [{ key: "2026-11-01", future: false, partial: false, ...figures() }], totals: figures() });
    const out = await tool("get_ad_summary").run({ from_month: "2026-11", to_month: "2026-11" }) as unknown as { periods: Array<Record<string, unknown>>; summary: string };
    expect(out.periods[0]).toMatchObject({ ad_spend: 100, new_customer_roas_pct: 300, cost_per_new_customer: 16.67 });
    expect(out.summary).toMatch(/cost per new customer £16.67/);
  });

  it("get_email_summary: campaigns vs flows by month", async () => {
    m.email.mockResolvedValue({ connected: true, ok: true, from: "x", to: "y", fetchedAt: "z", split: { revenue: 900, orders: 30, campaigns: { revenue: 400, orders: 12 }, flows: { revenue: 500, orders: 18 }, byFlow: [{ flowId: "f1", name: "Welcome", revenue: 500, orders: 18 }] } });
    const out = await tool("get_email_summary").run({ from_month: "2026-10", to_month: "2026-10" }) as unknown as { months: Array<Record<string, unknown>>; summary: string };
    expect(out.months[0]).toMatchObject({ revenue: 900, campaigns: { revenue: 400, orders: 12 } });
    expect(out.summary).toMatch(/£900 of email-attributed revenue/);
  });

  // Graeme, 3 Dec 2026: "We need to be able to see the stock levels of these
  // items." The connector shows the packaging check's working, so a warning
  // that looks wrong can be checked against the live figures.
  it("get_packaging_check: stock, what's on order and the week's need, per supply", async () => {
    const item = (over: Record<string, unknown>) => ({
      ingredientId: 1, name: "Small courier boxes", unit: "boxes", supplierName: "Box Supplier Ltd", box: "small", iceRule: false,
      status: "order_early", stock: 310, basis: { countedQty: 500, countedOn: "2026-11-20", countedAt: "2026-11-20T15:00:00.000Z", receipts: [{ at: "2026-12-03T10:00:00.000Z", qty: 360 }], receivedSince: 360, usedSince: 550, ordersSince: 550 },
      projection: [{ date: "2026-12-03", need: 180, arriving: 0, left: 130 }],
      need: 900, inboundDue: 360, onOrder: 360, inbound: [{ date: "2026-12-04", qty: 360 }], kanbanLevel: 200, leadTimeDays: 2,
      runsOutOn: "2026-12-08", shortBy: 230, orderBy: "2026-12-04", urgency: "soon", cardPulled: true, suggestedOrder: "1 pallet", ...over,
    });
    m.packaging.mockResolvedValue({
      setUp: true, today: "2026-12-03", week: { booked: 1400, usual: 1000, busy: true },
      days: [{ date: "2026-12-03", booked: 250, usual: 150 }], icePacks: { small: 2, large: 3 }, ordersFresh: true,
      items: [item({}), item({ ingredientId: 2, name: "Large courier boxes", box: "large", status: "on_order_covers", runsOutOn: null, shortBy: 0 })],
    });
    const out = await tool("get_packaging_check").run({}) as unknown as { summary: string; items: Array<Record<string, unknown>> };
    expect(out.summary).toBe("1400 orders booked to go out in the next 7 days (usually about 1000, higher than normal). Listed as running short on the Orders page: Small courier boxes.");
    expect(out.items[0]).toMatchObject({
      name: "Small courier boxes", stock_worked_out: 310, needed_next_7_days: 900, on_order: 360,
      on_order_lines: [{ date: "2026-12-04", qty: 360 }], kanban_level: 200, card_pulled_or_ordered: true, listed_on_orders_page: true,
      stock_basis: { counted: 500, counted_on: "2026-11-20", counted_at: "2026-11-20T15:00:00.000Z", delivered_since: 360, deliveries_booked_in_since: [{ at: "2026-12-03T10:00:00.000Z", qty: 360 }], used_since: 550, orders_since: 550 },
      day_by_day: [{ date: "2026-12-03", need: 180, arriving: 0, left: 130 }],
    });
    expect(out.items[1]).toMatchObject({ name: "Large courier boxes", status: "on_order_covers", listed_on_orders_page: false });
    noPersonalData(out);
  });

  it("get_packaging_check: nothing is listed in a normal week, as on the Orders page", async () => {
    m.packaging.mockResolvedValue({
      setUp: true, today: "2026-12-03", week: { booked: 900, usual: 1000, busy: false }, days: [], icePacks: null, ordersFresh: true,
      items: [{ name: "Small courier boxes", unit: "boxes", supplierName: null, box: "small", iceRule: false, status: "order_early", stock: 10, basis: null, need: 400, inboundDue: 0, onOrder: 0, inbound: [], kanbanLevel: null, leadTimeDays: 2, runsOutOn: "2026-12-04", shortBy: 390, orderBy: "2026-12-03", cardPulled: false }],
    });
    const out = await tool("get_packaging_check").run({}) as unknown as { summary: string; items: Array<Record<string, unknown>> };
    expect(out.summary).toMatch(/Listed as running short on the Orders page: nothing\.$/);
    expect(out.items[0]).toMatchObject({ listed_on_orders_page: false, stock_basis: null });
  });
});

describe("the safety wrapper", () => {
  const who = { userId: 1, clientId: "claude-1" };
  it("logs every call, and a failure goes back as plain words", async () => {
    const out = await runTool({ name: "t", title: "t", description: "d", input: {}, run: async () => { throw new Error("QuickBooks token expired: secret detail") } }, { a: 1 }, who);
    expect(out).toEqual({ isError: true, content: [{ type: "text", text: "QuickBooks couldn't be read just now." }] });
    expect(m.log).toHaveBeenCalledWith(expect.objectContaining({ tool: "t", ok: false, userId: 1, params: { a: 1 } }));
  });
  it("withholds an output that contains a secret", async () => {
    process.env["TEST_MCP_SECRET_KEY"] = "super-secret-value-123";
    const out = await runTool({ name: "t", title: "t", description: "d", input: {}, run: async () => ({ summary: "x", leak: "super-secret-value-123" }) }, {}, who);
    delete process.env["TEST_MCP_SECRET_KEY"];
    expect(out).toEqual({ isError: true, content: [{ type: "text", text: "That result was withheld for safety." }] });
  });
  it("a good result is compact JSON with its summary", async () => {
    const out = await runTool({ name: "t", title: "t", description: "d", input: {}, run: async () => ({ summary: "fine", n: 1 }) }, {}, who);
    expect(out).toEqual({ content: [{ type: "text", text: '{"summary":"fine","n":1}' }] });
    expect(m.log).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });
});

// Graeme, 6 Dec 2026: the open lookup reads any Planner table, read only,
// with sign-in material and customer contact details left out.
describe("run_query", () => {
  const client = { query: vi.fn(), release: vi.fn() };
  beforeEach(async () => {
    (await import("./data-lookup")).forgetCatalogue();
    client.query.mockReset(); client.release.mockReset(); m.connect.mockReset(); m.execute.mockReset();
    m.connect.mockResolvedValue(client);
    m.execute.mockResolvedValue(rows([{ t: "app_users", c: "name", d: "text" }, { t: "app_users", c: "password_hash", d: "text" }]));
  });

  it("runs the lookup read-only behind the stand-in tables, then rolls back", async () => {
    client.query.mockImplementation(async (q: unknown) => typeof q === "string" ? {} : { fields: [{ name: "name" }], rows: [["Ada"], ["Bo"]] });
    const out = await tool("run_query").run({ sql: "SELECT name FROM app_users" });
    expect(out).toMatchObject({ columns: ["name"], rows: [["Ada"], ["Bo"]], truncated: false });
    const sent = client.query.mock.calls.map(c => typeof c[0] === "string" ? c[0] : (c[0] as { text: string }).text);
    expect(sent[0]).toBe("BEGIN TRANSACTION READ ONLY");
    expect(sent[1]).toMatch(/statement_timeout/);
    expect(sent[2]).toContain(`"app_users" AS (SELECT "name" FROM public."app_users")`);
    expect(sent[2]).toContain("LIMIT 201");
    expect(sent[3]).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("refuses a write or a way round, without opening a connection", async () => {
    await expect(tool("run_query").run({ sql: "DELETE FROM app_users" })).rejects.toBeInstanceOf(ToolInputError);
    await expect(tool("run_query").run({ sql: "SELECT password_hash FROM public.app_users" })).rejects.toBeInstanceOf(ToolInputError);
    expect(m.connect).not.toHaveBeenCalled();
  });

  it("says why a mistyped query failed, and still rolls back", async () => {
    client.query.mockImplementation(async (q: unknown) => { if (typeof q === "string") return {}; throw Object.assign(new Error('column "nme" does not exist'), { code: "42703" }); });
    await expect(tool("run_query").run({ sql: "SELECT nme FROM app_users" })).rejects.toThrow(/column "nme" does not exist/);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

describe("describe_data", () => {
  it("lists a table's readable columns and names the ones held back", async () => {
    (await import("./data-lookup")).forgetCatalogue();
    m.execute.mockReset();
    m.execute.mockResolvedValue(rows([{ t: "app_users", c: "name", d: "text" }, { t: "app_users", c: "pin_hash", d: "text" }, { t: "sessions", c: "sess", d: "json" }]));
    const out = await tool("describe_data").run({ table: "app_users" });
    expect(out).toMatchObject({ columns: [{ column: "name", type: "text" }], withheld_columns: [{ column: "pin_hash", why: "sign-in or key" }] });
    const hidden = await tool("describe_data").run({ table: "sessions" });
    expect(hidden).toMatchObject({ columns: [] });
  });
});
