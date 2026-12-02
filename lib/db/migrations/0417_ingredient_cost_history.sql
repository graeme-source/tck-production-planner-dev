-- A dated record of every ingredient and supply price (Graeme, 2 Dec 2026:
-- "keep a history of every ingredient and supply ... so that we can look at
-- accurate costings and margins ... for previous periods, even if the prices
-- have changed since then ... log the prices for ... whenever the changes
-- occurred in the system, so we can see them"). Objective I.
--
-- Until now `ingredients` held only today's price, so every past month was
-- re-costed at today's prices the moment a price changed.
--
-- One row per change: the cost fields AS THEY STOOD from changed_at onwards
-- (a full snapshot, so "the costs on day D" is simply the latest row at or
-- before D). Supplies are ingredients (perishable = false), so this covers
-- both.
--
-- Written by a database trigger, not by the routes: prices are changed from
-- six different places (the ingredient form, the Orders unlock, CSV import,
-- invoice price reviews, linking a Shopify product, new ingredients) and a
-- trigger can't miss one, now or when a seventh is added. It records only
-- real changes — the form re-saves every field each time.
--
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS ingredient_cost_history (
  id SERIAL PRIMARY KEY,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- 'baseline' = the price when history began (this migration);
  -- 'created' = a new ingredient; 'changed' = an edit.
  kind TEXT NOT NULL DEFAULT 'changed',
  cost_per_pack NUMERIC(10, 4) NOT NULL,
  secondary_cost_per_pack NUMERIC(10, 4),
  pack_weight NUMERIC(10, 4) NOT NULL,
  processing_ratio NUMERIC(5, 4),
  shopify_units_per_pack NUMERIC(10, 2),
  category TEXT
);
CREATE INDEX IF NOT EXISTS ix_ingredient_cost_history_lookup
  ON ingredient_cost_history (ingredient_id, changed_at);

CREATE OR REPLACE FUNCTION ingredient_cost_history_record() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.cost_per_pack IS NOT DISTINCT FROM OLD.cost_per_pack
     AND NEW.secondary_cost_per_pack IS NOT DISTINCT FROM OLD.secondary_cost_per_pack
     AND NEW.pack_weight IS NOT DISTINCT FROM OLD.pack_weight
     AND NEW.processing_ratio IS NOT DISTINCT FROM OLD.processing_ratio
     AND NEW.shopify_units_per_pack IS NOT DISTINCT FROM OLD.shopify_units_per_pack
     AND NEW.category IS NOT DISTINCT FROM OLD.category THEN
    RETURN NEW;
  END IF;
  INSERT INTO ingredient_cost_history
    (ingredient_id, kind, cost_per_pack, secondary_cost_per_pack, pack_weight, processing_ratio, shopify_units_per_pack, category)
  VALUES
    (NEW.id, CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'changed' END,
     NEW.cost_per_pack, NEW.secondary_cost_per_pack, NEW.pack_weight, NEW.processing_ratio, NEW.shopify_units_per_pack, NEW.category);
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ingredient_cost_history_record ON ingredients;
CREATE TRIGGER ingredient_cost_history_record
  AFTER INSERT OR UPDATE ON ingredients
  FOR EACH ROW EXECUTE FUNCTION ingredient_cost_history_record();

-- Where history begins: today's price for everything already here. Dates
-- before this fall back to it (the earliest price we know).
INSERT INTO ingredient_cost_history
  (ingredient_id, kind, cost_per_pack, secondary_cost_per_pack, pack_weight, processing_ratio, shopify_units_per_pack, category)
SELECT i.id, 'baseline', i.cost_per_pack, i.secondary_cost_per_pack, i.pack_weight, i.processing_ratio, i.shopify_units_per_pack, i.category
  FROM ingredients i
 WHERE NOT EXISTS (SELECT 1 FROM ingredient_cost_history h WHERE h.ingredient_id = i.id);
