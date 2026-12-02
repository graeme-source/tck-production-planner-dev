/**
 * The invoice photographed at goods-in (Graeme, 1 Dec 2026) — the database
 * half. The photo goes into the Finance invoice library like any upload
 * (source "Photographed at the front door by …"), linked to the purchase
 * order; its lines are read straight away with the supplier already known,
 * and compared with the order (lib/goods-in-invoice.ts). Objectives D and I.
 */
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db, finInvoiceLinesTable, finInvoicesTable, purchaseOrdersTable, suppliersTable } from "@workspace/db";
import { addInvoiceFile, kickInvoiceReader, logFinEvent } from "./finance/invoice-store";
import { readInvoiceLines, readLinesFromFile, supplierById } from "./finance/delivery-match-store";
import { checkInvoiceAgainstOrder, type InvoiceCheck, type OrderLineForCheck } from "./goods-in-invoice";
import { londonDateString } from "./london-time";

export interface GoodsInInvoiceView {
  invoice: {
    id: number;
    supplierName: string | null;
    invoiceNumber: string | null;
    /** done | failed | pending — whether its lines could be read. */
    linesStatus: string | null;
    createdAt: string;
  } | null;
  check: InvoiceCheck | null;
}

async function orderLines(poId: number): Promise<OrderLineForCheck[]> {
  const rows = ((await db.execute(sql`
    SELECT l.id AS "lineId", l.ingredient_id AS "ingredientId", COALESCE(i.name, l.description, 'Item') AS name,
           l.unit, l.quantity_ordered::float AS "quantityOrdered",
           CASE WHEN l.goods_in_checked THEN l.quantity_received::float END AS "quantityReceived",
           COALESCE(i.pack_weight, 0)::float AS "packWeight", i.pallet_size::float AS "palletSize"
      FROM purchase_order_lines l
      LEFT JOIN ingredients i ON i.id = l.ingredient_id
     WHERE l.purchase_order_id = ${poId}
     ORDER BY l.id
  `)) as any).rows as OrderLineForCheck[];
  return rows.map((r) => ({ ...r, quantityOrdered: Number(r.quantityOrdered) || 0, quantityReceived: r.quantityReceived != null ? Number(r.quantityReceived) : null, packWeight: Number(r.packWeight) || 0, palletSize: r.palletSize != null ? Number(r.palletSize) : null }));
}

/** The latest invoice photographed for this order, checked against it. */
export async function goodsInInvoiceView(poId: number): Promise<GoodsInInvoiceView> {
  const [inv] = await db.select({
    id: finInvoicesTable.id, supplierName: finInvoicesTable.supplierName, invoiceNumber: finInvoicesTable.invoiceNumber,
    linesStatus: finInvoicesTable.linesStatus, createdAt: finInvoicesTable.createdAt,
  }).from(finInvoicesTable).where(eq(finInvoicesTable.purchaseOrderId, poId)).orderBy(desc(finInvoicesTable.id)).limit(1);
  if (!inv) return { invoice: null, check: null };
  const invoice = { ...inv, createdAt: inv.createdAt.toISOString() };
  if (inv.linesStatus !== "done") return { invoice, check: null };
  const lines = await db.select().from(finInvoiceLinesTable).where(eq(finInvoiceLinesTable.invoiceId, inv.id)).orderBy(asc(finInvoiceLinesTable.position));
  const check = checkInvoiceAgainstOrder(await orderLines(poId), lines.map((l) => ({
    description: l.description,
    quantity: l.quantity != null ? Number(l.quantity) : null,
    unit: l.unit,
    isCharge: l.isCharge,
    ingredientId: l.ingredientId,
    nativePerUnit: l.nativePerUnit != null ? Number(l.nativePerUnit) : null,
  })));
  return { invoice, check };
}

/** Save the photo to Finance, read its lines now, and return the check. */
export async function savePhotographedInvoice(poId: number, file: { bytes: Uint8Array; mime: string }, userId: number): Promise<GoodsInInvoiceView | null> {
  const [po] = await db.select({ id: purchaseOrdersTable.id, supplierId: purchaseOrdersTable.supplierId, supplierName: suppliersTable.name })
    .from(purchaseOrdersTable).innerJoin(suppliersTable, eq(suppliersTable.id, purchaseOrdersTable.supplierId))
    .where(eq(purchaseOrdersTable.id, poId));
  if (!po) return null;
  const ext = file.mime === "application/pdf" ? "pdf" : file.mime === "image/png" ? "png" : file.mime === "image/webp" ? "webp" : "jpg";
  const { id, duplicate } = await addInvoiceFile({
    bytes: file.bytes,
    mime: file.mime,
    name: `${po.supplierName} invoice — goods-in ${londonDateString(new Date())}.${ext}`,
    source: "upload",
    uploadedBy: userId,
    supplierName: po.supplierName,
  });
  // Link it to this delivery (a repeat of the same photo keeps its first link).
  await db.update(finInvoicesTable).set({ purchaseOrderId: poId, updatedAt: new Date() })
    .where(and(eq(finInvoicesTable.id, id), isNull(finInvoicesTable.purchaseOrderId)));
  if (!duplicate) {
    await logFinEvent("invoice", id, "uploaded", userId, { via: "goods_in_photo", purchaseOrderId: poId });
    kickInvoiceReader(); // supplier, number, date and total, for the Inbox
  }
  await readInvoiceLines(id, po.supplierId);
  return goodsInInvoiceView(poId);
}

/** The photo itself, only when it belongs to this order. */
export async function goodsInInvoiceFile(poId: number, invoiceId: number): Promise<{ bytes: Buffer; mime: string } | null> {
  const [inv] = await db.select({ blob: finInvoicesTable.fileBlob, mime: finInvoicesTable.fileMime })
    .from(finInvoicesTable).where(and(eq(finInvoicesTable.id, invoiceId), eq(finInvoicesTable.purchaseOrderId, poId)));
  if (!inv) return null;
  return { bytes: Buffer.isBuffer(inv.blob) ? inv.blob : Buffer.from(inv.blob as any), mime: inv.mime };
}

export interface InvoiceTestResult {
  check: InvoiceCheck;
  /** Every line exactly as it was read, for judging the reading itself. */
  read: Array<{
    description: string; code: string | null; quantity: number | null; unit: string | null;
    lineTotal: number | null; isCharge: boolean; ingredientName: string | null; nativePerUnit: number | null;
  }>;
}

/** TEST ONLY (Graeme, 1 Dec 2026: "leave it off" until it's proven on real,
 *  hard-to-read invoices): read the photo and check it against this order —
 *  nothing is saved, nothing goes to Finance. */
export async function testPhotographedInvoice(poId: number, file: { bytes: Buffer; mime: string }): Promise<InvoiceTestResult | null> {
  const [po] = await db.select({ supplierId: purchaseOrdersTable.supplierId }).from(purchaseOrdersTable).where(eq(purchaseOrdersTable.id, poId));
  if (!po) return null;
  const supplier = await supplierById(po.supplierId);
  if (!supplier) return null;
  const lines = await readLinesFromFile(file, supplier);
  const ids = [...new Set(lines.map((l) => l.ingredientId).filter((id): id is number => id != null))];
  const names = new Map<number, string>();
  if (ids.length) {
    const rows = ((await db.execute(sql`SELECT id, name FROM ingredients WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`)) as any).rows as Array<{ id: number; name: string }>;
    for (const r of rows) names.set(r.id, r.name);
  }
  return {
    check: checkInvoiceAgainstOrder(await orderLines(poId), lines),
    read: lines.map((l) => ({
      description: l.description, code: l.code, quantity: l.quantity, unit: l.unit, lineTotal: l.lineTotal,
      isCharge: l.isCharge, ingredientName: l.ingredientId != null ? names.get(l.ingredientId) ?? null : null, nativePerUnit: l.nativePerUnit,
    })),
  };
}
