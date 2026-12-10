// Wholesale / eight-pack bag processing.
//
// Finds open Shopify orders that contain "8 Pack Bag" calzone variants and are
// NOT yet tagged "production", lets a manager confirm a delivery date per order,
// then (a) adds those bags to the relevant production plan using the same
// eight_pack_bag_count field the production-overview +/- buttons drive, and
// (b) tags the order with the delivery-date tag + "production" (which drops it
// off this queue and routes it into the right despatch run automatically).
//
// Rules baked in (from Graeme, 2026-06):
//  - Delivery days are Tue–Sat. Despatch happens the day before delivery, so
//    bags go on the plan dated (deliveryDate − 1). Deliver tomorrow ⇒ today's plan.
//  - Today's plan only takes new bags before 07:00 London (Graeme, 2026-08-25);
//    after the cutoff the earliest production day is tomorrow, and the proposed
//    delivery defaults to production + 2 (produce, despatch, deliver).
//  - We NEVER add a recipe to a plan. If an order's 8-pack recipe isn't already
//    on the target plan, the order is skipped with a reason and stays in the queue.
//  - "Eight-pack bag" is detected by variant_title containing "8 pack bag".
//  - A line is mapped to a recipe by product title (the 8-pack is a variant of
//    the same Shopify product as the 2-pack), since eight_pack_variant_id is not
//    populated. Unmappable lines are skipped, never guessed.

import { DATE_TAG_RE, PRODUCTION_TAG, firstDateTag, hasWholesaleTag, isProcessedOrder } from "../lib/wholesale-order-tags";
import { Router, type IRouter } from "express";
import { db, productionPlanItemsTable, collectionsTable, collectionLinesTable, suppliersTable } from "@workspace/db";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { isLocalDeliveryOrder } from "../lib/dispatch-tag";
import { collectionDateProblem, localDeliveryCollection } from "../lib/local-delivery-collection-rules";
import { londonDateString } from "../lib/london-time";
import { sendEmail } from "../lib/email";
import {
  earliestProductionDay,
  earliestSelectableProductionDay,
  defaultDeliveryDay,
  earliestDespatchDay,
  earliestTagOnlyDeliveryDay,
  DESPATCH_CUTOFF,
} from "../lib/production-cutoff";
import { getRecentUnfulfilledOrders, getOrderById, addTagsToOrder, removeTagFromOrder } from "../services/shopify";
import { z } from "zod";
import { earliestBagMakeDay } from "@workspace/business-days";
import { validate } from "../middleware/validate";
import { applyQueuedBags, listQueuedBagOrders } from "../services/queued-bags";
import { suggestDeliveryDateFromNote } from "../lib/note-delivery-date";
import { isEightPackLine } from "../lib/eight-pack-bags";
import { loadProductTitleToRecipe } from "../lib/eight-pack-recipe-map";
import { greetingNameOf } from "../lib/order-reschedule";
import { loadDeliveryCalendar } from "../lib/next-delivery-calendar";
import { isOpenDeliveryDate } from "../lib/next-delivery-after-weekend";
import { isManagerOverrideDeliveryDay, managerOverrideDeliveryDays } from "../lib/manager-delivery-override";
import { deliveryDayOptions, firstOpenDayFrom } from "../lib/undated-orders-rules";

const router: IRouter = Router();

const SCAN_DAYS_BACK = 30;
const QUEUE_TTL_MS = 60_000;

// ── calendar-date helpers (London-anchored "today", UTC-noon for day math) ──
function parseDay(s: string): Date { return new Date(`${s}T12:00:00Z`); }
function fmtDay(d: Date): string { return d.toISOString().slice(0, 10); }
function addDays(s: string, n: number): string { const d = parseDay(s); d.setUTCDate(d.getUTCDate() + n); return fmtDay(d); }
function weekday(s: string): number { return parseDay(s).getUTCDay(); } // 0 Sun … 6 Sat
function isDeliveryDay(s: string): boolean { const w = weekday(s); return w >= 2 && w <= 6; } // Tue–Sat
function despatchDateFor(deliveryDay: string): string { return addDays(deliveryDay, -1); }
/** Said when a day that's closed on the checkout's delivery calendar is sent
 *  (a stale screen; the pop-up no longer offers one). */
/** Open on the checkout's calendar, or — for the next few days only — one a
 *  manager may still choose because only the checkout's lead time closed it
 *  (lib/manager-delivery-override.ts). */
async function deliveryDayAllowed(deliveryDate: string): Promise<boolean> {
  const { calendar } = await loadDeliveryCalendar();
  return isOpenDeliveryDate(deliveryDate, calendar) || isManagerOverrideDeliveryDay(deliveryDate, londonDateString(), calendar);
}

const CLOSED_DAY_ERROR = "That day is closed for deliveries on the website's calendar (a blackout day or one of our closures). Pick another day.";

// The bag-line rule and the product-title → recipe map are shared with the
// despatch decrement (lib/eight-pack-bags.ts, lib/eight-pack-recipe-map.ts),
// so the bags put on a plan are exactly the bags taken out of the fridge.
const is8PackLine = isEightPackLine;
const loadTitleToRecipe = loadProductTitleToRecipe;

interface PlanInfo { planId: number; planDate: string; status: string; recipeIds: number[]; }

/** Production plans within [fromDay, toDay], keyed by plan_date (= despatch date). */
async function loadPlansByDate(fromDay: string, toDay: string): Promise<Map<string, PlanInfo>> {
  const planRows = await db.execute<{ id: number; plan_date: string; status: string }>(sql`
    SELECT id, plan_date::text AS plan_date, status
    FROM production_plans
    WHERE plan_date BETWEEN ${fromDay} AND ${toDay}
  `);
  const plans = planRows.rows;
  const planIds = plans.map(p => p.id);
  const itemRows = planIds.length
    ? await db
        .select({ planId: productionPlanItemsTable.planId, recipeId: productionPlanItemsTable.recipeId })
        .from(productionPlanItemsTable)
        .where(inArray(productionPlanItemsTable.planId, planIds))
    : [];
  const recipesByPlan = new Map<number, Set<number>>();
  for (const it of itemRows) {
    if (it.recipeId == null) continue;
    if (!recipesByPlan.has(it.planId)) recipesByPlan.set(it.planId, new Set());
    recipesByPlan.get(it.planId)!.add(it.recipeId);
  }
  const byDate = new Map<string, PlanInfo>();
  for (const p of plans) {
    byDate.set(p.plan_date, { planId: p.id, planDate: p.plan_date, status: p.status, recipeIds: [...(recipesByPlan.get(p.id) ?? [])] });
  }
  return byDate;
}

// ── Local-delivery collections (Graeme, 13 Nov 2026) ──
// A wholesale order tagged local-delivery leaves on a supplier's van (The
// Best Butcher): processing it books a collection on that supplier for the
// chosen day, so goods-in sees it at the top of their delivery and can't
// receive the delivery until it's handed over (routes/collections.ts).

/** Suppliers whose driver takes our local-delivery orders, by name. */
async function loadCollectors(): Promise<Array<{ id: number; name: string }>> {
  return db.select({ id: suppliersTable.id, name: suppliersTable.name })
    .from(suppliersTable)
    .where(eq(suppliersTable.collectsLocalDeliveries, true))
    .orderBy(asc(suppliersTable.name));
}

function customerNameOf(o: { shipping_address?: { name?: string | null } | null; customer?: { first_name?: string | null; last_name?: string | null } | null }): string {
  return o.shipping_address?.name
    || (o.customer ? `${o.customer.first_name ?? ""} ${o.customer.last_name ?? ""}`.trim() : "")
    || "";
}

/** Book it — never failing the processing: the order is already tagged. */
async function bookLocalDeliveryCollection(
  collector: { id: number; name: string },
  collectionDate: string,
  order: { name: string; customerName: string },
): Promise<{ collection: { id: number; date: string; supplierName: string } | null; collectionError?: string }> {
  try {
    const what = localDeliveryCollection(order);
    const [created] = await db.insert(collectionsTable).values({
      supplierId: collector.id,
      collectionDate,
      reference: what.reference,
      notes: null,
    }).returning({ id: collectionsTable.id });
    await db.insert(collectionLinesTable).values({
      collectionId: created.id,
      description: what.line.description,
      quantity: String(what.line.quantity),
      unit: what.line.unit,
      sortOrder: 0,
    });
    return { collection: { id: created.id, date: collectionDate, supplierName: collector.name } };
  } catch (err) {
    console.error(`[wholesale-bags] collection for ${order.name} not booked:`, err);
    return { collection: null, collectionError: `${order.name} is processed, but the collection wasn't booked — add it on Deliveries → Add collection.` };
  }
}

// ── GET /queue — unprocessed eight-pack orders + plan recipe sets for validation ──
let queueCache: { at: number; payload: unknown } | null = null;

router.get("/queue", async (_req, res) => {
  try {
    if (queueCache && Date.now() - queueCache.at < QUEUE_TTL_MS) {
      res.json(queueCache.payload);
      return;
    }
    const today = londonDateString();
    // Before the 7 a.m. London cutoff orders may still join today's plan; after
    // it the earliest production day is tomorrow, and the proposed delivery
    // allows two days from production (produce, despatch, deliver).
    const earliestProductionDate = earliestProductionDay();
    // Tag-only wholesale (2-pack) orders need no production — for them the
    // binding rule is the 14:00 despatch cutoff: processed after 2 p.m. means
    // the earliest despatch is tomorrow, so the earliest delivery is the day
    // after.
    const wholesaleEarliestDelivery = earliestTagOnlyDeliveryDay();
    const [orders, titleToRecipe, collectors] = await Promise.all([
      getRecentUnfulfilledOrders(SCAN_DAYS_BACK),
      loadTitleToRecipe(),
      loadCollectors(),
    ]);

    // Options start the day after the earliest working day (production day
    // for 8-pack orders, despatch day for tag-only wholesale): working and
    // despatching on the same day is the tightest turnaround we ever offer.
    // Days closed on the checkout's delivery calendar — Zapiet's blackouts
    // and our own closures — are left out, as they are everywhere else a
    // delivery day is picked (Graeme, 29 Nov 2026).
    const { calendar, zapiet: blackoutsChecked } = await loadDeliveryCalendar();
    const deliveryDates = deliveryDayOptions(addDays(earliestProductionDate, 1), 18, calendar); // ~3 weeks of Tue–Sat
    const wholesaleDeliveryDates = deliveryDayOptions(addDays(earliestDespatchDay(), 1), 18, calendar);
    // Near days the checkout has closed to customers but a manager can still
    // choose (make today, despatch tomorrow) — Graeme, 2026-12-09.
    const overrideDeliveryDates = managerOverrideDeliveryDays(today, calendar, deliveryDates);
    // The same for 2-pack-only wholesale orders, still held to the 14:00
    // despatch cutoff (their earliest delivery).
    const wholesaleOverrideDeliveryDates = managerOverrideDeliveryDays(today, calendar, wholesaleDeliveryDates)
      .filter(d => d >= wholesaleEarliestDelivery);
    const plansByDate = await loadPlansByDate(addDays(today, -2), addDays(today, 25));

    const mapLine = (li: { id: number; title: string | null; variant_title: string | null; quantity: number }) => {
      const m = titleToRecipe.get((li.title ?? "").trim().toLowerCase()) ?? null;
      return {
        lineId: li.id,
        productTitle: li.title,
        variantTitle: li.variant_title,
        quantity: li.quantity,
        recipeId: m?.recipeId ?? null,
        recipeName: m?.recipeName ?? null,
      };
    };

    const queueOrders = orders
      // Processed = "production" AND a delivery date (lib/wholesale-order-tags.ts):
      // "production" alone (copied onto a draft order, #138553) must not hide it.
      .filter(o => !isProcessedOrder(o.tags))
      .flatMap(o => {
        const eightPackLines = (o.line_items ?? []).filter(is8PackLine);
        // An order qualifies if it contains 8-pack bags, OR it's tagged "wholesale".
        // Orders that are wholesale AND have 8-pack bags are treated as 8-pack orders;
        // the wholesale-only group is wholesale orders with NO 8-pack bags (2-packs etc).
        if (eightPackLines.length === 0 && !hasWholesaleTag(o.tags)) return [];
        const kind = eightPackLines.length > 0 ? ("eight_pack" as const) : ("wholesale_2pack" as const);
        // 8-pack orders list only their 8-pack lines (those drive the plan). Wholesale-only
        // orders list every line — they're tag-only, so we just show what's in the order.
        const sourceLines = kind === "eight_pack" ? eightPackLines : (o.line_items ?? []);
        return [{ o, kind, lines: sourceLines.map(mapLine) }];
      })
      .map(({ o, kind, lines }) => {
        const existingDateTag = firstDateTag(o.tags);
        // Customers often ask for a delivery day in the free-text order note
        // ("deliver Friday please", "for the 12th"). Scan it — relative words
        // resolve from the day the note was written, not from today — and
        // propose what it asks for when that's still a feasible delivery day.
        // The note itself rides along so the human confirming the date can
        // read exactly what was asked (Graeme, 2026-09-08).
        const note = (o.note ?? "").trim() || null;
        const createdDay = o.created_at ? londonDateString(new Date(o.created_at)) : today;
        const noteSuggestion = suggestDeliveryDateFromNote(note, createdDay, today);
        // A customer-requested date is respected only when it's still feasible
        // from now — otherwise we propose the kind's own default: 8-pack bags
        // get production + 2, tag-only wholesale gets the earliest despatchable
        // delivery. An explicit date tag (Zapiet / earlier processing) always
        // outranks a date read out of prose.
        const kindEarliest = kind === "wholesale_2pack" ? wholesaleEarliestDelivery : addDays(earliestProductionDate, 1);
        // A default that lands on a blackout slides to the next open day.
        const kindDefault = kind === "wholesale_2pack"
          ? firstOpenDayFrom(wholesaleEarliestDelivery, wholesaleDeliveryDates)
          : firstOpenDayFrom(defaultDeliveryDay(), deliveryDates);
        const feasible = (d: string | null | undefined): d is string =>
          !!d && isDeliveryDay(d) && d >= kindEarliest && isOpenDeliveryDate(d, calendar);
        const proposedDeliveryDate = feasible(existingDateTag)
          ? existingDateTag
          : feasible(noteSuggestion?.date)
            ? noteSuggestion!.date
            : kindDefault;
        const customerName = customerNameOf(o);
        return {
          orderId: o.id, name: o.name, customerName, tags: o.tags, kind, existingDateTag, proposedDeliveryDate, lines,
          // Goes on a supplier's van → the dialog asks for a collection day.
          localDelivery: isLocalDeliveryOrder(o.tags),
          note,
          noteSuggestedDate: noteSuggestion?.date ?? null,
          noteMatchedText: noteSuggestion?.matched ?? null,
        };
      })
      .sort((a, b) => (a.name < b.name ? 1 : -1)); // newest order name first

    // Keyed by DESPATCH date (= plan_date). UI: for delivery D, look up [D−1].
    const plansByDespatchDate: Record<string, PlanInfo> = {};
    for (const [date, p] of plansByDate) plansByDespatchDate[date] = p;

    const payload = {
      generatedAt: new Date().toISOString(),
      today,
      earliestProductionDate,
      deliveryDates,
      wholesaleDeliveryDates,
      overrideDeliveryDates,
      wholesaleOverrideDeliveryDates,
      // False when Zapiet's calendar couldn't be read, so its blackout days
      // couldn't be left out — the pop-up says so.
      blackoutsChecked,
      plansByDespatchDate,
      // Who takes local-delivery orders (suppliers with the box ticked).
      collectors,
      orders: queueOrders,
    };
    queueCache = { at: Date.now(), payload };
    res.json(payload);
  } catch (err) {
    console.error("[wholesale-bags] queue failed:", err);
    res.status(502).json({ error: err instanceof Error ? err.message : "Failed to load queue" });
  }
});

// ── POST /process — { orderId, deliveryDate, productionDate? } ──
// Adds bags to a plan + tags the order. productionDate (optional) picks WHICH
// plan gets the bags — it defaults to the despatch day (delivery − 1) but can
// be any earlier plan, so bags can be made days ahead of a delivery (Graeme,
// 2026-08: deliver the 13th, make on the 10th). The order tag is always the
// DELIVERY date, so despatch routing is untouched by the override.
/**
 * Tell the customer their scheduled delivery date (Graeme, 2026-09-15).
 * Wording is deliberately non-committal — "scheduled for delivery on", and
 * "we'll let you know if anything changes" — because we do not guarantee
 * delivery dates. Fire-and-forget: a mail failure never fails the
 * processing, it just logs loudly and reports emailed:false to the UI.
 */
async function emailDeliverySchedule(order: { name: string; email?: string | null; contact_email?: string | null; customer: { first_name: string; last_name?: string | null; email: string } | null }, deliveryDate: string): Promise<boolean> {
  const to = order.email ?? order.contact_email ?? order.customer?.email;
  if (!to) {
    console.warn(`[wholesale-bags] no customer email on ${order.name} — delivery-date email not sent`);
    return false;
  }
  const friendly = new Date(`${deliveryDate}T00:00:00`).toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long",
  });
  const firstName = greetingNameOf({ first: order.customer?.first_name, last: order.customer?.last_name }, "");
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const text = `${greeting}

Thanks for your order ${order.name}. It's in production and is scheduled for delivery on ${friendly}.

If anything changes with the schedule we'll let you know.

The Calzone Kitchen`;
  const html = `<p>${greeting}</p>
<p>Thanks for your order <strong>${order.name}</strong>. It's in production and is scheduled for delivery on <strong>${friendly}</strong>.</p>
<p>If anything changes with the schedule we'll let you know.</p>
<p>The Calzone Kitchen</p>`;
  try {
    await sendEmail({
      to,
      subject: `Your Calzone Kitchen order ${order.name} — scheduled for delivery ${friendly}`,
      text,
      html,
      fromName: "The Calzone Kitchen",
    });
    return true;
  } catch (err) {
    console.error(`[wholesale-bags] delivery-date email to ${to} for ${order.name} FAILED:`, err);
    return false;
  }
}

router.post("/process", async (req, res) => {
  const orderId = Number(req.body?.orderId);
  const deliveryDate = String(req.body?.deliveryDate ?? "");
  if (!Number.isFinite(orderId) || !DATE_TAG_RE.test(deliveryDate)) {
    res.status(400).json({ error: "Body must contain { orderId: number, deliveryDate: 'YYYY-MM-DD' }" });
    return;
  }
  if (!isDeliveryDay(deliveryDate)) {
    res.status(400).json({ error: "Delivery date must be a Tue–Sat" });
    return;
  }
  if (!(await deliveryDayAllowed(deliveryDate))) {
    res.status(400).json({ error: CLOSED_DAY_ERROR });
    return;
  }
  const rawProductionDate = req.body?.productionDate;
  if (rawProductionDate != null && rawProductionDate !== "" && !DATE_TAG_RE.test(String(rawProductionDate))) {
    res.status(400).json({ error: "productionDate must be YYYY-MM-DD when supplied" });
    return;
  }
  const requestedProductionDate: string | null =
    rawProductionDate != null && rawProductionDate !== "" ? String(rawProductionDate) : null;
  if (requestedProductionDate && requestedProductionDate > despatchDateFor(deliveryDate)) {
    res.status(400).json({ error: `Production day must be on or before the dispatch day (${despatchDateFor(deliveryDate)} for delivery ${deliveryDate}) — bags must exist before they ship.` });
    return;
  }
  // No more than three days ahead of delivery (Graeme, 2026-08): bags made
  // earlier than that arrive with too little life left. A Tuesday delivery
  // may also use the Friday before (10 Dec 2026) — earliestBagMakeDay.
  if (requestedProductionDate && requestedProductionDate < earliestBagMakeDay(deliveryDate)) {
    res.status(400).json({ error: `Production day can be at most 3 days before delivery (${earliestBagMakeDay(deliveryDate)} at the earliest for delivery ${deliveryDate}).` });
    return;
  }

  // Collection day for a local-delivery order (Graeme, 13 Nov 2026): absent
  // or "" = no collection. Checked before anything is written.
  const rawCollectionDate = req.body?.collectionDate;
  const collectionDate: string | null = rawCollectionDate != null && rawCollectionDate !== "" ? String(rawCollectionDate) : null;
  if (collectionDate) {
    if (!DATE_TAG_RE.test(collectionDate)) { res.status(400).json({ error: "collectionDate must be YYYY-MM-DD when supplied" }); return; }
    const problem = collectionDateProblem(collectionDate, deliveryDate, londonDateString());
    if (problem) { res.status(400).json({ error: problem }); return; }
  }
  const rawCollector = req.body?.collectorSupplierId;
  const collectorId = rawCollector != null && rawCollector !== "" ? Number(rawCollector) : null;
  if (collectorId != null && !(Number.isInteger(collectorId) && collectorId > 0)) {
    res.status(400).json({ error: "collectorSupplierId must be a supplier id" });
    return;
  }

  try {
    // Re-fetch live so we tag against current tags and current line items.
    const order = await getOrderById(orderId);
    if (!order) { res.status(404).json({ error: "Order not found" }); return; }
    if (isProcessedOrder(order.tags)) { res.status(409).json({ error: "Order is already processed (it has a delivery date and 'production')." }); return; }
    // Which supplier collects it — chosen in the dialog, else the first
    // ticked one. Only local-delivery orders get a collection.
    let collector: { id: number; name: string } | null = null;
    if (collectionDate && isLocalDeliveryOrder(order.tags)) {
      const collectors = await loadCollectors();
      collector = (collectorId != null ? collectors.find(c => c.id === collectorId) : collectors[0]) ?? null;
      if (!collector) {
        res.status(409).json({ error: "No supplier collects local deliveries — tick \"Their driver collects our local-delivery orders\" on the supplier (Suppliers → Ordering), or choose No collection." });
        return;
      }
    }
    const book = () => collector && collectionDate
      ? bookLocalDeliveryCollection(collector, collectionDate, { name: order.name, customerName: customerNameOf(order) })
      : Promise.resolve({ collection: null });

    const lines = (order.line_items ?? []).filter(is8PackLine);
    if (lines.length === 0) {
      // No 8-pack bags → this is a wholesale tag-only order. Just tag it with the
      // delivery date + production so it routes into the right despatch run. The 2-packs
      // already reach the plan via the normal order sync, so we make no plan changes and
      // don't require a plan to exist (per Graeme, 2026-06).
      if (!hasWholesaleTag(order.tags)) {
        res.status(409).json({ error: "Order has no eight-pack bag lines and is not tagged wholesale." });
        return;
      }
      // 14:00 rule: the delivery's despatch day (delivery − 1) must still be
      // reachable — despatch closes at 2 p.m., so an order processed after
      // that can't go out until tomorrow.
      if (despatchDateFor(deliveryDate) < earliestDespatchDay()) {
        res.status(409).json({
          error: `Too late to dispatch for delivery ${deliveryDate} — dispatch closes at ${DESPATCH_CUTOFF}, so the earliest delivery is now ${earliestTagOnlyDeliveryDay()}.`,
        });
        return;
      }
      let updatedTags: string;
      try {
        updatedTags = await addTagsToOrder(orderId, order.tags, [deliveryDate, PRODUCTION_TAG]);
      } catch (err) {
        res.status(502).json({ error: `Failed to tag Shopify order — no changes made, safe to retry. (${err instanceof Error ? err.message : String(err)})` });
        return;
      }
      queueCache = null; // reflect the change on the next poll
      const booked = await book();
      const emailed = await emailDeliverySchedule(order, deliveryDate);
      res.json({ ok: true, orderId, deliveryDate, tagOnly: true, tags: updatedTags, added: [], emailed, ...booked });
      return;
    }

    const despatchDate = despatchDateFor(deliveryDate);
    // The plan that gets the bags: the override when given, else the despatch day.
    const productionDate = requestedProductionDate ?? despatchDate;
    // 7 a.m. rule: after the cutoff the DEFAULT production day is tomorrow,
    // but today can still be chosen by hand (Graeme, 2026-12-09). Only past
    // days are refused.
    const earliestAllowed = earliestSelectableProductionDay();
    if (productionDate < earliestAllowed) {
      res.status(409).json({
        error: `Too late to add bags to the ${productionDate} plan — that day has passed. Choose today (${earliestAllowed}) or a later production day.`,
        despatchDate,
        productionDate,
      });
      return;
    }
    const plan = (await loadPlansByDate(productionDate, productionDate)).get(productionDate);
    if (!plan) {
      res.status(409).json({
        error: productionDate === despatchDate
          ? `No production plan exists for ${despatchDate} (despatch day for delivery ${deliveryDate}).`
          : `No production plan exists for ${productionDate} (chosen production day).`,
        despatchDate,
        productionDate,
      });
      return;
    }

    const titleToRecipe = await loadTitleToRecipe();
    const planRecipes = new Set(plan.recipeIds);
    const resolved: Array<{ recipeId: number; recipeName: string; quantity: number }> = [];
    const unmappedProducts: string[] = [];
    const recipesNotOnPlan: string[] = [];
    for (const li of lines) {
      const m = titleToRecipe.get((li.title ?? "").trim().toLowerCase());
      if (!m) { unmappedProducts.push(li.title ?? "(untitled)"); continue; }
      if (!planRecipes.has(m.recipeId)) { recipesNotOnPlan.push(m.recipeName); continue; }
      resolved.push({ recipeId: m.recipeId, recipeName: m.recipeName, quantity: li.quantity || 0 });
    }
    if (unmappedProducts.length || recipesNotOnPlan.length) {
      res.status(409).json({
        error: "Cannot process this order onto the target plan.",
        unmappedProducts,
        recipesNotOnPlan,
        despatchDate,
        planDate: plan.planDate,
      });
      return;
    }

    // 1) Tag first. If this fails nothing else has changed → safe to retry.
    let updatedTags: string;
    try {
      updatedTags = await addTagsToOrder(orderId, order.tags, [deliveryDate, PRODUCTION_TAG]);
    } catch (err) {
      res.status(502).json({ error: `Failed to tag Shopify order — no changes made, safe to retry. (${err instanceof Error ? err.message : String(err)})` });
      return;
    }

    // 2) Add bags to the plan (reuses the eight_pack_bag_count field). Group by
    //    recipe so duplicate lines sum. An under-add here is caught at packing by
    //    the existing "short on the pack" warning; a double-add is prevented by
    //    the production-tag guard above on any retry.
    const byRecipe = new Map<number, number>();
    for (const r of resolved) byRecipe.set(r.recipeId, (byRecipe.get(r.recipeId) ?? 0) + r.quantity);
    const added: Array<{ recipeId: number; recipeName: string; bagsAdded: number }> = [];
    const failedToAdd: string[] = [];
    for (const [recipeId, qty] of byRecipe) {
      if (qty <= 0) continue;
      const recipeName = resolved.find(r => r.recipeId === recipeId)?.recipeName ?? String(recipeId);
      try {
        await db.execute(sql`
          UPDATE production_plan_items
          SET eight_pack_bag_count = eight_pack_bag_count + ${qty}
          WHERE plan_id = ${plan.planId} AND recipe_id = ${recipeId}
        `);
        added.push({ recipeId, recipeName, bagsAdded: qty });
      } catch (err) {
        console.error(`[wholesale-bags] failed adding ${qty} bags for recipe ${recipeId} on plan ${plan.planId}:`, err);
        failedToAdd.push(recipeName);
      }
    }

    queueCache = null; // reflect the change on the next poll
    const booked = await book();
    const emailed = await emailDeliverySchedule(order, deliveryDate);
    if (failedToAdd.length) {
      res.status(207).json({
        warning: "Order tagged, but some bags couldn't be added — add these manually on the production overview.",
        orderId, deliveryDate, despatchDate, productionDate, planId: plan.planId, tags: updatedTags, added, failedToAdd, emailed, ...booked,
      });
      return;
    }
    res.json({ ok: true, orderId, deliveryDate, despatchDate, productionDate, planId: plan.planId, tags: updatedTags, added, emailed, ...booked });
  } catch (err) {
    console.error("[wholesale-bags] process failed:", err);
    res.status(502).json({ error: err instanceof Error ? err.message : "Failed to process order" });
  }
});

// ── Queue an 8-pack order for a make-day with no plan yet (Graeme, 22 Nov
// 2026) ─────────────────────────────────────────────────────────────────────
// Same checks and the same tags as Process; the bags wait in
// queued_bag_orders and go on that day's plan the moment it exists
// (services/queued-bags.ts). The queue row is written BEFORE the order is
// tagged, and removed if tagging fails — so an order can never be tagged
// (and drop off this list) without its bags waiting for the plan.

const queueBody = z.object({
  orderId: z.number().int().positive(),
  deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  productionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  collectionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().or(z.literal("")),
  collectorSupplierId: z.number().int().positive().nullish(),
});

router.post("/queue-order", validate(queueBody), async (req, res) => {
  const b = req.body as z.infer<typeof queueBody>;
  const deliveryDate = b.deliveryDate;
  if (!isDeliveryDay(deliveryDate)) { res.status(400).json({ error: "Delivery date must be a Tue–Sat" }); return; }
  if (!(await deliveryDayAllowed(deliveryDate))) { res.status(400).json({ error: CLOSED_DAY_ERROR }); return; }
  const despatchDate = despatchDateFor(deliveryDate);
  const productionDate = b.productionDate || despatchDate;
  if (productionDate > despatchDate) {
    res.status(400).json({ error: `Production day must be on or before the dispatch day (${despatchDate} for delivery ${deliveryDate}).` });
    return;
  }
  if (productionDate < earliestBagMakeDay(deliveryDate)) {
    res.status(400).json({ error: `Production day can be at most 3 days before delivery (${earliestBagMakeDay(deliveryDate)} at the earliest).` });
    return;
  }
  const earliestAllowed = earliestSelectableProductionDay();
  if (productionDate < earliestAllowed) {
    res.status(409).json({ error: `Too late to make on ${productionDate} — the earliest production day is ${earliestAllowed}.` });
    return;
  }
  const collectionDate = b.collectionDate ? b.collectionDate : null;
  if (collectionDate) {
    const problem = collectionDateProblem(collectionDate, deliveryDate, londonDateString());
    if (problem) { res.status(400).json({ error: problem }); return; }
  }

  try {
    const order = await getOrderById(b.orderId);
    if (!order) { res.status(404).json({ error: "Order not found" }); return; }
    if (isProcessedOrder(order.tags)) { res.status(409).json({ error: "Order is already processed (it has a delivery date and 'production')." }); return; }
    const lines = (order.line_items ?? []).filter(is8PackLine);
    if (lines.length === 0) { res.status(409).json({ error: "This order has no 8-pack bags — process it instead (it doesn't need a plan)." }); return; }
    if ((await loadPlansByDate(productionDate, productionDate)).get(productionDate)) {
      res.status(409).json({ error: `There's already a plan for ${productionDate} — use Process.` });
      return;
    }
    const titleToRecipe = await loadTitleToRecipe();
    const queued: Array<{ recipeId: number; recipeName: string; bags: number }> = [];
    const unmappedProducts: string[] = [];
    for (const li of lines) {
      const m = titleToRecipe.get((li.title ?? "").trim().toLowerCase());
      if (!m) { unmappedProducts.push(li.title ?? "(untitled)"); continue; }
      queued.push({ recipeId: m.recipeId, recipeName: m.recipeName, bags: li.quantity || 0 });
    }
    if (unmappedProducts.length) { res.status(409).json({ error: "Cannot queue this order.", unmappedProducts }); return; }

    let collector: { id: number; name: string } | null = null;
    if (collectionDate && isLocalDeliveryOrder(order.tags)) {
      const collectors = await loadCollectors();
      collector = (b.collectorSupplierId != null ? collectors.find(c => c.id === b.collectorSupplierId) : collectors[0]) ?? null;
      if (!collector) {
        res.status(409).json({ error: "No supplier collects local deliveries — tick \"Their driver collects our local-delivery orders\" on the supplier, or choose No collection." });
        return;
      }
    }

    // 1) The bags wait first…
    const me = req.session.userId ?? null;
    const who = me ? (await db.execute<{ name: string }>(sql`SELECT name FROM app_users WHERE id = ${me}`)).rows[0]?.name ?? null : null;
    let queueId: number;
    try {
      const ins = await db.execute<{ id: number }>(sql`
        INSERT INTO queued_bag_orders (shopify_order_id, order_name, customer_name, delivery_date, production_date, lines, queued_by, queued_by_name, problem)
        VALUES (${b.orderId}, ${order.name}, ${customerNameOf(order) || null}, ${deliveryDate}, ${productionDate}, ${JSON.stringify(queued)}::jsonb, ${me}, ${who},
                ${`No production plan for ${productionDate} yet`})
        RETURNING id
      `);
      queueId = ins.rows[0].id;
    } catch (err) {
      const dup = err && typeof err === "object" && "code" in err && (err as { code: string }).code === "23505";
      res.status(dup ? 409 : 502).json({ error: dup ? "This order is already queued." : "Couldn't queue it — nothing was changed, safe to retry." });
      return;
    }
    // 2) …then the order is tagged exactly as Process tags it. If that fails
    //    the queue row goes, so nothing is half-done.
    let updatedTags: string;
    try {
      updatedTags = await addTagsToOrder(b.orderId, order.tags, [deliveryDate, PRODUCTION_TAG]);
    } catch (err) {
      await db.execute(sql`DELETE FROM queued_bag_orders WHERE id = ${queueId}`);
      res.status(502).json({ error: `Failed to tag Shopify order — no changes made, safe to retry. (${err instanceof Error ? err.message : String(err)})` });
      return;
    }
    queueCache = null;
    const booked = collector && collectionDate
      ? await bookLocalDeliveryCollection(collector, collectionDate, { name: order.name, customerName: customerNameOf(order) })
      : { collection: null };
    const emailed = await emailDeliverySchedule(order, deliveryDate);
    // A plan might have been made in the meantime.
    await applyQueuedBags(productionDate);
    res.json({ ok: true, queued: true, queueId, orderId: b.orderId, deliveryDate, productionDate, tags: updatedTags, lines: queued, emailed, ...booked });
  } catch (err) {
    console.error("[wholesale-bags] queue failed:", err);
    res.status(502).json({ error: err instanceof Error ? err.message : "Failed to queue order" });
  }
});

/** Queued orders still waiting for their plan (and, with ?all=1, those already on one). */
router.get("/queued", async (req, res) => {
  try {
    res.json({ queued: await listQueuedBagOrders({ includeApplied: req.query.all === "1", productionDate: typeof req.query.date === "string" ? req.query.date : undefined }) });
  } catch (err) {
    console.error("[wholesale-bags] queued list failed:", err);
    res.status(500).json({ error: "Couldn't load the queued orders" });
  }
});

/** Take a queued order back out: its delivery-date and production tags come
 *  off so it's back on the list to process. Only while its bags aren't on a plan. */
router.post("/queued/:id/cancel", validate(z.object({}).passthrough()), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(404).json({ error: "Not found" }); return; }
  try {
    const rows = await db.execute<{ shopify_order_id: string; delivery_date: string }>(sql`
      SELECT shopify_order_id, to_char(delivery_date, 'YYYY-MM-DD') AS delivery_date FROM queued_bag_orders
       WHERE id = ${id} AND status = 'queued'
    `);
    const row = rows.rows[0];
    if (!row) { res.status(409).json({ error: "It's already on a plan — change the bags on the plan instead." }); return; }
    const order = await getOrderById(Number(row.shopify_order_id));
    if (order) {
      let tags = order.tags;
      tags = (await removeTagFromOrder(order.id, tags, row.delivery_date)) ?? tags;
      await removeTagFromOrder(order.id, tags, PRODUCTION_TAG);
    }
    await db.execute(sql`UPDATE queued_bag_orders SET status = 'cancelled', cancelled_at = NOW() WHERE id = ${id} AND status = 'queued'`);
    queueCache = null;
    res.json({ ok: true });
  } catch (err) {
    console.error("[wholesale-bags] cancel queued failed:", err);
    res.status(502).json({ error: "Couldn't take it out of the queue — try again." });
  }
});

export default router;
