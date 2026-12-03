-- One-off deliveries from a supplier we'll never set up (Graeme, 3 Dec 2026;
-- Objectives D and F). Safe to run twice.
--
-- "Sometimes we order things from obscure suppliers that we just order once
-- from, because we're getting an item for repairs and maintenance … it asked
-- us to add a supplier and wouldn't let us continue without a supplier. We
-- need to just be able to type a miscellaneous supplier name in there."
--
-- suppliers.is_one_off            marks the ONE stand-in supplier record that
--   every such delivery hangs off (a purchase order must have a supplier).
--   The app makes it the first time it's needed.
-- purchase_orders.one_off_supplier_name   who it really came from, as typed
--   at the door or read off the invoice photo. Shown instead of the
--   stand-in's name wherever the delivery is listed.
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS is_one_off BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS one_off_supplier_name TEXT;
