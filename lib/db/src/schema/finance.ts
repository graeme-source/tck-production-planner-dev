import {
  pgTable,
  serial,
  text,
  boolean,
  timestamp,
  integer,
  numeric,
  date,
  jsonb,
  customType,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// Finance / VAT invoice reconciliation (docs/vat-reconciliation/PLAN.md).
// MVP scope: card-statement lines + mailbox-found documents + bookkeeper
// dashboard. No QuickBooks in this phase, by decision (Graeme, 27 Aug 2026).

// Postgres `bytea` — stored / returned as Buffer (same pattern as
// risk_assessments / onboarding / collections).
const bytea = customType<{ data: Buffer; notNull: false; default: false }>({
  dataType() {
    return "bytea";
  },
});

// Supplier knowledge base — the advisory layer. Every field a human edits is
// "confirmed"; harvested/guessed values stay estimates (detailsConfirmed).
/** What an invoice or transaction is — the "What is this item?" dropdown
 *  (migration 0380, Graeme 18 Nov 2026). Data, not code: edited on Finance. */
export const finCategoriesTable = pgTable("fin_categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  sortOrder: integer("sort_order").notNull().default(0),
  /** Set when choosing this category means no VAT invoice will come — e.g.
   *  'dla' (migration 0381). Choosing it marks the transaction No VAT invoice. */
  noVatReason: text("no_vat_reason"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const finVendorsTable = pgTable("fin_vendors", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  normalisedName: text("normalised_name").notNull().unique(),
  website: text("website"),
  accountsEmail: text("accounts_email"),
  phone: text("phone"),
  contactName: text("contact_name"),
  portalUrl: text("portal_url"),
  // The category its transactions and invoices take by default (0404).
  defaultCategoryId: integer("default_category_id").references(() => finCategoriesTable.id, { onDelete: "set null" }),
  // 'emails_pdf' | 'on_request' | 'portal' | 'never' | 'unknown'
  invoiceBehaviour: text("invoice_behaviour").notNull().default("unknown"),
  // 'standard' | 'zero' | 'mixed' | 'none' | 'unknown' — none = no UK VAT
  // (international/SaaS), where a receipt or order confirmation suffices.
  vatExpectation: text("vat_expectation").notNull().default("unknown"),
  notes: text("notes"),
  detailsConfirmed: boolean("details_confirmed").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const finStatementUploadsTable = pgTable("fin_statement_uploads", {
  id: serial("id").primaryKey(),
  source: text("source").notNull(), // 'capital_on_tap' | 'allica' | 'backlog_seed'
  fileName: text("file_name"),
  rowCount: integer("row_count").notNull().default(0),
  newCount: integer("new_count").notNull().default(0),
  duplicateCount: integer("duplicate_count").notNull().default(0),
  uploadedBy: integer("uploaded_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// The central work queue. One row per card/statement line needing evidence.
export const finLinesTable = pgTable("fin_lines", {
  id: serial("id").primaryKey(),
  uploadId: integer("upload_id"),
  source: text("source").notNull(), // 'capital_on_tap' | 'allica' | 'backlog_seed' | 'qbo' | 'manual' (added by hand)
  lineDate: date("line_date").notNull(), // clearance date (or sheet date)
  authDate: date("auth_date"), // authorisation date when known
  descriptor: text("descriptor").notNull(),
  merchant: text("merchant"), // pre-cleaned merchant name where the CSV has one
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  currency: text("currency").notNull().default("GBP"),
  originalAmount: numeric("original_amount", { precision: 12, scale: 2 }),
  originalCurrency: text("original_currency"),
  cardLast4: text("card_last4"),
  cardholder: text("cardholder"),
  vendorId: integer("vendor_id"),
  // 'open' | 'identified' | 'matched' | 'done' | 'not_needed'
  // done = bookkeeper has what they need; not_needed = no evidence required
  // (e.g. repayment noise, personal, or admin decision — reason in statusNote).
  status: text("status").notNull().default("open"),
  statusNote: text("status_note"),
  categoryId: integer("category_id").references(() => finCategoriesTable.id, { onDelete: "set null" }),
  doneAt: timestamp("done_at"),
  doneBy: integer("done_by"),
  // Supplier contact + order reference — extracted from an attached order
  // confirmation (or typed by hand); feeds the chase-for-VAT-invoice email.
  orderReference: text("order_reference"),
  supplierEmail: text("supplier_email"),
  supplierWebsite: text("supplier_website"),
  // Chase bookkeeping: how many times and when this supplier was last
  // emailed for the invoice — the guard against double-chasing.
  chaseCount: integer("chase_count").notNull().default(0),
  lastChasedAt: timestamp("last_chased_at"),
  // Set when the QuickBooks sync matches this line to a posted
  // transaction — the "ruled out, already posted" signal.
  qboTxnId: integer("qbo_txn_id"),
  // When we learned it's posted in QuickBooks — by the sync, or ticked by
  // the accounts team. Drives the Posted / Not posted filter; null = not posted.
  postedDetectedAt: timestamp("posted_detected_at"),
  // Will never have a VAT invoice (migration 0351): 'dla' = personal
  // purchase on a business card, post to the Director's Loan Account, no
  // VAT reclaim; 'other' = reason in statusNote. NULL = needs a VAT invoice.
  noVatReason: text("no_vat_reason"),
  // sha256 over source|dates|amount|descriptor|card — makes re-uploads of
  // overlapping exports safe (dedupe on conflict).
  // A cost to spread (migration 0412): 'prepayment' | 'capital', over
  // spread_months from spread_from (the 1st of a month). NULL = not spread.
  spreadKind: text("spread_kind"),
  spreadMonths: integer("spread_months"),
  spreadFrom: date("spread_from"),
  dedupeHash: text("dedupe_hash").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Documents: invoices/receipts/confirmations. Append-only — superseding, not
// deleting (6-year HMRC retention). Stored inline as bytea like risk_assessments.
export const finDocumentsTable = pgTable("fin_documents", {
  id: serial("id").primaryKey(),
  lineId: integer("line_id").notNull(),
  fileBlob: bytea("file_blob").notNull(),
  fileMime: text("file_mime").notNull(),
  fileName: text("file_name").notNull(),
  fileSizeBytes: integer("file_size_bytes").notNull(),
  sha256: text("sha256").notNull(),
  // 'manual_upload' | 'imap_attachment' | 'email_body_render' | 'photo' | 'auto_match'
  docSource: text("doc_source").notNull(),
  sourceRef: text("source_ref"), // e.g. "INBOX:12345" for a mail attachment
  // 'invoice' | 'receipt' | 'order_confirmation' | 'other' — human/heuristic label
  docKind: text("doc_kind").notNull().default("other"),
  uploadedBy: integer("uploaded_by"),
  supersededBy: integer("superseded_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Lightweight local index of invoice-like mailbox messages. Metadata +
// extracted features ONLY — never bodies (privacy minimisation, see plan).
export const finEmailIndexTable = pgTable("fin_email_index", {
  id: serial("id").primaryKey(),
  folder: text("folder").notNull(),
  imapUid: integer("imap_uid").notNull(),
  messageIdHdr: text("message_id_hdr"),
  fromAddress: text("from_address"),
  fromDomain: text("from_domain"),
  subject: text("subject"),
  internalDate: timestamp("internal_date"),
  hasPdf: boolean("has_pdf").notNull().default(false),
  // amounts found in subject/body during the transient scan, as strings to
  // avoid float drift ("48.98"); body itself is discarded.
  amountsFound: jsonb("amounts_found").$type<string[]>().notNull().default([]),
  orderIdsFound: jsonb("order_ids_found").$type<string[]>().notNull().default([]),
  // First ~400 chars of the email text — enough to recognise it; never the
  // full body (privacy minimisation).
  snippet: text("snippet"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Candidate matches between a line and an indexed message.
export const finMatchesTable = pgTable("fin_matches", {
  id: serial("id").primaryKey(),
  lineId: integer("line_id").notNull(),
  emailIndexId: integer("email_index_id").notNull(),
  score: integer("score").notNull(), // 0-100
  // How many of the four signals matched (amount, date window, company
  // name, reference id) and the tier that count maps to:
  // 1 weak · 2 medium · 3 strong · 4 very_strong.
  signals: integer("signals").notNull().default(1),
  strength: text("strength").notNull().default("weak"),
  reasons: jsonb("reasons").$type<string[]>().notNull().default([]),
  // 'suggested' | 'confirmed' | 'rejected'
  state: text("state").notNull().default("suggested"),
  decidedBy: integer("decided_by"),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Single-row mailbox connection state. Password encrypted at the app layer
// (AES-256-GCM) — Railway volume backups copy the DB, so never plaintext.
export const finMailboxTable = pgTable("fin_mailbox", {
  id: serial("id").primaryKey(),
  emailAddress: text("email_address").notNull(),
  imapHost: text("imap_host").notNull().default("imap.one.com"),
  passwordEnc: text("password_enc").notNull(),
  foldersWatched: jsonb("folders_watched").$type<string[]>().notNull().default(["INBOX"]),
  uidState: jsonb("uid_state").$type<Record<string, { uidvalidity: number; uidnext: number }>>().notNull().default({}),
  scanSince: date("scan_since"), // backfill horizon
  lastSyncAt: timestamp("last_sync_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Finance → Invoices library (migration 0349, Graeme 2026-11-03). Append-only.
export const finInvoiceUploadsTable = pgTable("fin_invoice_uploads", {
  id: serial("id").primaryKey(),
  fileName: text("file_name").notNull(),
  filesFound: integer("files_found").notNull().default(0),
  filesAdded: integer("files_added").notNull().default(0),
  duplicates: integer("duplicates").notNull().default(0),
  skipped: jsonb("skipped").$type<string[]>().notNull().default([]),
  uploadedBy: integer("uploaded_by"),
  status: text("status").notNull().default("done"), // 'open' while the browser is still sending parts
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const finInvoicesTable = pgTable("fin_invoices", {
  id: serial("id").primaryKey(),
  fileBlob: bytea("file_blob").notNull(),
  fileMime: text("file_mime").notNull(),
  fileName: text("file_name").notNull(),
  sourcePath: text("source_path"),
  fileSizeBytes: integer("file_size_bytes").notNull(),
  sha256: text("sha256").notNull().unique(),
  source: text("source").notNull(), // 'upload' | 'transaction'
  uploadId: integer("upload_id"),
  lineId: integer("line_id"),
  documentId: integer("document_id"),
  supplierName: text("supplier_name"),
  vendorId: integer("vendor_id"),
  invoiceDate: date("invoice_date"),
  invoiceNumber: text("invoice_number"),
  totalAmount: numeric("total_amount", { precision: 12, scale: 2 }),
  vatAmount: numeric("vat_amount", { precision: 12, scale: 2 }),
  currency: text("currency").notNull().default("GBP"),
  docKind: text("doc_kind").notNull().default("invoice"),
  notes: text("notes"),
  categoryId: integer("category_id").references(() => finCategoriesTable.id, { onDelete: "set null" }),
  paymentStatus: text("payment_status"), // 'paid' | 'unpaid'; NULL until someone presses one (migration 0364)
  readStatus: text("read_status").notNull().default("pending"), // pending | done | failed | not_available
  readNote: text("read_note"),
  uploadedBy: integer("uploaded_by"),
  postedBy: integer("posted_by"),
  postedAt: timestamp("posted_at"),
  // Same invoice as an earlier one (supplier + number, or supplier + date +
  // total) — hidden from the library unless asked for (migration 0350).
  duplicateOfId: integer("duplicate_of_id"),
  notDuplicate: boolean("not_duplicate").notNull().default(false),
  dupKey: text("dup_key"), // invoiceDuplicateKey(), for the indexed lookup
  // Waiting for its card transaction (migration 0353). NULL = not queued.
  awaitingTransactionAt: timestamp("awaiting_transaction_at"),
  rejectedLineIds: integer("rejected_line_ids").array().notNull().default([]),
  // A cost to spread (migration 0412) — as on fin_lines.
  spreadKind: text("spread_kind"),
  spreadMonths: integer("spread_months"),
  spreadFrom: date("spread_from"),
  // Line items read for delivery matching (migration 0374): 'pending' |
  // 'done' | 'failed'; NULL = not wanted (supplier not ticked).
  linesStatus: text("lines_status"),
  linesReadAt: timestamp("lines_read_at"),
  // Photographed at goods-in against this purchase order (migration 0413).
  purchaseOrderId: integer("purchase_order_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** One line read from a delivery scan, as stored on goods_in_invoice_photos.lines. */
export interface GoodsInInvoiceLine {
  position: number;
  code: string | null;
  description: string;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  lineTotal: number | null;
  isCharge: boolean;
  ingredientId: number | null;
  nativePerUnit: number | null;
}

// An invoice photographed on a delivery and held WITH the delivery, out of
// the invoice library (migration 0420; Graeme, 3 Dec 2026). New scans land
// here until app setting goods_in_invoice_to_finance is 'on'.
export const goodsInInvoicePhotosTable = pgTable("goods_in_invoice_photos", {
  id: serial("id").primaryKey(),
  purchaseOrderId: integer("purchase_order_id").notNull(),
  fileBlob: bytea("file_blob").notNull(),
  fileMime: text("file_mime").notNull(),
  fileName: text("file_name").notNull(),
  fileSizeBytes: integer("file_size_bytes").notNull(),
  sha256: text("sha256").notNull(),
  supplierName: text("supplier_name"),
  uploadedBy: integer("uploaded_by"),
  linesStatus: text("lines_status").notNull().default("pending"), // pending | done | failed
  lines: jsonb("lines").$type<GoodsInInvoiceLine[]>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ux_goods_in_invoice_photos_po_sha").on(t.purchaseOrderId, t.sha256)]);

// Who did what, when, to a finance record ('invoice' | 'line').
export const finEventsTable = pgTable("fin_events", {
  id: serial("id").primaryKey(),
  entityType: text("entity_type").notNull(),
  entityId: integer("entity_id").notNull(),
  action: text("action").notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  userId: integer("user_id"),
  userName: text("user_name"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type FinVendor = typeof finVendorsTable.$inferSelect;
export type FinLine = typeof finLinesTable.$inferSelect;
export type FinDocument = typeof finDocumentsTable.$inferSelect;
export type FinEmailIndexRow = typeof finEmailIndexTable.$inferSelect;
export type FinMatch = typeof finMatchesTable.$inferSelect;
export type FinMailbox = typeof finMailboxTable.$inferSelect;

// Read-only QuickBooks connection (single row). Tokens encrypted at the
// app layer; refresh tokens rotate ~daily so pairs persist atomically.
export const finQboConnectionTable = pgTable("fin_qbo_connection", {
  id: serial("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  accessTokenEnc: text("access_token_enc").notNull(),
  refreshTokenEnc: text("refresh_token_enc").notNull(),
  accessExpiresAt: timestamp("access_expires_at"),
  refreshExpiresAt: timestamp("refresh_expires_at"),
  syncCursor: timestamp("sync_cursor"),
  lastSyncAt: timestamp("last_sync_at"),
  lastError: text("last_error"),
  // Auto-import (migration 0101): purchases paid from this QBO account
  // (the Capital on Tap card) become finance lines automatically — no CSV.
  // Null = off. `since` stops the switch-on from flooding the queue with
  // months of history: only purchases dated on/after it are imported.
  autoImportAccount: text("auto_import_account"),
  autoImportSince: date("auto_import_since"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Mirror of posted QuickBooks purchases/bills, for line matching + audit.
export const finQboTxnsTable = pgTable("fin_qbo_txns", {
  id: serial("id").primaryKey(),
  qboId: text("qbo_id").notNull(),
  entityType: text("entity_type").notNull(),
  txnDate: date("txn_date"),
  totalAmt: numeric("total_amt", { precision: 12, scale: 2 }),
  vendorName: text("vendor_name"),
  docNumber: text("doc_number"),
  // Which QBO account paid it (Purchase.AccountRef — the bank/card) and
  // how (CreditCard/Cash/Check). Feeds the Capital-on-Tap auto-import
  // filter (migration 0101).
  accountName: text("account_name"),
  paymentType: text("payment_type"),
  syncedAt: timestamp("synced_at").notNull().defaultNow(),
});

export type FinQboConnection = typeof finQboConnectionTable.$inferSelect;
export type FinQboTxn = typeof finQboTxnsTable.$inferSelect;

// An invoice's line items, read by Claude for suppliers whose invoices are
// checked against deliveries (migration 0374, Graeme 13 Nov 2026).
export const finInvoiceLinesTable = pgTable("fin_invoice_lines", {
  id: serial("id").primaryKey(),
  invoiceId: integer("invoice_id").notNull(),
  position: integer("position").notNull(),
  code: text("code"),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 14, scale: 4 }),
  unit: text("unit"),
  unitPrice: numeric("unit_price", { precision: 14, scale: 4 }),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }),
  isCharge: boolean("is_charge").notNull().default(false),
  ingredientId: integer("ingredient_id"),
  nativePerUnit: numeric("native_per_unit", { precision: 14, scale: 4 }),
});

// "Update our price" / "Leave ours" on a price an invoice disagrees with.
export const ingredientPriceReviewsTable = pgTable("ingredient_price_reviews", {
  id: serial("id").primaryKey(),
  invoiceLineId: integer("invoice_line_id").notNull(),
  ingredientId: integer("ingredient_id").notNull(),
  decision: text("decision").notNull(),
  oldCostPerPack: numeric("old_cost_per_pack", { precision: 10, scale: 4 }),
  newCostPerPack: numeric("new_cost_per_pack", { precision: 10, scale: 4 }),
  decidedBy: integer("decided_by"),
  decidedAt: timestamp("decided_at").notNull().defaultNow(),
});
