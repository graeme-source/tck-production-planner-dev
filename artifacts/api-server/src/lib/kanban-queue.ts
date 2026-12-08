/**
 * Put an ingredient's kanban on TODAY's order — the same as scanning its
 * card. One copy, used by the Add Kanbans dialog (POST /api/kanbans/queue)
 * and by locking in a menu-change suggestion. Objective C.
 */
import { db, kanbanItemsTable } from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import { londonDateString } from "./london-time";
import { recordKanbanPullCount } from "./kanban-pull-count";

export async function queueKanbanForToday(ingredientId: number, supplierId: number | null, userId: number | null): Promise<{ alreadyQueued: boolean }> {
  const today = londonDateString();
  // One live state row per ingredient — reuse the latest if present.
  const [existing] = await db
    .select({ id: kanbanItemsTable.id, status: kanbanItemsTable.status, orderDayTarget: kanbanItemsTable.orderDayTarget })
    .from(kanbanItemsTable)
    .where(eq(kanbanItemsTable.ingredientId, ingredientId))
    .orderBy(desc(kanbanItemsTable.id))
    .limit(1);

  const alreadyQueued = existing?.status === "pulled" && existing.orderDayTarget != null && existing.orderDayTarget <= today;
  if (existing) {
    await db.update(kanbanItemsTable)
      .set({ status: "pulled", pulledAt: new Date(), pulledByUserId: userId, orderDayTarget: today, supplierId })
      .where(eq(kanbanItemsTable.id, existing.id));
  } else {
    await db.insert(kanbanItemsTable).values({
      ingredientId,
      sourceType: "ingredient",
      supplierId,
      status: "pulled",
      pulledAt: new Date(),
      pulledByUserId: userId,
      orderDayTarget: today,
    });
  }
  // A fresh pull is a stock count: the safety stock is what's left (19 Nov 2026).
  if (!alreadyQueued) await recordKanbanPullCount(ingredientId, userId);
  return { alreadyQueued };
}
