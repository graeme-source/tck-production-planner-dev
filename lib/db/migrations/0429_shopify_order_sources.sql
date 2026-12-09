-- Where each Shopify order came from (Graeme, 9 Dec 2026: "a column next to
-- the order type ... Meta, Google, Organic ... and Chat as the source" for
-- the ChatGPT ad). Objective I. Safe to run twice.
--
-- shopify_order_sources  Shopify's customer journey for an order (its first
--   and last visit: referrer, landing page, UTM tags), read once from the
--   Admin GraphQL API and kept, so Every order on Numbers can show the
--   source without asking Shopify again. The channel (Meta, Google, ChatGPT,
--   email…) is worked out from this when read (api-server lib/order-source.ts),
--   so a change to those rules needs no re-fetch.
--   ready = Shopify had finished the journey; a not-ready one is asked again.
CREATE TABLE IF NOT EXISTS shopify_order_sources (
  order_id BIGINT PRIMARY KEY,
  source_name TEXT,
  ready BOOLEAN NOT NULL DEFAULT FALSE,
  journey JSONB,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
