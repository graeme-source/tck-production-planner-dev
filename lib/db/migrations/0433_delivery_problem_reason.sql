-- Goods-in: part of a delivery can be rejected for its shelf life, and the
-- supplier is told (Graeme, 10 Dec 2026). Objective D.
--
-- On 9 Dec 10 kg of a 22.5 kg chicken delivery went back for its use-by
-- date and the rest was kept. Photos were taken, but no report went to the
-- supplier: the shelf-life report only covers a WHOLE line that is under
-- the ingredient's minimum, and the only way to mark part of a line was
-- "Damaged / broken".
--
-- The problem mark on a delivery line (delivery_damage_reports, migration
-- 0199) now carries a reason: damaged, short shelf life, or something else.
-- For short shelf life it also keeps the use-by date on the affected ones
-- and the ingredient's agreed minimum at the time, so the report reads the
-- same as the automatic one.
--
-- Rows already there were all damage, which is the default. Safe to run
-- twice.

ALTER TABLE delivery_damage_reports
  ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT 'damaged';

ALTER TABLE delivery_damage_reports
  ADD COLUMN IF NOT EXISTS use_by_date date;

ALTER TABLE delivery_damage_reports
  ADD COLUMN IF NOT EXISTS min_shelf_life_days integer;
