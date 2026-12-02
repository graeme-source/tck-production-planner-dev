-- Quarterly investor reports, built from the Planner's numbers in the design
-- of the InDesign reports (Graeme, 2 Dec 2026). Objective I. Founder only.
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS investor_reports (
  id                  SERIAL PRIMARY KEY,
  period_from         TEXT NOT NULL,                 -- YYYY-MM, first month covered
  period_to           TEXT NOT NULL,                 -- YYYY-MM, last month covered
  status              TEXT NOT NULL DEFAULT 'draft', -- draft | final | sent
  sections            JSONB NOT NULL DEFAULT '[]',   -- the pages (lib/investor-report sections.ts)
  facts               JSONB,                         -- the numbers as last read; frozen once final
  notes               TEXT NOT NULL DEFAULT '',      -- what happened this period, for the AI drafts
  suggestions         JSONB,                         -- the last AI suggestions and drafts
  dismissed           JSONB NOT NULL DEFAULT '[]',   -- suggestion ids set aside
  pdf                 BYTEA,                         -- the final PDF, exactly as sent
  pdf_made_at         TIMESTAMPTZ,
  public_token        TEXT UNIQUE,                   -- random; the investors' download link
  klaviyo_campaign_id TEXT,
  klaviyo_status      TEXT,
  sent_at             TIMESTAMPTZ,
  version             INTEGER NOT NULL DEFAULT 1,    -- bumps on every save, so two tabs can't overwrite each other
  created_by          INTEGER,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Photos for the cover and the final note page (the defaults ship with the
-- server: artifacts/api-server/assets/investor-report).
CREATE TABLE IF NOT EXISTS investor_report_photos (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  data        BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
