/**
 * The numbers behind an investor report, and what can be said about them.
 * Money is from QuickBooks (accrual, posted) grouped like the P&L page;
 * orders and customers from Shopify, the same rules as Numbers. Operating
 * profit = gross profit − ad spend − overheads: QuickBooks' Net Operating
 * Income, before depreciation, interest and other expenses — the figure the
 * InDesign reports printed (Jan–Mar 2026 match it to the £100). Pure.
 */
import { monthsBetween, previousPeriod, lastYearPeriod, yearToDate, shortPeriodLabel, type Period } from "./period";
import { kMoney, pct1, pounds2, round2 } from "./money";

export interface MonthFacts {
  month: string;
  /** QuickBooks */
  revenue: number;
  grossProfit: number;
  operatingProfit: number;
  netProfit: number;
  adSpend: number;
  labour: number;
  /** Shopify (null when the orders mirror doesn't reach that month) */
  salesRevenue: number | null;
  paidOrders: number | null;
  newCustomers: number | null;
  subscriptionOrders: number | null;
}

export interface ReportFacts {
  /** ISO time the numbers were read */
  readAt: string;
  months: MonthFacts[];
}

export interface Totals {
  months: number;
  revenue: number;
  grossProfit: number;
  operatingProfit: number;
  netProfit: number;
  adSpend: number;
  labour: number;
  grossMargin: number | null;
  operatingMargin: number | null;
  netMargin: number | null;
  paidOrders: number | null;
  aov: number | null;
  newCustomers: number | null;
  subscriptionOrders: number | null;
  /** Every month in range has figures */
  complete: boolean;
}

const pct = (a: number, b: number) => (b ? round2((a / b) * 100) : null);

export function totalsFor(facts: ReportFacts, p: Period): Totals {
  const want = monthsBetween(p.from, p.to);
  const rows = want.map(m => facts.months.find(r => r.month === m)).filter((r): r is MonthFacts => !!r);
  const sum = (k: keyof MonthFacts) => round2(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0));
  const sumOrNull = (k: keyof MonthFacts) => (rows.length && rows.every(r => r[k] != null) ? sum(k) : null);
  const revenue = sum("revenue");
  const grossProfit = sum("grossProfit");
  const operatingProfit = sum("operatingProfit");
  const netProfit = sum("netProfit");
  const salesRevenue = sumOrNull("salesRevenue");
  const paidOrders = sumOrNull("paidOrders");
  return {
    months: rows.length,
    revenue, grossProfit, operatingProfit, netProfit,
    adSpend: sum("adSpend"), labour: sum("labour"),
    grossMargin: pct(grossProfit, revenue),
    operatingMargin: pct(operatingProfit, revenue),
    netMargin: pct(netProfit, revenue),
    paidOrders,
    aov: salesRevenue != null && paidOrders ? round2(salesRevenue / paidOrders) : null,
    newCustomers: sumOrNull("newCustomers"),
    subscriptionOrders: sumOrNull("subscriptionOrders"),
    complete: rows.length === want.length,
  };
}

export interface ReportNumbers {
  period: Totals;
  previous: Totals;
  lastYear: Totals;
  ytd: Totals;
  periodMonths: MonthFacts[];
  ytdMonths: MonthFacts[];
}

export function reportNumbers(facts: ReportFacts, p: Period): ReportNumbers {
  const pick = (q: Period) => monthsBetween(q.from, q.to).map(m => facts.months.find(r => r.month === m)).filter((r): r is MonthFacts => !!r);
  return {
    period: totalsFor(facts, p),
    previous: totalsFor(facts, previousPeriod(p)),
    lastYear: totalsFor(facts, lastYearPeriod(p)),
    ytd: totalsFor(facts, yearToDate(p)),
    periodMonths: pick(p),
    ytdMonths: pick(yearToDate(p)),
  };
}

// ── Stat tiles ─────────────────────────────────────────────────────────────

export const STAT_KEYS = ["revenue", "gross_margin", "operating_profit", "aov", "paid_orders", "new_customers", "operating_margin", "net_profit"] as const;
export type StatKey = (typeof STAT_KEYS)[number];

export const STAT_LABELS: Record<StatKey, string> = {
  revenue: "Revenue",
  gross_margin: "Gross profit",
  operating_profit: "Operating profit",
  aov: "AOV",
  paid_orders: "Orders",
  new_customers: "New customers",
  operating_margin: "Operating margin",
  net_profit: "Net profit",
};

export interface StatTile {
  key: StatKey;
  label: string;
  value: string;
  /** "+4.2 pts vs Jun–Aug 2026", null when there's nothing to compare */
  change: string | null;
  direction: "up" | "down" | "flat" | null;
  /** How big the move is, for ranking suggestions (fraction or points/100) */
  size: number;
}

function stat(key: StatKey, t: Totals): number | null {
  switch (key) {
    case "revenue": return t.revenue;
    case "gross_margin": return t.grossMargin;
    case "operating_profit": return t.operatingProfit;
    case "aov": return t.aov;
    case "paid_orders": return t.paidOrders;
    case "new_customers": return t.newCustomers;
    case "operating_margin": return t.operatingMargin;
    case "net_profit": return t.netProfit;
  }
}

const IS_PCT: ReadonlySet<StatKey> = new Set(["gross_margin", "operating_margin"]);

function show(key: StatKey, v: number): string {
  if (IS_PCT.has(key)) return pct1(v);
  if (key === "aov") return pounds2(v);
  if (key === "paid_orders" || key === "new_customers") return Math.round(v).toLocaleString("en-GB");
  return kMoney(v);
}

export function statTile(key: StatKey, now: Totals, before: Totals, beforeLabel: string): StatTile {
  const v = stat(key, now);
  const b = before.complete ? stat(key, before) : null;
  const base = { key, label: STAT_LABELS[key], value: v == null ? "—" : show(key, v) };
  if (v == null || b == null) return { ...base, change: null, direction: null, size: 0 };
  const diff = v - b;
  const direction = Math.abs(diff) < 1e-9 ? "flat" : diff > 0 ? "up" : "down";
  if (IS_PCT.has(key)) {
    const pts = round2(diff);
    return { ...base, change: `${pts >= 0 ? "+" : ""}${pts.toFixed(1)} pts vs ${beforeLabel}`, direction, size: Math.abs(pts) / 100 };
  }
  // Profit can cross zero: say it in money, not a percentage of a negative.
  if (key === "operating_profit" || key === "net_profit" || b <= 0) {
    return { ...base, change: `${diff >= 0 ? "+" : "-"}${show(key, Math.abs(diff)).replace("-", "")} vs ${beforeLabel}`, direction, size: Math.abs(diff) / Math.max(Math.abs(now.revenue), 1) };
  }
  const rel = diff / b;
  return { ...base, change: `${rel >= 0 ? "+" : ""}${(rel * 100).toFixed(1)}% vs ${beforeLabel}`, direction, size: Math.abs(rel) };
}

export function compareLabel(p: Period, compareTo: "previous" | "last_year"): string {
  const q = compareTo === "previous" ? previousPeriod(p) : lastYearPeriod(p);
  return shortPeriodLabel(q.from, q.to);
}

export function statTiles(n: ReportNumbers, p: Period, keys: readonly StatKey[], compareTo: "previous" | "last_year"): StatTile[] {
  const before = compareTo === "previous" ? n.previous : n.lastYear;
  return keys.map(k => statTile(k, n.period, before, compareLabel(p, compareTo)));
}

// ── What's worth saying ─────────────────────────────────────────────────────

export interface Highlight {
  /** Stable id, so a dismissal sticks across refreshes */
  id: string;
  /** One line, plain */
  text: string;
  tone: "good" | "bad" | "neutral";
  /** Lead with it / mention it / probably leave it out */
  advice: "include" | "consider" | "exclude";
  why: string;
}

/** Rule-based observations from the numbers — always there, even without
 *  the AI. Most notable first. */
export function highlights(n: ReportNumbers, p: Period): Highlight[] {
  const out: Highlight[] = [];
  const prevLabel = compareLabel(p, "previous");
  const lyLabel = compareLabel(p, "last_year");
  const { period: t, previous: prev, lastYear: ly } = n;

  if (ly.complete && ly.revenue > 0) {
    const g = (t.revenue - ly.revenue) / ly.revenue;
    if (Math.abs(g) >= 0.03) out.push({
      id: "revenue-vs-last-year", tone: g > 0 ? "good" : "bad", advice: g > 0 ? "include" : "consider",
      text: `Revenue ${kMoney(t.revenue)}, ${g > 0 ? "up" : "down"} ${(Math.abs(g) * 100).toFixed(1)}% on ${lyLabel} (${kMoney(ly.revenue)}).`,
      why: g > 0 ? "Year-on-year growth is the headline investors look for." : "Investors will see it in the chart; better explained than ignored.",
    });
  }
  if (t.grossMargin != null && prev.grossMargin != null && prev.complete) {
    const d = t.grossMargin - prev.grossMargin;
    if (Math.abs(d) >= 1) out.push({
      id: "gross-margin", tone: d > 0 ? "good" : "bad", advice: d > 0 ? "include" : "consider",
      text: `Gross margin ${pct1(t.grossMargin)}, ${d > 0 ? "up" : "down"} ${Math.abs(d).toFixed(1)} points on ${prevLabel}.`,
      why: "Gross margin was the story of the last two reports; this keeps it running.",
    });
  }
  const profitable = n.periodMonths.filter(m => m.operatingProfit > 0).length;
  if (n.periodMonths.length > 0) {
    const all = profitable === n.periodMonths.length;
    out.push({
      id: "operating-profit", tone: t.operatingProfit >= 0 ? "good" : "bad", advice: "include",
      text: `Operating ${t.operatingProfit >= 0 ? "profit" : "loss"} of ${kMoney(Math.abs(t.operatingProfit))} for the period; ${all ? "every month" : `${profitable} of ${n.periodMonths.length} months`} in profit.`,
      why: "Profitability is what the last report promised to keep improving.",
    });
  }
  const loss = n.periodMonths.filter(m => m.operatingProfit < 0);
  for (const m of loss) out.push({
    id: `loss-${m.month}`, tone: "bad", advice: "include",
    text: `${monthTitle(m.month)} made an operating loss of ${kMoney(Math.abs(m.operatingProfit))}.`,
    why: "It's on the chart: a sentence on why, and what changed, keeps trust.",
  });
  const best = [...n.periodMonths].sort((a, b) => b.revenue - a.revenue)[0];
  const bestEver = best && n.ytdMonths.every(m => m.month === best.month || m.revenue <= best.revenue);
  if (best && bestEver && n.ytdMonths.length > 2) out.push({
    id: `best-month-${best.month}`, tone: "good", advice: "include",
    text: `${monthTitle(best.month)} was the best month of the year so far: ${kMoney(best.revenue)} revenue.`,
    why: "A record month is an easy, concrete win to share.",
  });
  if (t.aov != null && prev.aov != null && prev.complete) {
    const g = (t.aov - prev.aov) / prev.aov;
    if (Math.abs(g) >= 0.03) out.push({
      id: "aov", tone: g > 0 ? "good" : "neutral", advice: g > 0 ? "include" : "exclude",
      text: `Average order value ${pounds2(t.aov)}, ${g > 0 ? "up" : "down"} ${(Math.abs(g) * 100).toFixed(1)}% on ${prevLabel}.`,
      why: g > 0 ? "AOV growth was the strategy set out in March — this shows it working." : "A small AOV dip rarely needs space in the report.",
    });
  }
  if (t.adSpend > 0 && prev.adSpend > 0 && prev.complete) {
    const g = (t.adSpend - prev.adSpend) / prev.adSpend;
    if (g >= 0.15) out.push({
      id: "ad-spend", tone: "neutral", advice: "consider",
      text: `Ad spend ${kMoney(t.adSpend)}, up ${(g * 100).toFixed(0)}% on ${prevLabel}.`,
      why: "Worth a line if it's the planned push back to customer acquisition.",
    });
  }
  if (t.newCustomers != null && prev.newCustomers != null && prev.complete && prev.newCustomers > 0) {
    const g = (t.newCustomers - prev.newCustomers) / prev.newCustomers;
    if (Math.abs(g) >= 0.1) out.push({
      id: "new-customers", tone: g > 0 ? "good" : "bad", advice: g > 0 ? "include" : "consider",
      text: `${t.newCustomers.toLocaleString("en-GB")} new customers, ${g > 0 ? "up" : "down"} ${(Math.abs(g) * 100).toFixed(0)}% on ${prevLabel}.`,
      why: "The July report said the focus was shifting back to acquiring customers.",
    });
  }
  const rank = { include: 0, consider: 1, exclude: 2 } as const;
  return out.sort((a, b) => rank[a.advice] - rank[b.advice]);
}

const monthTitle = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });

/** The stat tiles most worth showing: up to four, biggest good moves first. */
export function suggestedTiles(n: ReportNumbers, p: Period): StatKey[] {
  const tiles = STAT_KEYS.map(k => statTile(k, n.period, n.previous, compareLabel(p, "previous")))
    .filter(t => t.direction != null);
  const good = tiles.filter(t => t.direction === "up").sort((a, b) => b.size - a.size).map(t => t.key);
  const always: StatKey[] = ["gross_margin", "aov", "operating_profit"];
  const pick = [...new Set([...good.filter(k => always.includes(k)), ...good, ...always])];
  return pick.slice(0, 3);
}
