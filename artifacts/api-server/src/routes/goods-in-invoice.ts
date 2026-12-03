// The invoice photographed at goods-in (Graeme, 1 Dec 2026): saved, read by
// Claude, and checked against the delivery so the team can take the invoice's
// numbers as what arrived. Kept with the delivery only until Graeme switches
// on sending scans to the Finance invoice library (3 Dec 2026;
// lib/goods-in-invoice-hold.ts). Same access as the rest of /api/deliveries.
// Objectives D and I.
import { Router, type IRouter } from "express";
import { z } from "zod";
import { validate, validateQuery } from "../middleware/validate";
import { invoicePagesUpload, uploadedPages } from "../middleware/upload";
import { combineInvoicePages } from "../lib/invoice-pages";
import { goodsInInvoiceFile, goodsInInvoiceView, savePhotographedInvoice, testPhotographedInvoice } from "../lib/goods-in-invoice-store";
import { claudeCanRead } from "../lib/uploaded-contract-access";
import { isClaudeConfigured } from "../lib/ai/claude";

const router: IRouter = Router();
const MAX_MB = 8;
/** A long invoice is two or three pages; six leaves room. */
const MAX_PAGES = 6;

/** The photos sent (one or several pages), as one file: a photo, or a PDF of the pages. */
async function invoiceFileFrom(req: import("express").Request) {
  return combineInvoicePages(uploadedPages(req).map(f => ({ bytes: f.buffer, mime: f.mimetype })));
}

const poIdOf = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// GET /:id/invoice-check — the latest invoice photographed for this order.
router.get("/:id/invoice-check", async (req, res) => {
  const poId = poIdOf(req.params.id);
  if (!poId) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    res.json(await goodsInInvoiceView(poId));
  } catch (err) {
    console.error("[goods-in invoice] load failed:", err);
    res.status(500).json({ error: "Couldn't load the invoice check." });
  }
});

// POST /:id/invoice-photo — the photo; answers once its lines are read.
router.post("/:id/invoice-photo", invoicePagesUpload(MAX_MB, MAX_PAGES), validate(z.object({})), async (req, res) => {
  const poId = poIdOf(req.params.id);
  if (!poId) { res.status(400).json({ error: "Invalid id" }); return; }
  const userId = req.session.userId;
  if (!userId) { res.status(401).json({ error: "Not authenticated" }); return; }
  try {
    const combined = await invoiceFileFrom(req);
    if (!combined.ok) { res.status(400).json({ error: combined.error }); return; }
    const view = await savePhotographedInvoice(poId, combined.file, userId);
    if (!view) { res.status(404).json({ error: "Purchase order not found" }); return; }
    res.status(201).json(view);
  } catch (err) {
    console.error("[goods-in invoice] save failed:", err);
    res.status(500).json({ error: "The invoice didn't save — try again." });
  }
});

// POST /:id/invoice-photo-test — TEST ONLY: read and check, save nothing
// (Graeme, 1 Dec 2026, "Test invoice capture" on old deliveries).
router.post("/:id/invoice-photo-test", invoicePagesUpload(MAX_MB, MAX_PAGES), validate(z.object({})), async (req, res) => {
  const poId = poIdOf(req.params.id);
  if (!poId) { res.status(400).json({ error: "Invalid id" }); return; }
  if (!isClaudeConfigured()) { res.status(503).json({ error: "Reading invoices needs the Anthropic API key." }); return; }
  try {
    const combined = await invoiceFileFrom(req);
    if (!combined.ok) { res.status(400).json({ error: combined.error }); return; }
    const readable = claudeCanRead(combined.file.mime, combined.file.bytes.length);
    if (!readable.ok) { res.status(400).json({ error: readable.reason }); return; }
    const result = await testPhotographedInvoice(poId, combined.file);
    if (!result) { res.status(404).json({ error: "Purchase order not found" }); return; }
    res.json(result);
  } catch (err) {
    console.error("[goods-in invoice] test read failed:", err);
    res.status(500).json({ error: "Couldn't read that invoice — try a flatter, brighter photo." });
  }
});

// GET /:id/invoice-photo/:invoiceId — the photo, for the thumbnail.
// ?held=1 for a scan kept with the delivery rather than in Finance.
router.get("/:id/invoice-photo/:invoiceId", validateQuery(z.object({ held: z.enum(["1"]).optional() })), async (req, res) => {
  const poId = poIdOf(req.params.id);
  const invoiceId = poIdOf(req.params.invoiceId);
  if (!poId || !invoiceId) { res.status(400).json({ error: "Invalid id" }); return; }
  const file = await goodsInInvoiceFile(poId, invoiceId, (res.locals["query"] as { held?: "1" }).held === "1");
  if (!file) { res.status(404).json({ error: "Not found" }); return; }
  res.setHeader("Content-Type", file.mime);
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.send(file.bytes);
});

export default router;
