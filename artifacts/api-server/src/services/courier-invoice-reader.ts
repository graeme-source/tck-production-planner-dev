// Reads the courier's invoices into courier_invoice_lines, in the background
// (rules: lib/finance/courier-invoice-lines.ts; Graeme, 8 Dec 2026). Each
// invoice is read once and noted in courier_invoice_reads — including one
// that gave no lines (a credit note, a scan), so it isn't tried again.
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { pdfTextRows } from "../lib/finance/pdf-plain-text";
import { courierReadChecks, parseCourierInvoice, type CourierInvoice } from "../lib/finance/courier-invoice-lines";

const SETTING = "courier_invoice_supplier_match";
/** A few at a time: each is a PDF of up to a few hundred KB held in memory. */
const PER_RUN = 8;
const NOTHING: CourierInvoice = { lines: [], fuelPct: null, goods: null };

async function supplierMatches(): Promise<string[]> {
  const r = await db.execute<{ value: string }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING} LIMIT 1`);
  return (r.rows[0]?.value ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
}

/** Reads up to PER_RUN unread courier invoices. Returns how many it read. */
export async function readCourierInvoices(): Promise<number> {
  const matches = await supplierMatches();
  if (matches.length === 0) return 0;
  const like = sql.join(matches.map(m => sql`lower(i.supplier_name) LIKE ${`%${m}%`}`), sql` OR `);
  const todo = (await db.execute<{ id: number }>(sql`
    SELECT i.id FROM fin_invoices i
     WHERE i.file_mime = 'application/pdf' AND (${like})
       AND NOT EXISTS (SELECT 1 FROM courier_invoice_reads r WHERE r.invoice_id = i.id)
     ORDER BY i.invoice_date DESC NULLS LAST, i.id DESC LIMIT ${PER_RUN}
  `)).rows;
  for (const { id } of todo) {
    let note: string | null = null;
    let inv = NOTHING;
    try {
      const file = await db.execute<{ blob: Buffer | Uint8Array }>(sql`SELECT file_blob AS blob FROM fin_invoices WHERE id = ${id}`);
      const blob = file.rows[0]?.blob;
      if (blob) inv = parseCourierInvoice(pdfTextRows(Buffer.isBuffer(blob) ? blob : Buffer.from(blob)));
      if (inv.lines.length === 0) note = "No consignment lines found";
    } catch (err) {
      note = `Couldn't read: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
      inv = NOTHING;
    }
    const check = courierReadChecks(inv);
    const lines = inv.lines;
    await db.transaction(async tx => {
      for (let at = 0; at < lines.length; at += 200) {
        const part = lines.slice(at, at + 200);
        await tx.execute(sql`
          INSERT INTO courier_invoice_lines (invoice_id, consignment, sent_date, outward_code, kg, service, price, order_ref)
          VALUES ${sql.join(part.map(l => sql`(${id}, ${l.consignment}, ${l.sentDate}, ${l.outwardCode}, ${l.kg}, ${l.service}, ${l.price}, ${l.orderRef})`), sql`, `)}
          ON CONFLICT (invoice_id, consignment) DO NOTHING
        `);
      }
      await tx.execute(sql`
        INSERT INTO courier_invoice_reads (invoice_id, line_count, lines_total, fuel_pct, goods_total, adds_up, note)
        VALUES (${id}, ${lines.length}, ${check.linesTotal}, ${inv.fuelPct}, ${inv.goods}, ${check.ok}, ${note})
        ON CONFLICT (invoice_id) DO NOTHING
      `);
    });
  }
  return todo.length;
}

let running = false;
/** Catches up in small batches, then looks again every hour for new ones. */
export function startCourierInvoiceReader(): void {
  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (let i = 0; i < 20; i++) if ((await readCourierInvoices()) === 0) break;
    } catch (err) {
      console.error("[courier-invoices] read failed:", err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setTimeout(() => void run(), 90_000).unref();
  setInterval(() => void run(), 60 * 60_000).unref();
}
