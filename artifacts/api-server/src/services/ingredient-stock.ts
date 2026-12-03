/**
 * Stock per ingredient and supply for the Ingredients and Supplies tables,
 * and the one way a typed count is recorded (Graeme, 3 Dec 2026).
 * Objective C. The figure's rule: lib/ingredient-stock-level.ts.
 */
import { db, dailyStockChecksTable, ingredientsTable, stockEntriesTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { ingredientStockLocation } from "../lib/ingredient-stock-location";
import { londonDateString } from "../lib/london-time";
import { loadStockLedgers } from "../lib/stock-ledger-data";
import { expectedAt } from "../lib/stock-ledger";
import { loadDespatchPackagingForecast } from "../lib/despatch-packaging-data";
import { stockLevel, type StockLevel } from "../lib/ingredient-stock-level";

/** How far back a count is read as a starting point (the same as the
 *  Orders page and the packaging check). */
const HISTORY_DAYS = 120;

export interface IngredientStockRow extends StockLevel {
  ingredientId: number;
}

export async function loadIngredientStock(now: Date = new Date()): Promise<IngredientStockRow[]> {
  const ids = (await db.select({ id: ingredientsTable.id }).from(ingredientsTable)).map(r => r.id);
  const [ledgers, packaging] = await Promise.all([
    loadStockLedgers({ since: new Date(now.getTime() - HISTORY_DAYS * 86_400_000), until: now, ingredientIds: ids, latestCountsOnly: true }),
    // The tables still show every other item if the packaging check can't run.
    loadDespatchPackagingForecast(now).catch(err => {
      console.warn("[ingredient-stock] packaging check failed, using the plain figure:", err instanceof Error ? err.message : err);
      return null;
    }),
  ]);
  const perOrder = new Map((packaging?.items ?? []).map(i => [i.ingredientId, i]));
  return ids.map(id => {
    const ledger = ledgers.get(id)?.ledger;
    const exp = ledger ? expectedAt(ledger, now.getTime()) : null;
    const p = perOrder.get(id);
    return {
      ingredientId: id,
      ...stockLevel(exp, p ? { stock: p.stock, countedAt: p.basis?.countedAt ?? null, countedQty: p.basis?.countedQty ?? null } : null),
    };
  });
}

/**
 * Record a count typed by a person: today's daily stock check (one per item
 * per day, the latest wins) and a stock row at the item's location. Shared
 * by the Orders page stock box and the Ingredients / Supplies tables, so a
 * count means the same thing wherever it is typed. Returns null when the
 * ingredient doesn't exist.
 */
export async function recordIngredientCount(ingredientId: number, quantity: number, userId: number | null) {
  const [ingredient] = await db
    .select({ unit: ingredientsTable.unit, category: ingredientsTable.category })
    .from(ingredientsTable)
    .where(eq(ingredientsTable.id, ingredientId))
    .limit(1);
  if (!ingredient) return null;

  const [row] = await db
    .insert(dailyStockChecksTable)
    .values({ ingredientId, checkDate: londonDateString(), quantity: String(quantity), userId })
    .onConflictDoUpdate({
      target: [dailyStockChecksTable.ingredientId, dailyStockChecksTable.checkDate],
      set: { quantity: String(quantity), userId, checkedAt: sql`now()` },
    })
    .returning();

  await db.insert(stockEntriesTable).values({
    ingredientId,
    itemType: "ingredient",
    quantity: String(quantity),
    unit: ingredient.unit ?? "kg",
    location: ingredientStockLocation(ingredient.category),
    checkedAt: new Date(),
  });
  return row!;
}
