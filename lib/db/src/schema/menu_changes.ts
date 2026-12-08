import { pgTable, serial, text, integer, numeric, timestamp, date, boolean, unique } from "drizzle-orm/pg-core";
import { recipesTable } from "./recipes";
import { ingredientsTable } from "./ingredients";
import { usersTable } from "./users";

// Product drops, launches and retirements (migration 0426). The rules are in
// api-server lib/menu-change-advice.ts.
export const menuChangesTable = pgTable("menu_changes", {
  id: serial("id").primaryKey(),
  recipeId: integer("recipe_id").notNull().references(() => recipesTable.id, { onDelete: "cascade" }),
  // drop | launch | retire
  kind: text("kind").notNull(),
  // retire: the LAST production day / last delivery day.
  productionFrom: date("production_from").notNull(),
  deliveryFrom: date("delivery_from").notNull(),
  salesFrom: date("sales_from"),
  endDate: date("end_date"),
  productionDays: integer("production_days"),
  batchesPerProduction: numeric("batches_per_production", { precision: 8, scale: 2 }).notNull().default("0"),
  notes: text("notes"),
  createdById: integer("created_by_id").references(() => usersTable.id, { onDelete: "set null" }),
  createdByName: text("created_by_name"),
  updatedById: integer("updated_by_id").references(() => usersTable.id, { onDelete: "set null" }),
  updatedByName: text("updated_by_name"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  deletedAt: timestamp("deleted_at"),
});

export const menuChangeActionsTable = pgTable("menu_change_actions", {
  id: serial("id").primaryKey(),
  menuChangeId: integer("menu_change_id").notNull().references(() => menuChangesTable.id, { onDelete: "cascade" }),
  ingredientId: integer("ingredient_id").notNull().references(() => ingredientsTable.id, { onDelete: "cascade" }),
  // kanban | noted
  action: text("action").notNull(),
  previousKanbanQuantity: numeric("previous_kanban_quantity", { precision: 10, scale: 4 }),
  newKanbanQuantity: numeric("new_kanban_quantity", { precision: 10, scale: 4 }),
  queuedOrder: boolean("queued_order").notNull().default(false),
  byUserId: integer("by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  byUserName: text("by_user_name"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, t => [unique().on(t.menuChangeId, t.ingredientId)]);

export type MenuChangeRow = typeof menuChangesTable.$inferSelect;
