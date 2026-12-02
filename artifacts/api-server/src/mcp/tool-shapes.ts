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
