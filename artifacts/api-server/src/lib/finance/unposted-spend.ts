// Card transactions not yet posted in QuickBooks, by month and category — for
// the P&L's "Estimated" toggle (Graeme, 1 Dec 2026: "add up all of the
// transactions that are not posted, and add them into the relevant lines").
//
// Counted: every transaction with no QuickBooks posting yet, except ones
// marked not needed and Director's Loan Account ones (personal — they never
// touch the P&L). VAT: when an invoice on it gives its VAT, that comes off;
// otherwise the amount charged is used. A transaction marked to SPREAD
// (prepayment, capital — cost-spread.ts) counts a share in each month from
// its first month, its own setting or else its invoice's. Objective I.
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { isValidSpread, spendByMonth, type SpreadKind, type UnpostedLine } from "./cost-spread";

export interface UnpostedSpend {
  /** "YYYY-MM" */
  month: string;
  /** The transaction's category — named after its QuickBooks account — or null. */
  category: string | null;
  /** Ex-VAT where an invoice gave the VAT, else as charged. */
  net: number;
  count: number;
}

export async function loadUnpostedSpend(fromMonth: string, toMonth: string): Promise<{ spend: UnpostedSpend[]; dla: number }> {
  const from = `${fromMonth}-01`;
  const [ty, tm] = toMonth.split("-").map(Number);
  const to = new Date(Date.UTC(ty, tm, 0)).toISOString().slice(0, 10);
  // Every unposted transaction up to the end of the range: a spread one
  // bought before the range still has months inside it.
  const r = await db.execute<{
    date: string; category: string | null; net: string; dla: boolean | null;
    kind: string | null; months: number | null; spread_from: string | null;
  }>(sql`
    SELECT l.line_date::text AS date,
           c.name AS category,
           (l.amount - COALESCE(v.vat, 0))::text AS net,
           (l.no_vat_reason = 'dla' OR c.no_vat_reason = 'dla') AS dla,
           COALESCE(l.spread_kind, inv.spread_kind) AS kind,
           COALESCE(l.spread_months, inv.spread_months) AS months,
           to_char(COALESCE(l.spread_from, inv.spread_from), 'YYYY-MM') AS spread_from
      FROM fin_lines l
      LEFT JOIN fin_categories c ON c.id = l.category_id
      LEFT JOIN LATERAL (
        SELECT SUM(i.vat_amount) AS vat FROM fin_invoices i WHERE i.line_id = l.id AND i.vat_amount IS NOT NULL
      ) v ON TRUE
      LEFT JOIN LATERAL (
        SELECT i.spread_kind, i.spread_months, i.spread_from FROM fin_invoices i
         WHERE i.line_id = l.id AND i.spread_kind IS NOT NULL ORDER BY i.id LIMIT 1
      ) inv ON TRUE
     WHERE l.posted_detected_at IS NULL
       AND l.qbo_txn_id IS NULL
       AND l.status <> 'not_needed'
       AND l.line_date <= ${to}
  `);
  const lines: UnpostedLine[] = [];
  let dla = 0;
  for (const x of r.rows ?? []) {
    const net = Number(x.net);
    if (x.dla) { if (x.date >= from) dla += net; continue; }
    const spread = x.kind && x.months && x.spread_from && isValidSpread({ kind: x.kind, months: x.months })
      ? { kind: x.kind as SpreadKind, months: x.months, from: x.spread_from }
      : null;
    // An ordinary line outside the range adds nothing; skip it early.
    if (!spread && x.date < from) continue;
    lines.push({ date: x.date, category: x.category, net, spread });
  }
  return { spend: spendByMonth(lines, fromMonth, toMonth), dla: Math.round(dla * 100) / 100 };
}
