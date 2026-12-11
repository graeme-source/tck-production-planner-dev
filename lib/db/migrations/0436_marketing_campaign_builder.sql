-- Campaign builder (Graeme, 11 Dec 2026). Objective I.
--
-- From a phase or a product drop on the marketing calendar, the Planner
-- plans a series of emails, writes and checks them, and creates them in
-- Klaviyo as drafts when someone presses the button. Rules:
-- @workspace/marketing-calendar campaigns.ts.
--
-- marketing_campaign_settings  ONE row (id = 1): the editable defaults
--                              (rulebook, audiences, who gets each step).
-- marketing_campaign_sets      one per phase (marketing_events row; a
--                              product drop has its own event): the brief.
-- marketing_campaign_emails    the emails. Regenerating writes a new
--                              `generation` and keeps the old rows, so the
--                              previous version can be brought back.
-- marketing_campaign_history   who did what, for the record.
--
-- Nothing here sends or schedules anything. Safe to run twice.

CREATE TABLE IF NOT EXISTS marketing_campaign_settings (
  id integer PRIMARY KEY,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by_id integer REFERENCES app_users(id) ON DELETE SET NULL,
  updated_by_name text,
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS marketing_campaign_sets (
  id serial PRIMARY KEY,
  event_id integer NOT NULL REFERENCES marketing_events(id) ON DELETE CASCADE,
  brief jsonb NOT NULL DEFAULT '{}'::jsonb,
  generation integer NOT NULL DEFAULT 0,
  created_by_name text,
  updated_by_name text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS marketing_campaign_sets_event_idx ON marketing_campaign_sets (event_id);

CREATE TABLE IF NOT EXISTS marketing_campaign_emails (
  id serial PRIMARY KEY,
  set_id integer NOT NULL REFERENCES marketing_campaign_sets(id) ON DELETE CASCADE,
  generation integer NOT NULL,
  position integer NOT NULL,
  step_key text NOT NULL,
  step_label text NOT NULL,
  send_at timestamptz NOT NULL,
  name text NOT NULL,
  subject text NOT NULL DEFAULT '',
  preview_text text NOT NULL DEFAULT '',
  headline text NOT NULL DEFAULT '',
  caption text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  hero_alt text NOT NULL DEFAULT '',
  hero_image_url text NOT NULL DEFAULT '',
  review_quote text NOT NULL DEFAULT '',
  review_name text NOT NULL DEFAULT '',
  link_url text NOT NULL DEFAULT '',
  included jsonb NOT NULL DEFAULT '[]'::jsonb,
  excluded jsonb NOT NULL DEFAULT '[]'::jsonb,
  tag text NOT NULL DEFAULT '',
  edited boolean NOT NULL DEFAULT false,
  klaviyo_campaign_id text,
  klaviyo_message_id text,
  klaviyo_pushed_at timestamptz,
  klaviyo_pushed_hash text,
  removed_at timestamptz,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketing_campaign_emails_set_idx ON marketing_campaign_emails (set_id, generation, position);

CREATE TABLE IF NOT EXISTS marketing_campaign_history (
  id serial PRIMARY KEY,
  set_id integer NOT NULL REFERENCES marketing_campaign_sets(id) ON DELETE CASCADE,
  user_id integer REFERENCES app_users(id) ON DELETE SET NULL,
  user_name text,
  action text NOT NULL,
  summary text NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketing_campaign_history_set_idx ON marketing_campaign_history (set_id, id);
