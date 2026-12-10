-- Beef Dry Rub: the dry ingredients of the Red Wine Braised Beef with
-- Mushrooms become one bulk dry mix (Graeme, 10 Dec 2026). Objective B.
--
-- The team want to make the dry mix up in bulk and weigh ONE rub onto the
-- beef, instead of six small weighings every time the beef is prepped.
--
-- Per 0.97 kg of diced beef the braise used: salt 8 g, cracked black pepper
-- 3 g, demerara 5 g, rosemary 3 g, dried thyme 1.5 g, plain flour 35 g
-- = 55.5 g. The new sub-recipe is that x100 (a 5.55 kg batch, enough for
-- 97 kg of beef), so the proportions are exactly as before, and the braise
-- takes 0.0555 kg of it as a marinade for the diced beef. The braise's total
-- weight, yield and cost are therefore unchanged.
--
-- The wine, beef stock, chestnut mushrooms, onions, tomato puree and garlic
-- confit stay as their own lines on the beef. The chestnut mushrooms are
-- also marked "prep at Main Prep" (Graeme ticked it; it had not saved).
--
-- The braise used FRESH rosemary (ingredient 19), which will not keep in a
-- bulk dry mix, so the rub uses the dried rosemary (224) at the same weight
-- (Graeme's choice, 10 Dec). The fresh rosemary line comes off the braise.
--
-- Every step checks first, so this is safe to run twice, and does nothing on
-- a database that has no such braise.

INSERT INTO sub_recipes (name, description, yield, yield_unit, notes, shelf_life_days)
SELECT 'Beef Dry Rub',
       'Bulk dry mix for the Red Wine Braised Beef with Mushrooms.',
       5.55, 'kg',
       'Use 55.5 g for every 0.97 kg of diced beef (57 g per kg).',
       0
 WHERE EXISTS (SELECT 1 FROM sub_recipes WHERE id = 76 AND name = 'Red Wine Braised Beef with Mushrooms')
   AND NOT EXISTS (SELECT 1 FROM sub_recipes WHERE name = 'Beef Dry Rub');

-- Quantities are in each ingredient's own unit (kg or g), x100 the braise's.
INSERT INTO sub_recipe_ingredients (sub_recipe_id, ingredient_id, quantity)
SELECT r.id, i.id, v.quantity
  FROM sub_recipes r
  JOIN (VALUES
         (3,   'kg', 0.8),    -- Table Salt            800 g
         (215, 'g',  300),    -- Cracked Black Pepper  300 g
         (27,  'kg', 0.5),    -- Demerara Sugar        500 g
         (224, 'g',  300),    -- Rosemary (dried)      300 g
         (62,  'g',  150),    -- Dried Thyme           150 g
         (98,  'kg', 3.5)     -- Plain Flour           3.5 kg
       ) AS v(ingredient_id, unit, quantity) ON TRUE
  JOIN ingredients i ON i.id = v.ingredient_id AND i.unit = v.unit
 WHERE r.name = 'Beef Dry Rub'
   AND NOT EXISTS (SELECT 1 FROM sub_recipe_ingredients x WHERE x.sub_recipe_id = r.id);

-- The braise takes the rub as one marinade line on the diced beef — only once
-- the rub really holds all six ingredients.
INSERT INTO sub_recipe_sub_recipes (sub_recipe_id, component_sub_recipe_id, quantity, marinade_for_ingredient_id, marinade_add_at_cooking)
SELECT 76, r.id, 0.0555, 154, FALSE
  FROM sub_recipes r
 WHERE r.name = 'Beef Dry Rub'
   AND (SELECT count(*) FROM sub_recipe_ingredients x WHERE x.sub_recipe_id = r.id) = 6
   AND EXISTS (SELECT 1 FROM sub_recipes WHERE id = 76 AND name = 'Red Wine Braised Beef with Mushrooms')
   AND EXISTS (SELECT 1 FROM sub_recipe_ingredients WHERE sub_recipe_id = 76 AND ingredient_id = 154)
   AND NOT EXISTS (SELECT 1 FROM sub_recipe_sub_recipes y WHERE y.sub_recipe_id = 76 AND y.component_sub_recipe_id = r.id);

-- ...and its own six dry lines go, now that the rub carries them.
DELETE FROM sub_recipe_ingredients
 WHERE sub_recipe_id = 76
   AND ingredient_id IN (3, 215, 27, 19, 62, 98)
   AND marinade_for_ingredient_id = 154
   AND EXISTS (
         SELECT 1 FROM sub_recipe_sub_recipes y
           JOIN sub_recipes r ON r.id = y.component_sub_recipe_id
          WHERE y.sub_recipe_id = 76 AND r.name = 'Beef Dry Rub');

-- Chestnut mushrooms: sliced at Main Prep, added to the beef on Raw Meat.
UPDATE sub_recipe_ingredients
   SET marinade_prep_at_main = TRUE
 WHERE sub_recipe_id = 76
   AND ingredient_id = 122
   AND marinade_for_ingredient_id = 154
   AND marinade_prep_at_main = FALSE
   AND EXISTS (SELECT 1 FROM sub_recipes WHERE id = 76 AND name = 'Red Wine Braised Beef with Mushrooms');
