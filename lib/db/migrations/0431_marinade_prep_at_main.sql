-- "Prep at Main Prep" for a marinade line (Graeme, 9 Dec 2026). Objective B.
--
-- A line linked to a raw meat ("Marinade for …") is prepped on the Raw Meat
-- screen, with its meat. That is right for salt and stock, but the chestnut
-- mushrooms in the slow beef are a veg-prep job: the team finished veg prep,
-- got to the raw section and only then found mushrooms still to do.
--
-- This flag, set per line in the recipe / sub-recipe editor, lists the line
-- at Main Prep to be prepped and ticked there. It stays on the Raw Meat
-- screen as an "add in" line, and still counts toward the meat's tray weight.
--
-- Default false: nothing moves until someone ticks the box. Safe to run twice.

ALTER TABLE sub_recipe_ingredients
  ADD COLUMN IF NOT EXISTS marinade_prep_at_main boolean NOT NULL DEFAULT false;

ALTER TABLE recipe_ingredients
  ADD COLUMN IF NOT EXISTS marinade_prep_at_main boolean NOT NULL DEFAULT false;
