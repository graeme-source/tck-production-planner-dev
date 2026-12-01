import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { createHash, randomUUID } from "crypto";
import { z } from "zod/v4";
import {
  db,
  finDocumentsTable,
  finEmailIndexTable,
  finEventsTable,
  finLinesTable,
  finCategoriesTable,
  finInvoicesTable,
  finMailboxTable,
  finMatchesTable,
  finStatementUploadsTable,
  finVendorsTable,
  usersTable,
} from "@workspace/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { validate } from "../middleware/validate";
import { requireFounder } from "../middleware/founder-access";
import { isFounderEmail } from "@workspace/feature-registry";
import { parseCotCsv } from "../lib/finance/cot-csv";
import { afterCardImport, matchQueuedInvoices } from "../lib/finance/invoice-queue";
import { normaliseMerchant } from "../lib/finance/merchant-normalise";
import { findOrCreateVendor } from "../lib/finance/vendors";
import { applyVendorDefaultCategories } from "../lib/finance/vendor-default-category";
import { vendorForName } from "../lib/finance/vendor-default-category-rules";
import { deleteWrongFile } from "../lib/finance/invoice-delete";
import { duplicatePairs, keepBoth, mergeDuplicate } from "../lib/finance/line-merge";
import { saveSpread, spreadBodySchema, type SpreadBody } from "../lib/finance/cost-spread-store";
import { supplierNameChoices } from "../lib/finance/supplier-names";
import { sealSecret } from "../lib/finance/secret-box";
import { runMailboxSync, refreshSuggestions, fetchAttachmentForMessage, fetchEmailPreview, testMailboxLogin } from "../lib/finance/mailbox-sync";
import { extractSupplierInfo } from "../lib/finance/extract-supplier-info";
import { sendEmail } from "../lib/email";
import { authorizeUrl, exchangeCode, newStateToken, qboConfigured, qboStatus, runQboSync, autoImportQboLines } from "../lib/finance/qbo";
import { db as dbForQbo, finQboConnectionTable } from "@workspace/db";
import { buildChaseEmail } from "../lib/finance/chase-email";
import { NO_VAT_REASONS, storedFileHeaders } from "../lib/finance/posted-rules";
import { isMatchAction, matchedByFromEvents } from "../lib/finance/inbox-rules";
import { autoCompleteIfReady, clearSuggestionsIfInvoiced, ingestLineDocuments, logFinEvent } from "../lib/finance/invoice-store";
import { placeLineByDocuments } from "../lib/finance/line-placement";
import { noVatChangeForCategory } from "../lib/finance/categories";

// Finance / VAT invoice reconciliation (docs/vat-reconciliation/PLAN.md).
// Replaces the "Outstanding Transactions" Google Sheet. Access: admin, or a
// user with the isBookkeeper flag. Everything mailbox-touching (connection
// settings, raw index rows) stays admin-only at the route layer — bookkeepers
// see documents the app has attached, never raw email.

const router: IRouter = Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// ---------------------------------------------------------------------------
// Access guards

// Finance is the founder's and the accountants' only (Graeme, 2026-10-26:
// "make sure finance isn't available to anyone apart from the accountant
// user profiles and me as the founder ... not available to managers") —
// being an admin no longer opens it. "admin" here means the founder.
export async function resolveFinanceAccess(req: Request): Promise<"admin" | "bookkeeper" | null> {
  if (!req.session.userId) return null;
  const [user] = await db
    .select({ email: usersTable.email, isBookkeeper: usersTable.isBookkeeper })
    .from(usersTable)
    .where(eq(usersTable.id, req.session.userId));
  if (!user) return null;
  if (isFounderEmail(user.email)) return "admin";
  if (user.isBookkeeper) return "bookkeeper";
  return null;
}

async function requireFinanceAccess(req: Request, res: Response, next: NextFunction) {
  const access = await resolveFinanceAccess(req);
  if (access) { next(); return; }
  res.status(403).json({ error: "Finance access required" });
}


// ---------------------------------------------------------------------------
// Summary + lines

router.get("/summary", requireFinanceAccess, async (_req: Request, res: Response) => {
  try {
    const counts = await db
      .select({ status: finLinesTable.status, n: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(${finLinesTable.amount}), 0)` })
      .from(finLinesTable)
      .groupBy(finLinesTable.status);
    const [lastUpload] = await db
      .select()
      .from(finStatementUploadsTable)
      .orderBy(desc(finStatementUploadsTable.createdAt))
      .limit(1);
    const [mailbox] = await db
      .select({
        emailAddress: finMailboxTable.emailAddress,
        lastSyncAt: finMailboxTable.lastSyncAt,
        lastError: finMailboxTable.lastError,
      })
      .from(finMailboxTable)
      .limit(1);
    res.json({
      counts,
      lastUpload: lastUpload ? { at: lastUpload.createdAt, source: lastUpload.source, newCount: lastUpload.newCount } : null,
      mailbox: mailbox ?? null,
    });
  } catch (err) {
    console.error("[finance] summary error:", err);
    res.status(500).json({ error: "Failed to load summary" });
  }
});

// Supplier names to pick from when adding a transaction by hand (Graeme, 26
// Nov 2026: "we start typing Klaviyo, and it basically pre-populates"): the
// names read off invoices and the card statements' suppliers — never names
// typed in by hand, so a typo like "Klayvio" isn't offered back.
router.get("/supplier-names", requireFinanceAccess, async (_req: Request, res: Response) => {
  try {
    const rows = await db.execute<{ name: string; n: number }>(sql`
      SELECT supplier_name AS name, count(*)::int AS n FROM fin_invoices
       WHERE supplier_name IS NOT NULL AND duplicate_of_id IS NULL GROUP BY 1
      UNION ALL
      SELECT v.name, count(*)::int AS n FROM fin_lines l JOIN fin_vendors v ON v.id = l.vendor_id
       WHERE l.source <> 'manual' GROUP BY 1
    `);
    res.json({ names: supplierNameChoices((rows.rows ?? []).map((r) => ({ name: r.name, count: Number(r.n) }))) });
  } catch (err) {
    console.error("[finance] supplier names error:", err);
    res.status(500).json({ error: "Couldn't load supplier names" });
  }
});

router.get("/lines", requireFinanceAccess, async (req: Request, res: Response) => {
  try {
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const where = status ? eq(finLinesTable.status, status) : undefined;
    const lines = await db
      .select()
      .from(finLinesTable)
      .where(where)
      .orderBy(desc(finLinesTable.lineDate), desc(finLinesTable.id))
      .limit(500);

    const lineIds = lines.map((l) => l.id);
    const docs = lineIds.length
      ? await db
          .select({ id: finDocumentsTable.id, lineId: finDocumentsTable.lineId, fileName: finDocumentsTable.fileName, docKind: finDocumentsTable.docKind, docSource: finDocumentsTable.docSource, sourceRef: finDocumentsTable.sourceRef, fileMime: finDocumentsTable.fileMime, createdAt: finDocumentsTable.createdAt })
          .from(finDocumentsTable)
          .where(inArray(finDocumentsTable.lineId, lineIds))
      : [];
    // An invoice attached to several charges: how many it's on, for the bookkeeper.
    const invoiceRefs = [...new Set(docs.flatMap((d) => (d.sourceRef?.startsWith("invoice:") ? [d.sourceRef] : [])))];
    const shared = invoiceRefs.length
      ? await db
          .select({ sourceRef: finDocumentsTable.sourceRef, n: sql<number>`count(*)::int` })
          .from(finDocumentsTable)
          .where(inArray(finDocumentsTable.sourceRef, invoiceRefs))
          .groupBy(finDocumentsTable.sourceRef)
      : [];
    const coversLines = new Map(shared.map((r) => [r.sourceRef, r.n]));
    // The library invoice behind each attached document — what the Inbox's
    // matched card shows for posting (Graeme, 18 Nov 2026).
    const invoiceIds = invoiceRefs.map((r) => Number(r.slice("invoice:".length))).filter((n) => Number.isInteger(n) && n > 0);
    const attachedInvoices = invoiceIds.length
      ? await db
          .select({
            id: finInvoicesTable.id, supplierName: finInvoicesTable.supplierName, invoiceDate: finInvoicesTable.invoiceDate,
            invoiceNumber: finInvoicesTable.invoiceNumber, totalAmount: finInvoicesTable.totalAmount, vatAmount: finInvoicesTable.vatAmount,
            currency: finInvoicesTable.currency, notes: finInvoicesTable.notes, paymentStatus: finInvoicesTable.paymentStatus, postedAt: finInvoicesTable.postedAt,
          })
          .from(finInvoicesTable)
          .where(inArray(finInvoicesTable.id, invoiceIds))
      : [];
    const suggestions = lineIds.length
      ? await db
          .select({ lineId: finMatchesTable.lineId, n: sql<number>`count(*)::int` })
          .from(finMatchesTable)
          .where(and(inArray(finMatchesTable.lineId, lineIds), eq(finMatchesTable.state, "suggested")))
          .groupBy(finMatchesTable.lineId)
      : [];
    const vendorIds = [...new Set(lines.map((l) => l.vendorId).filter((v): v is number => v !== null))];
    const vendors = vendorIds.length
      ? await db.select().from(finVendorsTable).where(inArray(finVendorsTable.id, vendorIds))
      : [];

    // Who put each transaction in the Inbox, when and how (Graeme, 17 Nov
    // 2026: "Graeme manually matched this on this date from outstanding
    // transactions").
    const inboxIds = lines.filter((l) => l.status !== "open" && l.status !== "identified").map((l) => l.id);
    const lineEvents = inboxIds.length
      ? (await db.select({ entityId: finEventsTable.entityId, action: finEventsTable.action, userName: finEventsTable.userName, createdAt: finEventsTable.createdAt })
          .from(finEventsTable)
          .where(and(eq(finEventsTable.entityType, "line"), inArray(finEventsTable.entityId, inboxIds))))
          .filter((e) => isMatchAction(e.action))
      : [];

    res.json({
      lines,
      attachedInvoices: Object.fromEntries(attachedInvoices.map((i) => [i.id, i])),
      matchedBy: matchedByFromEvents(lineEvents),
      documentsByLine: groupBy(docs.map((d) => ({ ...d, coversLines: coversLines.get(d.sourceRef) ?? 1 })), (d) => d.lineId),
      suggestionCounts: Object.fromEntries(suggestions.map((s) => [s.lineId, s.n])),
      vendors: Object.fromEntries(vendors.map((v) => [v.id, v])),
    });
  } catch (err) {
    console.error("[finance] lines error:", err);
    res.status(500).json({ error: "Failed to load lines" });
  }
});

function groupBy<T>(items: T[], key: (t: T) => number): Record<number, T[]> {
  const out: Record<number, T[]> = {};
  for (const item of items) {
    (out[key(item)] ??= []).push(item);
  }
  return out;
}

const lineStatusSchema = z.object({
  status: z.enum(["open", "identified", "matched", "done", "not_needed"]),
  statusNote: z.string().max(2000).optional().nullable(),
});

// Possible duplicates for a person to decide (Graeme, 1 Dec 2026): a
// hand-added transaction and its card-statement copy. lib/finance/line-merge.ts.
router.get("/lines/duplicates", requireFinanceAccess, async (_req: Request, res: Response) => {
  try {
    res.json({ pairs: await duplicatePairs() });
  } catch (err) {
    console.error("[finance] duplicate check error:", err);
    res.status(500).json({ error: "Couldn't check for duplicates" });
  }
});

const duplicatePairSchema = z.object({ handId: z.number().int().positive(), cardId: z.number().int().positive() });

router.post("/lines/duplicates/merge", requireFinanceAccess, validate(duplicatePairSchema), async (req: Request, res: Response) => {
  try {
    const { handId, cardId } = req.body as z.infer<typeof duplicatePairSchema>;
    const r = await mergeDuplicate(handId, cardId, req.session.userId ?? null);
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
    res.json({ ok: true });
  } catch (err) {
    console.error("[finance] duplicate merge error:", err);
    res.status(500).json({ error: "Couldn't merge them — try again" });
  }
});

router.post("/lines/duplicates/keep-both", requireFinanceAccess, validate(duplicatePairSchema), async (req: Request, res: Response) => {
  const { handId, cardId } = req.body as z.infer<typeof duplicatePairSchema>;
  await keepBoth(handId, cardId, req.session.userId ?? null);
  res.json({ ok: true });
});

router.patch("/lines/:id", requireFinanceAccess, validate(lineStatusSchema), async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { status, statusNote } = req.body as z.infer<typeof lineStatusSchema>;
    const done = status === "done" || status === "not_needed";
    const [before] = await db.select({ status: finLinesTable.status, statusNote: finLinesTable.statusNote }).from(finLinesTable).where(eq(finLinesTable.id, id));
    const [row] = await db
      .update(finLinesTable)
      .set({
        status,
        statusNote: statusNote ?? null,
        doneAt: done ? new Date() : null,
        doneBy: done ? (req.session.userId ?? null) : null,
        updatedAt: new Date(),
      })
      .where(eq(finLinesTable.id, id))
      .returning();
    if (!row) { res.status(404).json({ error: "Line not found" }); return; }
    // Who did it, when (Graeme, 2026-11-03), and marking it done files its
    // invoice(s) in the Invoices library, stamped with who posted it.
    const userId = req.session.userId ?? null;
    if (before && before.status !== status) {
      const action = status === "done" ? "marked_done" : status === "not_needed" ? "marked_not_needed"
        : (before.status === "done" || before.status === "not_needed") ? "reopened" : `status_${status}`;
      await logFinEvent("line", id, action, userId, { from: before.status, to: status, note: statusNote ?? null });
      if (status === "done") await ingestLineDocuments(id, userId);
    } else if (before && (before.statusNote ?? null) !== (statusNote ?? null)) {
      await logFinEvent("line", id, "note_saved", userId, { note: statusNote ?? null });
    }
    res.json(row);
  } catch (err) {
    console.error("[finance] line update error:", err);
    res.status(500).json({ error: "Failed to update line" });
  }
});

// "What is this item?" on a card transaction (Graeme, 18 Nov 2026): one of
// the fixed categories (routes/finance-categories.ts), or none.
const lineCategorySchema = z.object({ categoryId: z.number().int().positive().nullable() });
// Spread the cost — prepayment or capital (Graeme, 1 Dec 2026; cost-spread.ts).
router.patch("/lines/:id/spread", requireFinanceAccess, validate(spreadBodySchema), async (req: Request, res: Response) => {
  try {
    const r = await saveSpread("line", Number(req.params.id), req.body as SpreadBody, req.session.userId ?? null);
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
    res.json({ ok: true });
  } catch (err) {
    console.error("[finance] line spread error:", err);
    res.status(500).json({ error: "Couldn't save that" });
  }
});

router.patch("/lines/:id/category", requireFinanceAccess, validate(lineCategorySchema), async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { categoryId } = req.body as z.infer<typeof lineCategorySchema>;
    const categoryRow = async (cid: number | null) => cid == null ? null
      : (await db.select({ id: finCategoriesTable.id, noVatReason: finCategoriesTable.noVatReason }).from(finCategoriesTable).where(eq(finCategoriesTable.id, cid)))[0] ?? null;
    const after = await categoryRow(categoryId);
    if (categoryId != null && !after) { res.status(400).json({ error: "That category isn't in the list" }); return; }
    const [before] = await db.select({ categoryId: finLinesTable.categoryId, noVatReason: finLinesTable.noVatReason }).from(finLinesTable).where(eq(finLinesTable.id, id));
    if (!before) { res.status(404).json({ error: "Line not found" }); return; }
    let noVat: string | null | undefined;
    if (before.categoryId !== categoryId) {
      await db.update(finLinesTable).set({ categoryId, updatedAt: new Date() }).where(eq(finLinesTable.id, id));
      await logFinEvent("line", id, "category_set", req.session.userId ?? null, { from: before.categoryId, to: categoryId });
      // A category that means "no VAT invoice" (DLA) marks it and sends it
      // to the Inbox; moving off it takes that marking back off.
      const change = noVatChangeForCategory(before.noVatReason, await categoryRow(before.categoryId), after);
      if (change && "set" in change && (NO_VAT_REASONS as readonly string[]).includes(change.set)) {
        await applyNoVat(id, change.set as (typeof NO_VAT_REASONS)[number], null, req.session.userId ?? null, "category");
        noVat = change.set;
      } else if (change && "clear" in change) {
        await applyNoVat(id, null, null, req.session.userId ?? null, "category");
        noVat = null;
      }
    }
    res.json({ id, categoryId, ...(noVat !== undefined ? { noVatReason: noVat } : {}) });
  } catch (err) {
    console.error("[finance] line category error:", err);
    res.status(500).json({ error: "Couldn't save the category" });
  }
});

// Posted in QuickBooks, ticked by hand (Graeme, 2026-11-03): the sync spots
// most, but the accounts team know what they've posted. Posted is separate
// from done — a posted line can still be waiting for its invoice.
const postedSchema = z.object({ posted: z.boolean() });
router.patch("/lines/:id/posted", requireFinanceAccess, validate(postedSchema), async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { posted } = req.body as z.infer<typeof postedSchema>;
    const [row] = await db.update(finLinesTable)
      .set({ postedDetectedAt: posted ? new Date() : null, updatedAt: new Date() })
      .where(eq(finLinesTable.id, id))
      .returning({ id: finLinesTable.id, postedDetectedAt: finLinesTable.postedDetectedAt });
    if (!row) { res.status(404).json({ error: "Line not found" }); return; }
    await logFinEvent("line", id, posted ? "ticked_posted" : "unticked_posted", req.session.userId);
    const autoDone = posted ? await autoCompleteIfReady(id, req.session.userId ?? null, "ticked_posted") : false;
    res.json({ ...row, autoDone });
  } catch (err) {
    console.error("[finance] posted update error:", err);
    res.status(500).json({ error: "Failed to update posted" });
  }
});

// ---------------------------------------------------------------------------
// Manual lines (Graeme, 2026-09-28): the finance team adds a transaction by
// hand — paid from another bank account, or missing from the card export.
// It then works like any other line: mailbox suggestions, chasing, and the
// QuickBooks sync closes it if it turns out to be posted already.

const manualLineSchema = z.object({
  lineDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  descriptor: z.string().trim().min(1, "Say what the statement shows").max(300),
  merchant: z.string().trim().max(200).optional().nullable(),
  amount: z.number().finite()
    .refine(v => v !== 0, "Amount can't be zero")
    .refine(v => Math.abs(v) < 1_000_000, "Amount looks too large"),
  paidFrom: z.string().trim().max(120).optional().nullable(),
  note: z.string().trim().max(2000).optional().nullable(),
});

// "No VAT invoice" (Graeme, 2026-11-03) — the one control that replaced
// "Not needed". DLA = a personal purchase on a business card; Other = say
// why. Either way it goes to the bookkeeper's To be processed list with
// its posting instruction (no VAT reclaim) and closes itself once posted.
// Undo puts it back to needing an invoice.
/** Mark (or unmark) a transaction "No VAT invoice" — from the button, or
 *  from choosing a category that means it (e.g. G Carter- DLA). Marked, it
 *  goes to the Inbox to be posted; unmarked, back to needing an invoice
 *  unless it has a document. Returns false when the line doesn't exist. */
async function applyNoVat(lineId: number, reason: (typeof NO_VAT_REASONS)[number] | null, note: string | null, userId: number | null, via?: string): Promise<boolean> {
  const [line] = await db.select().from(finLinesTable).where(eq(finLinesTable.id, lineId));
  if (!line) return false;
  const now = new Date();
  if (reason) {
    await db.update(finLinesTable).set({
      noVatReason: reason,
      ...(note ? { statusNote: note } : {}),
      status: line.status === "open" || line.status === "identified" ? "matched" : line.status,
      updatedAt: now,
    }).where(eq(finLinesTable.id, lineId));
    // Nothing to find in the mailbox for it any more.
    await db.update(finMatchesTable).set({ state: "cleared", decidedAt: now })
      .where(and(eq(finMatchesTable.lineId, lineId), eq(finMatchesTable.state, "suggested")));
  } else {
    const [doc] = await db.select({ id: finDocumentsTable.id }).from(finDocumentsTable).where(eq(finDocumentsTable.lineId, lineId)).limit(1);
    await db.update(finLinesTable).set({
      noVatReason: null,
      status: line.status === "matched" && !doc ? "open" : line.status,
      updatedAt: now,
    }).where(eq(finLinesTable.id, lineId));
  }
  await logFinEvent("line", lineId, reason ? `marked_no_vat_${reason}` : "unmarked_no_vat", userId, { was: line.noVatReason, note, ...(via ? { via } : {}) });
  return true;
}

const noVatSchema = z.object({
  reason: z.enum(NO_VAT_REASONS).nullable(),
  note: z.string().trim().max(2000).optional().nullable(),
}).refine((b) => b.reason !== "other" || !!b.note, { message: "Say why there's no VAT invoice" });
router.patch("/lines/:id/no-vat", requireFinanceAccess, validate(noVatSchema), async (req: Request, res: Response) => {
  try {
    const lineId = Number(req.params.id);
    const { reason, note } = req.body as z.infer<typeof noVatSchema>;
    const ok = await applyNoVat(lineId, reason, note ?? null, req.session.userId ?? null);
    if (!ok) { res.status(404).json({ error: "Line not found" }); return; }
    // Never closed here, even if it's already posted: every line must reach
    // the bookkeeper with its classification (Graeme, 2026-11-03), and one
    // posted BEFORE it was marked may have been posted with VAT. It closes
    // when they post it (QuickBooks found / Posted ticked) or press Mark done.
    res.json({ ok: true, autoDone: false });
  } catch (err) {
    console.error("[finance] no-vat error:", err);
    res.status(500).json({ error: "Failed to save" });
  }
});

router.post("/lines", requireFinanceAccess, validate(manualLineSchema), async (req: Request, res: Response) => {
  try {
    const body = req.body as z.infer<typeof manualLineSchema>;
    const [me] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, req.session.userId!));
    const merchant = body.merchant || null;
    const vendorId = await findOrCreateVendor(merchant ?? body.descriptor);
    const addedBy = `Added by hand by ${me?.name ?? "the finance team"}`;
    const [row] = await db
      .insert(finLinesTable)
      .values({
        source: "manual",
        lineDate: body.lineDate,
        descriptor: body.descriptor,
        merchant,
        amount: body.amount.toFixed(2),
        currency: "GBP",
        // Shown on the row where a card line shows its cardholder.
        cardholder: body.paidFrom || null,
        vendorId,
        statusNote: body.note ? `${body.note} — ${addedBy}` : addedBy,
        // Nothing to dedupe against: a hand-added line is always new.
        dedupeHash: createHash("sha256").update(`manual|${randomUUID()}`).digest("hex"),
      })
      .returning();
    refreshSuggestions().catch((e) => console.error("[finance] suggestion refresh failed:", e));
    if (vendorId) await applyVendorDefaultCategories(vendorId).catch((e) => console.error("[finance] default category failed:", e));
    await logFinEvent("line", row.id, "added_by_hand", req.session.userId, { amount: row.amount, descriptor: row.descriptor });
    matchQueuedInvoices(req.session.userId ?? null).catch((e) => console.error("[finance] invoice matching failed:", e));
    res.status(201).json(row);
  } catch (err) {
    console.error("[finance] manual line error:", err);
    res.status(500).json({ error: "Failed to add the transaction" });
  }
});

// ---------------------------------------------------------------------------
// Statement uploads (Capital on Tap CSV)

router.post("/uploads", requireFinanceAccess, upload.single("file"), async (req: Request, res: Response) => {
  try {
    if (!req.file) { res.status(400).json({ error: "No file uploaded" }); return; }
    const text = req.file.buffer.toString("utf8");

    let parsed;
    try {
      parsed = parseCotCsv(text);
    } catch (e: any) {
      res.status(422).json({ error: `Could not read this file: ${e.message}` });
      return;
    }

    const [uploadRow] = await db
      .insert(finStatementUploadsTable)
      .values({
        source: "capital_on_tap",
        fileName: req.file.originalname ?? null,
        rowCount: parsed.rows.length,
        uploadedBy: req.session.userId ?? null,
      })
      .returning();

    let newCount = 0;
    for (const r of parsed.rows) {
      const vendorId = await findOrCreateVendor(r.merchant ?? r.descriptor);
      const inserted = await db
        .insert(finLinesTable)
        .values({
          uploadId: uploadRow.id,
          source: "capital_on_tap",
          lineDate: r.clearanceDate,
          authDate: r.authDate,
          descriptor: r.descriptor,
          merchant: r.merchant,
          amount: r.amount,
          currency: r.currency,
          originalAmount: r.originalAmount,
          originalCurrency: r.originalCurrency,
          cardLast4: r.cardLast4,
          cardholder: r.cardholder,
          vendorId,
          dedupeHash: r.dedupeHash,
        })
        .onConflictDoNothing({ target: finLinesTable.dedupeHash })
        .returning({ id: finLinesTable.id });
      if (inserted.length > 0) newCount++;
    }

    const duplicateCount = parsed.rows.length - newCount;
    await db
      .update(finStatementUploadsTable)
      .set({ newCount, duplicateCount })
      .where(eq(finStatementUploadsTable.id, uploadRow.id));

    // New lines → refresh suggestions in the background; don't block the response.
    refreshSuggestions().catch((e) => console.error("[finance] suggestion refresh failed:", e));

    const after = await afterCardImport(req.session.userId ?? null);
    res.json({ uploadId: uploadRow.id, rows: parsed.rows.length, new: newCount, duplicates: duplicateCount, skippedRepayments: parsed.skippedRepayments, ...after });
  } catch (err) {
    console.error("[finance] upload error:", err);
    res.status(500).json({ error: "Failed to process upload" });
  }
});

router.get("/uploads", requireFinanceAccess, async (_req: Request, res: Response) => {
  const uploads = await db.select().from(finStatementUploadsTable).orderBy(desc(finStatementUploadsTable.createdAt)).limit(20);
  res.json(uploads);
});

// ---------------------------------------------------------------------------
// Documents — bytea storage, same-origin serving (never blob: URLs; the CSP
// frame-src 'self' lesson from the planner applies here verbatim).

router.post("/lines/:id/documents", requireFinanceAccess, upload.single("file"), async (req: Request, res: Response) => {
  try {
    const lineId = Number(req.params.id);
    if (!req.file) { res.status(400).json({ error: "No file uploaded" }); return; }
    const mime = req.file.mimetype || "application/octet-stream";
    const name = req.file.originalname || "document";
    const ok =
      mime === "application/pdf" ||
      mime.startsWith("image/") ||
      mime === "application/octet-stream" ||
      /\.(pdf|png|jpe?g|heic|webp)$/i.test(name);
    if (!ok) { res.status(415).json({ error: `Unsupported file type: ${mime}` }); return; }

    const [line] = await db.select({ id: finLinesTable.id }).from(finLinesTable).where(eq(finLinesTable.id, lineId));
    if (!line) { res.status(404).json({ error: "Line not found" }); return; }

    const [doc] = await db
      .insert(finDocumentsTable)
      .values({
        lineId,
        fileBlob: req.file.buffer,
        fileMime: mime === "application/octet-stream" && name.toLowerCase().endsWith(".pdf") ? "application/pdf" : mime,
        fileName: name,
        fileSizeBytes: req.file.size,
        sha256: createHash("sha256").update(req.file.buffer).digest("hex"),
        docSource: "manual_upload",
        docKind: typeof req.body.docKind === "string" && req.body.docKind ? req.body.docKind : "other",
        uploadedBy: req.session.userId ?? null,
      })
      .returning({ id: finDocumentsTable.id, fileName: finDocumentsTable.fileName });

    // Only a VAT invoice moves it to the Inbox; an order confirmation or
    // receipt keeps it in Outstanding, still chasing the invoice (19 Nov 2026).
    await placeLineByDocuments(lineId);

    await logFinEvent("line", lineId, "document_added", req.session.userId, { fileName: name, documentId: doc.id });
    await clearSuggestionsIfInvoiced(lineId);
    const autoDone = await autoCompleteIfReady(lineId, req.session.userId ?? null, "vat_invoice_attached");
    res.json({ ...doc, autoDone });
  } catch (err: any) {
    if (err?.code === "LIMIT_FILE_SIZE") { res.status(413).json({ error: "File too large (15MB max)" }); return; }
    console.error("[finance] document upload error:", err);
    res.status(500).json({ error: "Failed to store document" });
  }
});

// Re-tag a document's kind after the fact (order confirmation vs VAT
// invoice vs receipt) — the kind drives whether a line still needs chasing.
const docKindSchema = z.object({ docKind: z.enum(["invoice", "order_confirmation", "proforma", "receipt", "statement", "other"]) });
// A wrong file on a transaction: deleted from the transaction and from the
// invoice library (lib/finance/invoice-delete.ts, Graeme 1 Dec 2026).
router.post("/documents/:id/delete", requireFinanceAccess, validate(z.object({})), async (req: Request, res: Response) => {
  try {
    const r = await deleteWrongFile({ documentId: Number(req.params.id) }, req.session.userId ?? null);
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
    res.json(r);
  } catch (err) {
    console.error("[finance] document delete error:", err);
    res.status(500).json({ error: "Couldn't delete it — try again." });
  }
});

router.patch("/documents/:id", requireFinanceAccess, validate(docKindSchema), async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const { docKind } = req.body as z.infer<typeof docKindSchema>;
  const [row] = await db.update(finDocumentsTable).set({ docKind }).where(eq(finDocumentsTable.id, id))
    .returning({ id: finDocumentsTable.id, docKind: finDocumentsTable.docKind, lineId: finDocumentsTable.lineId });
  if (!row) { res.status(404).json({ error: "Document not found" }); return; }
  await logFinEvent("line", row.lineId, "document_relabelled", req.session.userId, { documentId: id, docKind });
  // An "invoice" relabelled an order confirmation goes back to Outstanding.
  await placeLineByDocuments(row.lineId);
  if (docKind === "invoice") await clearSuggestionsIfInvoiced(row.lineId);
  const autoDone = docKind === "invoice" ? await autoCompleteIfReady(row.lineId, req.session.userId ?? null, "relabelled_vat_invoice") : false;
  res.json({ ...row, autoDone });
});

// Supplier contact + order reference on a line — editable by hand; the
// extractor only ever fills empty fields.
const supplierPatchSchema = z.object({
  orderReference: z.string().max(60).nullable().optional(),
  supplierEmail: z.string().max(200).nullable().optional(),
  supplierWebsite: z.string().max(300).nullable().optional(),
});
router.patch("/lines/:id/supplier", requireFinanceAccess, validate(supplierPatchSchema), async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const body = req.body as z.infer<typeof supplierPatchSchema>;
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (body.orderReference !== undefined) updates["orderReference"] = body.orderReference?.trim() || null;
  if (body.supplierEmail !== undefined) updates["supplierEmail"] = body.supplierEmail?.trim() || null;
  if (body.supplierWebsite !== undefined) updates["supplierWebsite"] = body.supplierWebsite?.trim() || null;
  const [row] = await db.update(finLinesTable).set(updates).where(eq(finLinesTable.id, id))
    .returning({ id: finLinesTable.id });
  if (!row) { res.status(404).json({ error: "Line not found" }); return; }
  res.json({ ok: true });
});

// Chase the supplier for a VAT invoice (email built in lib/finance/chase-email:
// from the accounts identity, replies to accounts@, no copy). Every chase is counted on
// the line — "have I already emailed them?" is answered by the button
// itself, which is the pain this exists to kill (Graeme, 2026-09-10).
const chaseSchema = z.object({
  toEmail: z.string().email(),
  subject: z.string().min(1).max(200),
  message: z.string().min(1).max(5000),
});
router.post("/lines/:id/chase", requireFinanceAccess, validate(chaseSchema), async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { toEmail, subject, message } = req.body as z.infer<typeof chaseSchema>;
    const [line] = await db.select().from(finLinesTable).where(eq(finLinesTable.id, id));
    if (!line) { res.status(404).json({ error: "Line not found" }); return; }

    await sendEmail(buildChaseEmail({ toEmail, subject, message }));

    await db.update(finLinesTable).set({
      supplierEmail: line.supplierEmail ?? toEmail,
      chaseCount: (line.chaseCount ?? 0) + 1,
      lastChasedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(finLinesTable.id, id));

    await logFinEvent("line", id, "chased", req.session.userId, { to: toEmail, subject });
    res.json({ ok: true, chaseCount: (line.chaseCount ?? 0) + 1 });
  } catch (err) {
    console.error("[finance] chase email error:", err);
    res.status(502).json({ error: "The chase email couldn't be sent — nothing was recorded. Try again." });
  }
});

router.get("/documents/:id/file", requireFinanceAccess, async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [doc] = await db.select().from(finDocumentsTable).where(eq(finDocumentsTable.id, id));
    if (!doc || !doc.fileBlob) { res.status(404).json({ error: "No file" }); return; }
    const buf = Buffer.isBuffer(doc.fileBlob) ? doc.fileBlob : Buffer.from(doc.fileBlob as any);
    // Sandboxed unless it's a genuine PDF (so Chrome/Edge show it inline).
    for (const [k, v] of Object.entries(storedFileHeaders(doc.fileMime, buf, doc.fileName, req.query.download === "1"))) res.setHeader(k, v);
    res.end(buf);
  } catch (err) {
    console.error("[finance] document download error:", err);
    res.status(500).json({ error: "Failed to download" });
  }
});

// ---------------------------------------------------------------------------
// Match suggestions — bookkeepers see suggestion metadata (sender, subject,
// score) and can confirm/reject; confirming pulls the attachment into the
// document store. Raw index browsing stays admin-only.

router.get("/lines/:id/matches", requireFinanceAccess, async (req: Request, res: Response) => {
  const lineId = Number(req.params.id);
  const matches = await db
    .select({
      id: finMatchesTable.id,
      score: finMatchesTable.score,
      signals: finMatchesTable.signals,
      strength: finMatchesTable.strength,
      reasons: finMatchesTable.reasons,
      state: finMatchesTable.state,
      fromAddress: finEmailIndexTable.fromAddress,
      subject: finEmailIndexTable.subject,
      internalDate: finEmailIndexTable.internalDate,
      hasPdf: finEmailIndexTable.hasPdf,
      snippet: finEmailIndexTable.snippet,
    })
    .from(finMatchesTable)
    .innerJoin(finEmailIndexTable, eq(finMatchesTable.emailIndexId, finEmailIndexTable.id))
    .where(eq(finMatchesTable.lineId, lineId))
    .orderBy(desc(finMatchesTable.score));
  res.json(matches);
});

router.post("/matches/:id/confirm", requireFinanceAccess, async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [match] = await db.select().from(finMatchesTable).where(eq(finMatchesTable.id, id));
    if (!match) { res.status(404).json({ error: "Match not found" }); return; }
    const [emailRow] = await db.select().from(finEmailIndexTable).where(eq(finEmailIndexTable.id, match.emailIndexId));
    if (!emailRow) { res.status(404).json({ error: "Email no longer indexed" }); return; }

    const attachmentIndex = Number.isInteger(req.body?.attachmentIndex) && req.body.attachmentIndex >= 0 ? Number(req.body.attachmentIndex) : undefined;
    const attachment = await fetchAttachmentForMessage(emailRow.folder, emailRow.imapUid, attachmentIndex);
    if (!attachment) {
      res.status(502).json({ error: "Could not fetch the email content — try again, or upload the document manually" });
      return;
    }

    // The bookkeeper says what this email IS at attach time (VAT invoice vs
    // order confirmation etc. — Graeme, 2026-09-10); absent a choice, a PDF
    // is assumed to be the invoice and a bare email an order confirmation.
    const DOC_KINDS = new Set(["invoice", "order_confirmation", "proforma", "receipt", "statement", "other"]);
    const requestedKind = typeof req.body?.docKind === "string" && DOC_KINDS.has(req.body.docKind)
      ? req.body.docKind
      : attachment.mime === "application/pdf" ? "invoice" : "order_confirmation";
    const [doc] = await db
      .insert(finDocumentsTable)
      .values({
        lineId: match.lineId,
        fileBlob: attachment.content,
        fileMime: attachment.mime,
        fileName: attachment.fileName,
        fileSizeBytes: attachment.content.length,
        sha256: createHash("sha256").update(attachment.content).digest("hex"),
        docSource: attachment.mime === "application/pdf" || attachmentIndex !== undefined ? "imap_attachment" : "email_body_render",
        sourceRef: `${emailRow.folder}:${emailRow.imapUid}`,
        docKind: requestedKind,
        uploadedBy: req.session.userId ?? null,
      })
      .returning({ id: finDocumentsTable.id });

    await db
      .update(finMatchesTable)
      .set({ state: "confirmed", decidedBy: req.session.userId ?? null, decidedAt: new Date() })
      .where(eq(finMatchesTable.id, id));
    await db
      .update(finLinesTable)
      .set({ status: "matched", updatedAt: new Date() })
      .where(and(eq(finLinesTable.id, match.lineId), inArray(finLinesTable.status, ["open", "identified"])));

    // Suggest supplier contact details from the email just attached — order
    // number, a contactable address, the website — into EMPTY fields only
    // (never overwrite something a human typed). Suggestions feed the
    // chase-for-VAT-invoice flow; they never send anything themselves.
    const info = extractSupplierInfo({
      text: attachment.emailMeta.text,
      fromAddress: attachment.emailMeta.fromAddress,
      fromName: attachment.emailMeta.fromName,
      subject: attachment.emailMeta.subject,
    });
    const [lineNow] = await db.select().from(finLinesTable).where(eq(finLinesTable.id, match.lineId));
    if (lineNow) {
      const updates: Record<string, unknown> = {};
      if (!lineNow.orderReference && info.orderReference) updates["orderReference"] = info.orderReference;
      if (!lineNow.supplierEmail && info.supplierEmail) updates["supplierEmail"] = info.supplierEmail;
      if (!lineNow.supplierWebsite && info.supplierWebsite) updates["supplierWebsite"] = info.supplierWebsite;
      if (Object.keys(updates).length > 0) {
        updates["updatedAt"] = new Date();
        await db.update(finLinesTable).set(updates).where(eq(finLinesTable.id, match.lineId));
      }
    }

    await logFinEvent("line", match.lineId, "document_attached_from_email", req.session.userId, { documentId: doc.id, fileName: attachment.fileName, docKind: requestedKind });
    await clearSuggestionsIfInvoiced(match.lineId);
    const autoDone = await autoCompleteIfReady(match.lineId, req.session.userId ?? null, "vat_invoice_attached");
    res.json({ documentId: doc.id, extracted: info, autoDone });
  } catch (err) {
    console.error("[finance] confirm match error:", err);
    res.status(500).json({ error: "Failed to confirm match" });
  }
});

// Full email content for a suggestion — fetched live, shown transiently,
// never stored. Available to finance users only for emails that are
// already candidates on a line (bounded, purposeful mailbox exposure).
router.get("/matches/:id/email", requireFinanceAccess, async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const [match] = await db.select().from(finMatchesTable).where(eq(finMatchesTable.id, id));
    if (!match) { res.status(404).json({ error: "Match not found" }); return; }
    const [emailRow] = await db.select().from(finEmailIndexTable).where(eq(finEmailIndexTable.id, match.emailIndexId));
    if (!emailRow) { res.status(404).json({ error: "Email no longer indexed" }); return; }
    const preview = await fetchEmailPreview(emailRow.folder, emailRow.imapUid);
    if (!preview) {
      res.status(502).json({ error: "Couldn't reach the mailbox right now — the stored summary is all that's available. Try again shortly." });
      return;
    }
    res.json(preview);
  } catch (err) {
    console.error("[finance] email preview error:", err);
    res.status(500).json({ error: "Failed to load the email" });
  }
});

// One attachment of a suggested email, to look at before attaching (Graeme,
// 2026-11-03: an "order confirmation" email often carries the VAT invoice).
// Fetched live, never stored until someone attaches it.
router.get("/matches/:id/attachments/:index", requireFinanceAccess, async (req: Request, res: Response) => {
  try {
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0) { res.status(400).json({ error: "Bad attachment" }); return; }
    const [match] = await db.select().from(finMatchesTable).where(eq(finMatchesTable.id, Number(req.params.id)));
    if (!match) { res.status(404).json({ error: "Match not found" }); return; }
    const [emailRow] = await db.select().from(finEmailIndexTable).where(eq(finEmailIndexTable.id, match.emailIndexId));
    if (!emailRow) { res.status(404).json({ error: "Email no longer indexed" }); return; }
    const file = await Promise.race([
      fetchAttachmentForMessage(emailRow.folder, emailRow.imapUid, index),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 45_000).unref?.()),
    ]);
    // Shown inside the preview frame, so plain words rather than JSON.
    if (!file) { res.status(502).type("html").send(`<p style="font-family:sans-serif;padding:16px;color:#555">Couldn't fetch that attachment from the mailbox just now — press Hide and Preview again in a moment.</p>`); return; }
    for (const [k, v] of Object.entries(storedFileHeaders(file.mime, file.content, file.fileName, req.query.download === "1"))) res.setHeader(k, v);
    res.end(file.content);
  } catch (err) {
    console.error("[finance] email attachment error:", err);
    res.status(500).json({ error: "Failed to load the attachment" });
  }
});

router.post("/matches/:id/reject", requireFinanceAccess, async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const [row] = await db
    .update(finMatchesTable)
    .set({ state: "rejected", decidedBy: req.session.userId ?? null, decidedAt: new Date() })
    .where(eq(finMatchesTable.id, id))
    .returning();
  if (!row) { res.status(404).json({ error: "Match not found" }); return; }
  res.json(row);
});

// ---------------------------------------------------------------------------
// Vendors (supplier knowledge base)

const vendorPatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  website: z.string().max(500).optional().nullable(),
  accountsEmail: z.string().max(320).optional().nullable(),
  phone: z.string().max(50).optional().nullable(),
  contactName: z.string().max(200).optional().nullable(),
  portalUrl: z.string().max(500).optional().nullable(),
  invoiceBehaviour: z.enum(["emails_pdf", "on_request", "portal", "never", "unknown"]).optional(),
  vatExpectation: z.enum(["standard", "zero", "mixed", "none", "unknown"]).optional(),
  notes: z.string().max(5000).optional().nullable(),
  /** Its transactions' and invoices' default category (26 Nov 2026). */
  defaultCategoryId: z.number().int().positive().nullable().optional(),
});

router.patch("/vendors/:id", requireFinanceAccess, validate(vendorPatchSchema), async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const patch = req.body as z.infer<typeof vendorPatchSchema>;
    if (patch.defaultCategoryId != null) {
      const [cat] = await db.select({ noVatReason: finCategoriesTable.noVatReason }).from(finCategoriesTable).where(eq(finCategoriesTable.id, patch.defaultCategoryId));
      if (!cat) { res.status(400).json({ error: "That category isn't in the list" }); return; }
      if (cat.noVatReason) { res.status(400).json({ error: "A no-VAT category like DLA can't be a supplier's default — choose it on each transaction." }); return; }
    }
    const [row] = await db
      .update(finVendorsTable)
      .set({ ...patch, detailsConfirmed: true, updatedAt: new Date() })
      .where(eq(finVendorsTable.id, id))
      .returning();
    if (!row) { res.status(404).json({ error: "Vendor not found" }); return; }
    // Its outstanding transactions with no category take the new default.
    const filled = patch.defaultCategoryId != null ? await applyVendorDefaultCategories(id) : 0;
    res.json({ ...row, filled });
  } catch (err) {
    console.error("[finance] vendor update error:", err);
    res.status(500).json({ error: "Failed to update vendor" });
  }
});

/** The supplier record behind an invoice's supplier name — for the supplier
 *  pop-up on the Inbox and the invoice library, so a supplier's default
 *  category and billing portal can be changed once its transactions are no
 *  longer outstanding (Graeme, 1 Dec 2026). Same matching as the default
 *  category uses (vendorForName). */
const vendorSummaryCols = {
  id: finVendorsTable.id, name: finVendorsTable.name,
  defaultCategoryId: finVendorsTable.defaultCategoryId, portalUrl: finVendorsTable.portalUrl,
};
const vendorByNameQuery = z.object({ name: z.string().trim().min(1).max(200) });

router.get("/vendors/by-name", requireFinanceAccess, async (req: Request, res: Response) => {
  const q = vendorByNameQuery.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "name is required" }); return; }
  try {
    const all = await db.select(vendorSummaryCols).from(finVendorsTable);
    res.json({ vendor: vendorForName(q.data.name, all) });
  } catch (err) {
    console.error("[finance] vendor lookup error:", err);
    res.status(500).json({ error: "Failed to look up the supplier" });
  }
});

/** Add a supplier record for an invoice's supplier that has none yet (or
 *  return the one with the same name). */
router.post("/vendors", requireFinanceAccess, validate(vendorByNameQuery), async (req: Request, res: Response) => {
  try {
    const { name } = req.body as z.infer<typeof vendorByNameQuery>;
    const id = await findOrCreateVendor(name);
    if (id == null) { res.status(400).json({ error: "That name can't be a supplier" }); return; }
    const [vendor] = await db.select(vendorSummaryCols).from(finVendorsTable).where(eq(finVendorsTable.id, id));
    res.json({ vendor });
  } catch (err) {
    console.error("[finance] vendor create error:", err);
    res.status(500).json({ error: "Failed to add the supplier" });
  }
});

// ---------------------------------------------------------------------------
// Mailbox settings — ADMIN ONLY. The password is written, never read back.

const mailboxSchema = z.object({
  emailAddress: z.string().email(),
  password: z.string().min(4),
  scanSince: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

router.put("/mailbox", requireFounder, validate(mailboxSchema), async (req: Request, res: Response) => {
  try {
    const { emailAddress, password, scanSince } = req.body as z.infer<typeof mailboxSchema>;
    const sealed = sealSecret(password);
    const [existing] = await db.select({ id: finMailboxTable.id }).from(finMailboxTable).limit(1);
    if (existing) {
      await db
        .update(finMailboxTable)
        .set({ emailAddress, passwordEnc: sealed, scanSince: scanSince ?? null, uidState: {}, lastError: null, updatedAt: new Date() })
        .where(eq(finMailboxTable.id, existing.id));
    } else {
      await db.insert(finMailboxTable).values({ emailAddress, passwordEnc: sealed, scanSince: scanSince ?? null });
    }
    // Check the login now (Graeme, 2026-11-03: "how do I know whether it's
    // the right password?"). Saved either way; a refusal shows as lastError.
    const [box] = await db.select({ id: finMailboxTable.id, imapHost: finMailboxTable.imapHost }).from(finMailboxTable).limit(1);
    const login = await testMailboxLogin(box.imapHost, emailAddress, password);
    if (!login.ok) await db.update(finMailboxTable).set({ lastError: login.reason }).where(eq(finMailboxTable.id, box.id));
    res.json({ ok: true, login });
  } catch (err) {
    console.error("[finance] mailbox save error:", err);
    res.status(500).json({ error: "Failed to save mailbox settings" });
  }
});

router.get("/mailbox", requireFounder, async (_req: Request, res: Response) => {
  const [box] = await db
    .select({
      emailAddress: finMailboxTable.emailAddress,
      imapHost: finMailboxTable.imapHost,
      foldersWatched: finMailboxTable.foldersWatched,
      scanSince: finMailboxTable.scanSince,
      lastSyncAt: finMailboxTable.lastSyncAt,
      lastError: finMailboxTable.lastError,
    })
    .from(finMailboxTable)
    .limit(1);
  res.json(box ?? null);
});

const scanRangeSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

// One-off ranged scan — reaches back before the configured backfill date
// without touching the incremental cursor.
router.post("/mailbox/scan-range", requireFounder, validate(scanRangeSchema), async (req: Request, res: Response) => {
  const { from, to } = req.body as z.infer<typeof scanRangeSchema>;
  runMailboxSync({ rangeFrom: from, rangeTo: to })
    .then((o) => {
      if (o.error) console.error("[finance] range scan finished with error:", o.error);
      else console.log(`[finance] range scan done: scanned ${o.scanned}, indexed ${o.indexed}`);
    })
    .catch((err) => console.error("[finance] range scan crashed:", err));
  res.json({ started: true, from, to: to ?? null });
});

router.post("/mailbox/sync", requireFounder, async (_req: Request, res: Response) => {
  // Fire-and-forget: a first backfill can take many minutes, and holding the
  // HTTP request open that long just times out and invites double-clicks.
  // Progress is visible via GET /mailbox (lastSyncAt / lastError).
  runMailboxSync()
    .then((o) => {
      if (o.error) console.error("[finance] sync finished with error:", o.error);
      else console.log(`[finance] sync done: scanned ${o.scanned}, indexed ${o.indexed}`);
    })
    .catch((err) => console.error("[finance] sync crashed:", err));
  res.json({ started: true });
});

// ---------------------------------------------------------------------------
// QuickBooks (read-only) — ADMIN ONLY. Rules out card lines that are
// already posted. The app never writes to QuickBooks.

router.get("/qbo/status", requireFounder, async (_req: Request, res: Response) => {
  try {
    res.json(await qboStatus());
  } catch (err) {
    console.error("[finance] qbo status error:", err);
    res.status(500).json({ error: "Failed to load QuickBooks status" });
  }
});

router.get("/qbo/connect", requireFounder, async (req: Request, res: Response) => {
  if (!qboConfigured()) {
    res.status(503).json({ error: "QuickBooks app credentials not set — add QBO_CLIENT_ID and QBO_CLIENT_SECRET to the environment first." });
    return;
  }
  const state = newStateToken();
  (req.session as any).qboState = state;
  res.redirect(authorizeUrl(state));
});

// Intuit redirects the admin's browser here after they approve access.
router.get("/qbo/callback", async (req: Request, res: Response) => {
  try {
    const { code, realmId, state } = req.query as Record<string, string>;
    const expected = (req.session as any).qboState;
    if (!expected || state !== expected) {
      res.status(400).send("QuickBooks connection failed: state mismatch. Go back to Finance and try Connect again.");
      return;
    }
    if (req.session.userRole !== "admin") {
      res.status(403).send("Admin access required.");
      return;
    }
    if (!code || !realmId) {
      res.status(400).send("QuickBooks did not return an authorisation code.");
      return;
    }
    delete (req.session as any).qboState;
    await exchangeCode(code, realmId);
    // First sync in the background; the admin lands back on Finance.
    runQboSync()
      .then((o) => console.log(`[finance] first QBO sync: ${o.purchases} purchases, ${o.bills} bills, ${o.linesMarkedPosted} lines marked posted${o.error ? ` (error: ${o.error})` : ""}`))
      .catch((e) => console.error("[finance] first QBO sync failed:", e));
    res.redirect("/finance");
  } catch (err) {
    console.error("[finance] qbo callback error:", err);
    res.status(500).send(`QuickBooks connection failed: ${err instanceof Error ? err.message : "unknown error"}. Go back to Finance and try again.`);
  }
});

// "Check QuickBooks now" for the whole finance team (Graeme, 2026-11-03):
// after posting, flush it through instead of waiting for the hourly run.
// Waits for the result so the button can say what it found; whoever
// pressed it is recorded on each line it closes.
router.post("/qbo/check-now", requireFinanceAccess, validate(z.object({})), async (req: Request, res: Response) => {
  try {
    const o = await runQboSync(req.session.userId ?? null);
    if (o.error === "Sync already running") { res.status(409).json({ error: "A QuickBooks check is already running — try again in a minute." }); return; }
    if (o.error) { res.status(502).json({ error: o.error }); return; }
    res.json({ purchases: o.purchases, bills: o.bills, linesMarkedPosted: o.linesMarkedPosted, linesAutoDone: o.linesAutoDone ?? 0 });
  } catch (err) {
    console.error("[finance] QuickBooks check-now error:", err);
    res.status(500).json({ error: "The QuickBooks check failed — try again." });
  }
});

router.post("/qbo/sync", requireFounder, async (_req: Request, res: Response) => {
  runQboSync()
    .then((o) => {
      if (o.error) console.error("[finance] QBO sync finished with error:", o.error);
      else console.log(`[finance] QBO sync done: ${o.purchases} purchases, ${o.bills} bills, ${o.linesMarkedPosted} lines marked posted`);
    })
    .catch((err) => console.error("[finance] QBO sync crashed:", err));
  res.json({ started: true });
});

router.delete("/qbo", requireFounder, async (_req: Request, res: Response) => {
  await dbForQbo.delete(finQboConnectionTable);
  res.json({ ok: true });
});

// ── Auto-import: purchases from one QBO account become finance lines ──────
// The Capital-on-Tap replacement for CSV uploads (Graeme, 2026-09-12).

/** Distinct payment accounts seen on mirrored purchases — the picker's
 *  options. Accounts only appear after at least one sync has run. */
router.get("/qbo/accounts", requireFounder, async (_req: Request, res: Response) => {
  const rows = ((await dbForQbo.execute(sql`
    SELECT account_name, COUNT(*)::int AS n
      FROM fin_qbo_txns
     WHERE entity_type = 'Purchase' AND account_name IS NOT NULL
     GROUP BY account_name
     ORDER BY n DESC
  `)) as any).rows ?? [];
  res.json({ accounts: rows.map((r: any) => ({ name: r.account_name, purchases: Number(r.n) })) });
});

/** Choose (or clear) the auto-import account. Switch-on stamps today as
 *  the since-date so months of history don't flood the queue; imports run
 *  immediately and then with every hourly sync. */
router.put(
  "/qbo/auto-import",
  requireFounder,
  validate(z.object({ account: z.string().min(1).max(200).nullable() })),
  async (req: Request, res: Response) => {
    const { account } = req.body as { account: string | null };
    const [conn] = await dbForQbo.select({ id: finQboConnectionTable.id, autoImportAccount: finQboConnectionTable.autoImportAccount, autoImportSince: finQboConnectionTable.autoImportSince }).from(finQboConnectionTable).limit(1);
    if (!conn) { res.status(400).json({ error: "QuickBooks is not connected" }); return; }
    await dbForQbo.update(finQboConnectionTable).set({
      autoImportAccount: account,
      // Keep the original since-date when just re-picking the account;
      // stamp today on first switch-on; clear on switch-off.
      autoImportSince: account ? (conn.autoImportSince ?? new Date().toISOString().slice(0, 10)) : null,
      updatedAt: new Date(),
    }).where(eq(finQboConnectionTable.id, conn.id));
    const imported = account ? await autoImportQboLines() : 0;
    res.json({ ok: true, account, imported });
  },
);

// ---------------------------------------------------------------------------
// Finance access management — ADMIN ONLY. Lives here (not settings.tsx,
// which the charter freezes): grant/revoke the bookkeeper flag.

router.get("/access", requireFounder, async (_req: Request, res: Response) => {
  const users = await db
    .select({ id: usersTable.id, name: usersTable.name, email: usersTable.email, role: usersTable.role, isBookkeeper: usersTable.isBookkeeper })
    .from(usersTable)
    .where(eq(usersTable.isActive, true));
  res.json(users);
});

const accessSchema = z.object({ isBookkeeper: z.boolean() });

router.patch("/access/:userId", requireFounder, validate(accessSchema), async (req: Request, res: Response) => {
  const userId = Number(req.params.userId);
  const { isBookkeeper } = req.body as z.infer<typeof accessSchema>;
  const [row] = await db
    .update(usersTable)
    .set({ isBookkeeper, updatedAt: new Date() })
    .where(eq(usersTable.id, userId))
    .returning({ id: usersTable.id, isBookkeeper: usersTable.isBookkeeper });
  if (!row) { res.status(404).json({ error: "User not found" }); return; }
  res.json(row);
});

export default router;
