import { pgTable, serial, text, numeric, integer, timestamp, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { ingredientsTable } from "./ingredients";

export const subRecipesTable = pgTable("sub_recipes", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  yield: numeric("yield", { precision: 10, scale: 4 }).notNull(),
  yieldUnit: text("yield_unit").notNull(),
  notes: text("notes"),
  shelfLifeDays: integer("shelf_life_days"),
  isBase: boolean("is_base").notNull().default(false),
  expandInPrep: boolean("expand_in_prep").notNull().default(false),
  // Main Prep weighs this sub-recipe as ONE tin per recipe (Garlic Butter).
  // Migration 0240 — replaced a hard-coded name list.
  prepOneTinPerRecipe: boolean("prep_one_tin_per_recipe").notNull().default(false),
  // Dough that is mixed on the production day itself (cinnamon bun dough)
  // rather than the day before like calzone dough. The dough station shows
  // these on the plan's own day and keeps them out of the day-before view.
  madeOnProductionDay: boolean("made_on_production_day").notNull().default(false),
  // Manual yield percentage. NULL = automatic: `yield` is recomputed on every
  // save as 100% of the total component weight, so it can never drift from
  // the recipe (the Bun Dough yield went stale after milk was added and
  // silently inflated every scaled quantity by 1.5× — 2026-08-20). Set a
  // percentage only when the process genuinely loses weight (a reduced
  // sauce); `yield` then tracks total × yieldPercent / 100 instead.
  yieldPercent: numeric("yield_percent", { precision: 6, scale: 2 }),
  labelDeclaration: text("label_declaration"),
  // Minutes to make ONE batch (the yield). Only pre-fills "How long to make
  // it again?" when it's wasted (migration 0153). NULL = not known.
  standardPrepMinutes: integer("standard_prep_minutes"),
  // Cooked and must be cooled: Prep records the cook-out core temperature
  // and "into blast chiller"; Wrapping ticks "chilling finished" (migration
  // 0228, issue #244). The tick box on the sub-recipe — never a name match.
  cookChillRequired: boolean("cook_chill_required").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const subRecipeIngredientsTable = pgTable("sub_recipe_ingredients", {
  id: serial("id").primaryKey(),
  subRecipeId: integer("sub_recipe_id").notNull().references(() => subRecipesTable.id, { onDelete: "cascade" }),
  ingredientId: integer("ingredient_id").notNull().references(() => ingredientsTable.id, { onDelete: "restrict" }),
  quantity: numeric("quantity", { precision: 14, scale: 6 }).notNull(), // 0.001 g on kg items (migration 0134)
  // When true, this component is kept in the sub-recipe for ratio math
  // but hidden from the prep-station expansion. Used for things like the
  // "absorbed" water in a pasta sub-recipe: we need the quantity to scale
  // the other ingredients correctly, but the prep team shouldn't see it
  // as an item to weigh out.
  hideFromPrep: boolean("hide_from_prep").notNull().default(false),
  // Same marinade semantics as recipe components, one level down: this
  // component preps WITH the named raw meat (raw-meat station marinade
  // panel) rather than at its own category station. Lets a cooked-down
  // component live in a sub-recipe without losing the grouping
  // (migration 0111; Philly slow-cook beef restructure, 2026-09-17).
  marinadeForIngredientId: integer("marinade_for_ingredient_id").references(() => ingredientsTable.id, { onDelete: "set null" }),
  marinadeAddAtCooking: boolean("marinade_add_at_cooking").notNull().default(false),
  // Prepped (and ticked) at Main Prep instead of on the Raw Meat screen,
  // where it stays as an "add in" line (migration 0431).
  marinadePrepAtMain: boolean("marinade_prep_at_main").notNull().default(false),
  // Position of this line in the sub-recipe's list (edit screen and make
  // checklist), shared with sub_recipe_sub_recipes.sort_order. NULL = never
  // ordered (migration 0435; api-server lib/sub-recipe-line-order.ts).
  sortOrder: integer("sort_order"),
});

export const subRecipeSubRecipesTable = pgTable("sub_recipe_sub_recipes", {
  id: serial("id").primaryKey(),
  subRecipeId: integer("sub_recipe_id").notNull().references(() => subRecipesTable.id, { onDelete: "cascade" }),
  componentSubRecipeId: integer("component_sub_recipe_id").notNull().references(() => subRecipesTable.id, { onDelete: "restrict" }),
  quantity: numeric("quantity", { precision: 14, scale: 6 }).notNull(), // 0.001 g on kg items (migration 0134)
  // A nested sub-recipe (a rub) can be a marinade for a meat in the parent
  // sub-recipe — mirrors recipe_sub_recipes.marinade_for_ingredient_id.
  marinadeForIngredientId: integer("marinade_for_ingredient_id").references(() => ingredientsTable.id, { onDelete: "set null" }),
  marinadeAddAtCooking: boolean("marinade_add_at_cooking").notNull().default(false),
  // See sub_recipe_ingredients.sort_order (migration 0435).
  sortOrder: integer("sort_order"),
});

export const insertSubRecipeSchema = createInsertSchema(subRecipesTable).omit({ id: true, createdAt: true });
export const insertSubRecipeIngredientSchema = createInsertSchema(subRecipeIngredientsTable).omit({ id: true });
export const insertSubRecipeSubRecipeSchema = createInsertSchema(subRecipeSubRecipesTable).omit({ id: true });
export type InsertSubRecipe = z.infer<typeof insertSubRecipeSchema>;
export type SubRecipe = typeof subRecipesTable.$inferSelect;
export type SubRecipeIngredient = typeof subRecipeIngredientsTable.$inferSelect;
export type SubRecipeSubRecipe = typeof subRecipeSubRecipesTable.$inferSelect;
