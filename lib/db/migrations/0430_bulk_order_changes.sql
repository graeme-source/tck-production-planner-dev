-- Bulk order changes (Graeme, 9 Dec 2026: a depot told us not to send
-- perishables to a postcode area; "search for orders based on a postcode
-- string ... select them all ... change delivery date ... email ... record
-- what we've done and when we've done it"). Objective C. Safe to run twice.
--
-- bulk_order_changes  One row per order per run: the record of what a bulk
--   change did to that order (delivery date moved in Shopify, customer
--   emailed, or why not; or an email only, with nothing changed). Append-only. A run is one press of "Send" on
--   Dispatches -> Bulk order changes; (run_id, shopify_order_id) is unique so
--   a retried request can never move or email the same order twice.
CREATE TABLE IF NOT EXISTS bulk_order_changes (
  id SERIAL PRIMARY KEY,
  run_id TEXT NOT NULL,
  shopify_order_id BIGINT NOT NULL,
  order_name TEXT NOT NULL,
  postcode TEXT,
  from_date DATE,
  -- reschedule = delivery date moved + email; email_only = nothing changed, email sent
  action TEXT NOT NULL DEFAULT 'reschedule',
  to_date DATE,
  -- moved | skipped | failed
  outcome TEXT NOT NULL,
  detail TEXT,
  emailed BOOLEAN NOT NULL DEFAULT FALSE,
  email_with_link BOOLEAN NOT NULL DEFAULT FALSE,
  email_error TEXT,
  email_subject TEXT,
  email_body TEXT,
  search_summary TEXT,
  by_user_id INTEGER,
  by_name TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bulk_order_changes_run_order ON bulk_order_changes (run_id, shopify_order_id);
CREATE INDEX IF NOT EXISTS idx_bulk_order_changes_at ON bulk_order_changes (at DESC);
