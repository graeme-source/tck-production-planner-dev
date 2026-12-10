import { Router, type IRouter } from "express";
import {
  db,
  purchaseOrdersTable,
  purchaseOrderLinesTable,
  deliveryRecordsTable,
  deliveryCheckConfigsTable,
  deliveryCheckResultsTable,
  suppliersTable,
  ingredientsTable,
  stockEntriesTable,
  usersTable,
  deliveryIssuePhotosTable,
} from "@workspace/db";
import { eq, and, gte, lte, sql, desc, asc, inArray } from "drizzle-orm";
import { londonDateString } from "../lib/london-time";
import { adjustInventoryLevel } from "../services/shopify";
import { outstandingCollectionsForOrder } from "./collections";
import { receiptDelta, stockQuantityForReceipt } from "../lib/goods-in-stock";
import { z } from "zod";
import { effectiveReceived, issuePhotoGate, problemMarkMissing, MAX_ISSUE_PHOTOS, SHOPIFY_UPLOAD_NOT_CONFIRMED, shopifyUnitsFor, type DeliveryIssueOutcome } from "@workspace/goods-in";
import { validate } from "../middleware/validate";
import { sendShortDeliveryReport, type ShortReportOutcome } from "../lib/short-delivery-report";
import {
  recordDeliveryIssues, deliveryIssuesForOrder, countNewIssues, deliveryDayForOrder, validIssuePhotoIds,
  type ShelfLifeCandidate, type DamageCandidate,
} from "../lib/delivery-issue-report";
import { singleFileUpload } from "../middleware/upload";

const router: IRouter = Router();

// Raw materials never go in production_fridge (that's finished product only).
// Chilled ingredients → prep_fridge, dry goods → dry_store, raw meat → raw_meat_fridge.
// Non-food supplies (packaging, courier, insulation, etc.) → dry_store so the
// deliveries page doesn't ask for a fridge temperature on a pallet of boxes.
// Keep these keys in sync with INGREDIENT_CATEGORIES / SUPPLY_CATEGORIES in
// artifacts/production-planner/src/pages/inventory.tsx.
const CATEGORY_LOCATION_MAP: Record<string, string> = {
  vegetable: "prep_fridge",
  herb: "prep_fridge",
  base: "prep_fridge",
  dairy: "prep_fridge",
  cheese: "prep_fridge",
  cooked_meat: "prep_fridge",
  raw_meat: "raw_meat_fridge",
  sauce: "dry_store",
  spice: "dry_store",
  seasoning: "dry_store",
  other: "dry_store",
  dough: "dry_store",
  pasta: "dry_store",
  // Supplies (non-perishable goods). Always dry_store regardless of how
  // the user labelled them.
  packaging: "dry_store",
  courier: "dry_store",
  insulation: "dry_store",
  tape_labels: "dry_store",
  cleaning: "dry_store",
  trays: "dry_store",
  supplies: "dry_store",
  consumable: "dry_store",
  consumables: "dry_store",
};

function resolveStorageLocation(
  category: string | null,
  ingredientName?: string | null,
  perishable?: boolean | null,
): string {
  // Non-perishable items (supplies) NEVER need a temperature record —
  // short-circuit to dry_store before the category lookup. This is the
  // safety net for any supply category we haven't explicitly mapped.
  if (perishable === false) return "dry_store";
  // Unknown / null category defaults to dry_store. Defaulting to
  // prep_fridge previously made the deliveries page believe pallets of
  // boxes or insulation were chilled goods and prompt for a fridge
  // temperature. Dry store is the safer fallback — chilled items will
  // be reclassified once their category is set on the ingredient.
  if (!category) return "dry_store";
  const lower = category.toLowerCase();
  const name = (ingredientName || "").toLowerCase();
  if (lower === "dough" && name.includes("frozen")) return "production_freezer";
  return CATEGORY_LOCATION_MAP[lower] ?? "dry_store";
}

router.get("/weekly", async (req, res) => {
  const dateStr = (req.query.weekOf as string) || londonDateString();
  const anchor = new Date(dateStr + "T00:00:00Z");
  const dayOfWeek = anchor.getUTCDay();
  const monday = new Date(anchor);
  monday.setUTCDate(anchor.getUTCDate() - ((dayOfWeek + 6) % 7));
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const mondayStr = monday.toISOString().split("T")[0];
  const sundayStr = sunday.toISOString().split("T")[0];

  const orders = await db
    .select({
      id: purchaseOrdersTable.id,
      supplierId: purchaseOrdersTable.supplierId,
      // A one-off delivery shows the name typed at the door (migration 0422).
      supplierName: sql<string>`COALESCE(NULLIF(TRIM(${purchaseOrdersTable.oneOffSupplierName}), ''), ${suppliersTable.name})`,
      supplierInvoiceNotRequired: suppliersTable.invoiceNotRequired,
      planId: purchaseOrdersTable.planId,
      status: purchaseOrdersTable.status,
      expectedDeliveryDate: purchaseOrdersTable.expectedDeliveryDate,
      notes: purchaseOrdersTable.notes,
      createdAt: purchaseOrdersTable.createdAt,
      // 'unexpected' = recorded at the door with no order (migration 0128);
      // the card labels it. originallyExpectedDate = the day an open order
      // was booked for before it arrived on another day.
      origin: purchaseOrdersTable.origin,
      originallyExpectedDate: purchaseOrdersTable.originallyExpectedDate,
    })
    .from(purchaseOrdersTable)
    .innerJoin(suppliersTable, eq(purchaseOrdersTable.supplierId, suppliersTable.id))
    .where(
      and(
        gte(purchaseOrdersTable.expectedDeliveryDate, mondayStr),
        lte(purchaseOrdersTable.expectedDeliveryDate, sundayStr),
        // A collection or service (No delivery items only, migration 0407)
        // is ordered but never arrives — it isn't a delivery.
        eq(purchaseOrdersTable.noDelivery, false),
      )
    )
    .orderBy(asc(purchaseOrdersTable.expectedDeliveryDate), asc(suppliersTable.name));

  const orderIds = orders.map((o) => o.id);

  type DeliveryRecordSummary = {
    id: number;
    invoiceFiled: boolean;
    allPutAway: boolean;
    kanbansReplaced: boolean;
    chilledTempC: number | null;
    frozenTempC: number | null;
  };
  const deliveryRecordByOrder: Record<number, DeliveryRecordSummary> = {};
  if (orderIds.length > 0) {
    const records = await db
      .select({
        id: deliveryRecordsTable.id,
        purchaseOrderId: deliveryRecordsTable.purchaseOrderId,
        invoiceFiled: deliveryRecordsTable.invoiceFiled,
        allPutAway: deliveryRecordsTable.allPutAway,
        kanbansReplaced: deliveryRecordsTable.kanbansReplaced,
        chilledTempC: deliveryRecordsTable.chilledTempC,
        frozenTempC: deliveryRecordsTable.frozenTempC,
        receivedAt: deliveryRecordsTable.receivedAt,
      })
      .from(deliveryRecordsTable)
      .where(inArray(deliveryRecordsTable.purchaseOrderId, orderIds))
      .orderBy(desc(deliveryRecordsTable.receivedAt));
    for (const r of records) {
      if (r.purchaseOrderId == null) continue;
      if (deliveryRecordByOrder[r.purchaseOrderId]) continue; // keep latest
      deliveryRecordByOrder[r.purchaseOrderId] = {
        id: r.id,
        invoiceFiled: r.invoiceFiled,
        allPutAway: r.allPutAway,
        kanbansReplaced: r.kanbansReplaced,
        chilledTempC: r.chilledTempC != null ? Number(r.chilledTempC) : null,
        frozenTempC: r.frozenTempC != null ? Number(r.frozenTempC) : null,
      };
    }
  }

  let lines: any[] = [];
  if (orderIds.length > 0) {
    // leftJoin — misc lines have no ingredient row, but still need to surface
    // for goods-in tick-off. ingredientName falls back to the operator-typed
    // description when the ingredient is null.
    lines = await db
      .select({
        id: purchaseOrderLinesTable.id,
        purchaseOrderId: purchaseOrderLinesTable.purchaseOrderId,
        ingredientId: purchaseOrderLinesTable.ingredientId,
        ingredientName: ingredientsTable.name,
        ingredientCategory: ingredientsTable.category,
        description: purchaseOrderLinesTable.description,
        quantityRequired: purchaseOrderLinesTable.quantityRequired,
        quantityOrdered: purchaseOrderLinesTable.quantityOrdered,
        quantityReceived: purchaseOrderLinesTable.quantityReceived,
        unit: purchaseOrderLinesTable.unit,
        // The ingredient's native unit (kg / g / ml / l / pieces). The PO line
        // unit can be a display unit like "packs" / "bottles" when the line was
        // stored as a pack count — in that case the display layer needs the
        // native unit to format pack-size descriptors like "(3 kg per pack)".
        nativeUnit: ingredientsTable.unit,
        // What one pack is called — "box", "roll" (#327). Null = pack.
        packName: ingredientsTable.packName,
        unitPrice: purchaseOrderLinesTable.unitPrice,
        checkedOff: purchaseOrderLinesTable.checkedOff,
        // Ticked as received at goods-in — the week view shows a green tick
        // only for ticked lines (lib/goods-in lineStatus).
        goodsInChecked: purchaseOrderLinesTable.goodsInChecked,
        notes: purchaseOrderLinesTable.notes,
        useByDate: purchaseOrderLinesTable.useByDate,
        shelfLifeDays: ingredientsTable.shelfLifeDays,
        requiresUseByDate: ingredientsTable.requiresUseByDate,
        stockInPacks: ingredientsTable.stockInPacks,
        packWeight: ingredientsTable.packWeight,
        // Packs per pallet — lets goods-in read "1 pallet — 50 packs".
        palletSize: ingredientsTable.palletSize,
        perishable: ingredientsTable.perishable,
        // Linked to a Shopify variant (bought-in brownies): receiving it adds
        // stock to the store, so the dialog asks for a second confirmation.
        shopifyVariantId: ingredientsTable.shopifyVariantId,
        shopifyProductTitle: ingredientsTable.shopifyProductTitle,
        shopifyVariantTitle: ingredientsTable.shopifyVariantTitle,
        shopifyUnitsPerPack: ingredientsTable.shopifyUnitsPerPack,
      })
      .from(purchaseOrderLinesTable)
      .leftJoin(ingredientsTable, eq(purchaseOrderLinesTable.ingredientId, ingredientsTable.id))
      .where(inArray(purchaseOrderLinesTable.purchaseOrderId, orderIds));
  }

  const linesByOrder: Record<number, typeof lines> = {};
  for (const line of lines) {
    if (!linesByOrder[line.purchaseOrderId]) linesByOrder[line.purchaseOrderId] = [];
    const nameForDisplay = line.ingredientName ?? line.description ?? "Miscellaneous item";
    linesByOrder[line.purchaseOrderId].push({
      ...line,
      ingredientName: nameForDisplay,
      quantityRequired: Number(line.quantityRequired),
      quantityOrdered: Number(line.quantityOrdered),
      quantityReceived: Number(line.quantityReceived),
      unitPrice: line.unitPrice ? Number(line.unitPrice) : null,
      defaultStorageLocation: resolveStorageLocation(line.ingredientCategory, nameForDisplay, line.perishable),
    });
  }

  const FRIDGE_LOCATIONS = new Set(["prep_fridge", "raw_meat_fridge", "production_fridge"]);
  const FREEZER_LOCATIONS = new Set(["raw_freezer", "production_freezer"]);

  const result = orders.map((o) => {
    const orderLines = linesByOrder[o.id] || [];
    const hasChilled = orderLines.some((l) => FRIDGE_LOCATIONS.has(l.defaultStorageLocation));
    const hasFrozen = orderLines.some((l) => FREEZER_LOCATIONS.has(l.defaultStorageLocation));
    return {
      ...o,
      createdAt: o.createdAt.toISOString(),
      lines: orderLines,
      // Amazon-style suppliers never produce an invoice — the check is
      // switched off per supplier (Graeme, 2026-09-09).
      requiresInvoice: !o.supplierInvoiceNotRequired,
      requiresTemperature: hasChilled || hasFrozen,
      hasChilled,
      hasFrozen,
      deliveryRecord: deliveryRecordByOrder[o.id] || null,
    };
  });

  res.json({ weekOf: mondayStr, orders: result });
});

router.patch("/:id/move", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { expectedDeliveryDate } = req.body;
    if (!expectedDeliveryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expectedDeliveryDate)) {
      res.status(400).json({ error: "Valid expectedDeliveryDate (YYYY-MM-DD) is required" });
      return;
    }
    const role = req.session.userRole;
    if (role !== "admin" && role !== "manager") {
      res.status(403).json({ error: "Admin or manager role required" });
      return;
    }
    const [order] = await db
      .select({ id: purchaseOrdersTable.id, status: purchaseOrdersTable.status })
      .from(purchaseOrdersTable)
      .where(eq(purchaseOrdersTable.id, id));
    if (!order) {
      res.status(404).json({ error: "Purchase order not found" });
      return;
    }
    if (order.status === "received") {
      res.status(400).json({ error: "Cannot move a delivery that has already been received" });
      return;
    }
    const [updated] = await db
      .update(purchaseOrdersTable)
      .set({ expectedDeliveryDate })
      .where(eq(purchaseOrdersTable.id, id))
      .returning();
    res.json({ id: updated.id, expectedDeliveryDate: updated.expectedDeliveryDate });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Deliveries] move error:", msg);
    res.status(500).json({ error: msg });
  }
});

router.get("/expiry-warnings", async (_req, res) => {
  try {
    // Only the LATEST entry per (ingredient, location) is the current stock —
    // that's the read model every consumer of stock_entries uses. Scanning
    // every historical row here made long-gone deliveries resurface as
    // "expiring", and a fresh count (which has no use-by) could never clear
    // a warning because the old delivery row still matched.
    const result = await db.execute<{
      id: number;
      ingredient_id: number;
      ingredient_name: string;
      quantity: string;
      unit: string;
      location: string;
      use_by_date: string;
      checked_at: string | Date;
    }>(sql`
      SELECT latest.id, latest.ingredient_id, i.name AS ingredient_name,
             latest.quantity, latest.unit, latest.location,
             latest.use_by_date, latest.checked_at
      FROM (
        SELECT DISTINCT ON (ingredient_id, location)
               id, ingredient_id, quantity, unit, location, use_by_date, checked_at
        FROM stock_entries
        WHERE ingredient_id IS NOT NULL
        ORDER BY ingredient_id, location, checked_at DESC
      ) latest
      JOIN ingredients i ON i.id = latest.ingredient_id
      WHERE latest.use_by_date IS NOT NULL
        AND latest.use_by_date <= CURRENT_DATE + INTERVAL '3 days'
        AND CAST(latest.quantity AS NUMERIC) > 0
      ORDER BY latest.use_by_date ASC
    `);

    res.json(
      (result.rows as Array<{
        id: number; ingredient_id: number; ingredient_name: string; quantity: string;
        unit: string; location: string; use_by_date: string; checked_at: string | Date;
      }>).map((e) => ({
        id: e.id,
        ingredientId: e.ingredient_id,
        ingredientName: e.ingredient_name,
        quantity: Number(e.quantity),
        unit: e.unit,
        location: e.location,
        useByDate: e.use_by_date,
        checkedAt: new Date(e.checked_at).toISOString(),
        isExpired: new Date(e.use_by_date) < new Date(londonDateString()),
      }))
    );
  } catch (err) {
    console.error("Expiry warnings error:", err);
    res.json([]);
  }
});

router.get("/supplier/:supplierId/check-configs", async (req, res) => {
  const supplierId = Number(req.params.supplierId);
  const configs = await db
    .select()
    .from(deliveryCheckConfigsTable)
    .where(eq(deliveryCheckConfigsTable.supplierId, supplierId))
    .orderBy(asc(deliveryCheckConfigsTable.sortOrder));
  res.json(configs);
});

router.post("/supplier/:supplierId/check-configs", async (req, res) => {
  const supplierId = Number(req.params.supplierId);
  const { label, isRequired, sortOrder } = req.body;
  const [row] = await db
    .insert(deliveryCheckConfigsTable)
    .values({
      supplierId,
      label,
      isRequired: isRequired ?? true,
      sortOrder: sortOrder ?? 0,
    })
    .returning();
  res.status(201).json(row);
});

router.post("/supplier/:supplierId/seed-defaults", async (req, res) => {
  const supplierId = Number(req.params.supplierId);
  const existing = await db
    .select()
    .from(deliveryCheckConfigsTable)
    .where(eq(deliveryCheckConfigsTable.supplierId, supplierId));

  if (existing.length > 0) {
    res.json(existing);
    return;
  }

  const defaults = [
    { label: "Goods match delivery note", isRequired: true, sortOrder: 0 },
    { label: "Invoice filed", isRequired: true, sortOrder: 1 },
    { label: "Put away and kanbans replaced", isRequired: true, sortOrder: 2 },
  ];

  const rows = await db
    .insert(deliveryCheckConfigsTable)
    .values(defaults.map((d) => ({ ...d, supplierId })))
    .returning();

  res.status(201).json(rows);
});

router.put("/check-configs/:id", async (req, res) => {
  const id = Number(req.params.id);
  const { label, isRequired, sortOrder } = req.body;
  const [row] = await db
    .update(deliveryCheckConfigsTable)
    .set({
      ...(label !== undefined ? { label } : {}),
      ...(isRequired !== undefined ? { isRequired } : {}),
      ...(sortOrder !== undefined ? { sortOrder } : {}),
    })
    .where(eq(deliveryCheckConfigsTable.id, id))
    .returning();
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.json(row);
});

router.delete("/check-configs/:id", async (req, res) => {
  const id = Number(req.params.id);
  await db.delete(deliveryCheckConfigsTable).where(eq(deliveryCheckConfigsTable.id, id));
  res.status(204).send();
});

router.post("/stock/:stockId/discard", async (req, res) => {
  const stockId = Number(req.params.stockId);
  const { reason } = req.body;
  await db
    .update(stockEntriesTable)
    .set({
      quantity: "0",
      notes: `Discarded: ${reason || "expired"}`,
    })
    .where(eq(stockEntriesTable.id, stockId));
  res.json({ success: true });
});

router.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  const [order] = await db
    .select({
      id: purchaseOrdersTable.id,
      supplierId: purchaseOrdersTable.supplierId,
      // A one-off delivery shows the name typed at the door (migration 0422).
      supplierName: sql<string>`COALESCE(NULLIF(TRIM(${purchaseOrdersTable.oneOffSupplierName}), ''), ${suppliersTable.name})`,
      status: purchaseOrdersTable.status,
      expectedDeliveryDate: purchaseOrdersTable.expectedDeliveryDate,
      notes: purchaseOrdersTable.notes,
      createdAt: purchaseOrdersTable.createdAt,
      // 'unexpected' = recorded at the door with no order (migration 0128);
      // the card labels it. originallyExpectedDate = the day an open order
      // was booked for before it arrived on another day.
      origin: purchaseOrdersTable.origin,
      originallyExpectedDate: purchaseOrdersTable.originallyExpectedDate,
    })
    .from(purchaseOrdersTable)
    .innerJoin(suppliersTable, eq(purchaseOrdersTable.supplierId, suppliersTable.id))
    .where(eq(purchaseOrdersTable.id, id));

  if (!order) {
    res.status(404).json({ error: "Not found" });
    return;
  }

  const rawLines = await db
    .select({
      id: purchaseOrderLinesTable.id,
      purchaseOrderId: purchaseOrderLinesTable.purchaseOrderId,
      ingredientId: purchaseOrderLinesTable.ingredientId,
      ingredientName: ingredientsTable.name,
      ingredientCategory: ingredientsTable.category,
      description: purchaseOrderLinesTable.description,
      shelfLifeDays: ingredientsTable.shelfLifeDays,
      requiresUseByDate: ingredientsTable.requiresUseByDate,
      // Minimum shelf life on delivery — the receive dialog warns on a
      // use-by shorter than this (migration 0198).
      minDeliveryShelfLifeDays: ingredientsTable.minDeliveryShelfLifeDays,
      // The supplier's product code — quoted in the issue email; the
      // receive dialog hints when an issue line has none.
      supplierPartNumber: ingredientsTable.supplierPartNumber,
      stockInPacks: ingredientsTable.stockInPacks,
      packWeight: ingredientsTable.packWeight,
      // Packs per pallet — lets the receive dialog read "1 pallet — 50 packs".
      palletSize: ingredientsTable.palletSize,
      perishable: ingredientsTable.perishable,
      quantityRequired: purchaseOrderLinesTable.quantityRequired,
      quantityOrdered: purchaseOrderLinesTable.quantityOrdered,
      quantityReceived: purchaseOrderLinesTable.quantityReceived,
      unit: purchaseOrderLinesTable.unit,
      // Native unit, as on /weekly — the receive dialog needs it to label
      // pack sizes on lines stored as a pack count ("packs").
      nativeUnit: ingredientsTable.unit,
      // What one pack is called (#327).
      packName: ingredientsTable.packName,
      unitPrice: purchaseOrderLinesTable.unitPrice,
      checkedOff: purchaseOrderLinesTable.checkedOff,
      goodsInChecked: purchaseOrderLinesTable.goodsInChecked,
      notes: purchaseOrderLinesTable.notes,
      useByDate: purchaseOrderLinesTable.useByDate,
      // Shopify-linked lines need the second confirmation (as on /weekly).
      shopifyVariantId: ingredientsTable.shopifyVariantId,
      shopifyProductTitle: ingredientsTable.shopifyProductTitle,
      shopifyVariantTitle: ingredientsTable.shopifyVariantTitle,
      shopifyUnitsPerPack: ingredientsTable.shopifyUnitsPerPack,
    })
    .from(purchaseOrderLinesTable)
    .leftJoin(ingredientsTable, eq(purchaseOrderLinesTable.ingredientId, ingredientsTable.id))
    .where(eq(purchaseOrderLinesTable.purchaseOrderId, id));

  // Fall back to the operator-supplied description on misc lines.
  const lines = rawLines.map(l => ({
    ...l,
    ingredientName: l.ingredientName ?? l.description ?? "Miscellaneous item",
  }));

  const checks = await db
    .select()
    .from(deliveryCheckConfigsTable)
    .where(eq(deliveryCheckConfigsTable.supplierId, order.supplierId))
    .orderBy(asc(deliveryCheckConfigsTable.sortOrder));

  const [latestRecord] = await db
    .select()
    .from(deliveryRecordsTable)
    .where(eq(deliveryRecordsTable.purchaseOrderId, id))
    .orderBy(desc(deliveryRecordsTable.receivedAt))
    .limit(1);

  // Short-shelf-life and damage reports already recorded for this delivery,
  // by line, with their photos and email status (migrations 0198, 0199).
  const { shelfLifeReports, damageReports } = await deliveryIssuesForOrder(id);

  res.json({
    ...order,
    shelfLifeReports,
    damageReports,
    createdAt: order.createdAt.toISOString(),
    lines: lines.map((l) => ({
      ...l,
      quantityRequired: Number(l.quantityRequired),
      quantityOrdered: Number(l.quantityOrdered),
      quantityReceived: Number(l.quantityReceived),
      unitPrice: l.unitPrice ? Number(l.unitPrice) : null,
      shelfLifeDays: l.shelfLifeDays ?? null,
      requiresUseByDate: l.requiresUseByDate ?? false,
      minDeliveryShelfLifeDays: l.minDeliveryShelfLifeDays ?? null,
      defaultStorageLocation: resolveStorageLocation(l.ingredientCategory, l.ingredientName, l.perishable),
    })),
    checks,
    deliveryRecord: latestRecord
      ? {
          id: latestRecord.id,
          // The delivery day for the shelf-life check on an edit.
          receivedAt: latestRecord.receivedAt.toISOString(),
          invoiceFiled: latestRecord.invoiceFiled,
          allPutAway: latestRecord.allPutAway,
          kanbansReplaced: latestRecord.kanbansReplaced,
          chilledTempC: latestRecord.chilledTempC != null ? Number(latestRecord.chilledTempC) : null,
          frozenTempC: latestRecord.frozenTempC != null ? Number(latestRecord.frozenTempC) : null,
          notes: latestRecord.notes,
        }
      : null,
  });
});

// ── Photos of delivery issues (migration 0199, Graeme 2026-10-16) ─────────
// Taken at goods-in of every short-dated / damaged item, uploaded BEFORE the
// receive is saved (the receive needs their ids), attached to the supplier
// email. The screen compresses to JPEG first; the cap is a backstop.
const ISSUE_PHOTO_MAX_MB = 8;

router.post(
  "/:id/issue-photos",
  singleFileUpload("file", ISSUE_PHOTO_MAX_MB),
  validate(z.object({})),
  async (req, res) => {
    const poId = Number(req.params.id);
    if (!Number.isInteger(poId) || poId <= 0) { res.status(400).json({ error: "Invalid id" }); return; }
    const userId = req.session.userId;
    if (!userId) { res.status(401).json({ error: "Not authenticated" }); return; }
    if (!req.file) { res.status(400).json({ error: "No photo came through — take it again." }); return; }
    if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(req.file.mimetype)) {
      res.status(400).json({ error: "That isn't a photo — use the camera." });
      return;
    }
    try {
      const [order] = await db.select({ id: purchaseOrdersTable.id }).from(purchaseOrdersTable).where(eq(purchaseOrdersTable.id, poId));
      if (!order) { res.status(404).json({ error: "Purchase order not found" }); return; }
      const [user] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId));
      const [row] = await db
        .insert(deliveryIssuePhotosTable)
        .values({
          purchaseOrderId: poId,
          mime: req.file.mimetype,
          data: req.file.buffer,
          sizeBytes: req.file.size,
          uploadedById: userId,
          uploadedByName: user?.name ?? null,
        })
        .returning({ id: deliveryIssuePhotosTable.id });
      res.status(201).json({ id: row!.id });
    } catch (err) {
      console.error("[Deliveries] issue photo upload failed:", err);
      res.status(500).json({ error: "The photo didn't save — try again." });
    }
  },
);

// GET /issue-photos/:photoId — the bytes, for the thumbnail on a reopened
// delivery.
router.get("/issue-photos/:photoId", async (req, res) => {
  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(photoId) || photoId <= 0) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const [row] = await db
      .select({ mime: deliveryIssuePhotosTable.mime, data: deliveryIssuePhotosTable.data })
      .from(deliveryIssuePhotosTable)
      .where(eq(deliveryIssuePhotosTable.id, photoId));
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.setHeader("Content-Type", row.mime);
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(row.data);
  } catch (err) {
    console.error("[Deliveries] issue photo read failed:", err);
    res.status(500).json({ error: "Failed to load the photo" });
  }
});

// Every field the receive dialog sends is declared, nested ones included —
// validate() only passes unknown keys through at the top level, so anything
// missing from a nested object here would be silently dropped.
const receiveBody = z.object({
  lines: z.array(z.object({
    lineId: z.number().int().positive(),
    quantityReceived: z.number().min(0, "Quantities can't be negative"),
    useByDate: z.string().nullish(),
    /** Ticked as received. Anything else counts as received 0. */
    checked: z.boolean().optional(),
    /** "Reject it" on a short-shelf-life warning: the line goes as not
     *  received, and this carries the use-by the receiver saw so the
     *  supplier can be told (migration 0198). */
    shelfLifeRejected: z.object({ useByDate: z.string().min(1) }).nullish(),
    /** A problem with some or all of the line (migration 0199): how many,
     *  kept or rejected, and a short note. A rejected quantity is already
     *  taken off quantityReceived by the screen — the server only records
     *  it. The reason (migration 0433) says why: damaged (the default, and
     *  what an older screen means), short shelf life — with the use-by date
     *  on the affected ones — or something else, said in the note. */
    damage: z.object({
      quantity: z.number().positive("The quantity with a problem must be more than 0"),
      disposition: z.enum(["kept", "rejected"]),
      note: z.string().trim().max(300).nullish(),
      reason: z.enum(["damaged", "short_shelf_life", "other"]).optional(),
      useByDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/, "The use-by date must be a date").nullish(),
    }).nullish(),
  })).max(500).optional(),
  newLines: z.array(z.object({
    ingredientId: z.number().int().positive(),
    quantityOrdered: z.number().min(0).optional(),
    quantityReceived: z.number().min(0),
    unit: z.string().min(1),
    useByDate: z.string().nullish(),
    checked: z.boolean().optional(),
  })).max(100).optional(),
  chilledTempC: z.number().nullish(),
  frozenTempC: z.number().nullish(),
  checkResults: z.array(z.object({
    checkConfigId: z.number().int().positive(),
    passed: z.boolean(),
    notes: z.string().nullish(),
  })).optional(),
  notes: z.string().max(4000).nullish(),
  /** The short-delivery step of the dialog: a note for the report and the
   *  "Also tell…" people (pre-filled from the settings). */
  shortReport: z.object({
    note: z.string().max(2000).nullish(),
    alsoTellIds: z.array(z.number().int().positive()).max(100).optional(),
  }).optional(),
  /** Photos of every affected item (uploaded first via POST
   *  /:id/issue-photos) and the receiver's tick that all of them are in the
   *  photo(s). Required whenever the save has a new issue line. */
  issuePhotos: z.object({
    photoIds: z.array(z.number().int().positive()).max(MAX_ISSUE_PHOTOS),
    allItemsConfirmed: z.boolean(),
  }).nullish(),
  /** The receiver read the "this goes on sale" pop-up and typed each
   *  Shopify-linked quantity again. Without it nothing is pushed. */
  shopifyUploadConfirmed: z.boolean().optional(),
});

router.post("/:id/receive", validate(receiveBody), async (req, res) => {
  const poId = Number(req.params.id);
  const userId = req.session.userId;
  const {
    lines,
    newLines,
    chilledTempC,
    frozenTempC,
    checkResults,
    notes,
    shortReport,
    issuePhotos,
    shopifyUploadConfirmed,
  } = req.body as z.infer<typeof receiveBody>;

  // A collection scheduled with this delivery must be handed over and signed
  // for first. Enforced here, not just in the UI: once the driver has left,
  // the collection is the thing that gets forgotten, and by then it's too late.
  const blockingCollections = await outstandingCollectionsForOrder(poId);
  if (blockingCollections.length > 0) {
    res.status(409).json({
      error: blockingCollections.length === 1
        ? "There's a collection scheduled with this delivery that hasn't been handed over yet. Complete the collection first."
        : `There are ${blockingCollections.length} collections scheduled with this delivery that haven't been handed over yet. Complete them first.`,
      blockedByCollections: blockingCollections.map(c => ({ id: c.id, reference: c.reference })),
    });
    return;
  }

  if ((!lines || !Array.isArray(lines)) && (!newLines || newLines.length === 0)) {
    res.status(400).json({ error: "lines array is required" });
    return;
  }

  const [order] = await db
    .select()
    .from(purchaseOrdersTable)
    .where(eq(purchaseOrdersTable.id, poId));

  if (!order) {
    res.status(404).json({ error: "Purchase order not found" });
    return;
  }

  const existingLines = await db
    .select({
      id: purchaseOrderLinesTable.id,
      ingredientId: purchaseOrderLinesTable.ingredientId,
      ingredientName: ingredientsTable.name,
      description: purchaseOrderLinesTable.description,
      quantityOrdered: purchaseOrderLinesTable.quantityOrdered,
      quantityReceived: purchaseOrderLinesTable.quantityReceived,
      unit: purchaseOrderLinesTable.unit,
      ingredientCategory: ingredientsTable.category,
      ingredientUnit: ingredientsTable.unit,
      packWeight: ingredientsTable.packWeight,
      stockInPacks: ingredientsTable.stockInPacks,
      requiresUseByDate: ingredientsTable.requiresUseByDate,
      minDeliveryShelfLifeDays: ingredientsTable.minDeliveryShelfLifeDays,
      perishable: ingredientsTable.perishable,
      shopifyVariantId: ingredientsTable.shopifyVariantId,
      shopifyUnitsPerPack: ingredientsTable.shopifyUnitsPerPack,
    })
    .from(purchaseOrderLinesTable)
    .leftJoin(ingredientsTable, eq(purchaseOrderLinesTable.ingredientId, ingredientsTable.id))
    .where(eq(purchaseOrderLinesTable.purchaseOrderId, poId));

  type ExistingLineInfo = (typeof existingLines)[number];
  const existingLineMap = new Map<number, ExistingLineInfo>(
    existingLines.map((l) => [l.id, l] as [number, ExistingLineInfo]),
  );

  for (const line of lines || []) {
    const ing = existingLineMap.get(line.lineId);
    if (!ing) {
      res.status(400).json({ error: `Line ${line.lineId} does not belong to PO #${poId}` });
      return;
    }
    if (ing.requiresUseByDate && effectiveReceived(line.checked, line.quantityReceived) > 0 && !line.useByDate) {
      const label = ing.ingredientName ?? ing.description ?? "Miscellaneous item";
      res.status(400).json({ error: `Use-by date is required for ${label}` });
      return;
    }
  }

  // Look up new-line ingredients and validate required use-by
  type NewLineIngredientInfo = {
    ingredientId: number;
    ingredientName: string;
    ingredientCategory: string | null;
    ingredientUnit: string;
    packWeight: string;
    stockInPacks: boolean;
    requiresUseByDate: boolean;
    minDeliveryShelfLifeDays: number | null;
    perishable: boolean;
    shopifyVariantId: string | null;
    shopifyUnitsPerPack: string | null;
  };
  const newLineIngredientIds = [...new Set((newLines ?? []).map((nl) => nl.ingredientId))];
  const newLineIngredientMap = new Map<number, NewLineIngredientInfo>();
  if (newLineIngredientIds.length > 0) {
    const rows = await db
      .select({
        ingredientId: ingredientsTable.id,
        ingredientName: ingredientsTable.name,
        ingredientCategory: ingredientsTable.category,
        ingredientUnit: ingredientsTable.unit,
        packWeight: ingredientsTable.packWeight,
        stockInPacks: ingredientsTable.stockInPacks,
        requiresUseByDate: ingredientsTable.requiresUseByDate,
        minDeliveryShelfLifeDays: ingredientsTable.minDeliveryShelfLifeDays,
        perishable: ingredientsTable.perishable,
        shopifyVariantId: ingredientsTable.shopifyVariantId,
        shopifyUnitsPerPack: ingredientsTable.shopifyUnitsPerPack,
      })
      .from(ingredientsTable)
      .where(inArray(ingredientsTable.id, newLineIngredientIds));
    for (const r of rows) {
      newLineIngredientMap.set(r.ingredientId, r);
    }
  }
  for (const nl of newLines ?? []) {
    const ing = newLineIngredientMap.get(nl.ingredientId);
    if (!ing) {
      res.status(400).json({ error: `Ingredient ${nl.ingredientId} not found` });
      return;
    }
    if (ing.requiresUseByDate && newLineReceived(nl) > 0 && !nl.useByDate) {
      res.status(400).json({ error: `Use-by date is required for ${ing.ingredientName}` });
      return;
    }
  }

  // Delivery issues — short shelf life and damaged / broken (migrations
  // 0198, 0199). Worked out from what will be saved, BEFORE anything is
  // written: a save with a new issue line must carry at least one uploaded
  // photo of the affected items and the "all items are in the photo(s)"
  // tick (Graeme, 2026-10-16: the photo is mandatory, no way round it).
  const lineName = (l: ExistingLineInfo) => l.ingredientName ?? l.description ?? "Miscellaneous item";
  const shelfLifeCandidates: ShelfLifeCandidate[] = [];
  const damageCandidates: DamageCandidate[] = [];
  for (const line of lines || []) {
    const existing = existingLineMap.get(line.lineId)!;
    const newTotal = effectiveReceived(line.checked, line.quantityReceived);
    const qty = { unit: existing.unit, nativeUnit: existing.ingredientUnit, packWeight: existing.packWeight, stockInPacks: existing.stockInPacks };
    shelfLifeCandidates.push({
      lineId: line.lineId,
      ingredientId: existing.ingredientId,
      ingredientName: lineName(existing),
      minDays: existing.minDeliveryShelfLifeDays ?? null,
      quantityReceived: newTotal,
      // A rejected line reports what came on the truck — what the box
      // showed, else what was ordered.
      quantityForReport: newTotal > 0
        ? newTotal
        : (Number(line.quantityReceived) > 0 ? Number(line.quantityReceived) : Number(existing.quantityOrdered)),
      qty,
      useByDate: newTotal > 0 ? (line.useByDate || null) : null,
      rejected: line.shelfLifeRejected ?? null,
    });
    if (line.damage) {
      // A shelf-life mark needs its date, "something else" needs its words
      // — the same rule the screen applies before it lets the save through.
      const missing = problemMarkMissing(line.damage);
      if (missing) {
        res.status(400).json({ error: `${lineName(existing)}: ${missing} for the problem you marked.` });
        return;
      }
      damageCandidates.push({
        lineId: line.lineId,
        ingredientId: existing.ingredientId,
        ingredientName: lineName(existing),
        quantityReceived: newTotal,
        qty,
        minDays: existing.minDeliveryShelfLifeDays ?? null,
        damage: {
          quantity: line.damage.quantity, disposition: line.damage.disposition, note: line.damage.note ?? null,
          reason: line.damage.reason ?? "damaged", useByDate: line.damage.useByDate ?? null,
        },
      });
    }
  }
  // Lines added at the door: checked for shelf life (they're always new).
  const newLineShelfLife = (nl: NonNullable<typeof newLines>[number]): ShelfLifeCandidate => {
    const ing = newLineIngredientMap.get(nl.ingredientId)!;
    const received = newLineReceived(nl);
    return {
      lineId: null,
      ingredientId: nl.ingredientId,
      ingredientName: ing.ingredientName,
      minDays: ing.minDeliveryShelfLifeDays ?? null,
      quantityReceived: received,
      quantityForReport: received,
      qty: { unit: nl.unit, nativeUnit: ing.ingredientUnit, packWeight: ing.packWeight, stockInPacks: ing.stockInPacks },
      useByDate: received > 0 ? (nl.useByDate || null) : null,
    };
  };
  const deliveryDate = await deliveryDayForOrder(poId);
  const photoIds = await validIssuePhotoIds(poId, issuePhotos?.photoIds ?? []);
  const newIssueCount = await countNewIssues({
    deliveryDate,
    shelfLife: [...shelfLifeCandidates, ...(newLines ?? []).map(newLineShelfLife)],
    damage: damageCandidates,
  });
  const gate = issuePhotoGate({
    newIssueCount,
    uploadedPhotoCount: photoIds.length,
    allItemsConfirmed: issuePhotos?.allItemsConfirmed === true,
  });
  if (!gate.ok) {
    res.status(400).json({ error: gate.message, photoRequired: true });
    return;
  }

  const stockInserts: {
    ingredientId: number;
    quantity: number;
    unit: string;
    location: string;
    useByDate: string | null;
  }[] = [];

  // Ingredients linked to a Shopify variant (bought-in retail items, e.g.
  // Cakehead brownies) push their received stock straight to Shopify —
  // replacing the photo-the-delivery / upload-at-end-of-day ritual. Deltas
  // accumulate here (received qty in the line's unit × units-per-pack) and
  // are pushed best-effort after the local writes: a Shopify hiccup must
  // never fail goods-in.
  const shopifyPushes = new Map<number, { ingredientName: string; variantId: string; units: number }>();
  const queueShopifyPush = (
    ingredientId: number | null,
    ingredientName: string | null,
    variantId: string | null,
    unitsPerPack: string | null,
    receivedDelta: number,
    line: { unit: string | null; packWeight: string | number | null },
  ) => {
    if (!ingredientId || !variantId || receivedDelta === 0) return;
    const units = shopifyUnitsFor(receivedDelta, unitsPerPack, line);
    if (units === 0) return;
    const existing = shopifyPushes.get(ingredientId);
    if (existing) existing.units += units;
    else shopifyPushes.set(ingredientId, { ingredientName: ingredientName ?? `Ingredient #${ingredientId}`, variantId, units });
  };

  for (const line of lines || []) {
    const existing = existingLineMap.get(line.lineId)!;
    const previousReceived = Number(existing.quantityReceived);
    // Only a line ticked as received counts — an un-ticked line is received
    // 0 whatever quantity the screen sent (Graeme, 2026-10-15: three missing
    // Brakes items were never ticked yet booked in, stock and all). So an old
    // cached screen can't book ghost stock either.
    const newTotal = effectiveReceived(line.checked, line.quantityReceived);
    const delta = receiptDelta(previousReceived, newTotal);

    await db
      .update(purchaseOrderLinesTable)
      .set({
        quantityReceived: String(newTotal),
        useByDate: newTotal > 0 ? (line.useByDate || null) : null,
        goodsInChecked: newTotal > 0,
      })
      .where(eq(purchaseOrderLinesTable.id, line.lineId));

    // Misc lines (description-only, no ingredient) have nothing to track in
    // stock — without the null check they inserted a phantom stock_entries
    // row with ingredient_id NULL that no stock reader could ever surface.
    if (delta !== 0 && existing.ingredientId !== null) {
      const location = resolveStorageLocation(existing.ingredientCategory, existing.ingredientName, existing.perishable);
      const { quantity: stockQty, unit: stockUnit } = stockQuantityForReceipt(delta, {
        unit: existing.unit,
        packWeight: existing.packWeight,
        ingredientUnit: existing.ingredientUnit,
      });
      stockInserts.push({
        ingredientId: existing.ingredientId,
        quantity: stockQty,
        unit: stockUnit,
        location,
        useByDate: line.useByDate || null,
      });
      queueShopifyPush(existing.ingredientId, existing.ingredientName, existing.shopifyVariantId, existing.shopifyUnitsPerPack, delta, { unit: existing.unit, packWeight: existing.packWeight });
    }
  }

  // Create new PO lines for items that were added at receiving time
  for (const nl of newLines ?? []) {
    const ing = newLineIngredientMap.get(nl.ingredientId)!;
    const received = newLineReceived(nl);
    const [inserted] = await db
      .insert(purchaseOrderLinesTable)
      .values({
        purchaseOrderId: poId,
        ingredientId: nl.ingredientId,
        quantityRequired: "0",
        quantityOrdered: String(nl.quantityOrdered ?? nl.quantityReceived),
        quantityReceived: String(received),
        unit: nl.unit,
        useByDate: nl.useByDate || null,
        goodsInChecked: received > 0,
      })
      .returning();
    if (inserted) shelfLifeCandidates.push({ ...newLineShelfLife(nl), lineId: inserted.id });
    if (received > 0) {
      const location = resolveStorageLocation(ing.ingredientCategory, ing.ingredientName, ing.perishable);
      const { quantity: stockQty, unit: stockUnit } = stockQuantityForReceipt(received, {
        unit: nl.unit,
        packWeight: ing.packWeight,
        ingredientUnit: ing.ingredientUnit,
      });
      stockInserts.push({
        ingredientId: nl.ingredientId,
        quantity: stockQty,
        unit: stockUnit,
        location,
        useByDate: nl.useByDate || null,
      });
      queueShopifyPush(nl.ingredientId, ing.ingredientName, ing.shopifyVariantId, ing.shopifyUnitsPerPack, received, { unit: nl.unit, packWeight: ing.packWeight });
    }
    void inserted;
  }

  // Upsert delivery record: reuse the latest one for this PO if present, so edits
  // update a single row rather than creating a new one each time.
  const [existingRecord] = await db
    .select()
    .from(deliveryRecordsTable)
    .where(eq(deliveryRecordsTable.purchaseOrderId, poId))
    .orderBy(desc(deliveryRecordsTable.receivedAt))
    .limit(1);

  let deliveryRecordId: number;
  if (existingRecord) {
    await db
      .update(deliveryRecordsTable)
      .set({
        chilledTempC: chilledTempC != null ? String(chilledTempC) : existingRecord.chilledTempC,
        frozenTempC: frozenTempC != null ? String(frozenTempC) : existingRecord.frozenTempC,
        notes: notes ?? existingRecord.notes,
      })
      .where(eq(deliveryRecordsTable.id, existingRecord.id));
    deliveryRecordId = existingRecord.id;
  } else {
    const [created] = await db
      .insert(deliveryRecordsTable)
      .values({
        purchaseOrderId: poId,
        supplierId: order.supplierId,
        receivedByUserId: userId ?? null,
        chilledTempC: chilledTempC != null ? String(chilledTempC) : null,
        frozenTempC: frozenTempC != null ? String(frozenTempC) : null,
        notes: notes || null,
      })
      .returning();
    deliveryRecordId = created.id;
  }

  if (checkResults && checkResults.length > 0) {
    // Replace prior check results on edit rather than duplicating
    await db.delete(deliveryCheckResultsTable).where(eq(deliveryCheckResultsTable.deliveryRecordId, deliveryRecordId));
    await db.insert(deliveryCheckResultsTable).values(
      checkResults.map((cr) => ({
        deliveryRecordId,
        checkConfigId: cr.checkConfigId,
        passed: cr.passed,
        notes: cr.notes || null,
      }))
    );
  }

  // For each stock change, insert a new cumulative entry at the ingredient+location
  const ingredientIds = [...new Set(stockInserts.map((si) => si.ingredientId))];
  const existingStockMap: Record<string, number> = {};
  if (ingredientIds.length > 0) {
    const existingRows = await db
      .select({
        ingredientId: stockEntriesTable.ingredientId,
        location: stockEntriesTable.location,
        quantity: stockEntriesTable.quantity,
      })
      .from(stockEntriesTable)
      .where(and(
        eq(stockEntriesTable.itemType, "ingredient"),
        inArray(stockEntriesTable.ingredientId, ingredientIds),
      ))
      .orderBy(desc(stockEntriesTable.checkedAt));

    for (const row of existingRows) {
      const key = `${row.ingredientId}|${row.location}`;
      if (existingStockMap[key] === undefined) {
        existingStockMap[key] = Number(row.quantity);
      }
    }
  }

  for (const si of stockInserts) {
    const key = `${si.ingredientId}|${si.location}`;
    const existingQty = existingStockMap[key] ?? 0;
    const cumulativeQty = Math.max(0, existingQty + si.quantity);

    await db.insert(stockEntriesTable).values({
      ingredientId: si.ingredientId,
      itemType: "ingredient",
      quantity: String(cumulativeQty),
      unit: si.unit,
      location: si.location,
      useByDate: si.useByDate,
      notes: `Delivery from PO #${poId}${si.quantity < 0 ? " (edit)" : ""}`,
    });

    existingStockMap[key] = cumulativeQty;
  }

  // Any submission marks the PO fully received; short quantities no longer block.
  await db
    .update(purchaseOrdersTable)
    .set({ status: "received" })
    .where(eq(purchaseOrdersTable.id, poId));

  // Push mapped ingredients' received stock to Shopify. Best-effort per item:
  // failures are reported back to the operator but never fail the goods-in.
  const shopifySync: Array<{ ingredientName: string; units: number; newQuantity?: number; error?: string }> = [];
  for (const push of shopifyPushes.values()) {
    // Stock on Shopify goes on sale, so it needs the on-screen confirmation
    // (an old cached screen never sends it). Goods-in itself still saves.
    if (shopifyUploadConfirmed !== true) {
      shopifySync.push({ ingredientName: push.ingredientName, units: push.units, error: SHOPIFY_UPLOAD_NOT_CONFIRMED });
      console.warn(`[Deliveries] Shopify stock push NOT sent for ${push.ingredientName} (variant ${push.variantId}): not confirmed on screen`);
      continue;
    }
    try {
      const adj = await adjustInventoryLevel(push.variantId, push.units);
      shopifySync.push({ ingredientName: push.ingredientName, units: push.units, newQuantity: adj.newQuantity });
      console.log(`[Deliveries] Shopify stock +${push.units} for ${push.ingredientName} (variant ${push.variantId}) → ${adj.newQuantity}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      shopifySync.push({ ingredientName: push.ingredientName, units: push.units, error: msg });
      console.error(`[Deliveries] Shopify stock push failed for ${push.ingredientName} (variant ${push.variantId}):`, msg);
    }
  }

  // Short or missing lines → the short-delivery report (team list + chosen
  // people). After everything else is saved, and never fails the goods-in:
  // a problem comes back to the screen to show, not swallowed.
  let shortReportOutcome: ShortReportOutcome | { error: string } | null = null;
  try {
    const [actor] = userId
      ? await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId))
      : [];
    shortReportOutcome = await sendShortDeliveryReport({
      purchaseOrderId: poId,
      actor: { id: userId ?? null, name: actor?.name ?? null },
      note: shortReport?.note ?? notes ?? null,
      chosen: shortReport?.alsoTellIds,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Deliveries] short-delivery report failed for PO #${poId}:`, msg);
    shortReportOutcome = { error: `The goods-in is saved, but the short-delivery report couldn't be sent (${msg}). Tell the Production Flow Manager directly.` };
  }

  // Delivery issues -> recorded per line, and ONE email to the supplier's
  // account manager for the new ones, with the photos attached. Never fails
  // the goods-in: a problem comes back to the screen (and stays on the
  // record for managers).
  let issueOutcome: DeliveryIssueOutcome | { error: string } | null = null;
  try {
    const [actor] = userId
      ? await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId))
      : [];
    issueOutcome = await recordDeliveryIssues({
      purchaseOrderId: poId,
      supplierId: order.supplierId,
      deliveryDate,
      actor: { id: userId ?? null, name: actor?.name ?? null },
      shelfLife: shelfLifeCandidates,
      damage: damageCandidates,
      photoIds,
      photosConfirmed: issuePhotos?.allItemsConfirmed === true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Deliveries] delivery-issue report failed for PO #${poId}:`, msg);
    issueOutcome = { error: `The goods-in is saved, but the report to the supplier couldn't be recorded or sent (${msg}). Tell a manager so the supplier can be told.` };
  }

  res.json({
    deliveryRecordId,
    orderStatus: "received",
    shopifySync,
    shortReport: shortReportOutcome,
    issues: issueOutcome,
  });
});

/** A line added at the door arrived unless the screen says it didn't. */
function newLineReceived(nl: { quantityReceived: number; checked?: boolean }): number {
  return effectiveReceived(nl.checked !== false, nl.quantityReceived);
}

// Toggle post-receipt checks (invoice filed, kanbans & put-away) from the card.
router.patch("/:id/checks", async (req, res) => {
  const poId = Number(req.params.id);
  const { invoiceFiled, kanbansAndPutAway } = req.body as {
    invoiceFiled?: boolean;
    kanbansAndPutAway?: boolean;
  };

  const [record] = await db
    .select()
    .from(deliveryRecordsTable)
    .where(eq(deliveryRecordsTable.purchaseOrderId, poId))
    .orderBy(desc(deliveryRecordsTable.receivedAt))
    .limit(1);

  if (!record) {
    res.status(400).json({ error: "Receive the delivery before toggling checks" });
    return;
  }

  const patch: Record<string, boolean> = {};
  if (invoiceFiled !== undefined) patch.invoiceFiled = invoiceFiled;
  if (kanbansAndPutAway !== undefined) {
    patch.kanbansReplaced = kanbansAndPutAway;
    patch.allPutAway = kanbansAndPutAway;
  }

  if (Object.keys(patch).length === 0) {
    res.status(400).json({ error: "No check fields provided" });
    return;
  }

  const [updated] = await db
    .update(deliveryRecordsTable)
    .set(patch)
    .where(eq(deliveryRecordsTable.id, record.id))
    .returning();

  res.json({
    id: updated.id,
    invoiceFiled: updated.invoiceFiled,
    allPutAway: updated.allPutAway,
    kanbansReplaced: updated.kanbansReplaced,
  });
});

// Completely undo a received delivery (received by mistake): reverse the stock
// it added, untick every line, remove the receipt record, and put the PO back
// to "placed" so it returns to the awaiting-delivery list and can be re-received.
router.post("/:id/unreceive", async (req, res) => {
  const poId = Number(req.params.id);
  if (!Number.isInteger(poId)) { res.status(400).json({ error: "Invalid id" }); return; }

  const [order] = await db.select().from(purchaseOrdersTable).where(eq(purchaseOrdersTable.id, poId));
  if (!order) { res.status(404).json({ error: "Purchase order not found" }); return; }
  if (order.status !== "received" && order.status !== "partially_received") {
    res.status(400).json({ error: "This delivery hasn't been received" });
    return;
  }

  // Lines + ingredient info, so we can recompute the stock each line added.
  const lines = await db
    .select({
      id: purchaseOrderLinesTable.id,
      ingredientId: purchaseOrderLinesTable.ingredientId,
      ingredientName: ingredientsTable.name,
      quantityReceived: purchaseOrderLinesTable.quantityReceived,
      unit: purchaseOrderLinesTable.unit,
      ingredientCategory: ingredientsTable.category,
      ingredientUnit: ingredientsTable.unit,
      packWeight: ingredientsTable.packWeight,
      perishable: ingredientsTable.perishable,
    })
    .from(purchaseOrderLinesTable)
    .leftJoin(ingredientsTable, eq(purchaseOrderLinesTable.ingredientId, ingredientsTable.id))
    .where(eq(purchaseOrderLinesTable.purchaseOrderId, poId));

  // Aggregate the stock this delivery added, per ingredient+location, using the
  // exact same conversion the receive handler uses.
  const reversals = new Map<string, { ingredientId: number; location: string; unit: string; qty: number }>();
  for (const line of lines) {
    const received = Number(line.quantityReceived);
    if (!line.ingredientId || received <= 0) continue;
    const location = resolveStorageLocation(line.ingredientCategory, line.ingredientName, line.perishable);
    const { quantity: stockQty, unit: stockUnit } = stockQuantityForReceipt(received, {
      unit: line.unit,
      packWeight: line.packWeight,
      ingredientUnit: line.ingredientUnit,
    });
    const key = `${line.ingredientId}|${location}`;
    const prev = reversals.get(key);
    if (prev) prev.qty += stockQty;
    else reversals.set(key, { ingredientId: line.ingredientId, location, unit: stockUnit, qty: stockQty });
  }

  try {
    await db.transaction(async (tx) => {
      // Reverse stock: append a correcting snapshot that drops each
      // ingredient+location back by what this delivery added (clamped at 0),
      // mirroring how receiving appends a cumulative snapshot.
      const ingredientIds = [...new Set([...reversals.values()].map((r) => r.ingredientId))];
      const latest: Record<string, number> = {};
      if (ingredientIds.length > 0) {
        const rows = await tx
          .select({ ingredientId: stockEntriesTable.ingredientId, location: stockEntriesTable.location, quantity: stockEntriesTable.quantity })
          .from(stockEntriesTable)
          .where(and(eq(stockEntriesTable.itemType, "ingredient"), inArray(stockEntriesTable.ingredientId, ingredientIds)))
          .orderBy(desc(stockEntriesTable.checkedAt));
        for (const row of rows) {
          const key = `${row.ingredientId}|${row.location}`;
          if (latest[key] === undefined) latest[key] = Number(row.quantity);
        }
      }
      for (const r of reversals.values()) {
        const current = latest[`${r.ingredientId}|${r.location}`] ?? 0;
        const corrected = Math.max(0, current - r.qty);
        await tx.insert(stockEntriesTable).values({
          ingredientId: r.ingredientId,
          itemType: "ingredient",
          quantity: String(corrected),
          unit: r.unit,
          location: r.location,
          notes: `Undo delivery PO #${poId}`,
        });
      }

      // Untick every line.
      await tx.update(purchaseOrderLinesTable)
        .set({ quantityReceived: "0", goodsInChecked: false, useByDate: null })
        .where(eq(purchaseOrderLinesTable.purchaseOrderId, poId));

      // Remove the receipt record(s) — check results cascade.
      await tx.delete(deliveryRecordsTable).where(eq(deliveryRecordsTable.purchaseOrderId, poId));

      // Back to awaiting delivery.
      await tx.update(purchaseOrdersTable).set({ status: "placed" }).where(eq(purchaseOrdersTable.id, poId));
    });

    res.json({ id: poId, status: "placed", stockReversed: reversals.size });
  } catch (err) {
    console.error("[deliveries] unreceive failed:", err);
    res.status(500).json({ error: "Failed to undo the delivery" });
  }
});

// Edit the received date of an already-received delivery (accepted on the wrong day).
router.patch("/:id/received-date", async (req, res) => {
  const poId = Number(req.params.id);
  const { receivedAt } = req.body as { receivedAt?: string };
  if (!receivedAt) { res.status(400).json({ error: "receivedAt is required" }); return; }
  const date = new Date(receivedAt);
  if (Number.isNaN(date.getTime())) { res.status(400).json({ error: "Invalid date" }); return; }

  const [record] = await db
    .select()
    .from(deliveryRecordsTable)
    .where(eq(deliveryRecordsTable.purchaseOrderId, poId))
    .orderBy(desc(deliveryRecordsTable.receivedAt))
    .limit(1);
  if (!record) { res.status(404).json({ error: "Receive the delivery before editing its date" }); return; }

  const [updated] = await db
    .update(deliveryRecordsTable)
    .set({ receivedAt: date })
    .where(eq(deliveryRecordsTable.id, record.id))
    .returning();

  res.json({ id: updated.id, receivedAt: updated.receivedAt.toISOString() });
});

router.get("/:id/history", async (req, res) => {
  const poId = Number(req.params.id);
  const records = await db
    .select()
    .from(deliveryRecordsTable)
    .where(eq(deliveryRecordsTable.purchaseOrderId, poId))
    .orderBy(desc(deliveryRecordsTable.receivedAt));

  const result = [];
  for (const record of records) {
    const checkResults = await db
      .select({
        id: deliveryCheckResultsTable.id,
        checkConfigId: deliveryCheckResultsTable.checkConfigId,
        label: deliveryCheckConfigsTable.label,
        passed: deliveryCheckResultsTable.passed,
        notes: deliveryCheckResultsTable.notes,
      })
      .from(deliveryCheckResultsTable)
      .innerJoin(
        deliveryCheckConfigsTable,
        eq(deliveryCheckResultsTable.checkConfigId, deliveryCheckConfigsTable.id)
      )
      .where(eq(deliveryCheckResultsTable.deliveryRecordId, record.id));

    result.push({
      ...record,
      receivedAt: record.receivedAt.toISOString(),
      chilledTempC: record.chilledTempC ? Number(record.chilledTempC) : null,
      frozenTempC: record.frozenTempC ? Number(record.frozenTempC) : null,
      checkResults,
    });
  }

  res.json(result);
});

export default router;
