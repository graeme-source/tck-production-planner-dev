import { pgTable, serial, text, integer, bigint, boolean, date, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// What a bulk delivery-date change did to each order (migration 0430):
// moved in Shopify, customer emailed, or why not. One row per order per run;
// append-only. Rules in api-server/src/lib/bulk-order-changes-rules.ts.
export const bulkOrderChangesTable = pgTable("bulk_order_changes", {
  id: serial("id").primaryKey(),
  /** One press of "Send" on Dispatches → Bulk order changes. */
  runId: text("run_id").notNull(),
  shopifyOrderId: bigint("shopify_order_id", { mode: "number" }).notNull(),
  orderName: text("order_name").notNull(),
  postcode: text("postcode"),
  fromDate: date("from_date"),
  /** reschedule | email_only */
  action: text("action").notNull().default("reschedule"),
  /** The new delivery date; blank for an email only. */
  toDate: date("to_date"),
  /** moved | emailed (email only) | skipped | failed */
  outcome: text("outcome").notNull(),
  /** Why it was skipped or failed; blank when it moved. */
  detail: text("detail"),
  emailed: boolean("emailed").notNull().default(false),
  emailWithLink: boolean("email_with_link").notNull().default(false),
  emailError: text("email_error"),
  /** The words sent to this customer (after the names and dates went in). */
  emailSubject: text("email_subject"),
  emailBody: text("email_body"),
  /** What was searched for, e.g. "postcode SS". */
  searchSummary: text("search_summary"),
  byUserId: integer("by_user_id"),
  byName: text("by_name"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("uq_bulk_order_changes_run_order").on(t.runId, t.shopifyOrderId),
  index("idx_bulk_order_changes_at").on(t.at),
]);

export type BulkOrderChange = typeof bulkOrderChangesTable.$inferSelect;
