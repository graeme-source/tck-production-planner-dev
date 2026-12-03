import { jsonb, pgTable, serial, text, timestamp, integer, boolean, numeric } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const suppliersTable = pgTable("suppliers", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  contactName: text("contact_name"),
  email: text("email"),
  phone: text("phone"),
  // Dedicated number for placing orders (WhatsApp). Kept separate from the
  // general `phone` so ops can route orders to a specific line. Stored in
  // international format (e.g. +44…) for wa.me links.
  orderingPhone: text("ordering_phone"),
  website: text("website"),
  address: text("address"),
  notes: text("notes"),
  orderFrequency: text("order_frequency").notNull().default("daily"),
  orderDays: text("order_days"),
  // Extra % of the plan's requirement an order adds, by delivery weekday
  // ("1"–"7" → %), for deliveries that cover more than one production day
  // (AB Fruits Mon/Wed, 19 Nov 2026; migration 0386). NULL = one day.
  extraCoverByDeliveryWeekday: jsonb("extra_cover_by_delivery_weekday"),
  leadTimeDays: integer("lead_time_days").notNull().default(1),
  // True for suppliers that never provide invoices/delivery notes (Amazon
  // etc.) — goods-in skips the "Invoice filed" check for their deliveries.
  invoiceNotRequired: boolean("invoice_not_required").notNull().default(false),
  // Orders go by email: the Orders card's main button is Email order
  // (migration 0355).
  orderByEmail: boolean("order_by_email").notNull().default(false),
  // This supplier's driver takes our wholesale local-delivery orders
  // (migration 0370, Graeme 13 Nov 2026): processing one books a collection
  // on their delivery for the chosen day.
  collectsLocalDeliveries: boolean("collects_local_deliveries").notNull().default(false),
  // Check this supplier's invoices against goods-in deliveries (migration
  // 0374, Graeme 13 Nov 2026) — Finance → Deliveries.
  matchInvoicesToDeliveries: boolean("match_invoices_to_deliveries").notNull().default(false),
  cutoffTime: text("cutoff_time").notNull().default("17:00"),
  // Minimum order spend in £ (e.g. 75.00). NULL = no minimum. The Orders page
  // warns when a draft order is below it and suggests items to move across.
  minimumOrderValue: numeric("minimum_order_value", { precision: 10, scale: 2 }),
  // The supplier's account manager (migration 0198). Shown on the supplier
  // record and in the Contacts directory; short-shelf-life reports from
  // goods-in are emailed here.
  accountManagerName: text("account_manager_name"),
  accountManagerEmail: text("account_manager_email"),
  // Our account number with this supplier (migration 0213) — printed near
  // the top of the goods-in issue email. NULL = none on file.
  accountNumber: text("account_number"),
  // How we pay them (migration 0365, Graeme 10 Nov 2026): 'paid_when_ordered'
  // (card, the usual) or 'on_account' (they invoice, the team pays on terms).
  // Shown on their invoices in the Finance Inbox. How many days comes later.
  paymentTerms: text("payment_terms").notNull().default("paid_when_ordered"),
  // The one stand-in record for one-off suppliers we'll never set up
  // (migration 0422, Graeme 3 Dec 2026). A delivery recorded at the door
  // from "someone we ordered a repair part from once" hangs off this, with
  // the real name typed on the order (purchase_orders.one_off_supplier_name).
  isOneOff: boolean("is_one_off").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Other names this supplier's invoices come in under (migration 0365):
// "Northamptonshire Food Services Ltd" is NFS Meats. Matched as well as the
// supplier's own name when the Inbox looks up an invoice's payment terms.
export const supplierInvoiceNamesTable = pgTable("supplier_invoice_names", {
  id: serial("id").primaryKey(),
  supplierId: integer("supplier_id").notNull(),
  name: text("name").notNull(),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertSupplierSchema = createInsertSchema(suppliersTable).omit({ id: true, createdAt: true });
export type InsertSupplier = z.infer<typeof insertSupplierSchema>;
export type Supplier = typeof suppliersTable.$inferSelect;
