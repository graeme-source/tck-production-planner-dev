import { pgTable, serial, text, integer, timestamp, date, numeric, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { finInvoicesTable } from "./finance";

// Courier invoices read consignment by consignment (migration 0424; Graeme,
// 8 Dec 2026). Only the postcode district is kept — never a full postcode.
// See api-server lib/finance/courier-invoice-lines.ts.
export const courierInvoiceReadsTable = pgTable("courier_invoice_reads", {
  invoiceId: integer("invoice_id").primaryKey().references(() => finInvoicesTable.id, { onDelete: "cascade" }),
  readAt: timestamp("read_at").notNull().defaultNow(),
  lineCount: integer("line_count").notNull().default(0),
  linesTotal: numeric("lines_total", { precision: 12, scale: 2 }).notNull().default("0"),
  fuelPct: numeric("fuel_pct", { precision: 6, scale: 2 }),
  goodsTotal: numeric("goods_total", { precision: 12, scale: 2 }),
  addsUp: boolean("adds_up"),
  note: text("note"),
});

export const courierInvoiceLinesTable = pgTable("courier_invoice_lines", {
  id: serial("id").primaryKey(),
  invoiceId: integer("invoice_id").notNull().references(() => finInvoicesTable.id, { onDelete: "cascade" }),
  consignment: text("consignment").notNull(),
  sentDate: date("sent_date").notNull(),
  outwardCode: text("outward_code").notNull(),
  kg: integer("kg").notNull(),
  service: text("service").notNull(),
  price: numeric("price", { precision: 10, scale: 2 }).notNull(),
  orderRef: text("order_ref"),
}, t => ({
  invoiceConsignment: uniqueIndex("ux_courier_invoice_lines_invoice_consignment").on(t.invoiceId, t.consignment),
  outward: index("ix_courier_invoice_lines_outward").on(t.outwardCode),
  sent: index("ix_courier_invoice_lines_sent").on(t.sentDate),
}));
