// Merging a hand-added transaction into its card-statement copy, and saying
// "they're different" (Graeme, 1 Dec 2026). The pairs come from
// line-duplicates.ts; a person decides each one on Outstanding transactions.
//
// The card-statement line is kept — it's the bank's record, and a later
// statement upload would only bring it back. Everything on the hand-added one
// moves across (files, library invoices, mailbox suggestions, its history),
// blanks on the card line are filled from it (category, note, supplier
// details, posted, no-VAT), the status is whichever is further along, and the
// hand-added line goes. Objective I.
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, finDocumentsTable, finInvoicesTable, finLinesTable, finVendorsTable } from "@workspace/db";
import { autoCompleteIfReady, logFinEvent } from "./invoice-store";
import { findDuplicatePairs, mergedStatus, HAND_SOURCES, type DupLine, type DupPair } from "./line-duplicates";

/** "handId:cardId" pairs someone said are two different transactions. */
async function dismissedPairs(): Promise<Set<string>> {
  const r = await db.execute<{ entity_id: number; other: string | null }>(sql`
    SELECT entity_id, detail->>'other' AS other FROM fin_events WHERE entity_type = 'line' AND action = 'not_duplicate'
  `);
  return new Set((r.rows ?? []).filter((x) => x.other).map((x) => `${x.entity_id}:${x.other}`));
}

/** The pairs to ask about now, among transactions from the last 6 months. */
export async function duplicatePairs(): Promise<DupPair[]> {
  const rows = await db.select({
    id: finLinesTable.id, source: finLinesTable.source, lineDate: finLinesTable.lineDate, authDate: finLinesTable.authDate,
    amount: finLinesTable.amount, currency: finLinesTable.currency, descriptor: finLinesTable.descriptor,
    merchant: finLinesTable.merchant, vendorId: finLinesTable.vendorId, vendorName: finVendorsTable.name, status: finLinesTable.status,
  }).from(finLinesTable)
    .leftJoin(finVendorsTable, eq(finVendorsTable.id, finLinesTable.vendorId))
    .where(sql`${finLinesTable.lineDate} >= CURRENT_DATE - INTERVAL '6 months'`);
  return findDuplicatePairs(rows as DupLine[], await dismissedPairs());
}

async function pairIsOpen(handId: number, cardId: number): Promise<boolean> {
  return (await duplicatePairs()).some((p) => p.handId === handId && p.cardId === cardId);
}

export async function keepBoth(handId: number, cardId: number, userId: number | null): Promise<void> {
  await logFinEvent("line", handId, "not_duplicate", userId, { other: cardId });
  await logFinEvent("line", cardId, "not_duplicate_of", userId, { other: handId });
}

export async function mergeDuplicate(handId: number, cardId: number, userId: number | null):
  Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const [hand] = await db.select().from(finLinesTable).where(eq(finLinesTable.id, handId));
  const [card] = await db.select().from(finLinesTable).where(eq(finLinesTable.id, cardId));
  if (!hand || !card) return { ok: false, status: 404, error: "One of these transactions has already gone." };
  if (!HAND_SOURCES.has(hand.source) || HAND_SOURCES.has(card.source)) {
    return { ok: false, status: 409, error: "Only a hand-added transaction can be merged into a card-statement one." };
  }
  if (!(await pairIsOpen(handId, cardId))) return { ok: false, status: 409, error: "These don't look like the same transaction any more — refresh the page." };

  const status = mergedStatus(card.status, hand.status);
  const doneFrom = status === card.status ? card : hand;
  const note = [card.statusNote?.trim(), hand.statusNote?.trim()].filter(Boolean).join(" · ") || null;
  const earliest = (a: Date | null, b: Date | null) => (a && b ? (a < b ? a : b) : a ?? b);
  const latest = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : a ?? b);

  await db.transaction(async (tx) => {
    await tx.update(finDocumentsTable).set({ lineId: cardId }).where(eq(finDocumentsTable.lineId, handId));
    await tx.update(finInvoicesTable).set({ lineId: cardId, updatedAt: new Date() }).where(eq(finInvoicesTable.lineId, handId));
    await tx.execute(sql`
      UPDATE fin_invoices SET rejected_line_ids = array_replace(rejected_line_ids, ${handId}, ${cardId}), updated_at = NOW()
       WHERE ${handId} = ANY(rejected_line_ids)
    `);
    // Mailbox suggestions: move what the card line doesn't already have.
    await tx.execute(sql`
      DELETE FROM fin_matches h USING fin_matches c
       WHERE h.line_id = ${handId} AND c.line_id = ${cardId} AND c.email_index_id = h.email_index_id
    `);
    await tx.execute(sql`UPDATE fin_matches SET line_id = ${cardId} WHERE line_id = ${handId}`);
    // Its history comes with it.
    await tx.execute(sql`UPDATE fin_events SET entity_id = ${cardId} WHERE entity_type = 'line' AND entity_id = ${handId}`);
    await tx.update(finLinesTable).set({
      status,
      doneAt: doneFrom.doneAt, doneBy: doneFrom.doneBy,
      statusNote: note,
      categoryId: card.categoryId ?? hand.categoryId,
      vendorId: card.vendorId ?? hand.vendorId,
      orderReference: card.orderReference ?? hand.orderReference,
      supplierEmail: card.supplierEmail ?? hand.supplierEmail,
      supplierWebsite: card.supplierWebsite ?? hand.supplierWebsite,
      chaseCount: Math.max(card.chaseCount, hand.chaseCount),
      lastChasedAt: latest(card.lastChasedAt, hand.lastChasedAt),
      qboTxnId: card.qboTxnId ?? hand.qboTxnId,
      postedDetectedAt: earliest(card.postedDetectedAt, hand.postedDetectedAt),
      noVatReason: card.noVatReason ?? hand.noVatReason,
      updatedAt: new Date(),
    }).where(eq(finLinesTable.id, cardId));
    await tx.delete(finLinesTable).where(and(eq(finLinesTable.id, handId), inArray(finLinesTable.source, [...HAND_SOURCES])));
  });
  await logFinEvent("line", cardId, "merged_duplicate", userId, {
    from: handId, source: hand.source, date: hand.lineDate, descriptor: hand.descriptor, amount: hand.amount,
  });
  await autoCompleteIfReady(cardId, userId, "merged_duplicate");
  return { ok: true };
}
