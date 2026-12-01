/**
 * The P&L's "Estimated" toggle (Graeme, 1 Dec 2026): card transactions not
 * yet posted in QuickBooks, added into the lines they'll be posted to, so the
 * estimated net operating income shows before the bookkeeping catches up.
 *
 * Each transaction's category is named after its QuickBooks account; it's
 * added to the account of the same name (spacing, case and punctuation don't
 * matter), in Cost of Sales, Expenses or Other Expenses. A category with no
 * such account — or no category yet — gets its own "Not posted yet" line
 * under Expenses. The amount runs up through every section above it, and the
 * computed lines follow: Gross Profit (Cost of Sales), Net Operating Income
 * (Cost of Sales + Expenses), Net Other Income (Other Expenses) and Net
 * Income (all of it). Every line that changed carries `estimate`, the part
 * that's an estimate, per month. Pure. Objective I.
 */

export interface PnlLine {
  key: string;
  name: string;
  accountId: string | null;
  depth: number;
  kind: "section" | "account" | "total";
  group: string | null;
  amounts: number[];
  total: number;
  children: PnlLine[];
  /** Per month: how much of this line is unposted spend (estimate). */
  estimate?: number[];
}

export interface UnpostedSpend { month: string; category: string | null; net: number; count: number }

const SPEND_GROUPS = ["COGS", "Expenses", "OtherExpenses"] as const;
type SpendGroup = (typeof SPEND_GROUPS)[number];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const r2 = (n: number) => Math.round(n * 100) / 100;

function clone(l: PnlLine): PnlLine {
  return { ...l, amounts: [...l.amounts], estimate: l.estimate ? [...l.estimate] : undefined, children: l.children.map(clone) };
}

/** The path from a top-level line down to the account named `category`. */
function findAccount(lines: PnlLine[], category: string): PnlLine[] | null {
  const want = norm(category);
  if (!want) return null;
  const walk = (ls: PnlLine[], path: PnlLine[]): PnlLine[] | null => {
    for (const l of ls) {
      if (l.kind === "account" && norm(l.name) === want) return [...path, l];
      const hit = walk(l.children, [...path, l]);
      if (hit) return hit;
    }
    return null;
  };
  for (const top of lines) {
    if (top.depth !== 0 || !SPEND_GROUPS.includes(top.group as SpendGroup)) continue;
    const hit = walk(top.children, [top]);
    if (hit) return hit;
  }
  return null;
}

function addTo(l: PnlLine, i: number, amount: number, months: number) {
  l.amounts[i] = r2((l.amounts[i] ?? 0) + amount);
  l.total = r2(l.total + amount);
  l.estimate = l.estimate ?? Array.from({ length: months }, () => 0);
  l.estimate[i] = r2(l.estimate[i] + amount);
}

export interface EstimateResult {
  lines: PnlLine[];
  /** Σ unposted spend added, per month. */
  addedByMonth: number[];
  added: number;
  /** Categories that had no account of their own name (shown as "Not posted yet"). */
  unmatched: string[];
}

export function applyUnpostedEstimate(months: ReadonlyArray<{ key: string }>, original: PnlLine[], spend: readonly UnpostedSpend[]): EstimateResult {
  const lines = original.map(clone);
  const n = months.length;
  const col = new Map(months.map((m, i) => [m.key, i]));
  const byGroup: Record<SpendGroup, number[]> = { COGS: Array(n).fill(0), Expenses: Array(n).fill(0), OtherExpenses: Array(n).fill(0) };
  const addedByMonth = Array(n).fill(0) as number[];
  const unmatched = new Set<string>();
  const expenses = lines.find(l => l.depth === 0 && l.group === "Expenses");

  for (const s of spend) {
    const i = col.get(s.month);
    if (i == null || !s.net) continue;
    let path = s.category ? findAccount(lines, s.category) : null;
    if (!path) {
      if (!expenses) continue; // no Expenses section to put it under
      const label = `Not posted yet — ${s.category ?? "no category"}`;
      unmatched.add(s.category ?? "no category");
      let line = expenses.children.find(c => c.name === label);
      if (!line) {
        line = { key: `${expenses.key}/${label}`, name: label, accountId: null, depth: expenses.depth + 1, kind: "account", group: "Expenses", amounts: Array(n).fill(0), total: 0, children: [] };
        expenses.children.push(line);
      }
      path = [expenses, line];
    }
    for (const l of path) addTo(l, i, s.net, n);
    byGroup[path[0].group as SpendGroup][i] += s.net;
    addedByMonth[i] += s.net;
  }

  // The computed lines: spend lowers each of them.
  const computed: Record<string, SpendGroup[]> = {
    GrossProfit: ["COGS"],
    NetOperatingIncome: ["COGS", "Expenses"],
    NetOtherIncome: ["OtherExpenses"],
    NetIncome: ["COGS", "Expenses", "OtherExpenses"],
  };
  for (const l of lines) {
    const gs = l.depth === 0 && l.group ? computed[l.group] : undefined;
    if (!gs) continue;
    for (let i = 0; i < n; i++) {
      const d = gs.reduce((sum, g) => sum + byGroup[g][i], 0);
      if (d) addTo(l, i, -d, n);
    }
  }

  return { lines, addedByMonth: addedByMonth.map(r2), added: r2(addedByMonth.reduce((a, b) => a + b, 0)), unmatched: [...unmatched] };
}
