// Spreading a cost (Graeme, 1 Dec 2026: "spread over 12 months and a from
// month ... or 3 years or 5 years ... a prepayment or a capital expenditure
// that needs depreciating"). A transaction or an Inbox invoice can carry it;
// the finance team sees how to post it, and the P&L's Estimated view spreads
// the unposted amount across those months. Pure, tested. Objective I.
//
// The same options live in production-planner lib/cost-spread.ts for the page.

export type SpreadKind = "prepayment" | "capital";

export const SPREAD_OPTIONS: ReadonlyArray<{ kind: SpreadKind; months: number; label: string }> = [
  { kind: "prepayment", months: 12, label: "Prepayment — over 12 months" },
  { kind: "capital", months: 36, label: "Capital — over 3 years" },
  { kind: "capital", months: 60, label: "Capital — over 5 years" },
];

export interface Spread { kind: SpreadKind; months: number; /** "YYYY-MM" */ from: string }

export function isValidSpread(s: { kind: string; months: number }): boolean {
  return SPREAD_OPTIONS.some(o => o.kind === s.kind && o.months === s.months);
}

/** "2026-11" + 2 → "2027-01" */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/** The amount split evenly across the months, pennies rounded so the parts
 *  add up exactly (any odd penny on the last month). */
export function monthlyShares(amount: number, s: Spread): Array<{ month: string; amount: number }> {
  const pence = Math.round(amount * 100);
  const each = Math.trunc(pence / s.months);
  const out: Array<{ month: string; amount: number }> = [];
  for (let i = 0; i < s.months; i++) {
    const p = i === s.months - 1 ? pence - each * (s.months - 1) : each;
    out.push({ month: addMonths(s.from, i), amount: p / 100 });
  }
  return out;
}

export interface UnpostedLine {
  /** "YYYY-MM-DD" */
  date: string;
  category: string | null;
  net: number;
  spread: Spread | null;
}

/** Unposted spend per month and category within [fromMonth, toMonth]: an
 *  ordinary line counts in its own month, a spread one a share a month. */
export function spendByMonth(lines: readonly UnpostedLine[], fromMonth: string, toMonth: string): Array<{ month: string; category: string | null; net: number; count: number }> {
  const acc = new Map<string, { month: string; category: string | null; net: number; count: number }>();
  const add = (month: string, category: string | null, net: number) => {
    if (month < fromMonth || month > toMonth || !net) return;
    const k = `${month}|${category ?? ""}`;
    const cur = acc.get(k) ?? { month, category, net: 0, count: 0 };
    cur.net = Math.round((cur.net + net) * 100) / 100;
    cur.count++;
    acc.set(k, cur);
  };
  for (const l of lines) {
    if (l.spread && isValidSpread(l.spread)) for (const s of monthlyShares(l.net, l.spread)) add(s.month, l.category, s.amount);
    else add(l.date.slice(0, 7), l.category, l.net);
  }
  return [...acc.values()].sort((a, b) => a.month.localeCompare(b.month) || (a.category ?? "").localeCompare(b.category ?? ""));
}
