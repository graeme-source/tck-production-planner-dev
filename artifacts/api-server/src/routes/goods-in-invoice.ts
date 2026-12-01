// The invoice photographed at goods-in (Graeme, 1 Dec 2026): saved to the
// Finance invoice library, read by Claude, and checked against the delivery
// so the team can take the invoice's numbers as what arrived. Same access as
// the rest of /api/deliveries. Objectives D and I.
import { Router, type IRouter } from "express";
import { z } from "zod";
import { validate } from "../middleware/validate";
import { singleFileUpload } from "../middleware/upload";
import { goodsInInvoiceFile, goodsInInvoiceView, savePhotographedInvoice, testPhotographedInvoice } from "../lib/goods-in-invoice-store";
import { claudeCanRead } from "../lib/uploaded-contract-access";
import { isClaudeConfigured } from "../lib/ai/claude";

const router: IRouter = Router();
const MAX_MB = 8;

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
router.post("/:id/invoice-photo", singleFileUpload("file", MAX_MB), validate(z.object({})), async (req, res) => {
  const poId = poIdOf(req.params.id);
  if (!poId) { res.status(400).json({ error: "Invalid id" }); return; }
  const userId = req.session.userId;
  if (!userId) { res.status(401).json({ error: "Not authenticated" }); return; }
  if (!req.file) { res.status(400).json({ error: "No photo came through — take it again." }); return; }
  if (!/^image\/(jpeg|png|webp)$/.test(req.file.mimetype) && req.file.mimetype !== "application/pdf") {
    res.status(400).json({ error: "That isn't a photo — use the camera." });
    return;
  }
  try {
    const view = await savePhotographedInvoice(poId, { bytes: req.file.buffer, mime: req.file.mimetype }, userId);
    if (!view) { res.status(404).json({ error: "Purchase order not found" }); return; }
    res.status(201).json(view);
  } catch (err) {
    console.error("[goods-in invoice] save failed:", err);
    res.status(500).json({ error: "The invoice didn't save — try again." });
  }
});

// POST /:id/invoice-photo-test — TEST ONLY: read and check, save nothing
// (Graeme, 1 Dec 2026, "Test invoice capture" on old deliveries).
router.post("/:id/invoice-photo-test", singleFileUpload("file", MAX_MB), validate(z.object({})), async (req, res) => {
  const poId = poIdOf(req.params.id);
  if (!poId) { res.status(400).json({ error: "Invalid id" }); return; }
  if (!req.file) { res.status(400).json({ error: "No photo came through — take it again." }); return; }
  if (!isClaudeConfigured()) { res.status(503).json({ error: "Reading invoices needs the Anthropic API key." }); return; }
  const readable = claudeCanRead(req.file.mimetype, req.file.size);
  if (!readable.ok) { res.status(400).json({ error: readable.reason }); return; }
  try {
    const result = await testPhotographedInvoice(poId, { bytes: req.file.buffer, mime: req.file.mimetype });
    if (!result) { res.status(404).json({ error: "Purchase order not found" }); return; }
    res.json(result);
  } catch (err) {
    console.error("[goods-in invoice] test read failed:", err);
    res.status(500).json({ error: "Couldn't read that invoice — try a flatter, brighter photo." });
  }
});

// GET /:id/invoice-photo/:invoiceId — the photo, for the thumbnail.
router.get("/:id/invoice-photo/:invoiceId", async (req, res) => {
  const poId = poIdOf(req.params.id);
  const invoiceId = poIdOf(req.params.invoiceId);
  if (!poId || !invoiceId) { res.status(400).json({ error: "Invalid id" }); return; }
  const file = await goodsInInvoiceFile(poId, invoiceId);
  if (!file) { res.status(404).json({ error: "Not found" }); return; }
  res.setHeader("Content-Type", file.mime);
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.send(file.bytes);
});

export default router;
