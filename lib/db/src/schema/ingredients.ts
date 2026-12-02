import { pgTable, serial, text, numeric, integer, timestamp, boolean, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { suppliersTable } from "./suppliers";

export const ingredientsTable = pgTable("ingredients", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  unit: text("unit").notNull(),
  packWeight: numeric("pack_weight", { precision: 10, scale: 4 }).notNull().default("0"),
  costPerPack: numeric("cost_per_pack", { precision: 10, scale: 4 }).notNull().default("0"),
  brand: text("brand"),
  supplierPartNumber: text("supplier_part_number"),
  supplierId: integer("supplier_id").references(() => suppliersTable.id, { onDelete: "set null" }),
  secondarySupplierId: integer("secondary_supplier_id").references(() => suppliersTable.id, { onDelete: "set null" }),
  // Price per pack at the SECONDARY supplier (costPerPack is the primary's).
  // Optional — NULL = not known. Used by the Orders page to price an item
  // moved onto the secondary supplier's order (minimum order top-ups).
  secondaryCostPerPack: numeric("secondary_cost_per_pack", { precision: 10, scale: 4 }),
  orderingUrl: text("ordering_url"),
  // Shopify inventory link for bought-in retail items (e.g. Cakehead
  // brownies): when a delivery line for this ingredient is marked received,
  // the received quantity × shopifyUnitsPerPack is pushed straight to this
  // variant's Shopify stock — no manual end-of-day upload.
  shopifyVariantId: text("shopify_variant_id"),
  shopifyProductTitle: text("shopify_product_title"),
  shopifyVariantTitle: text("shopify_variant_title"),
  // Sellable Shopify units per received pack/unit (box of 12 → 12).
  shopifyUnitsPerPack: numeric("shopify_units_per_pack", { precision: 10, scale: 2 }),
  // Connected Inventory (migration 0366): a product fridge item whose stock
  // is read from Shopify; orders to its supplier top it up to maxStockUnits
  // (store units). See api-server lib/connected-inventory.
  connectedInventory: boolean("connected_inventory").notNull().default(false),
  maxStockUnits: integer("max_stock_units"),
  notes: text("notes"),
  category: text("category"),
  processingRatio: numeric("processing_ratio", { precision: 5, scale: 4 }),
  prepWeightMode: text("prep_weight_mode").notNull().default("raw"),
  rawMeatTrayCapacityKg: numeric("raw_meat_tray_capacity_kg", { precision: 10, scale: 4 }),
  // How the Raw Meat station portions it (migration 0363, Fix queue #396):
  // in the slow-meat oven limit or not, trays or bags, split or one lot.
  countsTowardSlowMeat: boolean("counts_toward_slow_meat").notNull().default(true),
  meatPortionContainer: text("meat_portion_container").notNull().default("tray"),
  meatPortionBreakdown: boolean("meat_portion_breakdown").notNull().default(true),
  // Main Prep weighs this as ONE tin per recipe however many batches (Fresh
  // Basil, Rosemary, Garlic Butter). Read by prepUnitCount (api lib
  // stock-usage-rules.ts) for Main Prep, Orders and the ledger. Migration 0240.
  prepOneTinPerRecipe: boolean("prep_one_tin_per_recipe").notNull().default(false),
  minCookingTempC: numeric("min_cooking_temp_c", { precision: 5, scale: 2 }),
  estimatedCookTimeMin: integer("estimated_cook_time_min"),
  // PROCESSING time only, in minutes, after cooking and before it can go into
  // a build (pull, shred, cool, portion). The day schedule's "start cooking
  // by" lead time is estimatedCookTimeMin + this (api lib/meat-lead-time.ts).
  // Until migration 0124 (2026-09-24) this was a hand-typed cook+process
  // total; existing values were converted to their processing part.
  meatProcessMinutes: integer("meat_process_minutes"),
  // BUFFER minutes: learned cover so builder waits are rare. The schedule
  // targets out-of-oven = builders need it − processing − buffer; in = out −
  // cook. NULL = 5 (start small). Learned daily with processing unless
  // meatTimingAutoLearn is off (lib/production-schedule
  // meat-timing-learning.ts). Migration 0290.
  meatBufferMinutes: integer("meat_buffer_minutes"),
  meatTimingAutoLearn: boolean("meat_timing_auto_learn").notNull().default(true),
  ovenTempC: integer("oven_temp_c"),
  steamPct: integer("steam_pct"),
  stockCheckEnabled: boolean("stock_check_enabled").notNull().default(false),
  stockCheckFrequency: text("stock_check_frequency").notNull().default("daily"),
  stockCheckDay: text("stock_check_day"),
  // The unit a stock check is recorded in: 'g' | 'kg' | 'packs' | 'native'
  // (the item's own count unit). NULL = the default rule. Read only through
  // resolveStockCheckUnit (@workspace/units). Migration 0204. Objective F.
  stockCheckUnit: text("stock_check_unit"),
  // What the pack is called — 'box', 'roll', 'bag' … (PACK_NAMES in
  // @workspace/units). NULL = "pack" / "bottle". Display only. Migration
  // 0242, fix-queue #327.
  packName: text("pack_name"),
  // Safety warning shown as a pop-up on the Mixing and Building screens for
  // every recipe that uses this ingredient ("watch for bones"). NULL = none.
  // Read through api-server lib/ingredient-station-warnings.ts. Migration
  // 0392, fix-queue #404.
  stationWarning: text("station_warning"),
  surplusPercent: numeric("surplus_percent", { precision: 8, scale: 2 }).notNull().default("10"),
  surplusMode: text("surplus_mode").notNull().default("percent"),
  surplusAbsoluteQty: numeric("surplus_absolute_qty", { precision: 12, scale: 4 }),
  // Surplus % by the weekday a delivery ARRIVES (ISO 1=Mon … 7=Sun), e.g.
  // {"1":130,"2":130,"3":130,"4":30,"5":30}. NULL / missing day = the normal
  // surplusPercent. Read only through surplusFor (@workspace/business-days).
  // Migration 0193. Objective C.
  surplusByDeliveryWeekday: jsonb("surplus_by_delivery_weekday"),
  shelfLifeDays: integer("shelf_life_days"),
  requiresUseByDate: boolean("requires_use_by_date").notNull().default(false),
  // Minimum shelf life on delivery, in whole days from the delivery day to
  // the use-by (NULL = none). Goods-in warns on anything shorter and the
  // supplier's account manager is emailed (migration 0198). Objective D.
  minDeliveryShelfLifeDays: integer("min_delivery_shelf_life_days"),
  // Prep-label rules: food-safe days after OPENING (shelfLifeDays stays the
  // unopened figure) and after DEFROSTING. Null = category default from
  // app_settings 'label_opened_life_defaults', then the global fallback —
  // see api-server lib/label-rules.ts.
  openedLifeDays: integer("opened_life_days"),
  defrostLifeDays: integer("defrost_life_days"),
  // When true, this ingredient is stock-checked, ordered and received in
  // whole packs (e.g. bottles of milk) rather than its native weight/volume.
  // Recipes and prep always use the native unit. Requires packWeight > 0.
  stockInPacks: boolean("stock_in_packs").notNull().default(false),
  // Number of packs that make up one supplier case (e.g. a case of 12 tins of
  // tomato paste). When set, the orders page rounds the pack count to order UP
  // to the nearest whole case. Null/0 means "order in individual packs" — no
  // case rounding. Stock check is unaffected; this only shapes ordering.
  caseSizePacks: integer("case_size_packs"),
  kanbanEnabled: boolean("kanban_enabled").notNull().default(false),
  // Ordered but never delivered — a collection or service, e.g. the used oil
  // collection (migration 0407). Its orders stay off Deliveries.
  noDelivery: boolean("no_delivery").notNull().default(false),
  kanbanQuantity: numeric("kanban_quantity", { precision: 10, scale: 4 }).notNull().default("0"),
  kanbanUnit: text("kanban_unit").notNull().default("weight"),
  kanbanOrderAmount: numeric("kanban_order_amount", { precision: 10, scale: 4 }),
  // Kanban in single items (migration 0408): the card counts bags while the
  // order counts boxes. Read only through kanbanSingleItems() in
  // @workspace/units. Null = off. kanbanQuantity stays in packs.
  kanbanItemName: text("kanban_item_name"),
  kanbanItemsPerPack: integer("kanban_items_per_pack"),
  // Standing weekly order (Fix queue #348): ISO weekdays (1 = Mon … 7 = Sun)
  // it's put on the Orders page, with a fixed number of supplier packs.
  // NULL / empty / no packs = off. Read only through the standing-order
  // helpers in @workspace/business-days. Migration 0348. Objective C.
  standingOrderWeekdays: integer("standing_order_weekdays").array(),
  standingOrderPacks: integer("standing_order_packs"),
  perishable: boolean("perishable").notNull().default(true),
  palletSize: integer("pallet_size"),
  // Big-week packaging check (migration 0418): which outgoing orders use
  // this supply ('small' | 'large' | 'every' box; null = not used per
  // order), how many one order uses (in the item's own unit), and whether
  // the number follows the ice pack weather rule instead. Read only through
  // api-server lib/despatch-packaging-data.ts. Objective C.
  despatchUseBox: text("despatch_use_box"),
  despatchUsePerOrder: numeric("despatch_use_per_order", { precision: 10, scale: 4 }),
  despatchUseIceRule: boolean("despatch_use_ice_rule").notNull().default(false),
  energyKj: numeric("energy_kj", { precision: 10, scale: 2 }),
  energyKcal: numeric("energy_kcal", { precision: 10, scale: 2 }),
  fat: numeric("fat", { precision: 10, scale: 2 }),
  saturates: numeric("saturates", { precision: 10, scale: 2 }),
  carbohydrate: numeric("carbohydrate", { precision: 10, scale: 2 }),
  sugars: numeric("sugars", { precision: 10, scale: 2 }),
  protein: numeric("protein", { precision: 10, scale: 2 }),
  fibre: numeric("fibre", { precision: 10, scale: 2 }),
  salt: numeric("salt", { precision: 10, scale: 2 }),
  labelDeclaration: text("label_declaration"),
  allergens: jsonb("allergens").$type<string[]>().default([]),
  // Country (or countries, comma-separated) of origin for product-spec
  // sheets, e.g. "Italy" or "UK, Ireland". Free text — buyer specs accept
  // "EU/non-EU" style declarations too.
  countryOfOrigin: text("country_of_origin"),
  // True when any of the per-100g nutritional values came from the
  // name-only AI estimate flow (no supplier URL, Claude guessed from the
  // name + category). Surfaced as a ✨ chip in the form so operators know
  // to verify before printing on packaging.
  nutritionalsAiEstimated: boolean("nutritionals_ai_estimated").notNull().default(false),
  qrCodeUrl: text("qr_code_url"),
  isBottle: boolean("is_bottle").notNull().default(false),
  bottleSize: numeric("bottle_size", { precision: 10, scale: 4 }),
  // Display override for the prep station — when set, the quantity shown on
  // the prep sheet becomes portions × count with unit "pieces", instead of
  // the normal kg/g. Used for things like pigs & blankets (1 per portion).
  // The recipe's underlying kg quantity is unchanged — orders, stock,
  // labelling, raw-material maths all still use the original weight.
  prepCountPerPortion: integer("prep_count_per_portion"),
  // Marks the ingredient as a pasta-type product. When true, its weight
  // contributes to the plan-level pasta-cooking synthetic rows (cooking
  // water + salt) driven by the admin settings pasta_cooking_water_l_per_kg
  // and pasta_cooking_salt_g_per_kg. Purely a prep-display mechanism; no
  // impact on ordering, stock, or label weight.
  isPasta: boolean("is_pasta").notNull().default(false),
  // NOVA processing classification (1-4). 4 = ultra-processed (UPF).
  // Null = not yet classified, or a non-food item (cleaning/packaging).
  // Recipes/sub-recipes roll these up into a UPF % by weight.
  novaClass: integer("nova_class"),
  // The specific UPF marker ingredients spotted in the label declaration
  // (e.g. "glucose-fructose syrup", "flavourings") — shown as the "why".
  novaMarkers: jsonb("nova_markers").$type<string[]>().notNull().default([]),
  novaReasoning: text("nova_reasoning"),
  // high | medium | low — low usually means no label declaration existed
  // and the class was estimated from the ingredient name alone.
  novaConfidence: text("nova_confidence"),
  // 'ai' | 'manual' — manual classifications are never overwritten by the
  // batch analyzer.
  novaSource: text("nova_source"),
  novaAnalyzedAt: timestamp("nova_analyzed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertIngredientSchema = createInsertSchema(ingredientsTable).omit({ id: true, createdAt: true });
export type InsertIngredient = z.infer<typeof insertIngredientSchema>;
export type Ingredient = typeof ingredientsTable.$inferSelect;
