// Delete a wrong file (Graeme, 1 Dec 2026: "I can't see the ability to delete
// an invoice from a transaction in the inbox if I've accidentally uploaded the
// wrong one"). "Wrong transaction — take it off" keeps the file for another
// transaction; this is for a file that shouldn't be here at all.
//
// One file can be in three places: the invoice library (fin_invoices), and as
// a document on one or more transactions (fin_documents — either copied from
// the library, source_ref "invoice:<id>", or uploaded straight onto the
// transaction and then copied into the library, fin_invoices.document_id).
// All of them go, every transaction it was on goes back to needing its
// invoice (the same rule as taking it off), and who did it is logged on each
// transaction. Read lines and delivery matches go with it (ON DELETE CASCADE).
// Objective I.
import { and, eq, inArray, or } from "drizzle-orm";
import { db, finDocumentsTable, finInvoicesTable, finLinesTable } from "@workspace/db";
import { logFinEvent } from "./invoice-store";
import { invoiceIdFromRef } from "./upload-undo-plan";
import { statusAfterRemoval } from "./invoice-delete-plan";

export type DeleteTarget = { invoiceId: number } | { documentId: number };

export async function deleteWrongFile(target: DeleteTarget, userId: number | null):
  Promise<{ ok: true; fileName: string; lines: number } | { ok: false; status: number; error: string }> {
  // Find the library copy and the transaction documents that are this file.
  let invoiceIds: number[] = [];
  let documentIds: number[] = [];
  let fileName = "";
  if ("invoiceId" in target) {
    const [inv] = await db.select({ id: finInvoicesTable.id, documentId: finInvoicesTable.documentId, fileName: finInvoicesTable.fileName })
      .from(finInvoicesTable).where(eq(finInvoicesTable.id, target.invoiceId));
    if (!inv) return { ok: false, status: 404, error: "That invoice has already gone." };
    invoiceIds = [inv.id];
    fileName = inv.fileName;
    if (inv.documentId) documentIds.push(inv.documentId);
  } else {
    const [doc] = await db.select({ id: finDocumentsTable.id, sourceRef: finDocumentsTable.sourceRef, fileName: finDocumentsTable.fileName })
      .from(finDocumentsTable).where(eq(finDocumentsTable.id, target.documentId));
    if (!doc) return { ok: false, status: 404, error: "That document has already gone." };
    documentIds = [doc.id];
    fileName = doc.fileName;
    const fromLibrary = invoiceIdFromRef(doc.sourceRef);
    const copies = await db.select({ id: finInvoicesTable.id }).from(finInvoicesTable).where(eq(finInvoicesTable.documentId, doc.id));
    invoiceIds = [...new Set([...(fromLibrary != null ? [fromLibrary] : []), ...copies.map((c) => c.id)])];
  }
  const refs = invoiceIds.map((id) => `invoice:${id}`);
  const docs = await db.select({ id: finDocumentsTable.id, lineId: finDocumentsTable.lineId }).from(finDocumentsTable)
    .where(or(
      documentIds.length ? inArray(finDocumentsTable.id, documentIds) : undefined,
      refs.length ? inArray(finDocumentsTable.sourceRef, refs) : undefined,
    ));
  const libraryLines = invoiceIds.length
    ? await db.select({ lineId: finInvoicesTable.lineId }).from(finInvoicesTable).where(inArray(finInvoicesTable.id, invoiceIds))
    : [];
  const lineIds = [...new Set([...docs.map((d) => d.lineId), ...libraryLines.map((l) => l.lineId)].filter((id): id is number => id != null))];
  const allDocIds = docs.map((d) => d.id);

  await db.transaction(async (tx) => {
    if (allDocIds.length) await tx.delete(finDocumentsTable).where(inArray(finDocumentsTable.id, allDocIds));
    if (invoiceIds.length) {
      // Copies marked as duplicates of this one stand on their own again.
      await tx.update(finInvoicesTable).set({ duplicateOfId: null, updatedAt: new Date() }).where(inArray(finInvoicesTable.duplicateOfId, invoiceIds));
      await tx.delete(finInvoicesTable).where(inArray(finInvoicesTable.id, invoiceIds));
    }
    for (const lineId of lineIds) {
      const [line] = await tx.select({ status: finLinesTable.status }).from(finLinesTable).where(eq(finLinesTable.id, lineId));
      if (!line) continue;
      const left = await tx.select({ id: finDocumentsTable.id }).from(finDocumentsTable).where(eq(finDocumentsTable.lineId, lineId));
      const next = statusAfterRemoval(line.status, left.length);
      if (next !== line.status) {
        await tx.update(finLinesTable).set({ status: next, doneAt: null, doneBy: null, updatedAt: new Date() })
          .where(and(eq(finLinesTable.id, lineId), eq(finLinesTable.status, line.status)));
      }
    }
  });
  for (const lineId of lineIds) await logFinEvent("line", lineId, "invoice_deleted", userId, { fileName, invoiceIds });
  for (const id of invoiceIds) await logFinEvent("invoice", id, "deleted_wrong_file", userId, { fileName, lineIds });
  return { ok: true, fileName, lines: lineIds.length };
}
