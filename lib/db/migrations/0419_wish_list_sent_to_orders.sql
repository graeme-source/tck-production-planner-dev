-- Wish List → Orders page (Graeme, 2 Dec 2026: "if I approve something to be
-- purchased, I can also then click a button and send it to the orders page
-- with the link. It's an ad hoc order… gets ordered by whoever does
-- production plans next"). An approved item with sent_to_orders_at set shows
-- on the Orders page until someone there marks it ordered.
-- Rules: api-server lib/wish-list.ts. Objectives C and F. Safe to run twice.
ALTER TABLE wish_list_items ADD COLUMN IF NOT EXISTS sent_to_orders_at TIMESTAMP;
ALTER TABLE wish_list_items ADD COLUMN IF NOT EXISTS sent_to_orders_by_name TEXT;
