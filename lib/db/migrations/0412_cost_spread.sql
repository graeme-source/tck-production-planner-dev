-- Spreading a cost (Graeme, 1 Dec 2026). Objective I. Safe to run twice.
--
-- A card transaction or an Inbox invoice can be marked as a cost to spread:
--   spread_kind   'prepayment' (e.g. an annual fee over 12 months) or
--                 'capital' (equipment, depreciated over 3 or 5 years);
--                 NULL = not spread — what everything did before.
--   spread_months how many months it spreads over (12, 36, 60).
--   spread_from   the first month it counts in (always the 1st).
-- It tells the finance team how to post it, and the P&L's Estimated view
-- spreads the unposted amount across those months.
ALTER TABLE fin_lines ADD COLUMN IF NOT EXISTS spread_kind TEXT;
ALTER TABLE fin_lines ADD COLUMN IF NOT EXISTS spread_months INTEGER;
ALTER TABLE fin_lines ADD COLUMN IF NOT EXISTS spread_from DATE;
ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS spread_kind TEXT;
ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS spread_months INTEGER;
ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS spread_from DATE;
