/**
 * The MCP connector's tool outputs (Graeme, 2 Dec 2026) — pure, tested.
 * Compact JSON, money to the penny, a one-line plain summary, and a last
 * check that no secret ever leaves. Objective I.
 */

export const round2 = (n: number) => Math.round(n * 100) / 100;
const gbp = (n: number) => `£${Math.round(n).toLocaleString("en-GB")}`;
const pct1 = (n: number | null) => (n == null ? "n/a" : `${n.toFixed(1)}%`);

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "2026-01".."2026-03" → ["2026-01","2026-02","2026-03"]; null when invalid or over `max`. */
export function monthsBetween(from: string, to: string, max: number): string[] | null {
  if (!MONTH.test(from) || !MONTH.test(to) || from > to) return null;
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number) as [number, number];
  for (;;) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push(key);
    if (key === to) return out;
    if (out.length >= max) return null;
    m++; if (m > 12) { m = 1; y++; }
  }
}

export const monthStart = (m: string) => `${m}-01`;
export function monthEnd(m: string): string {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
}

// ── P&L ────────────────────────────────────────────────────────────────────

/** The profit tracker's buckets (lib/finance/profit-tracker.ts), per month. */
export interface BucketTotals {
  income: number[]; food: number[]; packaging: number[]; courier: number[]; payment_fees: number[];
  production_labour: number[]; other_cost_of_sales: number[]; advertising: number[]; overhead: number[]; below_line: number[];
}

export interface PnlMonthRow {
  month: string;
  revenue: number;
  cost_of_sales: number;
  gross_profit: number;
  gross_margin_pct: number | null;
  production_labour: number;
  ad_spend: number;
  overheads: number;
  other_below_line: number;
  net_profit: number;
  net_margin_pct: number | null;
}

export function pnlRows(months: readonly string[], t: BucketTotals): { months: PnlMonthRow[]; total: Omit<PnlMonthRow, "month">; summary: string } {
  const at = (xs: number[], i: number) => xs[i] ?? 0;
  const row = (i: number): Omit<PnlMonthRow, "month"> => {
    const revenue = at(t.income, i);
    const labour = at(t.production_labour, i);
    const cos = at(t.food, i) + at(t.packaging, i) + at(t.courier, i) + at(t.payment_fees, i) + labour + at(t.other_cost_of_sales, i);
    const gross = revenue - cos;
    const ads = at(t.advertising, i);
    const overheads = at(t.overhead, i);
    const below = at(t.below_line, i);
    const net = gross - ads - overheads - below;
    return {
      revenue: round2(revenue), cost_of_sales: round2(cos), gross_profit: round2(gross),
      gross_margin_pct: revenue ? round2((gross / revenue) * 100) : null,
      production_labour: round2(labour), ad_spend: round2(ads), overheads: round2(overheads),
      other_below_line: round2(below), net_profit: round2(net), net_margin_pct: revenue ? round2((net / revenue) * 100) : null,
    };
  };
  const rows = months.map((m, i) => ({ month: m, ...row(i) }));
  const sum = (k: keyof Omit<PnlMonthRow, "month" | "gross_margin_pct" | "net_margin_pct">) => round2(rows.reduce((s, r) => s + r[k], 0));
  const revenue = sum("revenue");
  const gross = sum("gross_profit");
  const net = sum("net_profit");
  const total = {
    revenue, cost_of_sales: sum("cost_of_sales"), gross_profit: gross, gross_margin_pct: revenue ? round2((gross / revenue) * 100) : null,
    production_labour: sum("production_labour"), ad_spend: sum("ad_spend"), overheads: sum("overheads"),
    other_below_line: sum("other_below_line"), net_profit: net, net_margin_pct: revenue ? round2((net / revenue) * 100) : null,
  };
  const span = months.length === 1 ? months[0] : `${months[0]} to ${months[months.length - 1]}`;
  const summary = `${span}: revenue ${gbp(revenue)}, gross margin ${pct1(total.gross_margin_pct)}, net profit ${gbp(net)} (${pct1(total.net_margin_pct)}).`;
  return { months: rows, total, summary };
}

/** One QuickBooks account line as the profit tracker reads it. */
export interface PnlAccountIn { name: string; group: string | null; bucket: string; amounts: number[]; total: number; isLeaf: boolean }
export interface PnlAccountRow { account: string; section: string | null; grouped_as: string; by_month: number[]; total: number }

/**
 * The accounts behind the P&L totals (Graeme, 4 Dec 2026: "look at the P&L
 * expanded breakdown of cost of goods" — the totals alone couldn't say which
 * cost line a margin gap sits in). Only accounts that carry money (leaves),
 * and only those with something in the period; biggest first within the
 * order QuickBooks lists its sections.
 */
export function pnlAccountRows(accounts: readonly PnlAccountIn[], monthCount: number): PnlAccountRow[] {
  return accounts
    .filter(a => a.isLeaf && a.amounts.slice(0, monthCount).some(n => Math.abs(n) >= 0.005))
    .map(a => ({
      account: a.name, section: a.group, grouped_as: a.bucket,
      by_month: Array.from({ length: monthCount }, (_, i) => round2(a.amounts[i] ?? 0)),
      total: round2(a.amounts.slice(0, monthCount).reduce((t, n) => t + n, 0)),
    }));
}

// ── Prep time per recipe ───────────────────────────────────────────────────

export interface PrepRecipeIn {
  name: string; category: string | null; isDraft: boolean; onMenu: boolean; packsPerBatch: number;
  prepMinutes: number; prepLabour: number; prepConfidence: string | null; timedItems: number; totalItems: number;
  lineMinutes: number | null; lineLabour: number | null;
  lines: Array<{ name: string; minutes: number | null; status: string; confidence: string | null; grams: number | null; count: number | null; countUnit: string | null }>;
}
export interface PrepItemIn {
  name: string; sessions: number; medianMinutes: number | null; minutesPerKg: number | null; minutesPerCount: number | null;
  countUnit: string | null; confidence: string; days: number; usedByRecipes: number; quickCompletions: number; unopenedCompletions: number;
}

/**
 * Prep minutes and prep labour per batch of each recipe, from the timings
 * recorded on the prep stations (Graeme, 6 Dec 2026: "how different it is to
 * prep the calzone from the Margherita, across all the recipes"). Live
 * recipes only, slowest to prep first, each with its prep items so the
 * difference can be traced. No names of people — counts only.
 */
export function prepTimeRows(recipes: readonly PrepRecipeIn[], items: readonly PrepItemIn[]) {
  const r1 = (n: number | null) => (n == null ? null : Math.round(n * 10) / 10);
  const live = recipes.filter(r => !r.isDraft && r.totalItems > 0);
  return {
    recipes: [...live].sort((a, b) => b.prepMinutes - a.prepMinutes || a.name.localeCompare(b.name)).map(r => ({
      recipe: r.name, category: r.category, on_menu: r.onMenu, packs_per_batch: r.packsPerBatch,
      prep_minutes_per_batch: r1(r.prepMinutes), prep_labour_per_batch: round2(r.prepLabour),
      prep_items_timed: r.timedItems, prep_items_total: r.totalItems, confidence: r.prepConfidence,
      line_minutes_per_batch: r1(r.lineMinutes), line_labour_per_batch: r.lineLabour == null ? null : round2(r.lineLabour),
      items: r.lines.map(l => ({
        item: l.name, minutes: r1(l.minutes), status: l.status, confidence: l.confidence,
        per_batch: l.grams != null ? `${Math.round(l.grams)} g` : l.count != null ? `${r1(l.count)} ${l.countUnit ?? ""}`.trim() : null,
      })),
    })),
    items: [...items].sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name)).map(i => ({
      item: i.name, timed_sessions: i.sessions, days: i.days, median_minutes: r1(i.medianMinutes),
      minutes_per_kg: i.minutesPerKg == null ? null : round2(i.minutesPerKg),
      minutes_per_count: i.minutesPerCount == null ? null : round2(i.minutesPerCount), count_unit: i.countUnit,
      confidence: i.confidence, used_by_recipes: i.usedByRecipes,
      quick_ticks: i.quickCompletions, ticked_without_timing: i.unopenedCompletions,
    })),
  };
}

// ── Balance sheet ──────────────────────────────────────────────────────────

interface ColData { value?: string }
export interface ReportRow { type?: string; group?: string; ColData?: ColData[]; Header?: { ColData?: ColData[] }; Rows?: { Row?: ReportRow[] }; Summary?: { ColData?: ColData[] } }

export interface BalanceLine { name: string; depth: number; amount: number }

/** QuickBooks' Balance Sheet report → its sections and accounts, to `maxDepth`. */
export function balanceSheetLines(rows: readonly ReportRow[] | undefined, maxDepth = 3): BalanceLine[] {
  const out: BalanceLine[] = [];
  const num = (v?: string) => { const n = Number(v ?? ""); return Number.isFinite(n) ? round2(n) : 0; };
  const walk = (rs: readonly ReportRow[], depth: number) => {
    for (const r of rs) {
      if (r.Header || r.Summary) {
        const name = r.Header?.ColData?.[0]?.value ?? r.Summary?.ColData?.[0]?.value ?? "";
        if (depth <= maxDepth && name) out.push({ name, depth, amount: num(r.Summary?.ColData?.[1]?.value) });
        if (r.Rows?.Row) walk(r.Rows.Row, depth + 1);
      } else if (r.ColData && depth <= maxDepth) {
        const name = r.ColData[0]?.value ?? "";
        if (name) out.push({ name, depth, amount: num(r.ColData[1]?.value) });
      }
    }
  };
  walk(rows ?? [], 0);
  return out;
}

// ── Safety: no secrets out ─────────────────────────────────────────────────

/** Environment values worth guarding: anything named like a key, secret,
 *  token or password, long enough to be a real one. */
export function secretValues(env: Record<string, string | undefined>): string[] {
  return Object.entries(env)
    .filter(([k, v]) => /KEY|SECRET|TOKEN|PASSWORD|PASS\b|CREDENTIAL|DATABASE_URL/i.test(k) && typeof v === "string" && v.length >= 12)
    .map(([, v]) => v as string);
}

/** Throws if the JSON going out contains a secret value or a credential-looking string. */
export function assertNoSecrets(json: string, secrets: readonly string[]): void {
  for (const s of secrets) if (s && json.includes(s)) throw new Error("Refused: the output contained a secret");
  if (/\b(Bearer\s+[A-Za-z0-9._-]{20,}|sk-[A-Za-z0-9_-]{20,}|shpat_[A-Za-z0-9]{20,}|postgres(ql)?:\/\/[^\s"]+@)/.test(json)) {
    throw new Error("Refused: the output looked like it contained a credential");
  }
}

/** Shared money/percent words for summaries. */
export const words = { gbp, pct1 };

// ── Sales / ads: daily buckets added up into months or weeks ───────────────

/** The additive parts of a sales-trend bucket (lib/sales-trend.ts TrendFigures). */
export interface DayFigures {
  key: string; // London date the bucket starts, YYYY-MM-DD
  partial?: boolean;
  revenue: number; orders: number; paidOrders: number;
  newCustomerRevenue: number; newCustomerPaidOrders: number; returningOrders: number;
  subscriptionOrders: number; subscriptionRevenue: number;
  adSpend: number | null; spendDaysRecorded: number; spendDays: number;
}

export interface PeriodFigures {
  period: string; partial: boolean;
  revenue: number; orders: number; paidOrders: number; aov: number | null;
  newCustomerRevenue: number; newCustomerPaidOrders: number; returningOrders: number;
  subscriptionOrders: number; subscriptionRevenue: number;
  adSpend: number | null; spendDaysRecorded: number; spendDays: number;
  /** New-customer revenue ÷ spend as a whole %, only when every day has a spend figure. */
  roasPercent: number | null;
}

export const mondayOf = (d: string) => {
  const dt = new Date(`${d}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7));
  return dt.toISOString().slice(0, 10);
};

/** Days → months ("YYYY-MM") or Monday-starting weeks, in order. Ratios are
 *  worked out again from the sums, never averaged. */
export function groupDays(days: readonly DayFigures[], by: "month" | "week"): PeriodFigures[] {
  const out = new Map<string, PeriodFigures>();
  for (const d of days) {
    const period = by === "month" ? d.key.slice(0, 7) : mondayOf(d.key);
    const p = out.get(period) ?? {
      period, partial: false, revenue: 0, orders: 0, paidOrders: 0, aov: null, newCustomerRevenue: 0, newCustomerPaidOrders: 0,
      returningOrders: 0, subscriptionOrders: 0, subscriptionRevenue: 0, adSpend: null, spendDaysRecorded: 0, spendDays: 0, roasPercent: null,
    };
    p.partial = p.partial || !!d.partial;
    p.revenue += d.revenue; p.orders += d.orders; p.paidOrders += d.paidOrders;
    p.newCustomerRevenue += d.newCustomerRevenue; p.newCustomerPaidOrders += d.newCustomerPaidOrders; p.returningOrders += d.returningOrders;
    p.subscriptionOrders += d.subscriptionOrders; p.subscriptionRevenue += d.subscriptionRevenue;
    if (d.adSpend != null) p.adSpend = (p.adSpend ?? 0) + d.adSpend;
    p.spendDaysRecorded += d.spendDaysRecorded; p.spendDays += d.spendDays;
    out.set(period, p);
  }
  return [...out.values()].sort((a, b) => a.period.localeCompare(b.period)).map(p => ({
    ...p,
    revenue: round2(p.revenue), newCustomerRevenue: round2(p.newCustomerRevenue), subscriptionRevenue: round2(p.subscriptionRevenue),
    adSpend: p.adSpend == null ? null : round2(p.adSpend),
    aov: p.paidOrders > 0 ? round2(p.revenue / p.paidOrders) : null,
    roasPercent: p.adSpend != null && p.adSpend > 0 && p.spendDaysRecorded === p.spendDays ? Math.round((p.newCustomerRevenue / p.adSpend) * 100) : null,
  }));
}

// ── Balance sheet headline (UK or US layout) ───────────────────────────────

export function balanceHeadline(lines: readonly BalanceLine[]): Record<string, number | null> {
  const top = lines.filter(l => l.depth === 0);
  const find = (re: RegExp) => top.find(l => re.test(l.name.trim()))?.amount ?? null;
  // The US layout nests Liabilities and Equity one level down.
  const anyDepth = (re: RegExp) => lines.find(l => re.test(l.name.trim()))?.amount ?? null;
  return {
    fixed_assets: find(/^fixed assets?$/i),
    cash_at_bank: find(/^cash at bank/i),
    debtors: find(/^debtors$/i),
    net_current_assets: find(/^net current assets \(liabilities\)$/i) ?? find(/^net current assets$/i),
    creditors_within_one_year: find(/^creditors:? amounts falling due within one year$/i),
    creditors_after_one_year: find(/^creditors:? amounts falling due after more than one year$/i),
    total_net_assets: find(/^total net assets/i),
    capital_and_reserves: find(/^capital and reserves$/i),
    total_assets: find(/^(total )?assets$/i),
    total_liabilities: anyDepth(/^(total )?liabilities$/i),
    equity: anyDepth(/^(total )?equity$/i),
  };
}
