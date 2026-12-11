-- Red Wine Gravy: the recipe as Graeme made it (11 Dec 2026). Objectives B, D.
--
-- He made the 4x batch from today's plan and changed three things:
--   flour        470 g in total, as ONE line (the first flour line's 300 g
--                plus 170 g; the second 30 g-a-mix flour line was never
--                added and "doesn't make sense" as a second line)
--   water        200 g more
--   tomato paste 400 g more
-- The plan said 18 kg; it weighed 13.9 kg.
--
-- Per mix (a quarter of his batch), in each ingredient's own unit:
--   Plain Flour (kg)     0.075 + 0.030 on two lines  ->  0.1175 on one
--   Tap Water (kg)       1.000                       ->  1.050
--   Tomato Puree (g)     500                         ->  600
-- Everything else is unchanged. What goes in is now 5.7905 kg a mix
-- (23.162 kg for his four), and 13.9 kg came out: a yield of 60.01%,
-- 3.475 kg a mix. The 80% it replaces was only ever an estimate.
--
-- Each step checks the line is still as it was, so this is safe to run
-- twice and does nothing if the recipe has been edited by hand since.

UPDATE sub_recipe_ingredients SET quantity = 0.1175
 WHERE id = 1153 AND sub_recipe_id = 74 AND ingredient_id = 98 AND quantity = 0.075;

DELETE FROM sub_recipe_ingredients
 WHERE id = 1162 AND sub_recipe_id = 74 AND ingredient_id = 98 AND quantity = 0.030
   AND EXISTS (SELECT 1 FROM sub_recipe_ingredients WHERE id = 1153 AND quantity = 0.1175);

UPDATE sub_recipe_ingredients SET quantity = 1.05
 WHERE id = 1155 AND sub_recipe_id = 74 AND ingredient_id = 95 AND quantity = 1.0;

UPDATE sub_recipe_ingredients SET quantity = 600
 WHERE id = 1161 AND sub_recipe_id = 74 AND ingredient_id = 37 AND quantity = 500;

UPDATE sub_recipes
   SET yield = 3.475,
       yield_percent = 60.01,
       notes = notes || E'\n\nAs made 2026-12-11 (Graeme, 4x batch): flour 117.5 g a mix on one line (was 75 g + 30 g), water 1.05 kg (was 1 kg), tomato puree 600 g (was 500 g). Weighed yield 13.9 kg from 23.162 kg in = 60%, 3.475 kg a mix (the 80% before was an estimate).'
 WHERE id = 74 AND name = 'Red Wine Gravy' AND yield = 4.5024 AND yield_percent = 80.00;
