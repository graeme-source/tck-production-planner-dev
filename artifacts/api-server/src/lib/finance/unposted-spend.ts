// Card transactions not yet posted in QuickBooks, by month and category — for
// the P&L's "Estimated" toggle (Graeme, 1 Dec 2026: "add up all of the
// transactions that are not posted, and add them into the relevant lines").
//
// Counted: every transaction with no QuickBooks posting yet, except ones
// marked not needed and Director's Loan Account ones (personal — they never
// touch the P&L). VAT: when an invoice on it gives its VAT, that comes off;
// otherwise the amount charged is used (most food is zero-rated; anything
// standard-rated is over by its VAT until it's posted). Objective I.
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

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
  const r = await db.execute<{ month: string; category: string | null; net: string; n: string; dla: boolean }>(sql`
    SELECT to_char(l.line_date, 'YYYY-MM') AS month,
           c.name AS category,
           SUM(l.amount - COALESCE(v.vat, 0))::text AS net,
           COUNT(*)::text AS n,
           (l.no_vat_reason = 'dla' OR c.no_vat_reason = 'dla') AS dla
      FROM fin_lines l
      LEFT JOIN fin_categories c ON c.id = l.category_id
      LEFT JOIN LATERAL (
        SELECT SUM(i.vat_amount) AS vat FROM fin_invoices i WHERE i.line_id = l.id AND i.vat_amount IS NOT NULL
      ) v ON TRUE
     WHERE l.posted_detected_at IS NULL
       AND l.qbo_txn_id IS NULL
       AND l.status <> 'not_needed'
       AND l.line_date BETWEEN ${from} AND ${to}
     GROUP BY 1, 2, 5
  `);
  const spend: UnpostedSpend[] = [];
  let dla = 0;
  for (const x of r.rows ?? []) {
    const net = Math.round(Number(x.net) * 100) / 100;
    if (x.dla) { dla += net; continue; }
    spend.push({ month: x.month, category: x.category, net, count: Number(x.n) });
  }
  return { spend, dla: Math.round(dla * 100) / 100 };
}
