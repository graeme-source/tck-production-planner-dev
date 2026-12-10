-- Leftover filling report: a record of every Mix +g change made with the
-- report's "Action these changes" button (Graeme, 10 Dec 2026). Objectives
-- C and F.
--
-- The button changes the recipe for him so nothing is mistyped. Each line
-- changed is written here with its before and after, who pressed it and
-- which week's report it came from. The report also reads the newest row
-- for a recipe: days made BEFORE that change were made with the old Mix +g,
-- so they no longer count towards the next suggestion — otherwise the same
-- change would be suggested, and applied, again every Monday.
--
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS filling_report_actions (
  id serial PRIMARY KEY,
  recipe_id integer NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  line_kind text NOT NULL,
  item_name text NOT NULL,
  before_grams numeric(10, 2) NOT NULL,
  after_grams numeric(10, 2) NOT NULL,
  applied_by_user_id integer,
  applied_by_name text,
  applied_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS filling_report_actions_recipe_idx
  ON filling_report_actions (recipe_id, applied_at DESC);
