import { pgTable, serial, integer, text, numeric, timestamp, index } from "drizzle-orm/pg-core";
import { ingredientsTable } from "./ingredients";

/**
 * A dated record of every ingredient and supply price (migration 0417;
 * Graeme, 2 Dec 2026). One row per change, holding the cost fields as they
 * stood from changedAt onwards. Written by a database trigger on
 * `ingredients` — never insert here from a route.
 * kind: 'baseline' (when history began) | 'created' | 'changed'.
 */
export const ingredientCostHistoryTable = pgTable("ingredient_cost_history", {
  id: serial("id").primaryKey(),
  ingredientId: integer("ingredient_id").notNull().references(() => ingredientsTable.id, { onDelete: "cascade" }),
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  kind: text("kind").notNull().default("changed"),
  costPerPack: numeric("cost_per_pack", { precision: 10, scale: 4 }).notNull(),
  secondaryCostPerPack: numeric("secondary_cost_per_pack", { precision: 10, scale: 4 }),
  packWeight: numeric("pack_weight", { precision: 10, scale: 4 }).notNull(),
  processingRatio: numeric("processing_ratio", { precision: 5, scale: 4 }),
  shopifyUnitsPerPack: numeric("shopify_units_per_pack", { precision: 10, scale: 2 }),
  category: text("category"),
}, t => [index("ix_ingredient_cost_history_lookup").on(t.ingredientId, t.changedAt)]);

export type IngredientCostHistoryRow = typeof ingredientCostHistoryTable.$inferSelect;
