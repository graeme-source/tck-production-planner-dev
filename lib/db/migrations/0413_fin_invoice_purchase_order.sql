-- An invoice photographed at goods-in (Graeme, 1 Dec 2026). Objectives D and I.
-- Safe to run twice.
--
-- purchase_order_id  the delivery (purchase order) the invoice was photographed
--                    against at the front door; NULL for every other invoice.
-- The receive screen reads its lines and compares them with the order.
ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS purchase_order_id INTEGER;
CREATE INDEX IF NOT EXISTS fin_invoices_purchase_order_idx ON fin_invoices (purchase_order_id) WHERE purchase_order_id IS NOT NULL;
