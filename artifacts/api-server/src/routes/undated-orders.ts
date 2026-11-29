/**
 * Orders with no delivery date — the managers' dashboard warning (Graeme,
 * 23 Nov 2026). Rules: lib/undated-orders-rules.ts.
 *
 *   GET  /api/undated-orders                    the orders, and the days to pick from
 *   POST /api/undated-orders/:id/mark-fine      doesn't need sending; off the list
 *   GET  /api/undated-orders/:id/email-preview?deliveryDate=  the email that would go, to read first
 *   POST /api/undated-orders/:id/delivery-date  { deliveryDate, emailCustomer } — dates it in
 *                                               Shopify, then emails the customer the day
 *                                               and a link to choose another
 *
 * Managers and admins only (guarded where the router is mounted).
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { validate, validateQuery } from "../middleware/validate";
import { listUndatedOrders, markUndatedOrderFine, previewUndatedOrderEmail, setUndatedOrderDeliveryDate, UndatedOrderError } from "../lib/undated-orders";
import { recordWarningAction, userNameOf } from "../lib/warning-log";

const router: IRouter = Router();

const orderIdOf = (req: Request): number | null => {
  const id = Number(req.params.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

router.get("/", async (_req: Request, res: Response) => {
  try {
    res.json(await listUndatedOrders());
  } catch (err) {
    console.error("[undated-orders] read failed:", err);
    res.status(502).json({ error: "Couldn't read the orders from Shopify. Try again in a moment." });
  }
});

router.post("/:id/mark-fine", validate(z.object({})), async (req: Request, res: Response) => {
  const orderId = orderIdOf(req);
  if (orderId == null) { res.status(400).json({ error: "That isn't an order." }); return; }
  try {
    const name = await markUndatedOrderFine(orderId, await userNameOf(req.session.userId));
    await recordWarningAction({
      warning: "undated_order", action: "mark_fine", page: req.get("referer") ?? null, userId: req.session.userId,
      detail: `${name} marked as fine with no delivery date`,
    });
    res.json({ ok: true });
  } catch (err) {
    console.error("[undated-orders] mark fine failed:", err);
    res.status(500).json({ error: "Couldn't mark it as fine. Try again." });
  }
});

const deliveryDateBody = z.object({
  deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a delivery day."),
  /** False sets the date without emailing the customer (they've been told already, say). */
  emailCustomer: z.boolean().default(true),
});

const previewQuery = z.object({ deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a delivery day.") });

router.get("/:id/email-preview", validateQuery(previewQuery), async (req: Request, res: Response) => {
  const orderId = orderIdOf(req);
  if (orderId == null) { res.status(400).json({ error: "That isn't an order." }); return; }
  const { deliveryDate } = res.locals["query"] as z.infer<typeof previewQuery>;
  try {
    res.json(await previewUndatedOrderEmail(orderId, deliveryDate, await userNameOf(req.session.userId)));
  } catch (err) {
    if (err instanceof UndatedOrderError) { res.status(err.status).json({ error: err.message }); return; }
    console.error("[undated-orders] email preview failed:", err);
    res.status(502).json({ error: "Couldn't make the preview just now. Try again in a moment." });
  }
});

router.post("/:id/delivery-date", validate(deliveryDateBody), async (req: Request, res: Response) => {
  const orderId = orderIdOf(req);
  if (orderId == null) { res.status(400).json({ error: "That isn't an order." }); return; }
  const { deliveryDate, emailCustomer } = req.body as z.infer<typeof deliveryDateBody>;
  try {
    const done = await setUndatedOrderDeliveryDate(orderId, deliveryDate, {
      emailCustomer, senderName: await userNameOf(req.session.userId),
    });
    const emailNote = done.email.sent ? `; customer emailed${done.email.withLink ? " with a choose-a-day link" : " (no link, asked to reply)"}`
      : done.email.error ? `; the customer email FAILED (${done.email.error})`
      : done.email.skipped === "not_asked" ? "; customer not emailed (unticked)"
      : done.email.skipped === "no_address" ? "; no email address on the order"
      : "; no email needed (the day the customer chose)";
    await recordWarningAction({
      warning: "undated_order", action: "set_delivery_date", page: req.get("referer") ?? null, userId: req.session.userId,
      detail: `${done.name} given delivery date ${deliveryDate}${done.previousBookedDate ? ` (customer had booked ${done.previousBookedDate})` : ""}${emailNote}`,
    });
    res.json({ ok: true, name: done.name, deliveryDate, email: done.email });
  } catch (err) {
    if (err instanceof UndatedOrderError) { res.status(err.status).json({ error: err.message }); return; }
    console.error("[undated-orders] set delivery date failed:", err);
    res.status(502).json({ error: "Shopify didn't take the change. Nothing was changed; try again in a moment." });
  }
});

export default router;
