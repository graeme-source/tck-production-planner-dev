/**
 * Bulk order changes (Graeme, 9 Dec 2026) — Dispatches → Bulk order changes.
 * Rules: lib/bulk-order-changes-rules.ts; work: services/bulk-order-changes.ts.
 * Objective C.
 *
 *   GET  /api/bulk-order-changes/orders?postcode=&product=&tag=&subscription=&from=&to=&orderedFrom=&orderedTo=&sort=[&fresh=1]
 *        unsent orders that pass every filter, newest first, and the days to move to
 *   POST /api/bulk-order-changes/preview  what a send would do, and the first customer's email
 *   POST /api/bulk-order-changes/apply    moves and emails (or only emails) up to 10 orders of a run
 *   GET  /api/bulk-order-changes/history  what has been done, newest first
 *
 * Managers and admins only (guarded where the router is mounted).
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { validate, validateQuery } from "../middleware/validate";
import { applyBulkChange, bulkChangeHistory, previewBulkChange, searchBulkOrders } from "../services/bulk-order-changes";
import { emailProblems } from "../lib/bulk-order-changes-rules";
import { userNameOf } from "../lib/warning-log";

const router: IRouter = Router();

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates must be YYYY-MM-DD");
const optionalDay = z.union([day, z.literal("")]).optional();

const SearchQuery = z.object({
  postcode: z.string().max(200).optional(),
  product: z.string().max(200).optional(),
  tag: z.string().max(200).optional(),
  subscription: z.enum(["only", "exclude", ""]).optional(),
  from: optionalDay,
  to: optionalDay,
  orderedFrom: optionalDay,
  orderedTo: optionalDay,
  sort: z.enum(["ordered", "delivery"]).optional(),
  fresh: z.string().optional(),
});
const searchOf = (q: z.infer<typeof SearchQuery>) => ({
  postcode: q.postcode ?? null, product: q.product ?? null, tag: q.tag ?? null, subscription: q.subscription || null,
  from: q.from || null, to: q.to || null, orderedFrom: q.orderedFrom || null, orderedTo: q.orderedTo || null, sort: q.sort ?? null,
});

router.get("/orders", validateQuery(SearchQuery), async (_req: Request, res: Response) => {
  const q = res.locals["query"] as z.infer<typeof SearchQuery>;
  try {
    res.json(await searchBulkOrders(searchOf(q), { fresh: q.fresh === "1" }));
  } catch (err) {
    console.error("[bulk-order-changes] search failed:", err);
    res.status(502).json({ error: "Couldn't read the orders from Shopify. Try again in a moment." });
  }
});

const Selection = z.object({ id: z.number().int().positive(), shownDate: day.nullable() });
const Words = { action: z.enum(["reschedule", "email_only"]), toDate: day.nullable(), subject: z.string().max(300), body: z.string().max(10_000), sendEmail: z.boolean() };

const PreviewBody = z.object({ orders: z.array(Selection).min(1).max(1000), ...Words });

router.post("/preview", validate(PreviewBody), async (req: Request, res: Response) => {
  const body = req.body as z.infer<typeof PreviewBody>;
  try {
    res.json(await previewBulkChange(body, (await userNameOf(req.session.userId)) ?? "The Calzone Kitchen"));
  } catch (err) {
    console.error("[bulk-order-changes] preview failed:", err);
    res.status(502).json({ error: "Couldn't work out the changes. Try again in a moment." });
  }
});

const ApplyBody = z.object({
  runId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/, "Bad run id"),
  // A few at a time: the browser sends the run in pieces and shows progress.
  orders: z.array(Selection).min(1).max(10),
  ...Words,
  search: z.object({
    postcode: z.string().max(200).nullish(), product: z.string().max(200).nullish(), tag: z.string().max(200).nullish(),
    subscription: z.enum(["only", "exclude"]).nullish(), from: day.nullish(), to: day.nullish(), orderedFrom: day.nullish(), orderedTo: day.nullish(),
  }),
});

router.post("/apply", validate(ApplyBody), async (req: Request, res: Response) => {
  const body = req.body as z.infer<typeof ApplyBody>;
  const problems = body.sendEmail || body.action === "email_only" ? emailProblems(body.subject, body.body, body.action) : [];
  if (body.action === "reschedule" && !body.toDate) problems.push("Choose the new delivery date.");
  if (problems.length) { res.status(400).json({ error: problems.join(" ") }); return; }
  try {
    const name = (await userNameOf(req.session.userId)) ?? "The Calzone Kitchen";
    res.json({ results: await applyBulkChange(body, { userId: req.session.userId ?? null, name }) });
  } catch (err) {
    console.error("[bulk-order-changes] apply failed:", err);
    res.status(502).json({ error: "Something went wrong part-way. Nothing is sent twice — press Continue to carry on." });
  }
});

router.get("/history", async (_req: Request, res: Response) => {
  try {
    res.json({ runs: await bulkChangeHistory() });
  } catch (err) {
    console.error("[bulk-order-changes] history failed:", err);
    res.status(500).json({ error: "Couldn't read what has been done." });
  }
});

export default router;
