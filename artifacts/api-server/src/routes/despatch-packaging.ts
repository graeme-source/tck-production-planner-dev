/**
 * Big-week packaging check (Graeme, 2 Dec 2026) — the Orders page's warning
 * that boxes, insulation or ice packs will run out before the kanban could
 * get more in. Rules: lib/despatch-packaging-rules.ts.
 *
 *   GET /api/despatch-packaging/forecast     the next 7 days, per flagged supply
 *   GET /api/despatch-packaging/supplies     every supply, for choosing which are used per order
 *   PUT /api/despatch-packaging/supplies/:id  { box, perOrder, iceRule } — set or clear one
 *
 * Managers and admins only (guarded where the router is mounted). Objective C.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { validate } from "../middleware/validate";
import { listPackagingSupplies, loadDespatchPackagingForecast, savePackagingLink } from "../lib/despatch-packaging-data";
import { recordWarningAction } from "../lib/warning-log";

const router: IRouter = Router();

router.get("/forecast", async (_req: Request, res: Response) => {
  try {
    res.json(await loadDespatchPackagingForecast());
  } catch (err) {
    console.error("[despatch-packaging] forecast failed:", err);
    res.status(500).json({ error: "The packaging check couldn't be worked out just now." });
  }
});

router.get("/supplies", async (_req: Request, res: Response) => {
  try {
    res.json({ supplies: await listPackagingSupplies() });
  } catch (err) {
    console.error("[despatch-packaging] supplies failed:", err);
    res.status(500).json({ error: "The supplies couldn't be loaded." });
  }
});

const LinkBody = z.object({
  box: z.enum(["small", "large", "every"]).nullable(),
  perOrder: z.number().positive().max(1000),
  iceRule: z.boolean(),
});

router.put("/supplies/:id", validate(LinkBody), async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "That isn't a supply." }); return; }
  const body = req.body as z.infer<typeof LinkBody>;
  try {
    const name = await savePackagingLink(id, body);
    if (name == null) { res.status(404).json({ error: "That supply no longer exists." }); return; }
    await recordWarningAction({
      warning: "despatch_packaging", action: body.box == null ? "link_removed" : "link_set", page: req.get("referer") ?? null, userId: req.session.userId,
      detail: body.box == null ? `${name} is no longer counted per order` : `${name}: ${body.iceRule ? "ice pack rule" : `${body.perOrder} per order`}, ${body.box} box orders`,
    });
    res.json({ ok: true, name });
  } catch (err) {
    console.error("[despatch-packaging] save failed:", err);
    res.status(500).json({ error: "That didn't save. Try again." });
  }
});

export default router;
