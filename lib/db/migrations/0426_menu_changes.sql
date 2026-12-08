-- Menu changes: product drops, launches and retirements (Graeme, 8 Dec 2026;
-- Objective C — ordering never caught out by a recipe change).
--
-- "We can actually assign recipes to the calendar ... we're going to put this
-- recipe on the menu from production on this day, and then also have a sales
-- date and a delivery date." A menu change is one recipe coming onto or
-- leaving the menu, with an estimated number of batches per production day.
-- It drives the ordering advice on the Orders page (unusual ingredients,
-- ones we'll use far more of, ones to run down) and sits on the marketing
-- calendar as a phase whose dates follow it (marketing_events.menu_change_id,
-- the same arrangement as a test box).
--
-- kind: drop   = a few delivery days only, not on the normal menu
--       launch = added to the menu
--       retire = coming off the menu (production_from is the LAST production
--                day, delivery_from the last delivery day)
--
-- menu_change_actions: what was locked in for one ingredient of a change —
-- the kanban level before and after, so it can be put back, and who did it.
-- All advice is a suggestion; nothing changes until someone locks it in.

CREATE TABLE IF NOT EXISTS menu_changes (
  id                     SERIAL PRIMARY KEY,
  recipe_id              INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  kind                   TEXT NOT NULL,
  production_from        DATE NOT NULL,
  delivery_from          DATE NOT NULL,
  sales_from             DATE,
  end_date               DATE,
  production_days        INTEGER,
  batches_per_production NUMERIC(8, 2) NOT NULL DEFAULT 0,
  notes                  TEXT,
  created_by_id          INTEGER REFERENCES app_users(id) ON DELETE SET NULL,
  created_by_name        TEXT,
  updated_by_id          INTEGER REFERENCES app_users(id) ON DELETE SET NULL,
  updated_by_name        TEXT,
  created_at             TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMP NOT NULL DEFAULT NOW(),
  deleted_at             TIMESTAMP
);
CREATE INDEX IF NOT EXISTS menu_changes_production_from_idx ON menu_changes (production_from);

CREATE TABLE IF NOT EXISTS menu_change_actions (
  id                       SERIAL PRIMARY KEY,
  menu_change_id           INTEGER NOT NULL REFERENCES menu_changes(id) ON DELETE CASCADE,
  ingredient_id            INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  -- kanban = the kanban level was changed; noted = seen, nothing changed
  action                   TEXT NOT NULL,
  previous_kanban_quantity NUMERIC(10, 4),
  new_kanban_quantity      NUMERIC(10, 4),
  queued_order             BOOLEAN NOT NULL DEFAULT FALSE,
  by_user_id               INTEGER REFERENCES app_users(id) ON DELETE SET NULL,
  by_user_name             TEXT,
  created_at               TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (menu_change_id, ingredient_id)
);

ALTER TABLE marketing_events
  ADD COLUMN IF NOT EXISTS menu_change_id INTEGER REFERENCES menu_changes(id) ON DELETE SET NULL;

-- How many days before first production the advice starts showing (incoming
-- recipes), and before last production for a recipe that is leaving.
INSERT INTO app_settings (key, value) VALUES ('menu_change_notice_days', '7') ON CONFLICT (key) DO NOTHING;
INSERT INTO app_settings (key, value) VALUES ('menu_change_retire_notice_days', '21') ON CONFLICT (key) DO NOTHING;
