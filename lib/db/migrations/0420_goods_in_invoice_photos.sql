-- Delivery invoice scans held back from Finance (Graeme, 3 Dec 2026: "I'm not
-- ready to transfer that across yet, and the accountant's still expecting to
-- have to put it on themselves when they pick up the physical copies").
-- Objectives D and I. Safe to run twice.
--
-- goods_in_invoice_photos  an invoice photographed on a delivery, kept WITH
--   the delivery — photo, the lines read from it — and not in the Finance
--   invoice library. New scans land here until the app setting
--   goods_in_invoice_to_finance is 'on' (api-server lib/goods-in-invoice-hold.ts).
CREATE TABLE IF NOT EXISTS goods_in_invoice_photos (
  id SERIAL PRIMARY KEY,
  purchase_order_id INTEGER NOT NULL,
  file_blob BYTEA NOT NULL,
  file_mime TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  supplier_name TEXT,
  uploaded_by INTEGER,
  -- 'pending' | 'done' | 'failed' — whether its lines could be read.
  lines_status TEXT NOT NULL DEFAULT 'pending',
  -- The lines as read (description, quantity, unit, ingredientId, …).
  lines JSONB,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_goods_in_invoice_photos_po_sha ON goods_in_invoice_photos (purchase_order_id, sha256);

-- The scans already in the library (the test scans of 2–3 Dec, the Brakes one
-- among them) move across: out of the Finance invoice library, still on their
-- delivery with their check. Only ones nobody in Finance has touched — not on
-- a transaction, not posted, not queued, not marked paid/unpaid, no price
-- decision taken from their lines. Anything else stays where it is.
CREATE TEMP TABLE _goods_in_scans_to_hold ON COMMIT DROP AS
SELECT i.id
  FROM fin_invoices i
 WHERE i.purchase_order_id IS NOT NULL
   AND i.line_id IS NULL
   AND i.document_id IS NULL
   AND i.posted_at IS NULL
   AND i.awaiting_transaction_at IS NULL
   AND i.payment_status IS NULL
   AND NOT EXISTS (SELECT 1 FROM fin_documents d WHERE d.source_ref = 'invoice:' || i.id)
   AND NOT EXISTS (
     SELECT 1 FROM ingredient_price_reviews r
       JOIN fin_invoice_lines l ON l.id = r.invoice_line_id
      WHERE l.invoice_id = i.id
   );

INSERT INTO goods_in_invoice_photos
  (purchase_order_id, file_blob, file_mime, file_name, file_size_bytes, sha256, supplier_name, uploaded_by, lines_status, lines, created_at)
SELECT i.purchase_order_id, i.file_blob, i.file_mime, i.file_name, i.file_size_bytes, i.sha256, i.supplier_name, i.uploaded_by,
       CASE WHEN i.lines_status = 'done' THEN 'done' ELSE 'failed' END,
       (SELECT jsonb_agg(jsonb_build_object(
                 'position', l.position, 'code', l.code, 'description', l.description,
                 'quantity', l.quantity, 'unit', l.unit, 'unitPrice', l.unit_price, 'lineTotal', l.line_total,
                 'isCharge', l.is_charge, 'ingredientId', l.ingredient_id, 'nativePerUnit', l.native_per_unit
               ) ORDER BY l.position)
          FROM fin_invoice_lines l WHERE l.invoice_id = i.id),
       i.created_at
  FROM fin_invoices i
  JOIN _goods_in_scans_to_hold h ON h.id = i.id
ON CONFLICT DO NOTHING;

-- Who did what: the same trail a delete from the library leaves.
INSERT INTO fin_events (entity_type, entity_id, action, detail, user_name)
SELECT 'invoice', i.id, 'held_with_delivery',
       jsonb_build_object('fileName', i.file_name, 'purchaseOrderId', i.purchase_order_id, 'why', 'Delivery scans held back from Finance (Graeme, 3 Dec 2026)'),
       'System'
  FROM fin_invoices i
  JOIN _goods_in_scans_to_hold h ON h.id = i.id;

-- A copy marked as a duplicate of one of these stands on its own again
-- (the same rule as lib/finance/invoice-delete.ts).
UPDATE fin_invoices SET duplicate_of_id = NULL, updated_at = NOW()
 WHERE duplicate_of_id IN (SELECT id FROM _goods_in_scans_to_hold)
   AND id NOT IN (SELECT id FROM _goods_in_scans_to_hold);

-- Their read lines and delivery matches go with them (ON DELETE CASCADE).
DELETE FROM fin_invoices WHERE id IN (SELECT id FROM _goods_in_scans_to_hold);
