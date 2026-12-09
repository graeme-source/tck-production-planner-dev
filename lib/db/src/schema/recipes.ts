import { pgTable, serial, text, numeric, integer, timestamp, check, boolean } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { ingredientsTable } from "./ingredients";
import { subRecipesTable } from "./sub_recipes";

export const recipesTable = pgTable("recipes", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  // The Shopify product page's description (migration 0345): a paragraph or
  // two on what the recipe is and why it's special — drafted with AI on the
  // Details tab and reviewed. `description` stays the short recipe line
  // (custom.product_recipe metafield).
  shopifyListingDescription: text("shopify_listing_description"),
  servings: numeric("servings", { precision: 10, scale: 4 }).notNull(),
  servingUnit: text("serving_unit").notNull(),
  category: text("category"),
  notes: text("notes"),
  // Portions per pack. Blank (null) = sold by weight, e.g. fried chicken
  // (migration 0286): the website then gets nutrition per 100 g only.
  // Everywhere else blank behaves as 1 — select it with recipePackSizeOrOne
  // or read it through effectivePackSize (@workspace/units).
  packSize: numeric("pack_size", { precision: 10, scale: 4 }).default("1"),
  rrp: numeric("rrp", { precision: 10, scale: 4 }).notNull().default("0"),
  packagingCost: numeric("packaging_cost", { precision: 10, scale: 4 }).notNull().default("0"),
  labourCost: numeric("labour_cost", { precision: 10, scale: 4 }).notNull().default("0"),
  portionsPerBatch: integer("portions_per_batch").notNull().default(10),
  targetBuildSeconds: integer("target_build_seconds"),
  shelfLifeDays: integer("shelf_life_days"),
  tinSize: text("tin_size"),
  maxBatchesPerTin: integer("max_batches_per_tin"),
  // Hard process ceiling on batches of this recipe in one day, driven by
  // equipment rather than staffing (e.g. BBQ pulled pork: 30, limited by slow
  // meat cooking). Null = no per-recipe limit. Schedulers must warn-and-allow
  // on override, never hard-block — Graeme's call, 2026-07-28.
  maxBatchesPerDay: integer("max_batches_per_day"),
  sopUrl: text("sop_url"),
  // Name of the pinned Label LIVE design used when printing this recipe's
  // ingredient-deck label via the labellive:// URL scheme. Null = no label
  // printing mapped yet.
  labelLiveDesignName: text("label_live_design_name"),
  fillWeightGrams: numeric("fill_weight_grams", { precision: 10, scale: 2 }),
  baseType: text("base_type"),
  baseWeightGrams: numeric("base_weight_grams", { precision: 10, scale: 2 }),
  isCoreMenu: boolean("is_core_menu").notNull().default(false),
  // The recipe's F2F (frozen) Shopify product (migration 0397, 25 Nov 2026):
  // costed as the recipe; where the fridge → freezer move adds stock.
  f2fVariantId: text("f2f_variant_id"),
  f2fProductTitle: text("f2f_product_title"),
  f2fVariantTitle: text("f2f_variant_title"),
  isCurrentSpecial: boolean("is_current_special").notNull().default(false),
  // Product is wrapped and held in the production fridge (core calzones, test
  // calzones, mac cheese). Frozen / F2F / clearance / Wonky lines stay false.
  // Drives the Create Plan "additional chilled dispatches" suggestions and
  // which recipes appear on the fridge stock count.
  isFridgeProduct: boolean("is_fridge_product").notNull().default(false),
  // Drives which oven defaults to apply at the building station's first-batch
  // overlay. Nullable for legacy rows; kept as text so we can extend without a
  // migration if a third profile is ever added.
  dietaryCategory: text("dietary_category"),
  // Per-recipe oven override (migration 0118). NULL = bake at the dietary
  // profile's standard from app_settings. When set and different from that
  // standard, the building station shows an "oven change" reminder.
  ovenTempC: integer("oven_temp_c"),
  ovenTimeSeconds: integer("oven_time_seconds"),
  color: text("color"),
  // Optional second identity colour (migration 0185). NULL = single colour,
  // shown exactly as before. Drawn beside the primary everywhere through the
  // frontend's recipe-colour helper (split dots, stacked bands).
  secondaryColor: text("secondary_color"),
  cookingLossPercent: numeric("cooking_loss_percent", { precision: 5, scale: 2 }).notNull().default("3"),
  // Grams trimmed off the filling weight shown to the builders, per batch.
  // Display only: costing, prep quantities, the filling mix and the printed
  // plan all stay on the recipe's real number. It exists so that when we come
  // up a couple of packs short every run, we can build fractionally lighter
  // and land on the pack count instead of re-cutting the recipe.
  builderFillingDeductionGrams: integer("builder_filling_deduction_grams").notNull().default(0),
  fillingAssemblyOrder: integer("filling_assembly_order"),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
  // Archive (migration 0141). NULL = active. An archived recipe is hidden
  // from the Recipes list and every "choose a recipe" picker but never
  // deleted or altered; plans that used it keep showing it. FK to app_users
  // (ON DELETE SET NULL) lives in the migration.
  archivedAt: timestamp("archived_at"),
  archivedById: integer("archived_by_id"),
  archivedByName: text("archived_by_name"),
  // Draft (migration 0142). Stage = archived if archivedAt; else draft if
  // isDraft; else on the menu. A draft is being developed: hidden from
  // production pickers, never Core menu or the current special. isDraft
  // survives archiving, so restoring an archived draft returns it to Drafts.
  isDraft: boolean("is_draft").notNull().default(false),
  // Always in stock, so an order holding it can change delivery date even
  // while the recipe is a draft or test production (date-locked-products).
  dateChangeSafe: boolean("date_change_safe").notNull().default(false),
  draftedAt: timestamp("drafted_at"),
  draftedByName: text("drafted_by_name"),
  publishedAt: timestamp("published_at"),
  publishedByName: text("published_by_name"),
  // Production route (migration 0202) — read through
  // @workspace/production-schedule recipe-route.ts, never by product name.
  // skipOvens: no ovens step; wrapping follows the builders' batches.
  skipOvens: boolean("skip_ovens").notNull().default(false),
  // prepOnly (migration 0368): prepped as normal, then made by hand — off the
  // dough, sheeting, mixing, building, ovens and wrapping stations.
  prepOnly: boolean("prep_only").notNull().default(false),
  // Where the wrapping station sends packs by default: 'fridge' | 'freezer'.
  defaultStorage: text("default_storage").notNull().default("fridge"),
  // Each freezer add at wrapping adds +N to the mapped Shopify variant
  // (take-backs reverse it) through the shopify_wrap_pushes ledger.
  shopifyPushOnWrap: boolean("shopify_push_on_wrap").notNull().default(false),
  // Left out of the calzone KPIs (pace, team efficiency, defects, calzone
  // batch counts) while still made on the main-kitchen stations.
  excludeFromKpis: boolean("exclude_from_kpis").notNull().default(false),
  // Calzone batches of day capacity one batch of this recipe uses. Null = 1.
  calzoneBatchEquivalent: numeric("calzone_batch_equivalent", { precision: 10, scale: 6 }),
  // Grams each billet is portioned to on the dough station (migration 0203)
  // — for doughs sheeted whole, not balled. Null = the dough per batch.
  billetWeightG: integer("billet_weight_g"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** Pack size for the kitchen maths in a select: blank (null) counts as 1,
 *  the same as effectivePackSize in @workspace/units. Same string type as
 *  the column, so code that read recipesTable.packSize is unchanged. */
export const recipePackSizeOrOne = sql<string>`COALESCE(${recipesTable.packSize}, 1::numeric(10,4))`;

export const recipeIngredientsTable = pgTable("recipe_ingredients", {
  id: serial("id").primaryKey(),
  recipeId: integer("recipe_id").notNull().references(() => recipesTable.id, { onDelete: "cascade" }),
  ingredientId: integer("ingredient_id").notNull().references(() => ingredientsTable.id, { onDelete: "restrict" }),
  quantity: numeric("quantity", { precision: 14, scale: 6 }).notNull(), // 0.001 g on kg items (migration 0134)
  marinadeForIngredientId: integer("marinade_for_ingredient_id").references(() => ingredientsTable.id, { onDelete: "set null" }),
  // Marinade timing: false (default) = added at raw meat prep the day
  // before; true = held back and added at the mixing/cooking station on
  // production day (e.g. Philly beef stock). Still counts toward raw-meat
  // tray capacity either way — the trays end up holding it.
  marinadeAddAtCooking: boolean("marinade_add_at_cooking").notNull().default(false),
  // A marinade line that is prepped (and ticked) at Main Prep instead of on
  // the Raw Meat screen, where it stays as an "add in" line (migration 0431).
  marinadePrepAtMain: boolean("marinade_prep_at_main").notNull().default(false),
  includeInFillingMix: boolean("include_in_filling_mix").notNull().default(false),
  quid: boolean("quid").notNull().default(false),
  // Who decided `quid` (migration 0165): 'auto' = the recipe's name names
  // it (api-server lib/quid-matcher.ts), 'manual' = a person (always wins),
  // null = nobody yet.
  quidSource: text("quid_source"),
  isTopping: boolean("is_topping").notNull().default(false),
  // Show filling items (e.g. meat) in the prep-bases station checklist,
  // so the prep team can prepare them ahead of the main prep flow.
  showInPrep: boolean("show_in_prep").notNull().default(false),
  assemblyOrder: integer("assembly_order"),
  mixingOverage: numeric("mixing_overage", { precision: 10, scale: 4 }).notNull().default("0"),
});

export const recipeSubRecipesTable = pgTable("recipe_sub_recipes", {
  id: serial("id").primaryKey(),
  recipeId: integer("recipe_id").notNull().references(() => recipesTable.id, { onDelete: "cascade" }),
  subRecipeId: integer("sub_recipe_id").notNull().references(() => subRecipesTable.id, { onDelete: "restrict" }),
  quantity: numeric("quantity", { precision: 14, scale: 6 }).notNull(), // 0.001 g on kg items (migration 0134)
  marinadeForIngredientId: integer("marinade_for_ingredient_id").references(() => ingredientsTable.id, { onDelete: "set null" }),
  // Marinade timing: false (default) = added at raw meat prep the day
  // before; true = held back and added at the mixing/cooking station on
  // production day (e.g. Philly beef stock). Still counts toward raw-meat
  // tray capacity either way — the trays end up holding it.
  marinadeAddAtCooking: boolean("marinade_add_at_cooking").notNull().default(false),
  includeInFillingMix: boolean("include_in_filling_mix").notNull().default(false),
  quid: boolean("quid").notNull().default(false),
  quidSource: text("quid_source"), // as recipe_ingredients.quid_source
  isTopping: boolean("is_topping").notNull().default(false),
  showInPrep: boolean("show_in_prep").notNull().default(false),
  assemblyOrder: integer("assembly_order"),
  mixingOverage: numeric("mixing_overage", { precision: 10, scale: 4 }).notNull().default("0"),
});

export const recipeMeatMarinadesTable = pgTable("recipe_meat_marinades", {
  id: serial("id").primaryKey(),
  recipeId: integer("recipe_id").notNull().references(() => recipesTable.id, { onDelete: "cascade" }),
  rawMeatIngredientId: integer("raw_meat_ingredient_id").notNull().references(() => ingredientsTable.id, { onDelete: "restrict" }),
  marinadeIngredientId: integer("marinade_ingredient_id").references(() => ingredientsTable.id, { onDelete: "restrict" }),
  marinadeSubRecipeId: integer("marinade_sub_recipe_id").references(() => subRecipesTable.id, { onDelete: "restrict" }),
  gramsPerKg: numeric("grams_per_kg", { precision: 10, scale: 4 }).notNull(),
}, (table) => [
  check("marinade_xor", sql`(${table.marinadeIngredientId} IS NOT NULL AND ${table.marinadeSubRecipeId} IS NULL) OR (${table.marinadeIngredientId} IS NULL AND ${table.marinadeSubRecipeId} IS NOT NULL)`),
  check("grams_per_kg_positive", sql`${table.gramsPerKg} > 0`),
]);

export const insertRecipeSchema = createInsertSchema(recipesTable).omit({ id: true, createdAt: true });
export const insertRecipeIngredientSchema = createInsertSchema(recipeIngredientsTable).omit({ id: true });
export const insertRecipeSubRecipeSchema = createInsertSchema(recipeSubRecipesTable).omit({ id: true });
export const insertRecipeMeatMarinadeSchema = createInsertSchema(recipeMeatMarinadesTable).omit({ id: true });
export type InsertRecipe = z.infer<typeof insertRecipeSchema>;
export type Recipe = typeof recipesTable.$inferSelect;
export type RecipeIngredient = typeof recipeIngredientsTable.$inferSelect;
export type RecipeSubRecipe = typeof recipeSubRecipesTable.$inferSelect;
export type RecipeMeatMarinade = typeof recipeMeatMarinadesTable.$inferSelect;
