-- The order a sub-recipe's lines are listed in (Graeme, 11 Dec 2026).
-- Objective B.
--
-- The make checklist ("Replenish Red Wine Gravy") listed the lines in the
-- order they happened to be typed in, so the list did not follow the order
-- things go into the pan. sort_order is the position of a line within its
-- sub-recipe, shared by both tables so an ingredient and a sub-recipe inside
-- the sub-recipe can sit in any order relative to each other.
--
-- NULL = never ordered: those lines keep today's order (ingredients, then
-- sub-recipes, each as typed) and sit after any ordered lines. Nothing
-- changes on any screen until someone unlocks a list and moves a line.
-- Safe to run twice.

ALTER TABLE sub_recipe_ingredients
  ADD COLUMN IF NOT EXISTS sort_order integer;

ALTER TABLE sub_recipe_sub_recipes
  ADD COLUMN IF NOT EXISTS sort_order integer;
