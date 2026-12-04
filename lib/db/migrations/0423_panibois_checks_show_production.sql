-- Ovens panibois checks show the day's production (issue #419, Dave Bewsey;
-- Graeme approved 4 Dec 2026). The closing check "Restock panibois for next
-- day production" shows the NEXT plan's total batches and packs; the opening
-- check "Check you have enough panibois for the days production" shows
-- today's. Rules: api-server lib/plan-production-totals.ts. Objective F.
--
-- Only attaches the live figure to the two existing items, and only if they
-- have none — an item someone has since given another figure is left alone.
-- No box count: the panibois-per-box and per-batch numbers are unconfirmed.
-- Safe to run twice.
UPDATE checklist_templates
   SET dynamic_data_type = 'next_day_production'
 WHERE station_type = 'ovens' AND category = 'closing'
   AND title ILIKE 'Restock panibois%'
   AND dynamic_data_type IS NULL;

UPDATE checklist_templates
   SET dynamic_data_type = 'todays_production'
 WHERE station_type = 'ovens' AND category = 'opening'
   AND title ILIKE 'Check you have enough panibois%'
   AND dynamic_data_type IS NULL;
