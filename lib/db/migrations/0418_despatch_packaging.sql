-- Big-week packaging check (Graeme, 2 Dec 2026): 800+ orders in a week and
-- the small insulation nearly ran out, because a kanban card only holds
-- enough for an ordinary week. To forecast it, the app needs to know which
-- supplies go out with every order. These flags say so on the supply itself:
--   despatch_use_box        which outgoing orders use it: 'small' | 'large' |
--                           'every' box. NULL = not used per order (off).
--   despatch_use_per_order  how many of it (in its own unit) one order uses.
--   despatch_use_ice_rule   ice packs: the number follows the weather rule
--                           (ice_pack_rules) instead of a fixed figure.
-- Read by api-server lib/despatch-packaging-data.ts. Objective C.
-- Safe to run twice.
ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS despatch_use_box TEXT;
ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS despatch_use_per_order NUMERIC(10,4);
ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS despatch_use_ice_rule BOOLEAN NOT NULL DEFAULT false;
