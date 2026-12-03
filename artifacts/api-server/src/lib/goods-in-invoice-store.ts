/**
 * The invoice photographed at goods-in (Graeme, 1 Dec 2026) — the database
 * half. Its lines are read straight away with the supplier already known,
 * and compared with the order (lib/goods-in-invoice.ts). Objectives D and I.
 *
 * Where the photo is kept is a switch (lib/goods-in-invoice-hold.ts; Graeme,
 * 3 Dec 2026). Held — the default — it stays with the delivery only
 * (goods_in_invoice_photos) and Finance never sees it. Switched on, it goes
 * into the Finance invoice library like any upload (source "Photographed at
 * the front door by …"), linked to the purchase order.
 */
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { appSettingsTable, db, finInvoiceLinesTable, finInvoicesTable, goodsInInvoicePhotosTable, purchaseOrdersTable, suppliersTable } from "@workspace/db";
import { addInvoiceFile, kickInvoiceReader, logFinEvent } from "./finance/invoice-store";
import { sha256Of } from "./finance/invoice-library";
import { readInvoiceLines, readLinesFromFile, supplierById } from "./finance/delivery-match-store";
import { checkInvoiceAgainstOrder, type InvoiceCheck, type OrderLineForCheck } from "./goods-in-invoice";
import { GOODS_IN_INVOICE_TO_FINANCE_SETTING, latestScan, scansGoToFinance } from "./goods-in-invoice-hold";
import { londonDateString } from "./london-time";

export interface GoodsInInvoiceView {
  invoice: {
    id: number;
    supplierName: string | null;
    invoiceNumber: string | null;
    /** done | failed | pending — whether its lines could be read. */
    linesStatus: string | null;
    createdAt: string;
    /** Kept with the delivery only — not in the Finance invoice library. */
    held: boolean;
  } | null;
  check: InvoiceCheck | null;
  /** Whether a new scan goes to Finance (the switch) or is held with the delivery. */
  toFinance: boolean;
}

/** The switch: do delivery scans go into the Finance invoice library? */
export async function goodsInScansGoToFinance(): Promise<boolean> {
  const [row] = await db.select({ value: appSettingsTable.value }).from(appSettingsTable)
    .where(eq(appSettingsTable.key, GOODS_IN_INVOICE_TO_FINANCE_SETTING)).limit(1);
  return scansGoToFinance(row?.value);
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

/** The latest invoice photographed for this order — held with the delivery
 *  or in Finance, whichever is newer — checked against it. */
export async function goodsInInvoiceView(poId: number): Promise<GoodsInInvoiceView> {
  const [toFinance, [heldRow], [inv]] = await Promise.all([
    goodsInScansGoToFinance(),
    db.select({
      id: goodsInInvoicePhotosTable.id, supplierName: goodsInInvoicePhotosTable.supplierName,
      linesStatus: goodsInInvoicePhotosTable.linesStatus, lines: goodsInInvoicePhotosTable.lines, createdAt: goodsInInvoicePhotosTable.createdAt,
    }).from(goodsInInvoicePhotosTable).where(eq(goodsInInvoicePhotosTable.purchaseOrderId, poId)).orderBy(desc(goodsInInvoicePhotosTable.id)).limit(1),
    db.select({
      id: finInvoicesTable.id, supplierName: finInvoicesTable.supplierName, invoiceNumber: finInvoicesTable.invoiceNumber,
      linesStatus: finInvoicesTable.linesStatus, createdAt: finInvoicesTable.createdAt,
    }).from(finInvoicesTable).where(eq(finInvoicesTable.purchaseOrderId, poId)).orderBy(desc(finInvoicesTable.id)).limit(1),
  ]);
  const shown = latestScan(
    heldRow ? { id: heldRow.id, createdAt: heldRow.createdAt, held: true } : null,
    inv ? { id: inv.id, createdAt: inv.createdAt, held: false } : null,
  );
  if (!shown) return { invoice: null, check: null, toFinance };
  if (shown.held && heldRow) {
    const invoice = { id: heldRow.id, supplierName: heldRow.supplierName, invoiceNumber: null, linesStatus: heldRow.linesStatus, createdAt: heldRow.createdAt.toISOString(), held: true };
    if (heldRow.linesStatus !== "done" || !heldRow.lines) return { invoice, check: null, toFinance };
    return { invoice, check: checkInvoiceAgainstOrder(await orderLines(poId), heldRow.lines), toFinance };
  }
  if (!inv) return { invoice: null, check: null, toFinance };
  const invoice = { ...inv, createdAt: inv.createdAt.toISOString(), held: false };
  if (inv.linesStatus !== "done") return { invoice, check: null, toFinance };
  const lines = await db.select().from(finInvoiceLinesTable).where(eq(finInvoiceLinesTable.invoiceId, inv.id)).orderBy(asc(finInvoiceLinesTable.position));
  const check = checkInvoiceAgainstOrder(await orderLines(poId), lines.map((l) => ({
    description: l.description,
    quantity: l.quantity != null ? Number(l.quantity) : null,
    unit: l.unit,
    isCharge: l.isCharge,
    ingredientId: l.ingredientId,
    nativePerUnit: l.nativePerUnit != null ? Number(l.nativePerUnit) : null,
  })));
  return { invoice, check, toFinance };
}

/** Keep the photo with the delivery only (Finance never sees it), and read
 *  its lines now. A repeat of the same photo keeps the first copy. */
async function holdPhotographedInvoice(
  po: { id: number; supplierId: number; supplierName: string },
  file: { bytes: Uint8Array; mime: string }, name: string, userId: number,
): Promise<void> {
  const bytes = Buffer.from(file.bytes);
  const sha256 = sha256Of(file.bytes);
  const [made] = await db.insert(goodsInInvoicePhotosTable).values({
    purchaseOrderId: po.id, fileBlob: bytes, fileMime: file.mime, fileName: name, fileSizeBytes: bytes.length,
    sha256, supplierName: po.supplierName, uploadedBy: userId, linesStatus: "pending",
  }).onConflictDoNothing({ target: [goodsInInvoicePhotosTable.purchaseOrderId, goodsInInvoicePhotosTable.sha256] })
    .returning({ id: goodsInInvoicePhotosTable.id });
  const [row] = made ? [{ id: made.id, linesStatus: "pending" }] : await db
    .select({ id: goodsInInvoicePhotosTable.id, linesStatus: goodsInInvoicePhotosTable.linesStatus })
    .from(goodsInInvoicePhotosTable)
    .where(and(eq(goodsInInvoicePhotosTable.purchaseOrderId, po.id), eq(goodsInInvoicePhotosTable.sha256, sha256)));
  if (!row || row.linesStatus === "done") return;
  try {
    const lines = await readLinesFromFile({ bytes, mime: file.mime }, { supplierId: po.supplierId, supplierName: po.supplierName });
    await db.update(goodsInInvoicePhotosTable).set({ lines, linesStatus: "done" }).where(eq(goodsInInvoicePhotosTable.id, row.id));
  } catch (err) {
    // The photo is kept either way; the delivery says it couldn't be read.
    console.warn("[goods-in invoice] held scan couldn't be read:", err instanceof Error ? err.message : err);
    await db.update(goodsInInvoicePhotosTable).set({ linesStatus: "failed" }).where(eq(goodsInInvoicePhotosTable.id, row.id));
  }
}

/** Save the photo — with the delivery, or to Finance once that's switched
 *  on — read its lines now, and return the check. */
export async function savePhotographedInvoice(poId: number, file: { bytes: Uint8Array; mime: string }, userId: number): Promise<GoodsInInvoiceView | null> {
  // A one-off delivery's photo is filed under the name typed at the door.
  const [po] = await db.select({ id: purchaseOrdersTable.id, supplierId: purchaseOrdersTable.supplierId, supplierName: sql<string>`COALESCE(NULLIF(TRIM(${purchaseOrdersTable.oneOffSupplierName}), ''), ${suppliersTable.name})` })
    .from(purchaseOrdersTable).innerJoin(suppliersTable, eq(suppliersTable.id, purchaseOrdersTable.supplierId))
    .where(eq(purchaseOrdersTable.id, poId));
  if (!po) return null;
  const ext = file.mime === "application/pdf" ? "pdf" : file.mime === "image/png" ? "png" : file.mime === "image/webp" ? "webp" : "jpg";
  const name = `${po.supplierName} invoice — goods-in ${londonDateString(new Date())}.${ext}`;
  if (!(await goodsInScansGoToFinance())) {
    await holdPhotographedInvoice(po, file, name, userId);
    return goodsInInvoiceView(poId);
  }
  const { id, duplicate } = await addInvoiceFile({
    bytes: file.bytes,
    mime: file.mime,
    name,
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

/** The photo itself, only when it belongs to this order. `held` says which
 *  store the id is from (the two number their photos separately). */
export async function goodsInInvoiceFile(poId: number, invoiceId: number, held = false): Promise<{ bytes: Buffer; mime: string } | null> {
  const [inv] = held
    ? await db.select({ blob: goodsInInvoicePhotosTable.fileBlob, mime: goodsInInvoicePhotosTable.fileMime })
        .from(goodsInInvoicePhotosTable).where(and(eq(goodsInInvoicePhotosTable.id, invoiceId), eq(goodsInInvoicePhotosTable.purchaseOrderId, poId)))
    : await db.select({ blob: finInvoicesTable.fileBlob, mime: finInvoicesTable.fileMime })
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
