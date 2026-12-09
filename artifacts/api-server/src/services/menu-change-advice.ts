/**
 * Loads what lib/menu-change-advice.ts needs and returns the advice that is
 * due today (Graeme, 8 Dec 2026). When no menu change is inside its notice
 * window this does one small query and returns nothing — the Orders page
 * shows nothing at all.
 */
import { db, appSettingsTable, ingredientsTable, menuChangeActionsTable, menuChangesTable, productionPlanItemsTable, productionPlansTable, recipesTable, suppliersTable } from "@workspace/db";
import { and, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import { aggregateIngredients, resolveRecipeIngredients } from "../lib/ingredient-resolver";
import { readNotOrderedIngredients } from "../lib/uncovered-ingredients";
import {
  DEFAULT_NOTICE_DAYS, DEFAULT_RETIRE_NOTICE_DAYS, adviceIsDue, adviceWindow, adviseChange,
  type AdviceLine, type IngredientFacts, type MenuChange, type MenuChangeKind, type NoticeDays,
} from "../lib/menu-change-advice";

/** Ingredient categories that are dry-store staples (dried herbs, spices):
 *  always enough on the shelf, so the advice never mentions a change in
 *  their use. A setting (menu_change_always_stocked_categories, comma
 *  separated) so it can change without code; this is its starting value. */
const DEFAULT_ALWAYS_STOCKED_CATEGORIES = "herb,spice,seasoning";

async function loadAlwaysStockedCategories(): Promise<Set<string>> {
  const [row] = await db.select({ value: appSettingsTable.value }).from(appSettingsTable)
    .where(inArray(appSettingsTable.key, ["menu_change_always_stocked_categories"]));
  return new Set((row?.value ?? DEFAULT_ALWAYS_STOCKED_CATEGORIES).split(",").map(c => c.trim().toLowerCase()).filter(Boolean));
}

/** Days of past production plans that make up "normal" use. */
const NORMAL_USE_DAYS = 28;

export async function loadNoticeDays(): Promise<NoticeDays> {
  const rows = await db.select({ key: appSettingsTable.key, value: appSettingsTable.value }).from(appSettingsTable)
    .where(inArray(appSettingsTable.key, ["menu_change_notice_days", "menu_change_retire_notice_days"]));
  const num = (key: string, fallback: number) => {
    const n = Number(rows.find(r => r.key === key)?.value);
    return Number.isFinite(n) && n >= 0 && n <= 120 ? Math.round(n) : fallback;
  };
  return { incoming: num("menu_change_notice_days", DEFAULT_NOTICE_DAYS), retire: num("menu_change_retire_notice_days", DEFAULT_RETIRE_NOTICE_DAYS) };
}

export function menuChangeFrom(row: typeof menuChangesTable.$inferSelect, recipeName: string): MenuChange {
  return {
    id: row.id, kind: row.kind as MenuChangeKind, recipeId: row.recipeId, recipeName,
    productionFrom: row.productionFrom, deliveryFrom: row.deliveryFrom, salesFrom: row.salesFrom,
    endDate: row.endDate, productionDays: row.productionDays, batchesPerProduction: Number(row.batchesPerProduction) || 0,
  };
}

export async function loadMenuChanges(): Promise<MenuChange[]> {
  const rows = await db.select({ change: menuChangesTable, recipeName: recipesTable.name })
    .from(menuChangesTable).innerJoin(recipesTable, eq(recipesTable.id, menuChangesTable.recipeId))
    .where(isNull(menuChangesTable.deletedAt));
  return rows.map(r => menuChangeFrom(r.change, r.recipeName));
}

/** What ONE batch needs of each ingredient, as bought, in its own unit. */
async function perBatchRaw(recipeId: number, portionsPerBatch: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const [id, ing] of aggregateIngredients(await resolveRecipeIngredients(recipeId, portionsPerBatch || 10))) {
    const qty = ing.processingRatio ? ing.quantityPerBatch / ing.processingRatio : ing.quantityPerBatch;
    if (qty > 0) out.set(id, qty);
  }
  return out;
}

export interface ChangeAdvice {
  change: MenuChange;
  showFrom: string;
  showTo: string;
  lines: Array<AdviceLine & { lockedIn: { action: string; newKanbanQuantity: number | null; previousKanbanQuantity: number | null; queuedOrder: boolean; by: string | null; at: string } | null }>;
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function loadMenuChangeAdvice(today: string): Promise<{ noticeDays: NoticeDays; changes: ChangeAdvice[] }> {
  const noticeDays = await loadNoticeDays();
  const due = (await loadMenuChanges()).filter(c => adviceIsDue(c, today, noticeDays));
  if (due.length === 0) return { noticeDays, changes: [] };

  const recipes = await db.select({
    id: recipesTable.id, name: recipesTable.name, portionsPerBatch: recipesTable.portionsPerBatch,
    archivedAt: recipesTable.archivedAt, isDraft: recipesTable.isDraft, category: recipesTable.category,
  }).from(recipesTable);
  const recipeById = new Map(recipes.map(r => [r.id, r]));
  const batchCache = new Map<number, Map<number, number>>();
  const batchOf = async (recipeId: number) => {
    let m = batchCache.get(recipeId);
    if (!m) { m = await perBatchRaw(recipeId, Number(recipeById.get(recipeId)?.portionsPerBatch) || 10); batchCache.set(recipeId, m); }
    return m;
  };

  // Which menu recipes use each ingredient.
  const usedBy = new Map<number, Array<{ id: number; name: string }>>();
  for (const r of recipes) {
    if (r.archivedAt || r.isDraft) continue;
    for (const id of (await batchOf(r.id)).keys()) {
      const list = usedBy.get(id) ?? [];
      list.push({ id: r.id, name: r.name });
      usedBy.set(id, list);
    }
  }

  // Normal use: recent plans' batches × what a batch needs, per plan day.
  const planRows = await db.select({
    planDate: productionPlansTable.planDate, recipeId: productionPlanItemsTable.recipeId, batches: productionPlanItemsTable.batchesTarget,
  }).from(productionPlanItemsTable).innerJoin(productionPlansTable, eq(productionPlansTable.id, productionPlanItemsTable.planId))
    .where(and(gte(productionPlansTable.planDate, addDays(today, -NORMAL_USE_DAYS)), lt(productionPlansTable.planDate, today)));
  const planDays = new Set(planRows.map(p => p.planDate)).size;
  const used = new Map<number, number>();
  // The same, split by the recipe's category: what a normal batch of each
  // kind of recipe uses. A special's batch is made in place of one of these.
  const kindOf = (recipeId: number) => recipeById.get(recipeId)?.category ?? "";
  const batchesByKind = new Map<string, number>();
  const usedByKind = new Map<string, Map<number, number>>();
  for (const p of planRows) {
    const batches = Number(p.batches) || 0;
    if (!batches) continue;
    const kind = kindOf(p.recipeId);
    batchesByKind.set(kind, (batchesByKind.get(kind) ?? 0) + batches);
    let kindUse = usedByKind.get(kind);
    if (!kindUse) { kindUse = new Map(); usedByKind.set(kind, kindUse); }
    for (const [id, qty] of await batchOf(p.recipeId)) {
      used.set(id, (used.get(id) ?? 0) + qty * batches);
      kindUse.set(id, (kindUse.get(id) ?? 0) + qty * batches);
    }
  }
  const alwaysStocked = await loadAlwaysStockedCategories();
  const notOrdered = new Set((await readNotOrderedIngredients()).map(n => n.id));

  const ingredientIds = new Set<number>();
  for (const c of due) for (const id of (await batchOf(c.recipeId)).keys()) ingredientIds.add(id);
  const ingRows = ingredientIds.size === 0 ? [] : await db.select({
    id: ingredientsTable.id, name: ingredientsTable.name, unit: ingredientsTable.unit, packWeight: ingredientsTable.packWeight,
    packName: ingredientsTable.packName, category: ingredientsTable.category, shelfLifeDays: ingredientsTable.shelfLifeDays, costPerPack: ingredientsTable.costPerPack,
    kanbanEnabled: ingredientsTable.kanbanEnabled, kanbanQuantity: ingredientsTable.kanbanQuantity, kanbanUnit: ingredientsTable.kanbanUnit,
    stockCheckEnabled: ingredientsTable.stockCheckEnabled, supplierName: suppliersTable.name,
  }).from(ingredientsTable).leftJoin(suppliersTable, eq(suppliersTable.id, ingredientsTable.supplierId))
    .where(inArray(ingredientsTable.id, [...ingredientIds]));

  const actions = await db.select().from(menuChangeActionsTable).where(inArray(menuChangeActionsTable.menuChangeId, due.map(c => c.id)));

  const changes: ChangeAdvice[] = [];
  for (const change of due) {
    const facts = new Map<number, IngredientFacts>();
    const kind = kindOf(change.recipeId);
    const kindBatches = batchesByKind.get(kind) ?? 0;
    for (const i of ingRows) {
      const otherRecipes = (usedBy.get(i.id) ?? []).filter(r => r.id !== change.recipeId).map(r => r.name);
      facts.set(i.id, {
        id: i.id, name: i.name, unit: i.unit, packWeight: Number(i.packWeight) || 0, packName: i.packName,
        shelfLifeDays: i.shelfLifeDays, supplierName: i.supplierName ?? null,
        // Nobody buys it: marked "we don't order this" on the Orders page,
        // or the menu already uses it and it costs nothing (tap water,
        // whatever supplier it sits under). A NEW ingredient with no price
        // yet still shows — that is exactly the one not to miss.
        orderable: !notOrdered.has(i.id) && (Number(i.costPerPack) > 0 || (i.supplierName != null && otherRecipes.length === 0)),
        typicalPerBatch: kindBatches > 0 ? (usedByKind.get(kind)?.get(i.id) ?? 0) / kindBatches : 0,
        kanbanEnabled: i.kanbanEnabled, kanbanQuantity: Number(i.kanbanQuantity) || 0, kanbanUnit: i.kanbanUnit ?? "weight",
        stockCheckEnabled: i.stockCheckEnabled,
        normalPerProductionDay: planDays > 0 ? (used.get(i.id) ?? 0) / planDays : 0,
        otherRecipes,
        alwaysStocked: alwaysStocked.has((i.category ?? "").toLowerCase()),
      });
    }
    const window = adviceWindow(change, noticeDays);
    changes.push({
      change, showFrom: window.from, showTo: window.to,
      lines: adviseChange(change, await batchOf(change.recipeId), facts).map(l => {
        const a = actions.find(x => x.menuChangeId === change.id && x.ingredientId === l.ingredientId);
        return {
          ...l,
          lockedIn: a ? {
            action: a.action,
            newKanbanQuantity: a.newKanbanQuantity != null ? Number(a.newKanbanQuantity) : null,
            previousKanbanQuantity: a.previousKanbanQuantity != null ? Number(a.previousKanbanQuantity) : null,
            queuedOrder: a.queuedOrder, by: a.byUserName, at: a.createdAt.toISOString(),
          } : null,
        };
      }),
    });
  }
  changes.sort((a, b) => a.change.productionFrom.localeCompare(b.change.productionFrom) || a.change.id - b.change.id);
  return { noticeDays, changes };
}
