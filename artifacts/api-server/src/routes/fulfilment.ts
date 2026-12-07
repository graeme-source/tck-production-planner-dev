import type { AddressLoss } from "../lib/apc-address-loss";
import { Router, type Request, type Response, type NextFunction } from "express";
import { db, skuLocationsTable, variantLocationsTable, skuBarcodesTable, appSettingsTable, usersTable, shopifyFulfilmentTrackingTable, apcConsignmentsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { postcodeServiceFor, postcodeServiceView, postcodeRefusalAdvice } from "../services/apc-postinfo";
import { rescheduleDateWarnings } from "../services/apc-postcode-overrides";
import { loadPostcodeContext } from "../lib/apc-postcode-context";
import { recordBookingRun, rescheduleRulesForOrder, appendIssueAction, type RescheduleRules } from "../lib/apc-booking-issues-db";
import { recordFridayAction } from "../lib/friday-dispatch-check-db";
import { loadOwnership, reconcileBarcodes, scanQueueBarcodes } from "../lib/barcode-store";
import { MANUAL_TICK_KEY, isManualTickEnabled, checkPackedLines } from "../lib/packing-barcode-gate";
import { removeTagFromOrder, shopifyAdminOrderUrl, shopifyAdminOrderBase, getUnfulfilledOrdersByTag, getOrdersByTag, getOrdersByTagIncludingCancelled, getRecentUnfulfilledOrders, fulfillOrder, getProductsByTag, findOrderByName, addTagToOrder, replaceTagOnOrder, getOrderById, shopifyGraphQL, getOrderForReschedule, updateOrderTagsAndAttributes, type ShopifyOrder, type ShopifyLineItem } from "../services/shopify";
import { nextAvailableDeliveryDate, deliveryDateChoices, isSaturdayDate, rescheduleTags, withDeliveryDate, friendlyDate, firstNameOf, greetingNameOf, toZapietDate } from "../lib/order-reschedule";
import { rescheduleEmailFor, CUSTOMER_EMAIL_BCC } from "../lib/apc-issue-emails";
import { validate } from "../middleware/validate";
import { requireFeature, userCan } from "../lib/feature-access";
import { batchBookNeedsFixPermission, FIX_PERMISSION_MESSAGE } from "../lib/apc-batch-book-access";
import { bookingBusyMessage } from "../lib/apc-booking-run";
import { acquireBookingRun, currentBookingRun } from "../services/apc-booking-run";
import { sendEmail } from "../lib/email";
import { createShipment, addParcel, cancelShipment, fetchLabel, isConfigured as isApcConfigured, trainingCredentialsConfigured, APC_TRAINING_BASE, checkPostcodeService, lookupOrderByReference, lookupOrdersByReference, lookupOrderByWaybill, parseApcBarcode, waybillCore, apcTrackingUrl, type ApcOrderLookup } from "../services/apc";
import { decrementFridgeForShopifyOrder } from "../lib/inventory-sync";
import { boxSizeCategory, declaredParcelWeightKg, isLargeBox } from "../lib/parcel-weight";
import { loadLargeBoxThresholdGrams } from "../lib/box-size-threshold";
import { APC_NO_SERVICE_TAG, isNoServiceFailure, isDataFixableFailure } from "../lib/apc-failure-tags";
import { settledOrders } from "../lib/order-age";
import { dispatchProgressForTag } from "../services/dispatch-progress";
import { hasSomethingToPack } from "../lib/packable-order";
import { isDispatchTagged, isCollectionOrder, isLocalDeliveryTag, isPartOfDespatchWave, isCancelledOrder, bulkTagCandidates, packQueueOrders, cancelledOrderMessage } from "../lib/dispatch-tag";
import { sql } from "drizzle-orm";
import { resolveRole, requireFulfilmentAccess } from "../lib/fulfilment-access";
import { trackFulfilAttempt } from "../lib/fulfil-attempts";
import { reusableConsignmentFor, reusableConsignmentsFor, peekReusableConsignment, reuseContext, liveStatusOf, markCancelledInApc, staleProblemForWaybill, collectionDateForInsert, supersedeOrderConsignments, refreshTodaysTrackingInBackground } from "../lib/apc-consignment-ledger";
import { trackingFallbackNotice } from "../lib/apc-tracking-cache";
import { waybillSendDate, friendlyIsoDate } from "../lib/apc-consignment-reuse";
import { londonDateString, londonDayStartUtc, addDaysToDateString } from "../lib/london-time";
import { loadDeliveryCalendar } from "../lib/next-delivery-calendar";
import { isOpenDeliveryDate } from "../lib/next-delivery-after-weekend";
import { chooseDayLinkExpiry, rescheduleLinkFor } from "../lib/cs-agent-links";
import { DISPATCH_PATHS, DISPUTE_ON_DEMAND_MIN_AGE_MS, isHeldForChargeback, type DispatchPath, type DispatchRefusalCode } from "../lib/order-disputes";
import { checkDispatch, ensureFreshDisputes, loadOpenDisputes, orderIdForWaybill, DispatchHeldError, disputeListState } from "../lib/order-disputes-store";

const router = Router();

// ── Chargeback holds (Graeme, 19 Oct 2026; Objective D) ──────────────────
// An order with an open Shopify Payments dispute must never be labelled,
// booked, fulfilled or have tracking pushed. Every despatch route below
// calls refuseIfChargeback with its own key from DISPATCH_PATHS (the test
// in lib/order-disputes.test.ts fails if one stops doing so).

// The same gate refuses CANCELLED orders (Graeme, 21 Oct 2026: #137271 was
// cancelled on 16 Oct and still got tagged and booked). Pass the order's
// cancelled_at when the route has fetched it; otherwise the gate asks Shopify.

/** The 409 body for a refused despatch — chargeback or cancellation. */
function heldBody(d: { message: string; code: DispatchRefusalCode; labels: string[] }) {
  return d.code === "ORDER_CANCELLED"
    ? { error: d.message, code: d.code, cancelled: true }
    : { error: d.message, code: d.code, chargeback: true, disputes: d.labels };
}

/** Sends a 409 and returns true when the order is held (chargeback) or cancelled. */
async function refuseIfChargeback(
  res: Response,
  path: DispatchPath,
  ref: { orderId?: number | null; orderName?: string | null; tags?: string | null; cancelledAt?: string | null },
): Promise<boolean> {
  const decision = await checkDispatch({ ...ref, mode: DISPATCH_PATHS[path] });
  if (decision.allowed) return false;
  res.status(409).json(heldBody(decision));
  return true;
}

/** Same, for routes that only know the waybill — resolved via our ledger.
 *  A waybill we have no record of (hand-raised, never scanned) passes:
 *  its order is gated where it is completed. */
async function refuseIfChargebackWaybill(res: Response, path: DispatchPath, waybill: string): Promise<boolean> {
  const { orderId, orderName } = await orderIdForWaybill(waybill);
  if (!orderId && !orderName) return false;
  return refuseIfChargeback(res, path, { orderId, orderName });
}

/** Order ids currently held, after an on-demand refresh of the list when it
 *  is more than a couple of minutes old. Queue filters + batch loops use this
 *  (one Shopify call per request, not one per order). */
async function heldOrderIdSet(_forPath?: DispatchPath): Promise<Set<number>> {
  await ensureFreshDisputes(DISPUTE_ON_DEMAND_MIN_AGE_MS);
  return new Set((await loadOpenDisputes()).keys());
}

/** Who is booking — recorded against each consignment so the end-of-day
 *  report can say who raised what. */
async function resolveUserName(req: Request): Promise<string> {
  if (!req.session.userId) return "unknown";
  const [user] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, req.session.userId));
  return user?.name ?? `user ${req.session.userId}`;
}

async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const role = await resolveRole(req);
  if (role === "admin") { next(); return; }
  res.status(403).json({ error: "Admin access required" });
}


/**
 * Manager or admin, regardless of the /fulfilment page permission.
 *
 * PACKING is open to viewers — that is the whole point of the page permission,
 * and the kitchen team are viewers. But two things on this page are not
 * packing:
 *
 *   * booking consignments — every one is a real, billable courier booking
 *   * rescheduling an order — rewrites a live customer order's tags and
 *     delivery date, and sends that customer an email
 *
 * Neither should be reachable by the eleven viewers who need the page to pack
 * (Graeme, 2026-08-21). The page permission stays where it is; these specific
 * endpoints sit above it.
 */
// Rescheduling and other booking fixes are manager-and-up by default, or the
// "Fix APC booking problems" grant (was "Book APC labels"; Graeme, 2026-09-09).
// Booking itself is open to everyone on the packing page since 9 Nov 2026.
// requireFeature = role clears manager OR the grant.
const requireManagerForCourierActions = requireFeature("ability.book_apc_labels");

async function getAppSetting(key: string): Promise<string | null> {
  const [row] = await db.select().from(appSettingsTable).where(eq(appSettingsTable.key, key));
  return row?.value ?? null;
}

/**
 * Courier integration mode.
 *
 *   "off"       — no courier integration; Shopify is fulfilled without tracking
 *   "reconcile" — consignments are raised BY HAND in Hypaship (bulk CSV) with
 *                 the Shopify order name as the reference. The app looks the
 *                 consignment up, makes the packer scan the printed label to
 *                 prove it's the right one, then writes that waybill to
 *                 Shopify. No consignments are booked and no labels printed.
 *   "full"      — the app books consignments and prints labels via the API.
 *
 * Falls back to the legacy apc_enabled boolean when apc_mode is unset, so an
 * environment that hasn't run the seed keeps its existing behaviour.
 */
export type ApcMode = "off" | "reconcile" | "full";

/** Stamp the ledger row once Shopify has actually accepted the tracking
 *  number. Never throws — a bookkeeping failure must not fail a fulfilment
 *  that already succeeded. A no-op in "full" mode, where the waybill came
 *  from createShipment and was never scanned into the ledger. */
async function markConsignmentPushed(waybill: string): Promise<void> {
  try {
    await db
      .update(apcConsignmentsTable)
      .set({ pushedToShopifyAt: new Date() })
      .where(eq(apcConsignmentsTable.waybill, waybill));
  } catch (err) {
    console.warn(`[Fulfilment] could not mark consignment ${waybill} pushed:`, err instanceof Error ? err.message : err);
  }
}

async function getApcMode(): Promise<ApcMode> {
  const mode = await getAppSetting("apc_mode");
  if (mode === "off" || mode === "reconcile" || mode === "full") return mode;
  const legacy = await getAppSetting("apc_enabled");
  return legacy === "false" ? "off" : "full";
}

/** Is this a large box? Weight decides; the tag can only promote to large.
 *  See lib/parcel-weight.ts — a mis-tagged big parcel on a light service can
 *  be refused at the depot, which costs the whole order. */
function isLargeBoxOrder(order: ShopifyOrder, weightThresholdG: number): boolean {
  return isLargeBox(order.tags, order.total_weight, weightThresholdG);
}

/** The weight we declare to APC. Capped on the light services — see
 *  lib/parcel-weight.ts for why the Shopify figure can't be sent as-is. */
function declaredWeightFor(
  order: ShopifyOrder,
  serviceCode: string,
  codes: { smallWeekday: string; largeWeekday: string; smallFriday: string; largeFriday: string },
): number {
  return declaredParcelWeightKg(
    order.total_weight,
    serviceCode,
    [codes.smallWeekday, codes.smallFriday],
    [codes.largeWeekday, codes.largeFriday],
  );
}

function pickServiceCode(
  order: ShopifyOrder,
  codes: { smallWeekday: string; largeWeekday: string; smallFriday: string; largeFriday: string },
  weightThresholdG: number,
  deliveryDate?: Date,
): string {
  const tags = order.tags.split(",").map(t => t.trim().toLowerCase());
  const isLargeBox = isLargeBoxOrder(order, weightThresholdG);

  // Service code is chosen by DISPATCH day, not delivery day. The date tag
  // we receive is the delivery date; with overnight courier the parcel
  // leaves us the day before. APC charges a premium "Friday/weekend"
  // service when the parcel sits over the weekend in transit — which
  // happens only when DISPATCH day is Friday (Sat delivery) or, in edge
  // cases, Sat/Sun (Mon delivery routes).
  //   Dispatch Mon–Thu → delivery Tue–Fri → weekday codes
  //   Dispatch Fri/Sat/Sun → weekend codes
  const delivery = deliveryDate ?? new Date();
  const dispatch = new Date(delivery);
  dispatch.setDate(dispatch.getDate() - 1);
  const dispatchDow = dispatch.getDay();
  const isWeekendDispatch = tags.includes("friday-delivery") || dispatchDow === 5 || dispatchDow === 6 || dispatchDow === 0;

  if (isLargeBox && isWeekendDispatch) return codes.largeFriday;
  if (isLargeBox) return codes.largeWeekday;
  if (isWeekendDispatch) return codes.smallFriday;
  return codes.smallWeekday;
}

/* "Does this order already have a consignment?" lives in
 * lib/apc-consignment-ledger.ts (reusableConsignmentFor) since incident
 * #136845 (19 Oct 2026): an existing consignment is reused only when it is
 * for TODAY's collection, for the order's current delivery date, not
 * cancelled or superseded, and APC's tracking doesn't say it's dead. */

/** A waybill APC holds under this order's reference that our ledger has
 *  never seen, and that is for today's collection. Older ones (an earlier
 *  delivery date, a cancelled re-raise) are never a reason not to book. */
function todaysUnseenConsignment<T extends { waybill: string | null }>(matches: T[], known: Set<string>): T | undefined {
  const today = londonDateString();
  return matches.find(c => c.waybill && !known.has(c.waybill) && waybillSendDate(c.waybill) === today);
}

/** Shown on the packing screen's shipment panel (it already lists
 *  warnings): the old booking was not reused, so any old label must go. */
function oldBookingWarning(old: { waybill: string; message: string } | null): string | null {
  return old ? `${old.message} Bin any old APC label for this order — only today's label may go on the box.` : null;
}

/** Reconcile mode: APC's consignments for a reference, cut down to the ones
 *  that may go on a box TODAY — today's send date, and not something our
 *  ledger has marked cancelled or replaced. `ignored` explains a 404. */
async function todaysReconcileMatches<T extends { waybill: string | null }>(all: T[]): Promise<{ matches: T[]; ignored: T[] }> {
  const today = londonDateString();
  const waybills = all.map(m => m.waybill).filter((w): w is string => !!w);
  const retired = new Set<string>();
  if (waybills.length) {
    const r = await db.execute<{ waybill: string }>(sql`
      SELECT waybill FROM apc_consignments
      WHERE waybill IN (${sql.join(waybills.map(w => sql`${w}`), sql`, `)})
        AND (cancelled_at IS NOT NULL OR superseded_at IS NOT NULL)
    `);
    for (const row of r.rows) retired.add(String(row.waybill));
  }
  const ok = (m: T) => {
    if (!m.waybill || retired.has(m.waybill)) return false;
    const sent = waybillSendDate(m.waybill);
    return sent === null || sent === today;
  };
  return { matches: all.filter(ok), ignored: all.filter(m => !ok(m)) };
}

function ignoredNote(ignored: Array<{ waybill: string | null }>): string {
  if (!ignored.length) return "";
  const list = ignored.slice(0, 3).map(m => `${m.waybill} (${friendlyIsoDate(waybillSendDate(m.waybill))})`).join(", ");
  return ` APC only holds older or cancelled bookings for it: ${list} — those can't be used today.`;
}

/** The print / push guard as an HTTP answer. Returns true when it has
 *  already responded (409) — the waybill is not today's live booking. */
async function refuseStaleWaybill(res: Response, waybill: string | null | undefined): Promise<boolean> {
  if (!waybill) return false;
  let problem: string | null = null;
  try {
    problem = await staleProblemForWaybill(waybill);
  } catch (err) {
    // A ledger read failure must not stop packing — the guard is a backstop.
    console.warn(`[Fulfilment] stale-waybill check failed for ${waybill}:`, err instanceof Error ? err.message : err);
  }
  if (!problem) return false;
  console.warn(`[Fulfilment] refused stale waybill ${waybill}: ${problem}`);
  res.status(409).json({ error: problem, code: "STALE_CONSIGNMENT", waybill });
  return true;
}

/** Every waybill we already know about for an order, cancelled or not.
 *
 *  Used to stop the APC-side duplicate check resurrecting a consignment we
 *  have deliberately marked dead: APC's lookup still returns cancelled
 *  consignments (it has no status field at all), so "found at APC" only
 *  means "reuse this" when it is a consignment we have never seen — one
 *  raised by hand in Hypaship, say. Anything already in our ledger has
 *  already been judged. */
async function knownWaybillsFor(orderId: number): Promise<Set<string>> {
  const rows = await db.execute<{ waybill: string }>(sql`
    SELECT waybill FROM apc_consignments WHERE shopify_order_id = ${orderId}
  `);
  return new Set(rows.rows.map(r => String(r.waybill)));
}

/** Record a booking the moment APC accepts it. Losing this row is the one
 *  failure that could let the same order be booked twice, so a failure here
 *  is logged loudly and reported back to the caller. */
async function recordConsignment(params: {
  waybill: string;
  reference: string;
  orderId: number;
  orderName: string;
  postcode: string | null;
  trackingUrl: string | null;
  serviceCode: string;
  dispatchTag: string;
  bookedBy: string;
}): Promise<string | null> {
  try {
    await db.execute(sql`
      INSERT INTO apc_consignments
        (waybill, reference, booking_reference, shopify_order_id, shopify_order_name,
         consignee_postcode, tracking_url, service_code, dispatch_tag, booked_by, collection_date)
      VALUES
        (${params.waybill}, ${params.orderName}, ${params.reference}, ${params.orderId}, ${params.orderName},
         ${params.postcode}, ${params.trackingUrl}, ${params.serviceCode}, ${params.dispatchTag}, ${params.bookedBy},
         ${collectionDateForInsert(params.waybill)})
      ON CONFLICT DO NOTHING
    `);
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] CRITICAL: consignment ${params.waybill} booked for ${params.orderName} but NOT recorded:`, msg);
    return msg;
  }
}

async function validateOrderPostcode(
  order: ShopifyOrder,
  dispatchTag: string,
): Promise<{ available: boolean; reason?: string; serviceCode: string }> {
  if (!order.shipping_address?.zip) {
    const reason = "Order has no postcode";
    await db.execute(sql`
      INSERT INTO postcode_validations (shopify_order_id, postcode, service_code, available, reason, checked_at, dispatch_tag)
      VALUES (${order.id}, ${"MISSING"}, ${"N/A"}, ${false}, ${reason}, NOW(), ${dispatchTag})
      ON CONFLICT (shopify_order_id, service_code)
      DO UPDATE SET available = ${false}, reason = ${reason}, checked_at = NOW(), dispatch_tag = ${dispatchTag}
    `);
    return { available: false, reason, serviceCode: "N/A" };
  }

  const [smallWeekday, largeWeekday, smallFriday, largeFriday, weightThreshStr, testModeSetting] = await Promise.all([
    getAppSetting("apc_service_code_small_weekday"),
    getAppSetting("apc_service_code_large_weekday"),
    getAppSetting("apc_service_code_small_friday"),
    getAppSetting("apc_service_code_large_friday"),
    getAppSetting("apc_weight_threshold_grams"),
    getAppSetting("apc_test_mode"),
  ]);

  if (!smallWeekday || !largeWeekday || !smallFriday || !largeFriday) {
    return { available: true, serviceCode: "" };
  }

  // ALWAYS validate against APC production — the purpose of validation is
  // to check real-world postcode coverage before uploading consignments to
  // the production system. The training environment has different coverage
  // data and produced false positives (e.g. KY11 2NS passed training but
  // failed production for WL16). Test mode only gates shipment creation.
  const apiBase = undefined; // = APC production
  const dispatchDate = dispatchTag.match(/^\d{4}-\d{2}-\d{2}$/) ? new Date(dispatchTag) : new Date();
  const weightThresholdG = Number(weightThreshStr) || 1000;

  const serviceCode = pickServiceCode(
    order,
    { smallWeekday, largeWeekday, smallFriday, largeFriday },
    weightThresholdG,
    dispatchDate,
  );

  // OFF by default (Graeme, 2026-08-20). Two reasons:
  //
  // 1. It cannot work here. checkPostcodeService ignores the apiBase above and
  //    is hardwired to the TRAINING server, and this account has no training
  //    credentials — so it sends production credentials to training and gets
  //    "Authentication Failed … (100019)" every single time. Every order on
  //    the despatch screen produced a "Check failed:" row and a log line.
  //
  // 2. It is redundant for how the kitchen actually works. Consignments are
  //    bulk-uploaded to APC each morning from a Shopify CSV, and APC validates
  //    postcode and service AT UPLOAD — a bad combination is rejected there,
  //    hours before anyone reaches the packing bench.
  //
  // Not repointed at production on purpose: this check validates by POSTing a
  // real booking and cancelling it, so on production it would raise and cancel
  // a live consignment per postcode per morning (~80/day).
  //
  // Set app_settings key `apc_postcode_check` to 'true' to turn it back on
  // without a deploy.
  const postcodeCheckEnabled = (await getAppSetting("apc_postcode_check")) === "true";
  if (!postcodeCheckEnabled) {
    return { available: true, serviceCode };
  }

  try {
    const result = await checkPostcodeService(order.shipping_address.zip, serviceCode, apiBase);

    await db.execute(sql`
      INSERT INTO postcode_validations (shopify_order_id, postcode, service_code, available, reason, checked_at, dispatch_tag)
      VALUES (${order.id}, ${order.shipping_address.zip}, ${serviceCode}, ${result.available}, ${result.reason ?? null}, NOW(), ${dispatchTag})
      ON CONFLICT (shopify_order_id, service_code)
      DO UPDATE SET available = ${result.available}, reason = ${result.reason ?? null}, checked_at = NOW(), dispatch_tag = ${dispatchTag}
    `);

    return { ...result, serviceCode };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] postcode check FAILED for order ${order.name} (${order.shipping_address.zip}, ${serviceCode}):`, msg);
    // SAFETY: failed checks must NOT silently pass. Previously this
    // returned available:true which hid credential/network failures
    // behind a green banner. Now surfaces the error so the user knows
    // something went wrong.
    const reason = `Check failed: ${msg}`.slice(0, 500);
    // Persisted so the queue's amber "APC check unavailable" chip survives
    // a reload — without a row the outage is invisible after the tagging
    // toast is gone. The "Check failed:" prefix is what keeps this row
    // advisory: the queue renders it amber, and the /shipments postcode
    // block explicitly skips these rows.
    try {
      await db.execute(sql`
        INSERT INTO postcode_validations (shopify_order_id, postcode, service_code, available, reason, checked_at, dispatch_tag)
        VALUES (${order.id}, ${order.shipping_address.zip}, ${serviceCode}, ${false}, ${reason}, NOW(), ${dispatchTag})
        ON CONFLICT (shopify_order_id, service_code)
        DO UPDATE SET available = ${false}, reason = ${reason}, checked_at = NOW(), dispatch_tag = ${dispatchTag}
      `);
    } catch (dbErr) {
      console.warn(`[Fulfilment] could not record check-failed row for ${order.name}:`, dbErr instanceof Error ? dbErr.message : dbErr);
    }
    return { available: false, reason, serviceCode };
  }
}

// GET /dispatch-tags — returns all active dispatch dates with unfulfilled order counts/weights.
// Used by the fulfilment landing page to show operators what needs to be done each day.
const DATE_TAG_RE = /^\d{4}-\d{2}-\d{2}$/;

router.get("/dispatch-tags", requireFulfilmentAccess, async (_req: Request, res: Response) => {
  try {
    // Day cards count the courier wave only. A collection tagged for the 4th
    // is worked on the 4th, not on the 3rd with that date's despatch, so
    // including it showed the packers orders they were not packing that day
    // (Graeme, 2026-09-03). Collections surface on the packing screen's own
    // collection card, which reads TODAY's tag.
    const orders = (await getRecentUnfulfilledOrders(30)).filter(o => isPartOfDespatchWave(o.tags));

    const groups = new Map<string, { orderCount: number; totalItems: number; totalWeightG: number }>();

    for (const order of orders) {
      const tags = order.tags.split(",").map(t => t.trim());
      const dateTag = tags.find(t => DATE_TAG_RE.test(t));
      if (!dateTag) continue;

      const existing = groups.get(dateTag) ?? { orderCount: 0, totalItems: 0, totalWeightG: 0 };
      existing.orderCount += 1;
      existing.totalItems += order.line_items.reduce((s, i) => s + i.quantity, 0);
      existing.totalWeightG += order.total_weight ?? 0;
      groups.set(dateTag, existing);
    }

    const dateTags = [...groups.keys()];
    let postcodeIssuesByTag = new Map<string, number>();
    if (dateTags.length > 0) {
      try {
        const issueRows = await db.execute<{ dispatch_tag: string; issue_count: number }>(sql`
          SELECT dispatch_tag, COUNT(*)::int as issue_count FROM (
            SELECT DISTINCT ON (shopify_order_id, dispatch_tag) shopify_order_id, dispatch_tag, available
            FROM postcode_validations
            WHERE dispatch_tag = ANY(${dateTags})
            ORDER BY shopify_order_id, dispatch_tag, checked_at DESC
          ) latest WHERE available = false
          GROUP BY dispatch_tag
        `);
        for (const r of issueRows.rows) {
          postcodeIssuesByTag.set(r.dispatch_tag, r.issue_count);
        }
      } catch {
      }
    }

    const result = [...groups.entries()]
      .map(([tag, stats]) => ({
        tag,
        ...stats,
        postcodeIssues: postcodeIssuesByTag.get(tag) ?? 0,
      }))
      .sort((a, b) => a.tag.localeCompare(b.tag));

    res.json(result);
  } catch (err: any) {
    console.error("[Fulfilment] dispatch-tags error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

router.get("/orders", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag, includeAll } = req.query as { tag?: string; includeAll?: string };

  if (!tag) {
    res.status(400).json({ error: "tag query param required" });
    return;
  }

  try {
    // Orders under 15 minutes old are hidden: AfterSell may still be holding
    // them, and its upsell can still ADD ITEMS — packing one early risks
    // boxing the pre-upsell contents. After 15 minutes they are settled by
    // definition. See lib/order-age.ts.
    const settled = settledOrders(
      includeAll === "1"
        ? await getOrdersByTag(tag)
        : await getUnfulfilledOrdersByTag(tag),
    );
    // Orders with an open chargeback are filtered out of the pack list
    // (Graeme, 19 Oct 2026). They are listed on their own by
    // GET /chargeback-holds so the bench sees "1 order held". A fulfilled
    // one (includeAll) stays visible — it's history, not work.
    const held = await heldOrderIdSet();
    const orders = settled.filter(o => o.fulfillment_status === "fulfilled" || !isHeldForChargeback(o, held));

    const [allLocations, allVariantLocations, allBarcodes, ownership, recipeMappings] = await Promise.all([
      db.select().from(skuLocationsTable),
      db.select().from(variantLocationsTable),
      db.select().from(skuBarcodesTable),
      loadOwnership(),
      // recipe_shopify_mappings has no Drizzle schema — raw SQL. Pull
      // every mapping row joined to its recipe colour, then build lookup
      // maps by both variant id and SKU so a line item can be coloured
      // even when only one of those two is set.
      db.execute<{ shopify_variant_id: string | null; shopify_sku: string | null; color: string | null; secondary_color: string | null }>(sql`
        SELECT m.shopify_variant_id, m.shopify_sku, r.color, r.secondary_color
        FROM recipe_shopify_mappings m
        JOIN recipes r ON r.id = m.recipe_id
        WHERE r.color IS NOT NULL
      `),
    ]);
    const locationBySku = new Map(allLocations.map(l => [l.sku, l]));
    // Bins are keyed by VARIANT (migration 0112) for the same reason the
    // barcode lookup below is: a TCK SKU is a shelf label shared by many
    // products, so a SKU-keyed bin can only ever describe one of them. The
    // SKU map stays as a fallback for a variant the barcode cache hasn't
    // seen yet — it can only ever preserve the old behaviour, never worsen
    // it, and it drops out once the cache is complete.
    const locationByVariantId = new Map(allVariantLocations.map(l => [l.variantId, l]));
    // Barcode/image are matched by variant id ONLY. SKUs here are shelf
    // labels shared by many products ("1" covers buttermilk AND korean
    // strips), so a SKU-keyed lookup can attach the wrong product's barcode
    // to a line item — a mis-scan the packer has no way to catch. A missing
    // variant row means no barcode (manual SKU/title entry still works)
    // rather than a wrong one.
    //
    // The barcode itself comes from the SAME resolved map the live scan map
    // serves (lib/barcode-store.ts): one code = one product, retired
    // products never claim one — so a clashing code can never tick the
    // wrong line. The row is still read for the image.
    const barcodeRowByVariantId = new Map(allBarcodes.map(b => [b.variantId, b]));
    // Recipe identity colours: primary + optional secondary (migration 0185).
    type RecipeColours = { color: string; secondary: string | null };
    const colorByVariantId = new Map<string, RecipeColours>();
    const colorBySku = new Map<string, RecipeColours>();
    for (const row of recipeMappings.rows as Array<{ shopify_variant_id: string | null; shopify_sku: string | null; color: string | null; secondary_color: string | null }>) {
      if (!row.color) continue;
      const colours = { color: row.color, secondary: row.secondary_color ?? null };
      if (row.shopify_variant_id) colorByVariantId.set(row.shopify_variant_id, colours);
      if (row.shopify_sku) colorBySku.set(row.shopify_sku, colours);
    }

    const enriched = orders.map(order => {
      const lineItems = order.line_items.map(item => {
        const variantKey = item.variant_id != null ? String(item.variant_id) : null;
        const recipeColours =
          (variantKey && colorByVariantId.get(variantKey)) ||
          (item.sku && colorBySku.get(item.sku)) ||
          null;
        const barcodeRow = variantKey ? (barcodeRowByVariantId.get(variantKey) ?? null) : null;
        return {
          ...item,
          location:
            (variantKey ? locationByVariantId.get(variantKey) : undefined)
            ?? (item.sku ? locationBySku.get(item.sku) : undefined)
            ?? null,
          barcode: variantKey ? (ownership.ownership.barcodeOf.get(variantKey) ?? null) : null,
          identityKey: variantKey ? (ownership.identities.get(variantKey)?.key ?? null) : null,
          imageUrl: barcodeRow?.imageUrl ?? null,
          recipeColor: recipeColours ? recipeColours.color : null,
          recipeSecondaryColor: recipeColours ? recipeColours.secondary : null,
        };
      });
      return { ...order, line_items: lineItems };
    });

    res.json(enriched);
  } catch (err: any) {
    console.error("[Fulfilment] orders error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// GET /scan-queue — returns dispatch-tagged unfulfilled orders for a date,
// optionally filtered by box category, along with a variantId→barcode map
// covering every line-item variant in the queue. Barcodes come from OUR
// table (the source of truth for scanning — lib/barcode-store.ts); Shopify
// is read only for a variant we have never seen, and that answer is stored.
router.get("/scan-queue", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag, category } = req.query as { tag?: string; category?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required" });
    return;
  }

  try {
    // Same 15-minute AfterSell settling rule as the picking list.
    const all = settledOrders(await getUnfulfilledOrdersByTag(tag));

    // Only orders explicitly tagged for dispatch enter the packing queue —
    // and never one with an open chargeback (Graeme, 19 Oct 2026).
    const held = await heldOrderIdSet();
    const heldForChargeback = all.filter(o => isDispatchTagged(o.tags) && isHeldForChargeback(o, held))
      .map(o => ({ id: o.id, name: o.name }));
    // packQueueOrders also drops a cancelled order (21 Oct 2026) — the
    // fetch already leaves them out; this keeps the queue rule in one place.
    let queue = packQueueOrders(all, o => isHeldForChargeback(o, held));

    if (category && category !== "all") {
      const wanted = category.toLowerCase();
      // Small or large the way the label is booked — weight overrules a
      // stale Small Box tag (#424, lib/parcel-weight.ts boxSizeCategory).
      const largeFromGrams = await loadLargeBoxThresholdGrams();
      queue = queue.filter(o => {
        if (wanted === "small box" || wanted === "large box" || wanted === "wholesale" || wanted === "other") {
          return boxSizeCategory(o.tags, o.total_weight, largeFromGrams) === wanted;
        }
        return true;
      });
    }

    queue.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    const variantIds = Array.from(new Set(
      queue.flatMap(o => o.line_items.map(li => li.variant_id).filter((v): v is number => v != null))
    )).map(String);

    const barcodes = await scanQueueBarcodes(variantIds);

    res.json({ tag, orders: queue, barcodes, heldForChargeback });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] scan-queue error:", msg);
    res.status(502).json({ error: msg });
  }
});

// POST /orders/:id/scan-complete — completes a packed order from the
// scan-cycle view. Decrements production_fridge stock and fulfils on
// Shopify. Unlike /orders/:id/complete this does NOT require an APC
// consignment number: the scanner is a verification-only layer and
// assumes the APC label (if any) was already produced via the existing
// per-order shipment flow before scanning began. When a consignmentNumber
// is supplied (e.g. from a label printed earlier in the same cycle) it
// flows through to Shopify so the customer still gets tracking info.
const ScanCompleteBody = z.object({
  consignmentNumber: z.string().optional(),
  trackingUrl: z.string().optional(),
  clientAttemptId: z.string().max(80).optional(),
  tryNumber: z.number().int().min(1).max(1000).optional(),
});

router.post("/orders/:id/scan-complete", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const orderId = Number(req.params.id);
  if (isNaN(orderId)) {
    res.status(400).json({ error: "Invalid order ID" });
    return;
  }

  const parsed = ScanCompleteBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const { consignmentNumber, trackingUrl } = parsed.data;
  // Logged before anything else, finished from the answer the screen gets.
  await trackFulfilAttempt(req, res, { orderId, route: "scan-complete", consignmentNumber, clientAttemptId: parsed.data.clientAttemptId, tryNumber: parsed.data.tryNumber });

  // Never send the customer a waybill that isn't today's live booking —
  // the exact failure of #136845 (lib/apc-consignment-ledger.ts).
  if (await refuseStaleWaybill(res, consignmentNumber)) return;
  // Chargeback hold — checked live against Shopify, BEFORE the stock
  // decrement below, so a held order changes nothing.
  if (await refuseIfChargeback(res, "POST /orders/:id/scan-complete", { orderId })) return;

  // Same no-barcode gate as /orders/:id/complete.
  if (!(await isManualTickEnabled())) {
    const order = await getOrderById(orderId);
    if (!order) {
      res.status(502).json({ error: "Couldn't read this order from Shopify to check its barcodes — try again." });
      return;
    }
    const gate = await checkPackedLines(order.line_items ?? []);
    if (!gate.ok) {
      res.status(409).json({ error: gate.message, code: "NO_BARCODE", lines: gate.lines });
      return;
    }
  }

  try {
    const [existing] = await db
      .select({ shopifyOrderId: shopifyFulfilmentTrackingTable.shopifyOrderId })
      .from(shopifyFulfilmentTrackingTable)
      .where(eq(shopifyFulfilmentTrackingTable.shopifyOrderId, orderId));
    if (!existing) {
      const order = await getOrderById(orderId);
      if (order?.line_items && order.line_items.length > 0) {
        try {
          const result = await decrementFridgeForShopifyOrder(orderId, order.line_items, order.name);
          if (result.unmapped.length > 0) {
            console.warn(`[scan-complete] order ${orderId} — unmapped variant ids:`, result.unmapped.join(", "));
          }
          await db.insert(shopifyFulfilmentTrackingTable).values({
            shopifyOrderId: orderId,
            fulfilledAt: new Date(),
            source: "immediate",
          }).onConflictDoNothing();
          try {
            await addTagToOrder(orderId, order.tags ?? "", FACTORY_NUMBER_TAG);
          } catch (tagErr) {
            console.warn(`[scan-complete] FACTORY_NUMBER_TAG write failed for order ${orderId}:`, tagErr instanceof Error ? tagErr.message : tagErr);
          }
        } catch (decErr) {
          // Non-fatal: a stock-decrement bug must never block fulfilment.
          console.error(`[scan-complete] inventory decrement failed for order ${orderId}:`, decErr);
        }
      }
    }
  } catch (err) {
    console.error(`[scan-complete] tracking-table lookup failed for order ${orderId}:`, err);
  }

  try {
    await fulfillOrder(
      orderId,
      consignmentNumber ?? "",
      consignmentNumber ? "APC Overnight" : "",
      trackingUrl,
    );
    if (consignmentNumber) await markConsignmentPushed(consignmentNumber);
    res.json({ ok: true, orderId });
  } catch (err: unknown) {
    if (err instanceof DispatchHeldError) {
      res.status(409).json(heldBody(err));
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[scan-complete] fulfillOrder error:", msg);
    res.status(502).json({ error: msg });
  }
});

const CreateShipmentBody = z.object({
  orderId: z.number(),
  tag: z.string(),
  dispatchDate: z.string().optional(), // ISO date string e.g. "2025-01-17"
  // Look up only — never book (Graeme, 13 Nov 2026). The packing screen
  // prepares the NEXT order's label while the current one is packed; that
  // must only ever find today's existing booking, whatever apc_book_on_open
  // says. Unbooked → 409 NOT_BOOKED and nothing is raised at APC.
  reuseOnly: z.boolean().optional(),
});

router.post("/shipments", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const parsed = CreateShipmentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "orderId (number) and tag (string) are required" });
    return;
  }

  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured. Please set APC_USERNAME, APC_PASSWORD and APC_ACCOUNT_NUMBER." });
    return;
  }

  const { orderId, tag, dispatchDate: dispatchDateStr, reuseOnly } = parsed.data;
  const dispatchDate = dispatchDateStr ? new Date(dispatchDateStr) : new Date();

  try {
    const [smallWeekday, largeWeekday, smallFriday, largeFriday, weightThreshStr, testModeSetting] = await Promise.all([
      getAppSetting("apc_service_code_small_weekday"),
      getAppSetting("apc_service_code_large_weekday"),
      getAppSetting("apc_service_code_small_friday"),
      getAppSetting("apc_service_code_large_friday"),
      getAppSetting("apc_weight_threshold_grams"),
      getAppSetting("apc_test_mode"),
    ]);

    const isTestMode = testModeSetting === "true";
    const apiBase = isTestMode ? APC_TRAINING_BASE : undefined;

    if (!smallWeekday || !largeWeekday || !smallFriday || !largeFriday) {
      res.status(400).json({
        error: "APC service codes not configured. Please set all 4 service codes in App Settings.",
        missingCodes: {
          smallWeekday: !smallWeekday,
          largeWeekday: !largeWeekday,
          smallFriday: !smallFriday,
          largeFriday: !largeFriday,
        },
      });
      return;
    }

    const weightThresholdG = Number(weightThreshStr) || 1000;
    // Including cancelled orders so a cancelled one is REFUSED by name
    // below rather than reported as "not found" (21 Oct 2026).
    const orders = await getOrdersByTagIncludingCancelled(tag);
    const order = orders.find(o => o.id === orderId);

    if (!order) {
      res.status(404).json({ error: `Order #${orderId} not found in tag "${tag}"` });
      return;
    }

    // Chargeback hold or cancelled order: no label — booked or reused.
    if (await refuseIfChargeback(res, "POST /shipments", { orderId, orderName: order.name, tags: order.tags, cancelledAt: order.cancelled_at ?? null })) return;

    if (!order.shipping_address) {
      res.status(422).json({ error: "Order has no shipping address — cannot create shipment." });
      return;
    }

    const serviceCode = pickServiceCode(
      order,
      { smallWeekday, largeWeekday, smallFriday, largeFriday },
      weightThresholdG,
      dispatchDate,
    );

    // Batch-book-only guard (Graeme, 2026-08-13): consignments are raised in
    // a checked batch at the start of the day, NOT one-by-one as orders are
    // opened — a bad batch of five is reviewed before labels fly, instead of
    // wrong consignments being created all day and cancelled after. When the
    // switch is off, this endpoint only ever RETURNS an existing label
    // (reuse path below); an unbooked order is a 409 telling the packer to
    // batch-book it, never a fresh booking.
    const bookOnOpen = (await getAppSetting("apc_book_on_open")) !== "false";

    // ── Never book the same order twice ──────────────────────────────────
    // Backing out and re-opening an order, a page refresh mid-pick, or two
    // packers on the same order would each fire this endpoint again, and
    // every call is a real consignment APC will invoice. Check two places
    // before booking: our own ledger (instant), then APC itself by
    // reference (authoritative — catches a consignment raised by hand in
    // Hypaship, or by another device). Either hit returns the EXISTING
    // label rather than raising a second one.
    const postcode = order.shipping_address.zip;
    let reusedWaybill: string | null = null;
    let reusedTrackingUrl: string | null = null;
    let lookupFailure: string | null = null;
    // An old consignment this call deliberately did NOT reuse (another day's
    // collection, cancelled in APC, replaced by a reschedule) — told to the
    // packer so a stale label already on the bench gets binned.
    let replacedOldBooking: { waybill: string; message: string } | null = null;
    // APC tracking couldn't be asked — a quiet grey line, not a warning (#339).
    let apcNotice: string | null = null;

    // Reuse ONLY today's live booking for the order's current date
    // (incident #136845 — lib/apc-consignment-ledger.ts). Asks APC's
    // tracking whether a same-day booking was cancelled; APC down → the
    // date rule alone, never a blocked bench.
    const ctx = reuseContext(tag);
    const prior = await reusableConsignmentFor(orderId, ctx, { apiBase, checkApc: true });
    if (prior.decision.action === "reuse") {
      reusedWaybill = prior.decision.waybill;
      reusedTrackingUrl = prior.trackingUrl;
      apcNotice = prior.decision.notice ?? null;
      console.log(`[Fulfilment] ${order.name} already has today's consignment ${reusedWaybill} — reusing, not re-booking`);
    } else {
      if (prior.decision.waybill) replacedOldBooking = { waybill: prior.decision.waybill, message: prior.decision.message };
      try {
        // Only a consignment we have NEVER seen counts as a reason not to
        // book — one we recorded and then marked cancelled must not be
        // resurrected here, and APC's Orders lookup cannot tell us it is
        // cancelled. It must also be for TODAY's collection.
        const known = await knownWaybillsFor(orderId);
        const live = todaysUnseenConsignment(await lookupOrdersByReference(order.name, apiBase), known);
        if (live?.waybill) {
          const status = await liveStatusOf(live.waybill, apiBase);
          await db.execute(sql`
            INSERT INTO apc_consignments (waybill, reference, booking_reference, shopify_order_id, shopify_order_name, consignee_postcode, dispatch_tag, collection_date)
            VALUES (${live.waybill}, ${order.name}, ${order.name}, ${orderId}, ${order.name}, ${postcode}, ${tag}, ${collectionDateForInsert(live.waybill)})
            ON CONFLICT DO NOTHING
          `);
          if (status.kind === "ok" && status.dead) {
            await markCancelledInApc(live.waybill);
            replacedOldBooking = { waybill: live.waybill, message: `APC says booking ${live.waybill} is cancelled — booking a new one.` };
            console.log(`[Fulfilment] APC holds ${live.waybill} for ${order.name} but it is dead — booking new`);
          } else {
            reusedWaybill = live.waybill;
            if (status.kind === "unreachable") apcNotice = trackingFallbackNotice(status.error);
            console.log(`[Fulfilment] APC already holds today's ${live.waybill} for ${order.name} — reusing`);
          }
        }
      } catch (lookupErr) {
        // A lookup outage must not stop packing — but say so loudly, because
        // the duplicate check was weaker for this order.
        lookupFailure = lookupErr instanceof Error ? lookupErr.message : String(lookupErr);
        console.warn(`[Fulfilment] duplicate-check lookup failed for ${order.name}:`, lookupFailure);
      }
    }

    if (reusedWaybill) {
      // Opening an order no longer pulls the label bytes. The client prints
      // through the live label route, so all that is needed here is HOW MANY
      // pieces to print — a metadata read instead of ~180KB of base64 per
      // order, and it no longer touches APC's printed flag.
      //
      // A failure here must never block packing: the label route re-reads the
      // consignment anyway, so falling back to a single piece is safe. It only
      // risks under-printing a multi-box consignment, which Reprint recovers.
      let pieceCount = 1;
      try {
        const lookup = await lookupOrderByWaybill(reusedWaybill, apiBase);
        pieceCount = Math.max(1, lookup?.itemNumbers.length ?? 1);
      } catch (pieceErr) {
        console.warn(
          `[Fulfilment] piece-count lookup failed for ${reusedWaybill}, assuming 1:`,
          pieceErr instanceof Error ? pieceErr.message : pieceErr,
        );
      }

      res.json({
        consignmentNumber: reusedWaybill,
        pieceCount,
        trackingUrl: reusedTrackingUrl ?? apcTrackingUrl(reusedWaybill, postcode),
        serviceCode,
        orderId,
        orderName: order.name,
        reused: true,
        ...(replacedOldBooking ? { warnings: [oldBookingWarning(replacedOldBooking)].filter((w): w is string => !!w) } : {}),
        ...(apcNotice ? { apcNotice } : {}),
        ...(replacedOldBooking ? { replacedOldBooking } : {}),
      });
      return;
    }

    if (reuseOnly) {
      res.status(409).json({ error: `${order.name} has no consignment for today yet — nothing prepared, nothing booked.`, code: "NOT_BOOKED" });
      return;
    }

    if (!bookOnOpen) {
      if (lookupFailure) {
        // Without a working APC lookup we cannot tell "not uploaded yet"
        // from "uploaded but unreachable" — and in batch-only mode the
        // lookup is the ONLY way to a label. Telling the packer to
        // batch-book would be wrong on both counts.
        res.status(502).json({
          error: `Could not check APC for ${order.name}'s consignment: ${lookupFailure}`,
        });
        return;
      }
      res.status(409).json({
        error: `${order.name} has no consignment for today yet — checked our ledger and APC by reference "${order.name}".${replacedOldBooking ? ` (${replacedOldBooking.message})` : ""} Batch-book it from the queue, or upload it in Hypaship (reference must be exactly ${order.name}), then retry.`,
        needsBooking: true,
        ...(replacedOldBooking ? { replacedOldBooking } : {}),
      });
      return;
    }

    // Postcode block — checked only on the FRESH-booking path, after the
    // reuse checks above. A consignment that already exists (batch-booked,
    // or hand-uploaded to Hypaship) has already passed APC's own validation
    // at upload time, so a stored rejection must never stop its label being
    // fetched and printed (2026-08-20: bogus rows from a validator auth
    // outage blocked every order before the reuse path could run).
    // "Check failed:" rows are the validator reporting its OWN outage —
    // advisory (amber chip), never a postcode verdict, so they don't block
    // booking either: a genuinely bad postcode still fails loudly at
    // createShipment, which books against APC production.
    const existingValidation = await db.execute<{ available: boolean; reason: string | null; service_code: string }>(sql`
      SELECT available, reason, service_code FROM postcode_validations
      WHERE shopify_order_id = ${orderId} AND dispatch_tag = ${tag} AND service_code = ${serviceCode} AND available = false
        AND (reason IS NULL OR reason NOT LIKE 'Check failed:%')
      ORDER BY checked_at DESC LIMIT 1
    `);
    if (existingValidation.rows.length > 0) {
      const v = existingValidation.rows[0];
      res.status(422).json({
        error: `Postcode issue: ${v.reason || "Service not available for this postcode"} (Service: ${v.service_code}). Re-check the postcode before packing.`,
        postcodeBlocked: true,
      });
      return;
    }

    const weightKg = declaredWeightFor(order, serviceCode, { smallWeekday, largeWeekday, smallFriday, largeFriday });
    const customerName = order.shipping_address.name ||
      `${order.customer?.first_name ?? ""} ${order.customer?.last_name ?? ""}`.trim();

    const companyName = order.shipping_address.company?.trim() || "Home Delivery";

    let specialInstructions = "X227 - PERISHABLE";
    if (order.note?.trim()) {
      const combined = `${specialInstructions} ${order.note.trim()}`;
      specialInstructions = combined.slice(0, 50);
    }

    // APC's booking platform only searches references by exact match, so
    // the reference must stay exactly the Shopify order number — a suffix
    // would make the consignment unfindable by the number staff search for.
    const bookingReference = order.name;

    const result = await createShipment({
      serviceCode,
      companyName,
      recipient: {
        name: customerName,
        address1: order.shipping_address.address1,
        address2: order.shipping_address.address2,
        city: order.shipping_address.city,
        postcode: order.shipping_address.zip,
        country: order.shipping_address.country_code ?? "GB",
        phone: order.shipping_address.phone ?? order.customer?.phone,
        email: order.customer?.email,
      },
      parcels: [{ weight: Math.max(0.1, weightKg) }],
      reference: bookingReference,
      specialInstructions,
      ...(apiBase ? { apiBase } : {}),
    });

    // Record it immediately — this row is what stops a second booking if the
    // packer backs out and re-opens the order, or the page is refreshed.
    const recordError = await recordConsignment({
      waybill: result.consignmentNumber,
      reference: bookingReference,
      orderId,
      orderName: order.name,
      postcode,
      trackingUrl: result.trackingUrl ?? null,
      serviceCode,
      dispatchTag: tag,
      bookedBy: await resolveUserName(req),
    });

    res.json({
      ...(recordError ? { recordError } : {}),
      consignmentNumber: result.consignmentNumber,
      // No label bytes: the client prints through the live label route. (This
      // fresh-booking path doesn't run for the CSV-upload workflow, which
      // always takes the reuse path above — createShipment still fetches a
      // label internally, which is now redundant here but harmless.)
      // A freshly booked consignment is always single-parcel here — extra
      // boxes are added afterwards via add-parcel, which returns its own count.
      pieceCount: 1,
      trackingUrl: result.trackingUrl,
      serviceCode,
      orderId,
      orderName: order.name,
      ...(result.warnings?.length || replacedOldBooking ? { warnings: [...(result.warnings ?? []), oldBookingWarning(replacedOldBooking)].filter((w): w is string => !!w) } : {}),
      ...(replacedOldBooking ? { replacedOldBooking } : {}),
    });
  } catch (err: any) {
    console.error("[Fulfilment] createShipment error:", err.message);
    const status = err.message?.includes("not configured") ? 503 :
      err.message?.includes("not found") ? 404 : 502;
    res.status(status).json({ error: err.message });
  }
});

// ── Reconcile mode: look up the hand-raised consignment for an order ───────
// Called when the packer opens an order (and prefetched for the queue), so the
// waybill is in hand before anyone touches a box and an APC outage surfaces
// before packing rather than halfway through.
//
// Returns 404 when APC has no consignment for the reference — the signal that
// the reference was mistyped during the manual upload. The packer must not be
// allowed to ship that order until it's fixed.
router.get("/consignment-for-order", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const orderName = typeof req.query.orderName === "string" ? req.query.orderName.trim() : "";
  if (!orderName) {
    res.status(400).json({ error: "orderName query param required, e.g. ?orderName=%23131377" });
    return;
  }
  if (await refuseIfChargeback(res, "GET /consignment-for-order", { orderName })) return;
  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured." });
    return;
  }

  try {
    // Deliberately LIVE regardless of apc_test_mode: in reconcile mode the
    // consignment was raised by hand in the live Hypaship account, so looking
    // it up on the training server just returns a 419 that reads like bad
    // credentials. Nothing is booked here — it's a read — so there's no
    // side-effect risk in ignoring test mode.
    const { matches, ignored } = await todaysReconcileMatches(await lookupOrdersByReference(orderName));
    const lookup = matches[0];
    if (!lookup || !lookup.waybill) {
      res.status(404).json({
        error: `APC has no consignment with reference "${orderName}". Check the reference in Hypaship before packing this order.${ignoredNote(ignored)}`,
        notFound: true,
      });
      return;
    }

    res.json({
      waybill: lookup.waybill,
      // The 14 digits a scanned label barcode must contain to belong to this
      // consignment. Sent so the UI can explain a mismatch, NOT so the client
      // can decide the verdict — that stays server-side in /verify-label-scan.
      expectedCore: waybillCore(lookup.waybill),
      reference: lookup.reference,
      consigneeName: lookup.consigneeName,
      consigneeCompany: lookup.consigneeCompany,
      consigneePostcode: lookup.consigneePostcode,
      productCode: lookup.productCode,
      trackingUrl: apcTrackingUrl(lookup.waybill, lookup.consigneePostcode),
      // A skipped-then-re-tagged order gets uploaded to Hypaship twice, so one
      // reference can hold several live consignments (and several printed
      // labels). The scan accepts whichever label matches; this count lets the
      // UI warn the packer that spare labels for this order exist and must be
      // binned.
      duplicateCount: matches.length,
      duplicateWaybills: matches.map(m => m.waybill),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] consignment-for-order error:", msg);
    res.status(502).json({ error: msg });
  }
});

// ── Reconcile mode: fetch the label PDF for a HAND-RAISED consignment ──────
// Graeme's control test (2026-08-20): consignments stay manually uploaded
// via the Excel flow, but the label can be (re)printed per order from the
// bench — proving the print pipeline in isolation before the app ever
// books consignments itself. Pure read against live APC: looks up the
// consignment by the order reference, pulls its label PDF(s). Books
// nothing.
router.get("/reconcile-label", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const orderName = typeof req.query.orderName === "string" ? req.query.orderName.trim() : "";
  if (!orderName) {
    res.status(400).json({ error: "orderName query param required" });
    return;
  }
  if (await refuseIfChargeback(res, "GET /reconcile-label", { orderName })) return;
  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured." });
    return;
  }
  try {
    const { matches, ignored } = await todaysReconcileMatches(await lookupOrdersByReference(orderName));
    const lookup = matches[0];
    if (!lookup?.waybill) {
      res.status(404).json({
        error: `APC has no consignment with reference "${orderName}". Check the reference in Hypaship.${ignoredNote(ignored)}`,
        notFound: true,
      });
      return;
    }
    const labelPdfs = await fetchLabel(lookup.waybill);
    res.json({
      waybill: lookup.waybill,
      labelPdfs,
      duplicateCount: matches.length,
      duplicateWaybills: matches.map(m => m.waybill),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] reconcile-label error:", msg);
    res.status(502).json({ error: msg });
  }
});

// ── Reconcile mode: verify a scanned label against the order being packed ──
// The verdict is decided HERE, not in the browser, and the ledger insert is
// what enforces one-label-one-order. Three distinct outcomes, because they
// need three different actions on the bench:
//   too-short      → they scanned the depot/route barcode; aim at the long one
//   wrong-order    → this label belongs to another consignment; do not ship it
//   already-used   → this waybill is already on a different order
const VerifyLabelBody = z.object({
  orderId: z.number(),
  orderName: z.string().min(1),
  barcode: z.string().min(1),
});

router.post("/verify-label-scan", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const parsed = VerifyLabelBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "orderId, orderName and barcode are required" });
    return;
  }
  const { orderId, orderName, barcode } = parsed.data;

  // Before the ledger claim below: a held order's label is never claimed.
  if (await refuseIfChargeback(res, "POST /verify-label-scan", { orderId, orderName })) return;

  const scan = parseApcBarcode(barcode);
  if (!scan.ok) {
    res.json({
      verified: false,
      problem: scan.reason,
      message: scan.reason === "too-short"
        ? "That's the short depot barcode — scan the long barcode on the label."
        : "Not a recognisable APC parcel barcode.",
    });
    return;
  }

  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured." });
    return;
  }

  try {
    // Live regardless of apc_test_mode — see the note in /consignment-for-order.
    const { matches, ignored } = await todaysReconcileMatches(await lookupOrdersByReference(orderName));
    if (!matches.length || !matches[0].waybill) {
      res.json({
        verified: false,
        problem: "no-consignment",
        message: `APC has no consignment with reference "${orderName}". Check Hypaship before shipping this order.${ignoredNote(ignored)}`,
      });
      return;
    }

    // A skipped-then-re-tagged order holds several consignments under one
    // reference, each with its own printed label. Any of them proves the label
    // belongs to THIS order, so match the scan against all of them — the
    // matched consignment is the one recorded and pushed to Shopify.
    const lookup = matches.find(m => waybillCore(m.waybill ?? "") === scan.core);
    const oldLabel = !lookup ? ignored.find(m => waybillCore(m.waybill ?? "") === scan.core) : undefined;
    if (oldLabel?.waybill) {
      // The label IS this order's — but from an old or cancelled booking
      // (incident #136845). It must not go on the box.
      res.json({
        verified: false,
        problem: "old-booking",
        message: `That label is from an OLD APC booking for this order (${oldLabel.waybill}, ${friendlyIsoDate(waybillSendDate(oldLabel.waybill))}) — bin it and scan today's label.`,
        scannedCore: scan.core,
        expectedCore: waybillCore(matches[0].waybill ?? ""),
        expectedCores: matches.map(m => waybillCore(m.waybill ?? "")),
      });
      return;
    }
    if (!lookup || !lookup.waybill) {
      res.json({
        verified: false,
        problem: "wrong-order",
        message: "This label belongs to a DIFFERENT consignment — do not ship it on this order.",
        scannedCore: scan.core,
        expectedCore: waybillCore(matches[0].waybill ?? ""),
        expectedCores: matches.map(m => waybillCore(m.waybill ?? "")),
      });
      return;
    }

    const trackingUrl = apcTrackingUrl(lookup.waybill, lookup.consigneePostcode);
    const userId = req.session?.userId ?? null;
    let userName: string | null = null;
    if (userId) {
      const [u] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId));
      userName = u?.name ?? null;
    }

    // The UNIQUE waybill turns "same label scanned twice" into a conflict we
    // can reason about instead of a silent duplicate.
    const [inserted] = await db.insert(apcConsignmentsTable).values({
      waybill: lookup.waybill,
      reference: lookup.reference,
      shopifyOrderId: orderId,
      shopifyOrderName: orderName,
      consigneeName: lookup.consigneeName,
      consigneePostcode: lookup.consigneePostcode,
      scannedBarcode: barcode,
      trackingUrl,
      verifiedByUserId: userId,
      verifiedByName: userName,
      collectionDate: collectionDateForInsert(lookup.waybill),
    }).onConflictDoNothing({ target: apcConsignmentsTable.waybill }).returning();

    if (!inserted) {
      // Already claimed. Re-scanning the SAME order is harmless (a packer
      // going back a step); a different order is a genuine mix-up.
      const [existing] = await db
        .select()
        .from(apcConsignmentsTable)
        .where(eq(apcConsignmentsTable.waybill, lookup.waybill));

      if (existing && existing.shopifyOrderId !== orderId) {
        res.json({
          verified: false,
          problem: "already-used",
          message: `That label is already scanned onto order ${existing.shopifyOrderName ?? existing.shopifyOrderId}. Do not ship it twice.`,
        });
        return;
      }
    }

    res.json({
      verified: true,
      consignmentNumber: lookup.waybill,
      trackingUrl,
      reference: lookup.reference,
      consigneeName: lookup.consigneeName,
      consigneePostcode: lookup.consigneePostcode,
      parcel: scan.itemNumber,
      duplicateCount: matches.length,
      message: matches.length > 1
        ? `Label verified. NOTE: APC holds ${matches.length} consignments for this order (it was uploaded more than once) — bin any spare labels for it.`
        : "Label verified.",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] verify-label-scan error:", msg);
    res.status(502).json({ error: msg });
  }
});

// ── APC label-scan probe (read-only diagnostic) ────────────────────────────
// Proves the pieces the "scan the printed APC label" flow depends on, without
// changing anything:
//   1. can we find a manually-uploaded consignment by OUR reference?
//   2. does the barcode on its printed label match the waybill APC returns?
//
// GET /api/fulfilment/apc-probe?reference=131377&barcode=03036990014368001
//
// Strictly a GET against APC's Orders endpoint with labels=False and
// markprinted=False, so it cannot mark a label printed, book anything, or
// cancel anything. Admin-only.
//
// Defaults to whatever apc_test_mode says, but takes ?env=live|training to
// override. The override exists because consignments uploaded by hand into
// Hypaship only exist on the LIVE server — pointing a lookup for one at the
// training server returns a 419 auth error, which reads like bad credentials
// when it's really the wrong environment.
router.get("/apc-probe", requireAdmin, async (req: Request, res: Response) => {
  const reference = typeof req.query.reference === "string" ? req.query.reference : "";
  const barcode = typeof req.query.barcode === "string" ? req.query.barcode : "";
  const envParam = typeof req.query.env === "string" ? req.query.env : "";

  if (envParam && envParam !== "live" && envParam !== "training") {
    res.status(400).json({ error: "env must be 'live' or 'training' when supplied" });
    return;
  }

  if (!reference && !barcode) {
    res.status(400).json({ error: "reference and/or barcode query param required, e.g. ?reference=131377&barcode=03036990014368001" });
    return;
  }
  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured in this environment (APC_USERNAME / APC_PASSWORD / APC_ACCOUNT_NUMBER)." });
    return;
  }

  const scan = barcode ? parseApcBarcode(barcode) : null;

  try {
    const apiBase = envParam === "live" ? undefined
      : envParam === "training" ? APC_TRAINING_BASE
      : await getTestModeApiBase();

    // matchedReferenceForm is only present when the reference lookup hit — the
    // waybill fallback identifies the parcel without one.
    let lookup: (ApcOrderLookup & { matchedReferenceForm?: string }) | null =
      reference ? await lookupOrderByReference(reference, apiBase) : null;
    let foundVia: "reference" | "waybill" | null = lookup ? "reference" : null;

    // Fall back to identifying the parcel by its own barcode. The 22-digit
    // waybill is <8-digit send date><14-digit core> and the barcode carries
    // only the core, so try a few plausible send dates around today. This is
    // how we discover what reference APC actually holds when a lookup by our
    // reference finds nothing.
    const triedWaybills: string[] = [];
    if (!lookup && scan?.ok) {
      const today = new Date();
      for (let offset = 1; offset >= -6 && !lookup; offset--) {
        const d = new Date(today);
        d.setDate(d.getDate() + offset);
        const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
        const candidate = `${stamp}${scan.core}`;
        triedWaybills.push(candidate);
        try {
          const hit = await lookupOrderByWaybill(candidate, apiBase);
          if (hit) { lookup = hit; foundVia = "waybill"; }
        } catch {
          // A miss on one date is expected — keep trying the others.
        }
      }
    }

    if (!lookup) {
      res.json({
        queriedReference: reference || null,
        found: false,
        triedWaybills,
        message: "APC has no consignment for that reference, and the scanned barcode didn't resolve to one either. On the real flow this is the signal that the reference was mistyped during the manual upload — packing would be blocked for this order.",
        scan,
        environment: apiBase != null ? "training" : "live",
      });
      return;
    }

    const expectedCore = waybillCore(lookup.waybill ?? "");
    const verdict = !scan
      ? null
      : !scan.ok
        ? {
            match: false,
            problem: scan.reason,
            message: scan.reason === "too-short"
              ? "That's the short depot/route barcode on the label — scan the long one instead."
              : "Not a recognisable APC parcel barcode.",
          }
        : {
            match: scan.core === expectedCore,
            scannedCore: scan.core,
            expectedCore,
            barcodeFormat: scan.format,
            parcel: scan.itemNumber,
            message: scan.core === expectedCore
              ? "Label matches this order's consignment."
              : "This label belongs to a DIFFERENT consignment — do not ship it on this order.",
          };

    res.json({
      queriedReference: reference || null,
      found: true,
      foundVia,
      matchedReferenceForm: lookup.matchedReferenceForm ?? null,
      // When we only found it by waybill, this is the value the manual upload
      // actually wrote — compare it against the Shopify order number.
      referenceHeldByApc: lookup.reference,
      // What would be written to Shopify for this order.
      wouldSendToShopify: {
        trackingNumber: lookup.waybill,
        trackingCompany: "APC Overnight",
        trackingUrl: apcTrackingUrl(lookup.waybill ?? "", lookup.consigneePostcode),
      },
      scan,
      verdict,
      environment: apiBase != null ? "training" : "live",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] apc-probe error:", msg);
    res.status(502).json({ error: msg, scan });
  }
});

async function getTestModeApiBase(): Promise<string | undefined> {
  const testModeSetting = await getAppSetting("apc_test_mode");
  return testModeSetting === "true" ? APC_TRAINING_BASE : undefined;
}

router.post("/shipments/:waybill/add-parcel", requireFulfilmentAccess, async (req: Request<{ waybill: string }>, res: Response) => {
  const { waybill } = req.params;
  const { weight, length, width, height } = (req.body ?? {}) as {
    weight?: number; length?: number; width?: number; height?: number;
  };

  if (await refuseIfChargebackWaybill(res, "POST /shipments/:waybill/add-parcel", waybill)) return;

  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured." });
    return;
  }
  // No extra box on a dead or other-day consignment (incident #136845).
  if (await refuseStaleWaybill(res, waybill)) return;

  try {
    const apiBase = await getTestModeApiBase();

    const result = await addParcel({
      waybill,
      parcel: {
        weight: typeof weight === "number" && weight > 0 ? weight : 1.0,
        ...(length ? { length } : {}),
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
      },
      ...(apiBase ? { apiBase } : {}),
    });

    res.json({
      waybill,
      labelPdfs: result.labelPdfs,
      pieceCount: result.labelPdfs.length,
      ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] add-parcel error for ${waybill}:`, msg);
    res.status(502).json({ error: msg });
  }
});

// POST /api/fulfilment/shipments/:waybill/mark-printed
// A label prepared earlier (label.pdf?preload=1) has just come off the
// printer: tell APC now, exactly as a print=1 fetch would — marked printed is
// what puts it on the manifest (2026-08-21) — and stamp our ledger. Same
// guards as printing. The bytes APC returns are thrown away.
const MarkPrintedBody = z.object({});
router.post("/shipments/:waybill/mark-printed", requireFulfilmentAccess, validate(MarkPrintedBody), async (req: Request<{ waybill: string }>, res: Response) => {
  const { waybill } = req.params;
  if (!/^\d{10,30}$/.test(waybill)) {
    res.status(400).json({ error: "waybill must be digits" });
    return;
  }
  if (await refuseIfChargebackWaybill(res, "POST /shipments/:waybill/mark-printed", waybill)) return;
  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured." });
    return;
  }
  if (await refuseStaleWaybill(res, waybill)) return;
  try {
    const apiBase = await getTestModeApiBase();
    await fetchLabel(waybill, apiBase, 2, 750, /* markPrinted */ true);
    await db.execute(sql`
      UPDATE apc_consignments
      SET label_printed_at = COALESCE(label_printed_at, NOW())
      WHERE waybill = ${waybill}
    `);
    res.json({ ok: true, waybill });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] mark-printed error for ${waybill}:`, msg);
    res.status(502).json({ error: msg });
  }
});

router.post("/shipments/:waybill/reprint-label", requireFulfilmentAccess, async (req: Request<{ waybill: string }>, res: Response) => {
  const { waybill } = req.params;
  if (await refuseIfChargebackWaybill(res, "POST /shipments/:waybill/reprint-label", waybill)) return;

  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured." });
    return;
  }

  // A reprint puts a label on a box: never one from an old or cancelled
  // booking (incident #136845).
  if (await refuseStaleWaybill(res, waybill)) return;

  try {
    const apiBase = await getTestModeApiBase();
    const base = apiBase ?? (process.env.APC_API_BASE ?? "https://apc.hypaship.com/api/3.0");

    const labelPdfs = await fetchLabel(waybill, base);

    // Only the COUNT goes back. The client prints each piece through the live
    // label route, so shipping ~180KB of base64 per label here would be paid
    // for and thrown away. This call still hits APC, which is deliberate: it
    // re-reads the consignment as it stands NOW, so a reprint that follows an
    // amendment (extra parcel, service upgrade) prints the right number of
    // labels rather than the count from when the order was opened.
    res.json({ waybill, pieceCount: labelPdfs.length });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] reprint-label error for ${waybill}:`, msg);
    res.status(502).json({ error: msg });
  }
});

// ── Live label pass-through ────────────────────────────────────────────────
// Streams a consignment's label PDF straight from APC on every request.
//
// NOTHING IS STORED. That is the point, and it is a deliberate design decision
// (Graeme, 2026-08-20): a consignment gets amended at the bench — an extra
// parcel, a service upgrade when the products won't fit the box — and the
// reprint that follows must show the CURRENT state of the consignment. A
// cached PDF is a wrong label on a real box, so there is no cache, no bytea
// column, and no-store on the way out.
//
// It exists because the print path needs a SAME-ORIGIN url. The page builds a
// `blob:` URL and points a hidden iframe at it, and the app's own CSP
// (frame-src 'self' + youtube/vimeo, see app.ts) does not allow blob: — Chrome
// blocks the frame, print() then throws SecurityError on the opaque document,
// and the bench sees a bare "Print failed" for a label that is perfectly fine
// at APC. Serving the same bytes from this route satisfies frame-src 'self'
// with no CSP change at all.
//
// Doubles as the no-printer test: open the URL in a tab and the label renders.
//
// GET /api/fulfilment/shipments/:waybill/label.pdf?piece=1
router.get("/shipments/:waybill/label.pdf", requireFulfilmentAccess, async (req: Request, res: Response) => {
  // req.params is typed string | string[] under this router's generics.
  const waybill = String(req.params.waybill ?? "");
  const pieceParam = typeof req.query.piece === "string" ? parseInt(req.query.piece, 10) : 1;
  const piece = Number.isFinite(pieceParam) && pieceParam > 0 ? pieceParam : 1;
  // APC only learns a parcel is real when its label is MARKED PRINTED — that
  // is what feeds the end-of-day manifest and the depot's live view. On
  // 2026-08-21 the app printed 74 labels with markprinted=False and the
  // manifest read "nothing to manifest"; the whole day sat as an unprinted
  // batch in Hypaship until it was pushed through by hand. So the print path
  // sends print=1 and we mark as we print — per order, immediately, which is
  // how Graeme wants APC informed. A fetch WITHOUT print=1 (checking a label
  // in a browser tab) still marks nothing, so looking never manifests.
  const forPrint = req.query.print === "1";
  // preload=1: the packing screen getting the NEXT order's label ready
  // before it's opened (Graeme, 13 Nov 2026). It's going on a box, so the
  // print guards apply — but APC is NOT told it's printed yet: that happens
  // via /mark-printed the moment the order is opened and it prints, so an
  // order that's skipped or held never reaches the manifest.
  const forPreload = req.query.preload === "1";

  // A held order's label is never printed (and so never marked printed/manifested).
  if (await refuseIfChargebackWaybill(res, "GET /shipments/:waybill/label.pdf", waybill)) return;

  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured." });
    return;
  }
  // Printing for a box: refuse an old or cancelled booking's label
  // (incident #136845 shipped one). Viewing without print=1 stays open.
  if ((forPrint || forPreload) && (await refuseStaleWaybill(res, waybill))) return;

  try {
    const apiBase = await getTestModeApiBase();

    // Tighter than the default 4×3s. A label that genuinely is not there must
    // fail fast enough for the packer to act on it — 12s of silent retrying
    // reads as a hang at the bench. 3 attempts ≈ 2.5s worst case still covers
    // the brief lag after a consignment is amended in Hypaship.
    const labels = await fetchLabel(waybill, apiBase, 2, 750, /* markPrinted */ forPrint);

    if (forPrint) {
      // Stamp our own ledger too — first print wins, reprints keep the
      // original time. This is what makes the batch screen's label-state
      // filter and any end-of-day "printed vs manifested" check possible.
      db.execute(sql`
        UPDATE apc_consignments
        SET label_printed_at = COALESCE(label_printed_at, NOW())
        WHERE waybill = ${waybill}
      `).catch(err => console.warn(`[Fulfilment] label_printed_at stamp failed for ${waybill}:`, err instanceof Error ? err.message : err));
    }

    if (piece > labels.length) {
      res.status(404).json({
        error: `Consignment ${waybill} has ${labels.length} label(s); piece ${piece} does not exist.`,
      });
      return;
    }

    const pdf = Buffer.from(labels[piece - 1], "base64");

    // A label is only ever correct at the instant it is fetched. Any cache —
    // browser, proxy, CDN — could hand back a pre-amendment label, which is
    // the exact failure this route is designed to make impossible.
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", String(pdf.length));
    res.setHeader("Content-Disposition", `inline; filename="${waybill}-${piece}.pdf"`);
    res.send(pdf);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] label.pdf error for ${waybill} piece ${piece}:`, msg);
    res.status(502).json({ error: msg });
  }
});

// ── Rescheduling an order whose consignment genuinely can't be booked ──────
//
// A postcode with no Saturday service, or weather closing a route mid-week.
// The order isn't cancelled — it slides to the next date we can deliver, the
// customer is told, and it drops back into the backlog to be re-tagged on the
// next working morning.
//
// Deliberately one order at a time (Graeme, 2026-08-21): each customer gets a
// personally addressed email, and the operator checks the result before moving
// on. A "move all failures" button can come later once this is trusted.
//
// Two steps, always: preview computes and shows, apply writes. Nothing is
// written or emailed by the preview.


const RescheduleBody = z.object({
  /** Target delivery date, YYYY-MM-DD. Defaults to the next available. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
  /** The date being moved FROM — guards against a stale screen rescheduling
   *  an order whose date somebody else already changed. */
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "fromDate must be YYYY-MM-DD"),
  /** False lets the tags move without mailing the customer (e.g. they've
   *  already been told by phone). */
  sendCustomerEmail: z.boolean().default(true),
  /** Set when the move is made from the Friday dispatch check: the Friday
   *  the order was due out on, so the check can show it was moved. */
  fridayCheckDispatchDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** Everything both the preview and the apply need to agree on. */
async function buildReschedulePlan(orderId: number, fromDate: string, toDate: string, senderFullName: string, emailVariant: RescheduleRules["emailVariant"] = "temporary_saturday") {
  const order = await getOrderForReschedule(orderId);
  if (!order) return null;

  const tagChange = rescheduleTags(order.tags, fromDate, toDate);
  const attrChange = withDeliveryDate(order.noteAttributes, toDate);
  // "Hi Mr Salmon", not "Hi mr" (2026-10-16): titles and initials are read.
  const customerFirstName = greetingNameOf({ first: order.customerFirstName, last: order.customerLastName, full: order.shippingName }, "there");
  const senderFirstName = firstNameOf(senderFullName, "The Calzone Kitchen");

  // The wording follows today's booking-issue card: a postcode APC never
  // serve on Saturdays gets the "please don't pick Saturday" email; every
  // other reschedule keeps the original temporary-restriction email
  // (lib/apc-issue-emails.ts). With a "choose a delivery day" link, the
  // customer is sent to the website assistant instead of replying.
  const emailWith = (link: string | null) => ({
    to: order.email,
    variant: emailVariant,
    ...rescheduleEmailFor(emailVariant, { customerFirstName, senderFirstName, newTagDate: toDate, orderName: order.name, link }),
  });
  return { order, tagChange, attrChange, email: emailWith(null), emailWith };
}

/** The website assistant's "choose a delivery day" link for a moved order
 *  (Graeme, 27 Nov 2026), good until 1:45pm on the new date's dispatch day.
 *  No Saturdays when the order came off a Saturday or the postcode never
 *  gets one; the assistant keeps Zapiet's blackouts itself. */
function chooseDayLink(order: { id: number; name: string }, fromDate: string, toDate: string, weekdaysOnly: boolean) {
  return rescheduleLinkFor({
    orderId: order.id,
    orderName: order.name,
    expiresAt: chooseDayLinkExpiry(toDate),
    excludeWeekdays: weekdaysOnly || isSaturdayDate(fromDate) ? [6] : [],
  });
}

// GET /orders/:orderId/reschedule-preview?from=YYYY-MM-DD&date=YYYY-MM-DD
// Read-only. Shows the exact tag and attribute changes plus the rendered email.
router.get("/orders/:orderId/reschedule-preview", requireManagerForCourierActions, async (req: Request, res: Response) => {
  const orderId = Number(req.params.orderId);
  const fromDate = String(req.query.from ?? "");
  if (!Number.isFinite(orderId) || !/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
    res.status(400).json({ error: "orderId and a from=YYYY-MM-DD query param are required" });
    return;
  }
  const requested = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
    ? req.query.date
    : null;
  try {
    // Today's booking-issue card for this order decides what's allowed:
    // no rescheduling a postcode APC can't reach at all, weekdays only
    // where APC never deliver on a Saturday (Graeme, 2026-10-09).
    const rules = await rescheduleRulesForOrder(orderId);
    if (rules.blocked) { res.status(409).json({ error: rules.blocked, blocked: true }); return; }
    // The checkout's delivery calendar — Zapiet's blackouts plus our
    // closures — the same one the Friday dispatch check uses, so a blackout
    // date is never offered (Graeme, 27 Nov 2026: Tuesday 1 December was).
    const { calendar, zapiet } = await loadDeliveryCalendar();
    const defaultDate = nextAvailableDeliveryDate(fromDate, { weekdaysOnly: rules.weekdaysOnly, calendar });
    const toDate = requested ?? defaultDate;
    const plan = await buildReschedulePlan(orderId, fromDate, toDate, await resolveUserName(req), rules.emailVariant);
    if (!plan) { res.status(404).json({ error: `Order ${orderId} not found on Shopify.` }); return; }
    // A real link in the preview, so it can be tried before sending. Making
    // one changes nothing; the send makes its own.
    const link = plan.email.to ? await chooseDayLink(plan.order, fromDate, toDate, rules.weekdaysOnly) : { url: null, error: null };
    if (link.url) plan.email = plan.emailWith(link.url);

    const warnings: string[] = [];
    if (!isOpenDeliveryDate(toDate, calendar)) warnings.push(`${friendlyDate(toDate)} is closed on the checkout's delivery calendar (a Zapiet blackout or one of our closures). Pick another date.`);
    if (!zapiet) warnings.push("Couldn't read Zapiet's delivery calendar, so its blackout dates aren't checked — make sure the date is open on the website.");
    if (link.error) warnings.push(`No "choose a delivery day" link (${link.error}) — the email asks them to reply instead.`);
    if (!plan.email.to) warnings.push("This order has no email address — the tags can still move, but no customer email will be sent.");
    if (!plan.tagChange.removed.includes(fromDate)) warnings.push(`The order is not tagged ${fromDate} — its delivery date may already have been changed.`);
    if (!plan.attrChange.changed) warnings.push("Zapiet's Delivery-Date already matches the new date.");
    if (rules.weekdaysOnly && isSaturdayDate(toDate)) warnings.push(`${toDate} is a Saturday — APC never deliver to this postcode on Saturdays. Pick a weekday.`);

    // What APC's POSTINFO sheet says this postcode can actually take — the
    // check Graeme did by hand on the desktop spreadsheet before every
    // reschedule decision (2026-09-04). Shown on the dialog, and turned into
    // a hard warning when the chosen date lands on a day the sheet rules out.
    // What APC customer service has since told us (a permanent "no Saturday
    // service" recorded from a booking failure) is applied on top, so the
    // Saturday warning respects it (Graeme, 2026-10-02).
    const { overrides } = await loadPostcodeContext();
    const postcodeCheck = postcodeServiceFor(plan.order.shippingPostcode, overrides);
    if (postcodeCheck?.service) {
      warnings.push(...rescheduleDateWarnings(postcodeCheck.service, toDate));
    }

    res.json({
      orderId,
      orderName: plan.order.name,
      customerName: plan.order.shippingName ?? plan.order.customerFirstName,
      fromDate,
      toDate,
      toDateFriendly: friendlyDate(toDate),
      defaultDate,
      weekdaysOnly: rules.weekdaysOnly,
      scenario: rules.scenario,
      // The next few dates the order can move to, for one-tap picking —
      // no Saturdays when the postcode never gets them.
      dateChoices: deliveryDateChoices(fromDate, 6, rules.weekdaysOnly, calendar).map(d => ({ date: d, label: friendlyDate(d) })),
      tags: plan.tagChange,
      deliveryAttribute: {
        before: plan.attrChange.previous,
        after: toZapietDate(toDate),
        // Named so the operator can see nothing else is being touched.
        preserved: plan.attrChange.attributes.filter(a => a.name !== "Delivery-Date").map(a => a.name),
      },
      email: plan.email,
      warnings,
      // Full answer, shown even when nothing is wrong: "checked, and this
      // postcode DOES have Saturday service" is a decision-maker too.
      postcodeCheck,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] reschedule-preview failed for ${orderId}:`, msg);
    res.status(502).json({ error: msg });
  }
});

// POST /orders/:orderId/reschedule — writes the tags + attribute, then emails.
router.post("/orders/:orderId/reschedule", requireManagerForCourierActions, validate(RescheduleBody), async (req: Request, res: Response) => {
  const orderId = Number(req.params.orderId);
  const { date: toDate, fromDate, sendCustomerEmail, fridayCheckDispatchDate } = req.body as z.infer<typeof RescheduleBody>;
  if (!Number.isFinite(orderId)) { res.status(400).json({ error: "Invalid orderId" }); return; }

  try {
    const senderName = await resolveUserName(req);
    // Re-read from Shopify rather than trusting anything the browser sent —
    // the preview may be minutes old and someone else may have touched it.
    const rules = await rescheduleRulesForOrder(orderId);
    if (rules.blocked) { res.status(409).json({ error: rules.blocked, blocked: true }); return; }
    if (rules.weekdaysOnly && isSaturdayDate(toDate)) {
      res.status(400).json({ error: `APC never deliver to this postcode on a Saturday — pick a weekday, not ${toDate}.` });
      return;
    }
    const plan = await buildReschedulePlan(orderId, fromDate, toDate, senderName, rules.emailVariant);
    if (!plan) { res.status(404).json({ error: `Order ${orderId} not found on Shopify.` }); return; }
    // The "choose a delivery day" link goes in the email when there is one.
    if (sendCustomerEmail && plan.email.to) {
      const link = await chooseDayLink(plan.order, fromDate, toDate, rules.weekdaysOnly);
      if (link.url) plan.email = plan.emailWith(link.url);
      else console.warn(`[Fulfilment] no choose-a-day link for ${plan.order.name}: ${link.error}`);
    }

    // The write goes first. If the email later fails the order is still
    // correctly scheduled and can be re-sent; the reverse — telling a customer
    // about a date we then failed to set — is far worse.
    await updateOrderTagsAndAttributes(orderId, plan.tagChange.after, plan.attrChange.attributes);
    console.log(`[Fulfilment] ${plan.order.name} rescheduled ${fromDate} → ${toDate} by ${senderName}`);

    // Any consignment the order holds belongs to the OLD date: retire it so
    // it can never be reused on the new one (incident #136845 — booked for
    // the 8th, moved to the 16th, packed on the 15th on the dead waybill).
    // If it is still live at APC the dialog asks a manager whether to cancel
    // it there; nothing is sent to APC from here.
    let oldApcBookings: Array<{ waybill: string; collectionDate: string | null }> = [];
    try {
      oldApcBookings = await supersedeOrderConsignments(orderId, `rescheduled ${fromDate} → ${toDate} by ${senderName}`);
    } catch (retireErr) {
      // The packing-time date rule still refuses an other-day booking.
      console.error(`[Fulfilment] could not retire ${plan.order.name}'s old consignment:`, retireErr instanceof Error ? retireErr.message : retireErr);
    }

    let emailed = false;
    let emailError: string | null = null;
    if (sendCustomerEmail && plan.email.to) {
      try {
        // BCC the founder: a customer-facing send that silently fails looks
        // exactly like one that worked, and this promises someone a date.
        // A copy landing in a real inbox is the only proof it went.
        await sendEmail({
          to: plan.email.to,
          bcc: [CUSTOMER_EMAIL_BCC],
          subject: plan.email.subject,
          text: plan.email.body,
          html: plan.email.html,
        });
        emailed = true;
      } catch (mailErr) {
        emailError = mailErr instanceof Error ? mailErr.message : String(mailErr);
        console.error(`[Fulfilment] reschedule email failed for ${plan.order.name}:`, emailError);
      }
    }

    // Tick it off on today's booking-issues card, if the order has one. The
    // order has already moved; a hiccup here is logged, not reported as a
    // failed reschedule.
    if (rules.issueId) {
      try {
        const at = new Date().toISOString();
        await appendIssueAction(rules.issueId, { kind: "rescheduled", at, byUserId: req.session.userId ?? null, byName: senderName, detail: toDate });
        if (emailed) await appendIssueAction(rules.issueId, { kind: "email_sent", at, byUserId: req.session.userId ?? null, byName: senderName, detail: `${plan.email.to} (${plan.email.variant === "permanent_saturday" ? "no Saturdays" : "temporary restriction"})` });
      } catch (logErr) {
        console.warn(`[Fulfilment] could not record the reschedule of ${plan.order.name} on the issues report:`, logErr instanceof Error ? logErr.message : logErr);
      }
    }

    // Moved from the Friday dispatch check: note it there, the same way.
    if (fridayCheckDispatchDate) {
      try {
        await recordFridayAction({
          dispatchDate: fridayCheckDispatchDate, orderId, orderName: plan.order.name, kind: "moved",
          detail: toDate, byUserId: req.session.userId ?? null, byName: senderName,
        });
      } catch (logErr) {
        console.warn(`[Fulfilment] could not record the move of ${plan.order.name} on the Friday check:`, logErr instanceof Error ? logErr.message : logErr);
      }
    }

    res.json({
      orderId,
      orderName: plan.order.name,
      fromDate,
      toDate,
      tags: plan.tagChange.after,
      deliveryAttribute: toZapietDate(toDate),
      emailed,
      emailTo: plan.email.to,
      oldApcBookings,
      ...(emailError ? { emailError } : {}),
      ...(!plan.email.to ? { emailSkipped: "Order has no email address" } : {}),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] reschedule failed for ${orderId}:`, msg);
    res.status(502).json({ error: msg });
  }
});

// Cancel is called BEFORE "Confirm & Complete" — the order has not been fulfilled
// on Shopify yet, so there is no Shopify fulfillment to undo. The only server-side
// state to reset is the APC consignment itself. The frontend removes the local
// shipment reference and returns the operator to the order list, where the order
// remains in the unfulfilled queue ready to be re-packed.
router.post("/shipments/:waybill/cancel", requireFulfilmentAccess, async (req: Request<{ waybill: string }>, res: Response) => {
  const { waybill } = req.params;

  if (!isApcConfigured()) {
    res.status(503).json({ error: "APC credentials not configured." });
    return;
  }

  try {
    const apiBase = await getTestModeApiBase();

    await cancelShipment(waybill, apiBase);

    // Stamp our ledger too. Without this the duplicate guard would keep
    // handing back this dead waybill and the order could never be re-raised.
    await db.execute(sql`UPDATE apc_consignments SET cancelled_at = NOW(), cancelled_reason = COALESCE(cancelled_reason, 'cancelled from the packing screen') WHERE waybill = ${waybill}`);

    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Fulfilment] cancel error for ${waybill}:`, msg);
    res.status(502).json({ error: msg });
  }
});

// POST /tag-dispatch — find an order by name and add the "dispatch" tag.
// Approving orders for dispatch is its own grantable ability now (Graeme,
// 2026-09-09): manager-and-up by default, or the "Tag orders for dispatch"
// grant — no longer implied by merely being able to open the packing page.
router.post("/tag-dispatch", requireFeature("ability.tag_dispatch"), async (req: Request, res: Response) => {
  const { orderName } = req.body as { orderName?: string };
  if (!orderName || typeof orderName !== "string" || !orderName.trim()) {
    res.status(400).json({ error: "orderName is required" });
    return;
  }
  try {
    const order = await findOrderByName(orderName.trim());
    if (!order) {
      res.status(404).json({ error: `Order ${orderName.trim()} not found` });
      return;
    }
    // Never approve a held or cancelled order for despatch — step one of
    // the wave. "#137271 was cancelled on 16 Oct — not despatched."
    if (await refuseIfChargeback(res, "POST /tag-dispatch", { orderId: order.id, orderName: order.name, tags: order.tags, cancelledAt: order.cancelled_at ?? null })) return;

    const alreadyTagged = isDispatchTagged(order.tags);
    if (!alreadyTagged) {
      await addTagToOrder(order.id, order.tags, "dispatch");
    }

    let postcodeCheck: { available: boolean; reason?: string; serviceCode: string } | undefined;
    const tags = order.tags.split(",").map(t => t.trim());
    const dateTag = tags.find(t => DATE_TAG_RE.test(t));
    // Postcode coverage only matters when the app is creating APC
    // consignments. With apc_enabled=false the operator books couriers
    // manually, so don't call APC at all (and don't record blocking rows).
    // Auto-validate postcodes only in "full" mode, where the app itself books
    // the consignment and a bad postcode would fail at label time. In
    // "reconcile" mode consignments are uploaded to APC by hand — APC flags
    // service problems there, so a stored failure here must never gate the
    // scanner (2026-07-29: stale LW16 rejections blocked the whole pick list).
    const apcEnabledForTagging = (await getApcMode()) === "full";
    if (apcEnabledForTagging && isApcConfigured() && dateTag) {
      postcodeCheck = await validateOrderPostcode(order, dateTag);
    }

    res.json({
      ok: true,
      alreadyTagged,
      postcodeCheck: postcodeCheck ? { available: postcodeCheck.available, reason: postcodeCheck.reason } : undefined,
      order: {
        id: order.id,
        name: order.name,
        customer: order.customer,
        fulfillment_status: order.fulfillment_status,
        tags: alreadyTagged ? order.tags : [order.tags, "dispatch"].filter(Boolean).join(", "),
      },
    });
  } catch (err: any) {
    console.error("[Fulfilment] tag-dispatch error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

router.post("/tag-dispatch-bulk", requireFeature("ability.tag_dispatch"), async (req: Request, res: Response) => {
  // `orderIds` is the precise path: the picking screen can filter by multiple
  // box categories, arbitrary order tags and products, and the server cannot
  // re-derive that from a single `category` string. When the client sends the
  // ids it has actually filtered to, we tag exactly those — what the operator
  // sees is what gets tagged. `category` remains for older callers.
  const { tag, category, orderIds } = req.body as {
    tag?: string; category?: string; orderIds?: number[];
  };
  if (!tag) {
    res.status(400).json({ error: "tag is required" });
    return;
  }
  if (!orderIds && !category) {
    res.status(400).json({ error: "orderIds or category is required" });
    return;
  }
  const validCategories = ["small box", "large box", "wholesale", "other", "all"];
  if (!orderIds && category && !validCategories.includes(category)) {
    res.status(400).json({ error: `Invalid category. Must be one of: ${validCategories.join(", ")}` });
    return;
  }

  try {
    const orders = await getOrdersByTag(tag);
    // bulkTagCandidates: unfulfilled, NOT CANCELLED (#137271, 21 Oct 2026),
    // not already tagged, and never a collection — a collection is bagged
    // and handed over at the unit, so a "tag everything" call can't stamp one.
    const candidates = bulkTagCandidates(orders);
    // Orders with an open chargeback are never approved for despatch; they
    // come back in `heldForChargeback` so the operator sees why.
    await ensureFreshDisputes(DISPUTE_ON_DEMAND_MIN_AGE_MS);
    const untagged: typeof candidates = [];
    const heldForChargeback: string[] = [];
    for (const o of candidates) {
      const d = await checkDispatch({ orderId: o.id, orderName: o.name, tags: o.tags, cancelledAt: o.cancelled_at ?? null, mode: DISPATCH_PATHS["POST /tag-dispatch-bulk"] });
      if (d.allowed) untagged.push(o);
      else heldForChargeback.push(o.name);
    }

    // Even when ids are supplied, only ever tag orders that are genuinely
    // untagged and unfulfilled *within this date tag* — a stale or hand-crafted
    // id can't reach an order outside the day being picked.
    // Small or large the way the label is booked — weight overrules a stale
    // Small Box tag (#424, lib/parcel-weight.ts boxSizeCategory).
    const largeFromGrams = orderIds || category === "all" ? 0 : await loadLargeBoxThresholdGrams();
    const toTag = orderIds
      ? untagged.filter(o => orderIds.includes(o.id))
      : category === "all"
        ? untagged
        : untagged.filter(o => boxSizeCategory(o.tags, o.total_weight, largeFromGrams) === category);

    let tagged = 0;
    const postcodeIssues: Array<{ orderName: string; reason: string }> = [];
    // Same gate as /tag-dispatch: only pre-validate postcodes when the app
    // itself will create the APC consignments.
    // Auto-validate postcodes only in "full" mode, where the app itself books
    // the consignment and a bad postcode would fail at label time. In
    // "reconcile" mode consignments are uploaded to APC by hand — APC flags
    // service problems there, so a stored failure here must never gate the
    // scanner (2026-07-29: stale LW16 rejections blocked the whole pick list).
    const apcEnabledForTagging = (await getApcMode()) === "full";
    for (const order of toTag) {
      await addTagToOrder(order.id, order.tags, "dispatch");
      tagged++;

      if (apcEnabledForTagging && isApcConfigured()) {
        const check = await validateOrderPostcode(order, tag);
        if (!check.available) {
          postcodeIssues.push({ orderName: order.name, reason: check.reason ?? "Service not available" });
        }
      }
    }

    res.json({ ok: true, tagged, total: toTag.length, postcodeIssues, heldForChargeback });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] tag-dispatch-bulk error:", msg);
    res.status(502).json({ error: msg });
  }
});

// ── Batch consignment booking ──────────────────────────────────────────────
// Booking the whole wave in one go replaces the spreadsheet upload. The risk
// Graeme named is not the booking itself — it's a partial failure nobody
// notices, leaving some orders without a label and no way to tell which.
// So the flow is deliberately two-stage: a preflight that reports everything
// questionable BEFORE anything is booked, then a batch that reports the
// outcome of every single order individually and never fails silently.

type PreflightOrder = {
  orderId: number;
  orderName: string;
  customerName: string;
  serviceCode: string | null;
  boxCategory: "small box" | "large box" | "wholesale" | "other";
  weightKg: number;
  existingWaybill: string | null;
  problems: string[];
  reviews: string[];
  /** Shortened address lines, spelled out (lost words, label, suggestion) —
   *  shown as a picture, not a sentence (2026-10-26). */
  addressLosses?: AddressLoss[];
};

async function buildPreflight(tag: string, dispatchDate: Date, chargebackHeld: ReadonlySet<number> = new Set()) {
  const [smallWeekday, largeWeekday, smallFriday, largeFriday, weightThreshStr] = await Promise.all([
    getAppSetting("apc_service_code_small_weekday"),
    getAppSetting("apc_service_code_large_weekday"),
    getAppSetting("apc_service_code_small_friday"),
    getAppSetting("apc_service_code_large_friday"),
    getAppSetting("apc_weight_threshold_grams"),
  ]);
  const codesConfigured = !!(smallWeekday && largeWeekday && smallFriday && largeFriday);
  const weightThresholdG = Number(weightThreshStr) || 1000;

  const { normaliseAddress } = await import("../services/apc");
  // settledOrders: an order still inside AfterSell's 15-minute window can
  // gain items — a consignment booked now would carry the pre-upsell weight.
  const tagged = settledOrders(await getOrdersByTagIncludingCancelled(tag)).filter(o =>
    o.fulfillment_status !== "fulfilled",
  );
  // Cancelled orders are never booked (21 Oct 2026). One that was already
  // approved for dispatch before it was cancelled (#137271) is listed as
  // blocked so the operator sees why it isn't in the wave; an untagged
  // cancelled order simply isn't part of the day.
  const cancelledTagged = tagged.filter(o => isCancelledOrder(o) && isDispatchTagged(o.tags) && isPartOfDespatchWave(o.tags));
  // Nothing to pack (gift card / Club membership only) = nothing to book.
  const unfulfilled = tagged.filter(o => !isCancelledOrder(o) && hasSomethingToPack(o));
  // Collections are handled on their own collection day, not by the despatch
  // wave that shares their date tag — so they are neither booked nor chased
  // for approval here. Kept aside rather than dropped: they still get their
  // own "never APC" line so the operator can see they were accounted for.
  const collectionOrders = unfulfilled.filter(o => isCollectionOrder(o.tags));
  const waveOrders = unfulfilled.filter(o => isPartOfDespatchWave(o.tags));
  const orders = waveOrders.filter(o => isDispatchTagged(o.tags));

  const ready: PreflightOrder[] = [];
  const needsReview: PreflightOrder[] = [];
  const blocked: PreflightOrder[] = [];
  const alreadyBooked: PreflightOrder[] = [];
  const localDeliveries: PreflightOrder[] = [];

  /** The plain row shape, for the buckets that need no address work. */
  const basicRow = (order: (typeof unfulfilled)[number], problems: string[]): PreflightOrder => ({
    orderId: order.id,
    orderName: order.name,
    customerName: order.shipping_address?.name
      ?? `${order.customer?.first_name ?? ""} ${order.customer?.last_name ?? ""}`.trim(),
    serviceCode: null,
    boxCategory: "other",
    weightKg: Math.round((order.total_weight ?? 0) / 100) / 10,
    existingWaybill: null,
    problems,
    reviews: [],
  });

  // Collections are listed whether or not they carry the dispatch tag — they
  // never do, and that is correct. Before this they fell through to
  // "not tagged" and were reported as an error on a day nobody was even
  // collecting them (Graeme, 2026-09-03).
  const collections: PreflightOrder[] = collectionOrders.map(order => basicRow(order, []));

  // Untagged orders are NOT bookable — tagging is step one and a label must
  // never run ahead of it. They used to be filtered away silently, which
  // read as "that's the whole day"; now they're reported so the operator
  // can see what still needs approving (Graeme, 2026-08-29). Collections are
  // excluded: they are not part of this wave and are never tagged.
  const notTagged: PreflightOrder[] = waveOrders
    .filter(o => !isDispatchTagged(o.tags))
    .map(order => basicRow(order, ["Not tagged for dispatch — tag it first"]));

  for (const order of cancelledTagged) {
    blocked.push(basicRow(order, [cancelledOrderMessage(order.name, order.cancelled_at)]));
  }

  for (const order of orders) {
    const tags = order.tags.split(",").map(t => t.trim().toLowerCase());
    // The pile it shows under matches the label it will be booked on (#424).
    const boxCategory: PreflightOrder["boxCategory"] = boxSizeCategory(order.tags, order.total_weight, weightThresholdG);

    const row: PreflightOrder = {
      orderId: order.id,
      orderName: order.name,
      customerName: order.shipping_address?.name
        ?? `${order.customer?.first_name ?? ""} ${order.customer?.last_name ?? ""}`.trim(),
      serviceCode: codesConfigured
        ? pickServiceCode(order, { smallWeekday: smallWeekday!, largeWeekday: largeWeekday!, smallFriday: smallFriday!, largeFriday: largeFriday! }, weightThresholdG, dispatchDate)
        : null,
      boxCategory,
      weightKg: Math.round((order.total_weight ?? 0) / 100) / 10,
      existingWaybill: null,
      problems: [],
      reviews: [],
    };

    // Collections were split out before this loop — they are picked up from
    // the unit in a brown paper bag and must never get a consignment
    // (Graeme, 2026-08-28).
    // Local deliveries go on the van — they must never get a consignment.
    if (tags.some(isLocalDeliveryTag)) {
      localDeliveries.push(row);
      continue;
    }

    // Chargeback hold — blocked whatever else is true of it (19 Oct 2026).
    if (isHeldForChargeback(order, chargebackHeld)) {
      row.problems.push("Chargeback open — do not send");
      blocked.push(row);
      continue;
    }

    // Same rule as booking (lib/apc-consignment-ledger.ts), read-only here:
    // only today's live booking for this date counts as "already booked". An
    // older one is listed as a note and a new consignment will be booked.
    const existing = await peekReusableConsignment(order.id, reuseContext(tag));
    if (existing.action === "reuse") {
      row.existingWaybill = existing.waybill;
      alreadyBooked.push(row);
      continue;
    }
    if (existing.waybill) row.reviews.push(existing.message);

    const sa = order.shipping_address;
    if (!sa) row.problems.push("No shipping address");
    else {
      if (!sa.address1?.trim()) row.problems.push("No street address");
      if (!sa.zip?.trim()) row.problems.push("No postcode");
      if (!sa.city?.trim()) row.problems.push("No town");
      const norm = normaliseAddress(sa.address1 ?? "", sa.address2 ?? undefined, sa.city ?? "", { postcode: sa.zip, countryCode: sa.country_code ?? "GB" });
      // A shortened line with its loss worked out is drawn from `loss`; its
      // sentence and the matching "truncated from" warning would only say
      // the same thing again in a paragraph.
      const losses = norm.review.flatMap(f => (f.loss ? [f.loss] : []));
      if (losses.length) row.addressLosses = losses;
      for (const flag of norm.review) if (!flag.loss) row.reviews.push(flag.message);
      for (const w of norm.warnings) {
        if (losses.some(l => w.startsWith(`${l.field === "Town" ? "City" : l.field} truncated from`))) continue;
        row.reviews.push(w);
      }
      // Still "needs a look" even when the only note is the picture.
      if (losses.length && row.reviews.length === 0) row.reviews.push(losses.every(l => l.safe) ? "Address shortened — nothing that matters lost" : "Address shortened — check what's lost");
    }
    if (!codesConfigured) row.problems.push("APC service codes not configured in Settings");

    if (row.problems.length > 0) blocked.push(row);
    else if (row.reviews.length > 0) needsReview.push(row);
    else ready.push(row);
  }

  return {
    tag,
    codesConfigured,
    counts: {
      total: orders.length,
      ready: ready.length,
      needsReview: needsReview.length,
      blocked: blocked.length,
      alreadyBooked: alreadyBooked.length,
      localDeliveries: localDeliveries.length,
      collections: collections.length,
      notTagged: notTagged.length,
    },
    ready, needsReview, blocked, alreadyBooked, localDeliveries, collections, notTagged,
  };
}

// GET /batch-preflight?tag=YYYY-MM-DD — what WOULD happen. Books nothing.
router.get("/batch-preflight", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag, dispatchDate } = req.query as { tag?: string; dispatchDate?: string };
  if (!tag) { res.status(400).json({ error: "tag query param required" }); return; }
  try {
    // The list is refreshed once here; each order is then judged from it.
    const chargebackHeld = await heldOrderIdSet("GET /batch-preflight");
    res.json(await buildPreflight(tag, dispatchDate ? new Date(dispatchDate) : new Date(tag), chargebackHeld));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] batch-preflight error:", msg);
    res.status(502).json({ error: msg });
  }
});

// POST /batch-book — body { tag, orderIds[], dispatchDate? }
// Books each order in turn. One order failing never stops the rest, and every
// order comes back with its own outcome so a partial run is fully accounted
// for. Orders that already hold a live consignment are skipped, not re-booked.
router.post("/batch-book", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const parsed = z.object({
    tag: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    orderIds: z.array(z.number()).min(1).max(500),
    dispatchDate: z.string().optional(),
    // Retry path: book these orders on a specific service code instead of
    // pickServiceCode's choice — e.g. Isle of Wight postcodes take ND but
    // not the Lightweight small-box code (2026-08-26).
    serviceCodeOverride: z.string().min(1).max(20).optional(),
    // A second attempt at an order that already went through one booking run
    // — see the duplicate check below. Set by the Retry buttons on the batch
    // report, never by a first run.
    retry: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "tag and orderIds[] are required" }); return; }
  if (!isApcConfigured()) { res.status(503).json({ error: "APC credentials not configured." }); return; }

  const { tag, orderIds, serviceCodeOverride, retry: isRetry = false } = parsed.data;
  // A first booking is anyone's (Graeme, 9 Nov 2026); a retry or a different
  // service code is fixing a problem, which stays with the trained people.
  if (batchBookNeedsFixPermission(parsed.data)) {
    const role = await resolveRole(req);
    if (!role || !(await userCan(req.session.userId, role, "ability.book_apc_labels"))) {
      res.status(403).json({ error: FIX_PERMISSION_MESSAGE });
      return;
    }
  }
  const dispatchDate = parsed.data.dispatchDate ? new Date(parsed.data.dispatchDate) : new Date(tag);
  const bookedBy = await resolveUserName(req);

  // One booking run at a time (7 Dec 2026: two computers booked the same
  // orders at once and 89 got two consignments). A second run is refused
  // here, whatever the other screen had loaded; see lib/apc-booking-run.ts.
  let lock: Awaited<ReturnType<typeof acquireBookingRun>>;
  try {
    lock = await acquireBookingRun({ tag, byUserId: req.session.userId ?? null, byName: bookedBy, total: orderIds.length });
  } catch (lockErr) {
    console.error("[Fulfilment] batch-book could not take the booking lock:", lockErr instanceof Error ? lockErr.message : lockErr);
    res.status(503).json({ error: "Couldn't start booking just now — nothing was booked. Try again in a moment." });
    return;
  }
  if (!lock.ok) {
    res.status(409).json({ error: bookingBusyMessage(lock.running), running: lock.running });
    return;
  }

  try {
    const [smallWeekday, largeWeekday, smallFriday, largeFriday, weightThreshStr, testModeSetting] = await Promise.all([
      getAppSetting("apc_service_code_small_weekday"),
      getAppSetting("apc_service_code_large_weekday"),
      getAppSetting("apc_service_code_small_friday"),
      getAppSetting("apc_service_code_large_friday"),
      getAppSetting("apc_weight_threshold_grams"),
      getAppSetting("apc_test_mode"),
    ]);
    if (!smallWeekday || !largeWeekday || !smallFriday || !largeFriday) {
      res.status(400).json({ error: "APC service codes not configured. Set all four in Settings." });
      return;
    }
    const apiBase = testModeSetting === "true" ? APC_TRAINING_BASE : undefined;
    const weightThresholdG = Number(weightThreshStr) || 1000;

    // Including cancelled orders so a cancelled id comes back "skipped —
    // was cancelled" instead of vanishing from the report (21 Oct 2026).
    const all = await getOrdersByTagIncludingCancelled(tag);
    const wanted = new Set(orderIds);
    const orders = all.filter(o => wanted.has(o.id));
    // Chargeback holds: refresh the list once for the whole batch, then judge
    // each order from it — never a Shopify call per order.
    await ensureFreshDisputes(DISPUTE_ON_DEMAND_MIN_AGE_MS);

    const results: Array<{
      orderId: number; orderName: string;
      /** Deep link into the Shopify admin, so a failure in the report can be
       *  opened and assessed without hunting for the order by hand. */
      adminUrl: string;
      status: "booked" | "skipped" | "failed";
      waybill?: string; serviceCode?: string; reference?: string;
      reason?: string; recordError?: string;
      /** On failure: the code the booking was attempted with, and (when the
       *  failure smells like a service-availability rejection) the standard
       *  same-day code to offer as a one-tap retry. */
      usedServiceCode?: string; suggestedRetryCode?: string;
      /** The failure is something to correct on the order and try again,
       *  rather than a coverage refusal or a problem at our end. */
      dataFixable?: boolean;
      /** What APC's POSTINFO postcode sheet says this postcode can take —
       *  the manual spreadsheet check, done automatically on failure so the
       *  reschedule decision can be made from the report. */
      postcodeCheck?: string;
      postcodeService?: ReturnType<typeof postcodeServiceView>;
    }> = [];
    // Recorded APC postcode answers + who to call — fetched on the first
    // failure only, then shared by the rest of the batch.
    let postcodeContext: ReturnType<typeof loadPostcodeContext> | undefined;

    for (const order of orders) {
      lock.progress(results.length);
      const tagsLower = order.tags.split(",").map(t => t.trim().toLowerCase());
      // Tagging comes FIRST. A courier label commits us to shipping the
      // order, so it must never run ahead of the approval that says the
      // order is going out. The preflight already only offers dispatch-
      // tagged orders; this is the guard that makes it true of the booking
      // itself, whatever ids arrive in the body (Graeme, 2026-08-29).
      if (!isDispatchTagged(order.tags)) {
        results.push({
          orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id),
          status: "skipped", reason: "Not tagged for dispatch — tag it first",
        });
        continue;
      }
      const hold = await checkDispatch({ orderId: order.id, orderName: order.name, tags: order.tags, cancelledAt: order.cancelled_at ?? null, mode: DISPATCH_PATHS["POST /batch-book"] });
      if (!hold.allowed) {
        results.push({
          orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id),
          status: "skipped", reason: hold.message,
        });
        continue;
      }
      if (tagsLower.some(isLocalDeliveryTag)) {
        results.push({ orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id), status: "skipped", reason: "Local delivery — no courier label" });
        continue;
      }
      // Only today's live booking for this date is "already booked"
      // (incident #136845). Anything older is retired and a new one booked.
      const existing = await reusableConsignmentFor(order.id, reuseContext(tag), { apiBase, checkApc: true });
      if (existing.decision.action === "reuse") {
        results.push({ orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id), status: "skipped", reason: "Already has today's consignment", waybill: existing.decision.waybill });
        continue;
      }
      if (!order.shipping_address?.address1 || !order.shipping_address?.zip) {
        results.push({ orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id), status: "failed", reason: "Missing address or postcode", dataFixable: true });
        continue;
      }

      // ── Retry only: ask APC itself before booking again ──────────────────
      // A "failed" row means one of two very different things. Usually APC
      // rejected the request and nothing exists — the Delivery City case,
      // safe to retry. But a booking can also succeed at APC and fall over
      // before we record the number, and that consignment is real and
      // invoiced. Our ledger (checked above) cannot see it; only APC can.
      //
      // A first run doesn't pay for this — it would be one extra lookup per
      // order across a 150-order batch. A retry is by definition a second
      // attempt, so it is exactly where the lookup earns its keep.
      if (isRetry) {
        try {
          // Only a consignment we have NEVER seen counts: one we recorded and
          // then cancelled must not be resurrected, and APC cannot tell us it
          // is cancelled.
          const known = await knownWaybillsFor(order.id);
          const held = todaysUnseenConsignment(await lookupOrdersByReference(order.name, apiBase), known);
          if (held?.waybill) {
            console.log(`[Fulfilment] APC already holds ${held.waybill} for ${order.name} — reusing, not re-booking`);
            await db.execute(sql`
              INSERT INTO apc_consignments (waybill, reference, booking_reference, shopify_order_id, shopify_order_name, consignee_postcode, dispatch_tag, collection_date)
              VALUES (${held.waybill}, ${order.name}, ${order.name}, ${order.id}, ${order.name}, ${order.shipping_address.zip}, ${tag}, ${collectionDateForInsert(held.waybill)})
              ON CONFLICT DO NOTHING
            `);
            results.push({
              orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id),
              status: "skipped",
              reason: "APC already held a consignment for this order — reused, not re-booked",
              waybill: held.waybill,
            });
            continue;
          }
        } catch (lookupErr) {
          // APC unreachable: REFUSE the retry rather than book blind
          // (Graeme's call, 2026-09-03). Booking anyway risks a second real
          // consignment APC will invoice for, and a duplicate is harder to
          // undo than a label raised a few minutes later. The order keeps its
          // Retry button, so this costs a wait, not a labelless order.
          const why = lookupErr instanceof Error ? lookupErr.message : String(lookupErr);
          console.warn(`[Fulfilment] retry refused for ${order.name} — duplicate check unavailable:`, why);
          results.push({
            orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id),
            status: "failed",
            reason: "Not booked: APC couldn't be asked whether it already holds a label for this order. Nothing was created — try again shortly.",
          });
          continue;
        }
      }

      const serviceCode: string = serviceCodeOverride ?? pickServiceCode(order, { smallWeekday, largeWeekday, smallFriday, largeFriday }, weightThresholdG, dispatchDate);
      const reference = order.name;
      const sa = order.shipping_address;
      let specialInstructions = "X227 - PERISHABLE";
      if (order.note?.trim()) specialInstructions = `${specialInstructions} ${order.note.trim()}`.slice(0, 50);

      try {
        const result = await createShipment({
          serviceCode,
          companyName: sa.company?.trim() || "Home Delivery",
          recipient: {
            name: sa.name || `${order.customer?.first_name ?? ""} ${order.customer?.last_name ?? ""}`.trim(),
            address1: sa.address1,
            address2: sa.address2,
            city: sa.city,
            postcode: sa.zip,
            country: sa.country_code ?? "GB",
            phone: sa.phone ?? order.customer?.phone,
            email: order.customer?.email,
          },
          parcels: [{ weight: declaredWeightFor(order, serviceCode, { smallWeekday, largeWeekday, smallFriday, largeFriday }) }],
          reference,
          specialInstructions,
          // Nothing is printed here — the packing screen fetches each label
          // live when it prints it. Without this, every booking pays
          // fetchLabel's retry loop (up to ~12s) for a PDF that is discarded,
          // which is what made a 24-order batch take five minutes.
          skipLabel: true,
          ...(apiBase ? { apiBase } : {}),
        });

        const recordError = await recordConsignment({
          waybill: result.consignmentNumber,
          reference,
          orderId: order.id,
          orderName: order.name,
          postcode: sa.zip,
          trackingUrl: result.trackingUrl ?? null,
          serviceCode,
          dispatchTag: tag,
          bookedBy,
        });

        // Booked, so any earlier coverage refusal is history — clear the mark
        // rather than leave it to poison later searches. No-ops when absent.
        try {
          await removeTagFromOrder(order.id, order.tags, APC_NO_SERVICE_TAG);
        } catch (tagErr) {
          console.warn(`[Fulfilment] could not clear ${APC_NO_SERVICE_TAG} from ${order.name}:`, tagErr instanceof Error ? tagErr.message : tagErr);
        }

        results.push({
          orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id), status: "booked",
          waybill: result.consignmentNumber, serviceCode, reference,
          ...(recordError ? { recordError } : {}),
        });
      } catch (bookErr) {
        const msg = bookErr instanceof Error ? bookErr.message : String(bookErr);
        console.error(`[Fulfilment] batch-book FAILED for ${order.name}:`, msg);

        // Mark the order in Shopify when the courier is refusing on COVERAGE
        // grounds, so it can be searched for and segmented there rather than
        // only living in a batch report that disappears with the dialog.
        // Narrow on purpose: an auth outage or a missing postcode must never
        // leave a permanent "we can't deliver here" mark on the order.
        let taggedNoService = false;
        if (isNoServiceFailure(msg)) {
          try {
            await addTagToOrder(order.id, order.tags, APC_NO_SERVICE_TAG);
            taggedNoService = true;
          } catch (tagErr) {
            // Tagging is a convenience; never let it turn a reported failure
            // into an unreported one.
            console.warn(`[Fulfilment] could not tag ${order.name} ${APC_NO_SERVICE_TAG}:`, tagErr instanceof Error ? tagErr.message : tagErr);
          }
        }

        // Suggest the standard (large/ND) code for the same day-type when a
        // Lightweight small-box booking is refused — restricted routes (e.g.
        // Isle of Wight) often accept ND while rejecting Lightweight with a
        // bare 104. Only when no override was already in play.
        let suggestedRetryCode: string | undefined;
        if (!serviceCodeOverride && (/\b104\b/.test(msg) || isNoServiceFailure(msg))) {
          if (serviceCode === smallWeekday && largeWeekday !== smallWeekday) suggestedRetryCode = largeWeekday;
          else if (serviceCode === smallFriday && largeFriday !== smallFriday) suggestedRetryCode = largeFriday;
        }
        // The manual step this failure used to trigger: open APC's POSTINFO
        // spreadsheet and look the postcode up before deciding what to do.
        // Done here instead, so the answer sits under the failure itself
        // (Graeme, 2026-09-04). Local table plus what APC customer service
        // has told us since (apc_postcode_overrides) — loaded once per batch,
        // only when something fails; degrades to the table alone.
        postcodeContext ??= loadPostcodeContext();
        const { overrides: postcodeOverrides, contact: apcContact } = await postcodeContext;
        const postcodeLookup = postcodeServiceFor(sa.zip, postcodeOverrides);
        const postcodeCheck = postcodeLookup?.summary;
        // The same answer as separate facts, plus advice when APC refused a
        // service the table says this depot normally offers: call APC
        // customer service (number from Contacts) and record whether the
        // restriction is temporary or permanent (Graeme, 2026-10-02).
        // Saturday delivery = the Friday-dispatch service codes.
        const postcodeService = postcodeLookup?.service ? postcodeServiceView(postcodeLookup.service) : undefined;
        const advice = postcodeService
          ? postcodeRefusalAdvice(postcodeService, {
              saturdayDelivery: serviceCode === smallFriday || serviceCode === largeFriday,
              refusedNoService: isNoServiceFailure(msg),
            }, apcContact)
          : null;
        const postcodeAdvice = advice?.text ?? null;

        results.push({
          orderId: order.id, orderName: order.name, adminUrl: shopifyAdminOrderUrl(order.id),
          status: "failed", reason: msg,
          usedServiceCode: serviceCode,
          ...(postcodeCheck ? { postcodeCheck } : {}),
          ...(postcodeService ? { postcodeService } : {}),
          ...(postcodeAdvice ? { postcodeAdvice } : {}),
          ...(advice ? { postcodeAdviceKind: advice.kind, postcodeAdviceService: advice.service } : {}),
          ...(advice?.call ? { postcodeCall: advice.call } : {}),
          ...(suggestedRetryCode ? { suggestedRetryCode } : {}),
          ...(taggedNoService ? { taggedNoService } : {}),
          ...(isDataFixableFailure(msg) ? { dataFixable: true } : {}),
        });
      }
    }

    const missing = orderIds.filter(id => !results.some(r => r.orderId === id));
    for (const id of missing) {
      // Still linkable: "not found on this dispatch day" usually means the
      // order was re-tagged mid-batch, and the admin page is where that gets
      // sorted out.
      results.push({ orderId: id, orderName: `(order ${id})`, adminUrl: shopifyAdminOrderUrl(id), status: "failed", reason: "Order not found on this dispatch day" });
    }

    // Keep today's failures (and any later success) so the issues report
    // can be reopened from the packing screen without booking again
    // (Graeme, 2026-10-09). Never allowed to lose the outcome below: a
    // failure here is logged and flagged on the response.
    let issuesSaved = true;
    try {
      const fridayCodes = new Set([smallFriday, largeFriday]);
      await recordBookingRun({
        tag,
        results,
        orderFacts: new Map(orders.map(o => [o.id, {
          customerName: o.shipping_address?.name || [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(" ") || null,
          customerFirstName: o.customer?.first_name || o.shipping_address?.name?.split(/\s+/)[0] || null,
          customerEmail: o.email || o.contact_email || o.customer?.email || null,
          postcode: o.shipping_address?.zip ?? null,
        }])),
        isSaturdayCode: code => !!code && fridayCodes.has(code),
        isNoService: isNoServiceFailure,
        bookedBy,
      });
    } catch (saveErr) {
      issuesSaved = false;
      console.error("[Fulfilment] could not save the booking issues report:", saveErr instanceof Error ? saveErr.message : saveErr);
    }

    // Read the new consignments' APC tracking in the background so opening
    // an order uses the cached answer instead of waiting on APC (#339).
    refreshTodaysTrackingInBackground(apiBase);

    res.json({
      tag,
      issuesSaved,
      booked: results.filter(r => r.status === "booked").length,
      skipped: results.filter(r => r.status === "skipped").length,
      failed: results.filter(r => r.status === "failed").length,
      recordErrors: results.filter(r => r.recordError).length,
      results,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] batch-book error:", msg);
    res.status(502).json({ error: msg });
  } finally {
    await lock.release();
  }
});

// GET /batch-book/status — is a booking run going right now, whose, and how
// far has it got? Every packing screen asks every few seconds, so the Book
// button is switched off everywhere the moment someone starts.
router.get("/batch-book/status", requireFulfilmentAccess, (_req: Request, res: Response) => {
  res.json({ running: currentBookingRun() });
});

// GET /booked-not-dispatched?tag= — end of day: consignments raised for this
// dispatch day whose Shopify order never got fulfilled. Each one is a label
// APC may still collect against, so they need cancelling or explaining.
router.get("/booked-not-dispatched", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) { res.status(400).json({ error: "tag query param required" }); return; }
  try {
    const rows = await db.execute<{ waybill: string; shopify_order_id: string; shopify_order_name: string; service_code: string | null; booked_by: string | null; created_at: Date }>(sql`
      SELECT waybill, shopify_order_id, shopify_order_name, service_code, booked_by, created_at
      FROM apc_consignments
      WHERE dispatch_tag = ${tag} AND cancelled_at IS NULL
      ORDER BY created_at
    `);
    if (rows.rows.length === 0) { res.json({ tag, outstanding: [] }); return; }

    const orders = await getOrdersByTagIncludingCancelled(tag);
    const fulfilled = new Set(orders.filter(o => o.fulfillment_status === "fulfilled").map(o => o.id));
    // A label for an order cancelled in Shopify since it was booked must be
    // cancelled by a person (21 Oct 2026) — flagged so it reads that way.
    const cancelled = new Set(orders.filter(isCancelledOrder).map(o => o.id));
    const outstanding = rows.rows
      .filter(r => !fulfilled.has(Number(r.shopify_order_id)))
      .map(r => ({
        cancelledInShopify: cancelled.has(Number(r.shopify_order_id)),
        waybill: r.waybill,
        orderId: Number(r.shopify_order_id),
        orderName: r.shopify_order_name,
        serviceCode: r.service_code,
        bookedBy: r.booked_by,
        bookedAt: r.created_at,
      }));
    res.json({ tag, checked: rows.rows.length, outstanding });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] booked-not-dispatched error:", msg);
    res.status(502).json({ error: msg });
  }
});

// POST /consignments/:waybill/mark-cancelled
// APC's API reports a cancelled consignment exactly like a live one — the
// reference lookup still returns it and the waybill lookup still answers
// SUCCESS with a label (verified 2026-08-12). So a cancellation made inside
// Hypaship is invisible to us and we cannot detect it automatically. This is
// the manual escape hatch: it marks our record dead so the order can be
// re-booked under the same order number. It does NOT call APC — the
// consignment is already cancelled there.
router.post("/consignments/:waybill/mark-cancelled", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { waybill } = req.params;
  if (!waybill) { res.status(400).json({ error: "waybill required" }); return; }
  try {
    const result = await db.execute(sql`
      UPDATE apc_consignments SET cancelled_at = NOW(), cancelled_reason = COALESCE(cancelled_reason, 'marked cancelled by hand (cancelled in APC)')
      WHERE waybill = ${waybill} AND cancelled_at IS NULL
      RETURNING shopify_order_name
    `);
    if (result.rows.length === 0) {
      res.status(404).json({ error: "No live consignment with that number" });
      return;
    }
    console.log(`[Fulfilment] ${waybill} marked cancelled by hand (cancelled in APC directly)`);
    res.json({ ok: true, orderName: (result.rows[0] as { shopify_order_name: string }).shopify_order_name });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] mark-cancelled error:", msg);
    res.status(500).json({ error: msg });
  }
});

// GET /consignments?tag=YYYY-MM-DD
// Which orders on this dispatch day already have an APC consignment booked.
// Lets the picking screen tell the packer the truth BEFORE they commit —
// "this order already has a consignment, it will be reused" rather than
// "this will create a real consignment". Reads our own ledger only, so it's
// a cheap local query with no APC round-trip.
router.get("/consignments", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required" });
    return;
  }
  try {
    const orders = await getOrdersByTag(tag);
    const ids = orders.map(o => o.id);
    if (ids.length === 0) { res.json({ tag, consignments: [] }); return; }
    // Only what WILL be reused counts: today's live booking for this date
    // (lib/apc-consignment-ledger.ts). An old one would be ignored on open,
    // so the dialog must not promise to reuse it (incident #136845).
    const reusable = await reusableConsignmentsFor(ids, () => reuseContext(tag));
    res.json({
      tag,
      consignments: [...reusable.entries()].map(([orderId, c]) => ({
        orderId,
        waybill: c.waybill,
        trackingUrl: c.trackingUrl,
      })),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] consignments error:", msg);
    res.status(502).json({ error: msg });
  }
});

router.get("/postcode-validations", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required" });
    return;
  }
  try {
    const rows = await db.execute(sql`
      SELECT DISTINCT ON (shopify_order_id) shopify_order_id, postcode, service_code, available, reason, checked_at
      FROM postcode_validations
      WHERE dispatch_tag = ${tag}
      ORDER BY shopify_order_id, checked_at DESC
    `);
    res.json(rows.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] postcode-validations error:", msg);
    res.status(500).json({ error: msg });
  }
});

// GET /address-review?tag=YYYY-MM-DD
// Runs every order for a dispatch day through the APC address normaliser and
// returns only the ones it could not resolve confidently — a conflicting
// postcode, a town too long for APC's 35-character field. Read-only: it books
// nothing and calls no external service, it just reshapes the addresses we
// already hold and reports what a human should look at before a label is
// printed. Replaces hunting for yellow cells in the spreadsheet.
router.get("/address-review", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required" });
    return;
  }
  try {
    const { normaliseAddress } = await import("../services/apc");
    const orders = await getOrdersByTag(tag);
    const flagged = orders
      .filter(o => o.fulfillment_status !== "fulfilled" && o.shipping_address)
      .map(o => {
        const sa = o.shipping_address!;
        const result = normaliseAddress(sa.address1, sa.address2, sa.city, {
          postcode: sa.zip,
          countryCode: sa.country_code ?? "GB",
        });
        return {
          orderId: o.id,
          orderName: o.name,
          review: result.review,
          normalised: {
            address1: result.address1,
            address2: result.address2 ?? null,
            city: result.city,
            county: result.county ?? null,
            postcode: sa.zip,
          },
        };
      })
      .filter(r => r.review.length > 0);
    res.json({ tag, checked: orders.length, flagged });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] address-review error:", msg);
    res.status(502).json({ error: msg });
  }
});

router.post("/postcode-recheck", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { orderId, tag } = req.body as { orderId?: number; tag?: string };
  if (!orderId || !tag) {
    res.status(400).json({ error: "orderId and tag are required" });
    return;
  }

  try {
    const orders = await getOrdersByTag(tag);
    const order = orders.find(o => o.id === orderId);
    if (!order) {
      res.status(404).json({ error: `Order #${orderId} not found in tag "${tag}"` });
      return;
    }

    const result = await validateOrderPostcode(order, tag);
    res.json({
      orderId,
      postcode: order.shipping_address?.zip ?? "",
      serviceCode: result.serviceCode,
      available: result.available,
      reason: result.reason,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] postcode-recheck error:", msg);
    res.status(502).json({ error: msg });
  }
});

router.post("/postcode-validate-tag", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag } = req.body as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag is required" });
    return;
  }

  try {
    const orders = await getOrdersByTag(tag);
    const unfulfilled = orders.filter(o => o.fulfillment_status !== "fulfilled");
    const dispatched = unfulfilled.filter(o => isDispatchTagged(o.tags));

    let checked = 0;
    const issues: Array<{ orderName: string; orderId: number; reason: string }> = [];

    for (const order of dispatched) {
      const result = await validateOrderPostcode(order, tag);
      checked++;
      if (!result.available) {
        issues.push({ orderName: order.name, orderId: order.id, reason: result.reason ?? "Service not available" });
      }
    }

    res.json({ ok: true, checked, issues });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] postcode-validate-tag error:", msg);
    res.status(502).json({ error: msg });
  }
});

// Marker tag we set on every Shopify order we've decremented production_fridge
// stock for. Two paths set it: the in-app fulfil flow at POST /orders/:id/complete
// and the manual "Process Fulfilled Today" button below. Both consult the tag
// (via Shopify's `-tag:` search filter) to avoid double-decrementing the same
// order — historically /complete used a separate shopify_fulfilment_tracking
// table for this, which the button never read, so an order fulfilled in-app
// would still be re-decremented on the next button click.
const FACTORY_NUMBER_TAG = "factory-number-adjusted";

// Marker tag we set after the in-app picker has successfully called Shopify's
// fulfilOrder endpoint and Shopify confirmed the fulfilment. Lets the
// end-of-dispatch audit answer "did the app actually fulfil this in Shopify,
// or did Shopify silently reject it?" without re-querying Shopify per order.
const FULFILLED_BY_APP_TAG = "fulfilled-by-app";

const CompleteOrderBody = z.object({
  // Optional when apc_enabled = "false" in app_settings. We re-check
  // the flag below and require a non-empty consignment when APC is on.
  consignmentNumber: z.string().optional(),
  trackingUrl: z.string().optional(),
  // The packing screen's own id for this Complete press, and which try
  // this is — it retries through a server restart (fulfil-attempts log).
  clientAttemptId: z.string().max(80).optional(),
  tryNumber: z.number().int().min(1).max(1000).optional(),
});

router.post("/orders/:id/complete", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const orderId = Number(req.params.id);
  if (isNaN(orderId)) {
    res.status(400).json({ error: "Invalid order ID" });
    return;
  }

  const parsed = CompleteOrderBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  // Logged before anything else, finished from the answer the screen gets
  // (lib/fulfil-attempts.ts) — so an order that comes back unfulfilled
  // always has a record of what happened.
  await trackFulfilAttempt(req, res, { orderId, route: "complete", consignmentNumber: parsed.data.consignmentNumber, clientAttemptId: parsed.data.clientAttemptId, tryNumber: parsed.data.tryNumber });

  // Chargeback hold — checked live against Shopify at the moment of
  // despatch, before anything is fulfilled, tagged or decremented.
  if (await refuseIfChargeback(res, "POST /orders/:id/complete", { orderId })) return;

  const apcMode = await getApcMode();
  const apcEnabled = apcMode !== "off";
  const { consignmentNumber, trackingUrl } = parsed.data;
  // Never send the customer a waybill that isn't today's live booking:
  // #136845 went out on a consignment cancelled eight days earlier
  // (lib/apc-consignment-ledger.ts). DB + waybill date only — no APC call.
  if (apcEnabled && (await refuseStaleWaybill(res, consignmentNumber))) return;
  // Both "full" (label booked via API) and "reconcile" (label scanned off a
  // hand-raised consignment) must arrive with a number — shipping an order
  // with no tracking is exactly the failure this flow exists to prevent.
  // The one exception: orders tagged local-delivery go on the van, not APC,
  // so there is no consignment by definition. Verified from the order's own
  // tags in Shopify — never a client flag — because this is the
  // anti-mis-ship gate.
  let order: Awaited<ReturnType<typeof getOrderById>> = null;
  let localDelivery = false;
  if (apcEnabled && !consignmentNumber) {
    order = await getOrderById(orderId);
    const tagsLower = (order?.tags ?? "")
      .split(",")
      .map(t => t.trim().toLowerCase());
    // Collections and local deliveries never have a consignment: the bag
    // stays in the fridge / the box goes on the van.
    localDelivery = tagsLower.some(isLocalDeliveryTag)
      || isCollectionOrder(order?.tags);
    if (!localDelivery) {
      res.status(400).json({ error: `consignmentNumber is required when apc_mode is "${apcMode}"` });
      return;
    }
  }

  // With "Allow manual tap to pick" OFF, a line with no barcode can only
  // have been ticked by hand — refuse until its barcode is set (packer scans
  // it off the pack). Checked here, not just hidden on screen, so an old
  // cached iPad can't ship one (Graeme, 12 Oct 2026).
  if (!(await isManualTickEnabled())) {
    if (!order) order = await getOrderById(orderId);
    if (!order) {
      res.status(502).json({ error: "Couldn't read this order from Shopify to check its barcodes — try again." });
      return;
    }
    const gate = await checkPackedLines(order.line_items ?? []);
    if (!gate.ok) {
      res.status(409).json({ error: gate.message, code: "NO_BARCODE", lines: gate.lines });
      return;
    }
  }

  // Order of operations is deliberate: Shopify fulfilment FIRST, stock
  // decrement only after Shopify confirms. If Shopify rejects the order
  // (no open fulfillment_orders, cancelled, etc.) we don't touch the
  // factory number — better to leave stock untouched and surface the
  // error than to deduct for an order that never shipped.
  //
  // Tags written after Shopify success let the end-of-dispatch audit
  // distinguish three failure modes:
  //   no tags        → app never tried this order
  //   only fulfilled-by-app → Shopify shipped, but stock decrement failed
  //   both tags      → fully successful

  // 1. Shopify fulfilment — the slow, fragile, customer-facing call.
  // Local deliveries fulfil with a carrier name but no tracking number, so
  // the customer's dispatch email says "TCK Local Delivery" instead of
  // carrying an APC tracking link.
  try {
    await fulfillOrder(
      orderId,
      apcEnabled && !localDelivery ? consignmentNumber! : "",
      localDelivery ? "TCK Local Delivery" : apcEnabled ? "APC Overnight" : "",
      apcEnabled && !localDelivery ? trackingUrl : undefined,
    );
    // Shopify has the tracking number — close the ledger row so an
    // end-of-dispatch audit can tell "scanned but never pushed" from "done".
    if (consignmentNumber) await markConsignmentPushed(consignmentNumber);
  } catch (err: any) {
    if (err instanceof DispatchHeldError) {
      res.status(409).json(heldBody(err));
      return;
    }
    console.error(`[Fulfilment] completeOrder fulfilOrder FAILED for order ${orderId}:`, err.message);
    res.status(502).json({ error: err.message });
    return;
  }

  // 2. Tag the order so the audit can confirm we shipped it.
  try {
    if (!order) order = await getOrderById(orderId);
    await addTagToOrder(orderId, order?.tags ?? "", FULFILLED_BY_APP_TAG);
  } catch (tagErr) {
    const msg = tagErr instanceof Error ? tagErr.message : String(tagErr);
    console.warn(`[Fulfilment] ${FULFILLED_BY_APP_TAG} tag write FAILED for order ${orderId} (Shopify fulfilment did succeed):`, msg);
  }

  // 3. Decrement production_fridge stock + add factory-number-adjusted tag.
  // Idempotent via shopify_fulfilment_tracking — never double-decrements
  // even if /complete is called twice for the same order.
  let decrementError: string | null = null;
  try {
    const [existing] = await db
      .select({ shopifyOrderId: shopifyFulfilmentTrackingTable.shopifyOrderId })
      .from(shopifyFulfilmentTrackingTable)
      .where(eq(shopifyFulfilmentTrackingTable.shopifyOrderId, orderId));
    if (!existing) {
      if (!order) order = await getOrderById(orderId);
      if (order?.line_items && order.line_items.length > 0) {
        const result = await decrementFridgeForShopifyOrder(orderId, order.line_items, order.name);
        if (result.unmapped.length > 0) {
          console.warn(`[Fulfilment] order ${orderId} — unmapped variant ids:`, result.unmapped.join(", "));
        }
        if (result.decremented.length > 0) {
          console.log(`[Fulfilment] order ${orderId} — decremented`, result.decremented);
        }
        await db.insert(shopifyFulfilmentTrackingTable).values({
          shopifyOrderId: orderId,
          fulfilledAt: new Date(),
          source: "immediate",
        }).onConflictDoNothing();
        try {
          await addTagToOrder(orderId, order.tags ?? "", FACTORY_NUMBER_TAG);
        } catch (tagErr) {
          const msg = tagErr instanceof Error ? tagErr.message : String(tagErr);
          console.warn(`[Fulfilment] ${FACTORY_NUMBER_TAG} tag write FAILED for order ${orderId}:`, msg);
        }
      }
    }
  } catch (err: any) {
    decrementError = err.message ?? String(err);
    console.error(`[Fulfilment] inventory decrement failed for order ${orderId}:`, err);
  }

  // Shopify is shipped, customer is emailed. Even if the decrement failed,
  // we return 200 so the picker advances — the audit endpoint will surface
  // the missing factory-number tag for the operator to follow up.
  res.json({
    ok: true,
    orderId,
    consignmentNumber: consignmentNumber ?? null,
    decrementError,
  });
});

// ── Manual "Process Fulfilled Today" button ────────────────────────────────
// Replaces the old 5-minute fulfilment-poller (see index.ts note dated
// 2026-04-17). The user clicks this from the Production Plans page or
// the Stock Control → production_fridge panel, and we:
//   1. Query Shopify GraphQL for orders fulfilled today AND not yet
//      carrying the FACTORY_NUMBER_TAG.
//   2. Decrement production_fridge stock for each (same helper the
//      /orders/:id/complete path uses).
//   3. Tag each processed order with FACTORY_NUMBER_TAG so a second
//      click in the same day won't double-decrement.
//
// Dedup lives on the Shopify order itself (the tag), NOT in our local
// shopify_fulfilment_tracking table — Shopify is the source of truth,
// so a DB wipe or staging restore can't cause double-decrements.
// FACTORY_NUMBER_TAG is declared above (used by both /orders/:id/complete and
// the button — single source of truth for "this order's already been
// decremented, don't decrement again").

/**
 * Compute midnight of the current London calendar day as a UTC ISO
 * timestamp. Works correctly in both BST and GMT: we ask for the
 * current London date (en-CA gives YYYY-MM-DD), then measure London's
 * UTC offset using a noon probe (safely inside the day, away from the
 * DST-transition hour).
 */
function londonMidnightTodayUtc(): string {
  const londonDateStr = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const probe = new Date(`${londonDateStr}T12:00:00Z`);
  const londonNoon = probe.toLocaleString("sv-SE", { timeZone: "Europe/London" });
  const offsetHours = 12 - parseInt(londonNoon.slice(11, 13), 10);
  const midnight = new Date(`${londonDateStr}T00:00:00Z`);
  midnight.setUTCHours(midnight.getUTCHours() + offsetHours);
  return midnight.toISOString();
}

interface GqlOrderNode {
  id: string;            // "gid://shopify/Order/12345"
  name: string;
  updatedAt: string;
  tags: string[];
  lineItems: {
    edges: Array<{
      node: {
        quantity: number;
        currentQuantity?: number | null;
        title: string;
        variantTitle?: string | null;
        sku: string | null;
        variant: { id: string } | null;
      };
    }>;
  };
}

// "Update Factory Number" — decrements production-fridge stock from today's
// fulfilled orders. Deliberately open to ANY logged-in user (not just
// managers): packers need to run this from the packing station. Login is
// still required via the global auth guard in routes/index.ts. The action is
// idempotent — already-processed orders are skipped via a Shopify tag — so
// there's no harm in a viewer triggering it.
router.post("/process-fulfilled-today", async (_req: Request, res: Response) => {
  try {
    const midnightIso = londonMidnightTodayUtc();

    // Fetch today's fulfilled + untagged orders WITH line items in a
    // single GraphQL round trip. -tag: is the Shopify search negation
    // operator (verified against live API).
    const gqlQuery = `{
      orders(
        first: 250,
        query: "fulfillment_status:fulfilled AND updated_at:>='${midnightIso}' AND -tag:${FACTORY_NUMBER_TAG}"
      ) {
        edges { node {
          id name updatedAt tags
          lineItems(first: 100) {
            edges { node { quantity currentQuantity title variantTitle sku variant { id } } }
          }
        } }
        pageInfo { hasNextPage }
      }
    }`;

    const data = await shopifyGraphQL<{
      orders: { edges: Array<{ node: GqlOrderNode }>; pageInfo: { hasNextPage: boolean } };
    }>(gqlQuery);

    const edges = data.orders.edges;

    if (data.orders.pageInfo.hasNextPage) {
      // TCK's daily fulfilled-order volume doesn't approach 250 —
      // hitting this means either a backlog from a long outage or an
      // unexpected volume spike. Log and process the first 250 anyway;
      // the user can click again for the remainder.
      console.warn(
        "[process-fulfilled-today] Shopify reports >250 untagged fulfilled orders today; processing first 250 only",
      );
    }

    const perRecipeMap = new Map<number, number>();
    const unmappedSet = new Set<string>();
    let processedCount = 0;
    let decrementedPacks = 0;
    let decrementedBags = 0;
    let bagShortfall = 0;
    let skippedNonCore = 0;
    const errors: Array<{ orderId: number; orderName: string; stage: "decrement" | "tag"; message: string }> = [];

    // Chunked parallel processing. At 5 concurrent calls we stay well
    // under Shopify's 4 req/s REST leaky-bucket (the tag-write uses
    // REST PUT); bursts are absorbed by the bucket.
    const CHUNK = 5;
    for (let i = 0; i < edges.length; i += CHUNK) {
      const chunk = edges.slice(i, i + CHUNK);
      await Promise.all(chunk.map(async (edge) => {
        const node = edge.node;
        const orderIdNum = Number(node.id.split("/").pop());
        if (!Number.isFinite(orderIdNum) || orderIdNum <= 0) {
          errors.push({ orderId: 0, orderName: node.name, stage: "decrement", message: `could not parse order id from ${node.id}` });
          return;
        }

        // Translate GraphQL line items to the REST shape
        // decrementFridgeForShopifyOrder expects.
        const lineItems: ShopifyLineItem[] = node.lineItems.edges.map(li => ({
          id: 0, // unused downstream
          variant_id: li.node.variant?.id ? (Number(li.node.variant.id.split("/").pop()) || null) : null,
          product_id: null, // not fetched via GraphQL; unused downstream
          title: li.node.title,
          // Needed to recognise 8-pack bag lines (variant "8 Pack Bag").
          variant_title: li.node.variantTitle ?? null,
          quantity: li.node.quantity,
          current_quantity: li.node.currentQuantity ?? null,
          sku: li.node.sku ?? "",
          price: "0", // unused
        }));

        // 1. Decrement production_fridge stock
        try {
          const dec = await decrementFridgeForShopifyOrder(orderIdNum, lineItems, node.name);
          for (const r of dec.decremented) {
            perRecipeMap.set(r.recipeId, (perRecipeMap.get(r.recipeId) ?? 0) + r.packs);
            decrementedPacks += r.packs;
          }
          for (const u of dec.unmapped) unmappedSet.add(u);
          for (const b of dec.bagsDecremented) { decrementedBags += b.bags; bagShortfall += b.shortfall; }
          skippedNonCore += dec.skippedNonCore;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push({ orderId: orderIdNum, orderName: node.name, stage: "decrement", message: msg });
          console.error(`[process-fulfilled-today] decrement failed for ${node.name}:`, msg);
          return; // skip tagging — order will be retried next click
        }

        // 2. Tag the order so the next click excludes it. If this
        // fails after a successful decrement, the order may be
        // re-decremented on the next click — rare, logged, accepted.
        try {
          const currentTagsCsv = node.tags.join(", ");
          await addTagToOrder(orderIdNum, currentTagsCsv, FACTORY_NUMBER_TAG);
          processedCount += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push({ orderId: orderIdNum, orderName: node.name, stage: "tag", message: msg });
          console.warn(
            `[process-fulfilled-today] TAG WRITE FAILED for ${node.name} AFTER successful decrement — this order may be reprocessed on next click:`,
            msg,
          );
        }
      }));
    }

    const perRecipe = [...perRecipeMap.entries()]
      .map(([recipeId, packs]) => ({ recipeId, packs }))
      .sort((a, b) => b.packs - a.packs);

    const response = {
      processedCount,
      alreadyTaggedCount: 0, // GraphQL -tag filter means we never fetch already-tagged orders; kept in the response shape for future symmetry
      decrementedPacks,
      decrementedBags,
      bagShortfall,
      perRecipe,
      unmappedVariants: [...unmappedSet],
      skippedNonCore,
      errors,
    };

    console.log(
      `[process-fulfilled-today] processed ${processedCount}/${edges.length} orders, decremented ${decrementedPacks} packs + ${decrementedBags} 8-pack bags (${bagShortfall} short) across ${perRecipe.length} recipes, ${unmappedSet.size} unmapped variants, ${errors.length} errors`,
    );
    res.json(response);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[process-fulfilled-today] top-level error:", msg);
    res.status(502).json({ error: msg });
  }
});

router.get("/sku-locations", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const rows = await db.select().from(skuLocationsTable).orderBy(skuLocationsTable.sku);
    res.json(rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Returns all unique SKUs seen in recent Shopify orders, with their location assignment status
router.get("/sku-locations/recent-skus", requireAdmin, async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  try {
    // If a specific dispatch tag is provided, use it. Otherwise fall back to
    // all recent unfulfilled orders (last 14 days) so the Bin Locations page
    // can show a broad SKU inventory without requiring a specific date tag.
    const [orders, existingLocations] = await Promise.all([
      tag ? getOrdersByTag(tag) : getRecentUnfulfilledOrders(14),
      db.select().from(skuLocationsTable),
    ]);

    const locationBySku = new Map(existingLocations.map(l => [l.sku, l]));

    // Collect unique SKUs from recent orders
    const skuMap = new Map<string, { sku: string; title: string; orderCount: number; location: (typeof existingLocations)[0] | null }>();
    for (const order of orders) {
      for (const item of order.line_items) {
        if (!item.sku) continue;
        const existing = skuMap.get(item.sku);
        if (existing) {
          existing.orderCount++;
        } else {
          skuMap.set(item.sku, {
            sku: item.sku,
            title: item.title,
            orderCount: 1,
            location: locationBySku.get(item.sku) ?? null,
          });
        }
      }
    }

    const result = Array.from(skuMap.values()).sort((a, b) => {
      // Unassigned first, then by SKU
      if (!a.location && b.location) return -1;
      if (a.location && !b.location) return 1;
      return a.sku.localeCompare(b.sku);
    });

    res.json(result);
  } catch (err: any) {
    console.error("[Fulfilment] recent-skus error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// A location is either a mapped bin (door number + shelf letter — the
// fridge-map page writes these and the label is derived, e.g. "3B") or a
// legacy free-text label (locationLabel only, door/shelf null).
const UpsertLocationBody = z.object({
  zone: z.enum(["fridge", "freezer", "ambient"]),
  locationLabel: z.string().min(1).optional(),
  door: z.number().int().min(1).max(99).optional(),
  shelf: z.string().regex(/^[A-Z]$/, "Shelf must be a single letter A–Z").optional(),
}).refine(b => b.locationLabel || (b.door != null && b.shelf), {
  message: "Provide door + shelf, or a location label",
});

router.put("/sku-locations/:sku", requireAdmin, async (req: Request<{ sku: string }>, res: Response) => {
  const sku = decodeURIComponent(req.params.sku);
  const parsed = UpsertLocationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map(i => i.message).join(", ") });
    return;
  }

  const { zone, door = null, shelf = null } = parsed.data;
  const locationLabel = door != null && shelf ? `${door}${shelf}` : parsed.data.locationLabel!;
  try {
    const [row] = await db
      .insert(skuLocationsTable)
      .values({ sku, zone, locationLabel, door, shelf })
      .onConflictDoUpdate({
        target: skuLocationsTable.sku,
        set: { zone, locationLabel, door, shelf, updatedAt: new Date() },
      })
      .returning();
    res.json(row);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Bin locations, keyed by VARIANT (migration 0112).
//
// The sku-locations routes above are the previous generation and are no
// longer read by the app. They stay for one deploy as the rollback path;
// a later change can delete them along with the table.
// ---------------------------------------------------------------------------

/** Everything the fridge map needs: one row per Shopify variant, with its
 *  bin if it has one. Every variant appears — the whole point of the move
 *  off SKUs is that nothing gets hidden behind a shared shelf label. */
router.get("/variant-locations", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const [variants, placed] = await Promise.all([
      db.select().from(skuBarcodesTable),
      db.select().from(variantLocationsTable),
    ]);
    const byVariant = new Map(placed.map(l => [l.variantId, l]));
    const rows = variants.map(v => ({
      variantId: v.variantId,
      sku: v.sku,
      productTitle: v.productTitle,
      variantTitle: v.variantTitle,
      imageUrl: v.imageUrl,
      name: [v.productTitle, v.variantTitle].filter(Boolean).join(" · "),
      location: byVariant.get(v.variantId) ?? null,
    }));
    // Alphabetical by the name shown on the chip, so the two Garlic Cheese
    // products always sit together and the tray is scannable by eye
    // (Graeme, 2026-09-17).
    rows.sort((a, b) => a.name.localeCompare(b.name, "en-GB", { numeric: true, sensitivity: "base" }));
    res.json(rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put(
  "/variant-locations/:variantId",
  requireAdmin,
  validate(UpsertLocationBody),
  async (req: Request<{ variantId: string }>, res: Response) => {
    const variantId = decodeURIComponent(req.params.variantId);
    const body = req.body as z.infer<typeof UpsertLocationBody>;
    const { zone, door = null, shelf = null } = body;
    const locationLabel = door != null && shelf ? `${door}${shelf}` : body.locationLabel!;
    try {
      const [row] = await db
        .insert(variantLocationsTable)
        .values({ variantId, zone, locationLabel, door, shelf })
        .onConflictDoUpdate({
          target: variantLocationsTable.variantId,
          set: { zone, locationLabel, door, shelf, updatedAt: new Date() },
        })
        .returning();
      res.json(row);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  },
);

router.delete("/variant-locations/:variantId", requireAdmin, async (req: Request<{ variantId: string }>, res: Response) => {
  const variantId = decodeURIComponent(req.params.variantId);
  try {
    await db.delete(variantLocationsTable).where(eq(variantLocationsTable.variantId, variantId));
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/sku-locations/:sku", requireAdmin, async (req: Request<{ sku: string }>, res: Response) => {
  const sku = decodeURIComponent(req.params.sku);
  try {
    await db.delete(skuLocationsTable).where(eq(skuLocationsTable.sku, sku));
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Pick config: zone walk order + the physical bin layout ────────────────
// The Bin Locations page draws the fridge/freezer as they stand and lets an
// admin drag the ZONES into the order the pick walk should follow — the
// picking page sorts by this, then door, then shelf (Graeme, 2026-09-11:
// bin locations are the single source of truth for picking order).
const PICK_CONFIG_KEY = "fulfilment_pick_config";

interface PickConfig {
  zoneOrder: Array<"fridge" | "freezer" | "ambient">;
  layout: Record<string, { doors: number; shelves: number; firstDoor: number }>;
}

// Defaults match the unit today: 7 fridge doors then 2 freezer doors
// (numbered on from the fridge so every door number is unique), 5 shelves
// each, A at the top.
const DEFAULT_PICK_CONFIG: PickConfig = {
  zoneOrder: ["fridge", "freezer", "ambient"],
  layout: {
    fridge: { doors: 7, shelves: 5, firstDoor: 1 },
    freezer: { doors: 2, shelves: 5, firstDoor: 8 },
  },
};

async function readPickConfig(): Promise<PickConfig> {
  const raw = await getAppSetting(PICK_CONFIG_KEY);
  if (!raw) return DEFAULT_PICK_CONFIG;
  try {
    const parsed = JSON.parse(raw) as Partial<PickConfig>;
    return {
      zoneOrder: Array.isArray(parsed.zoneOrder) && parsed.zoneOrder.length > 0 ? parsed.zoneOrder : DEFAULT_PICK_CONFIG.zoneOrder,
      layout: parsed.layout && typeof parsed.layout === "object" ? { ...DEFAULT_PICK_CONFIG.layout, ...parsed.layout } : DEFAULT_PICK_CONFIG.layout,
    };
  } catch {
    return DEFAULT_PICK_CONFIG;
  }
}

// Read by the picking page (every packer) — no admin guard.
router.get("/pick-config", async (_req: Request, res: Response) => {
  try {
    res.json(await readPickConfig());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

const PutPickConfigBody = z.object({
  zoneOrder: z.array(z.enum(["fridge", "freezer", "ambient"])).min(1).optional(),
  layout: z.record(
    z.enum(["fridge", "freezer"]),
    z.object({
      doors: z.number().int().min(1).max(20),
      shelves: z.number().int().min(1).max(10),
      firstDoor: z.number().int().min(1).max(99),
    }),
  ).optional(),
});

router.put("/pick-config", requireAdmin, async (req: Request, res: Response) => {
  const parsed = PutPickConfigBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map(i => i.message).join(", ") });
    return;
  }
  try {
    const current = await readPickConfig();
    const next: PickConfig = {
      zoneOrder: parsed.data.zoneOrder ?? current.zoneOrder,
      layout: parsed.data.layout ? { ...current.layout, ...parsed.data.layout } : current.layout,
    };
    await db.insert(appSettingsTable)
      .values({ key: PICK_CONFIG_KEY, value: JSON.stringify(next) })
      .onConflictDoUpdate({ target: appSettingsTable.key, set: { value: JSON.stringify(next), updatedAt: new Date() } });
    res.json(next);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Whether the picking page lets a packer mark items picked by tapping the
// row (in addition to scanning). Some sites want to lock down to scan-only
// to enforce the audit trail; others want manual tap as a fallback when a
// barcode is missing/damaged. Defaults to enabled.
// Key lives in lib/packing-barcode-gate.ts (the server enforces it at completion).

// Packing bench checks — the first-two-per-box-size confirmations on the
// picking screen. Both default ON; admins can switch either off in
// Settings → Packing (Graeme, 2026-08-28).
const ICE_PACK_CHECK_KEY = "packing_ice_pack_check_enabled";
const SERVICE_CODE_CHECK_KEY = "packing_service_code_check_enabled";

router.get("/packing-checks-config", async (_req: Request, res: Response) => {
  const [ice, code] = await Promise.all([
    getAppSetting(ICE_PACK_CHECK_KEY),
    getAppSetting(SERVICE_CODE_CHECK_KEY),
  ]);
  res.json({
    icePackCheck: ice === null ? true : ice !== "false",
    serviceCodeCheck: code === null ? true : code !== "false",
  });
});

router.put("/packing-checks-config", requireAdmin, async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { icePackCheck?: unknown; serviceCodeCheck?: unknown };
  const writes: Array<Promise<unknown>> = [];
  const setKey = (key: string, value: boolean) => {
    writes.push(db.insert(appSettingsTable)
      .values({ key, value: String(value) })
      .onConflictDoUpdate({ target: appSettingsTable.key, set: { value: String(value), updatedAt: new Date() } }));
  };
  if (typeof body.icePackCheck === "boolean") setKey(ICE_PACK_CHECK_KEY, body.icePackCheck);
  if (typeof body.serviceCodeCheck === "boolean") setKey(SERVICE_CODE_CHECK_KEY, body.serviceCodeCheck);
  if (writes.length === 0) {
    res.status(400).json({ error: "icePackCheck and/or serviceCodeCheck (boolean) required" });
    return;
  }
  await Promise.all(writes);
  const [ice, code] = await Promise.all([
    getAppSetting(ICE_PACK_CHECK_KEY),
    getAppSetting(SERVICE_CODE_CHECK_KEY),
  ]);
  res.json({
    icePackCheck: ice === null ? true : ice !== "false",
    serviceCodeCheck: code === null ? true : code !== "false",
  });
});

router.get("/manual-tick-config", async (_req: Request, res: Response) => {
  const value = await getAppSetting(MANUAL_TICK_KEY);
  // Default true — preserves the existing behaviour for sites that haven't
  // explicitly disabled tap-to-pick.
  const enabled = value === null ? true : value !== "false";
  res.json({ enabled });
});

router.put("/manual-tick-config", requireAdmin, async (req: Request, res: Response) => {
  const raw = (req.body as { enabled?: unknown } | undefined)?.enabled;
  if (typeof raw !== "boolean") {
    res.status(400).json({ error: "enabled (boolean) is required" });
    return;
  }
  await db
    .insert(appSettingsTable)
    .values({ key: MANUAL_TICK_KEY, value: String(raw) })
    .onConflictDoUpdate({
      target: appSettingsTable.key,
      set: { value: String(raw), updatedAt: new Date() },
    });
  res.json({ enabled: raw });
});

// Whether the picking page reads the customer's name aloud when an order
// opens. Defaults to enabled — the speech is a useful cross-check against
// the APC label, but a noisy kitchen may want it off.
const SPEAK_NAME_KEY = "fulfilment_speak_name_enabled";

router.get("/speak-name-config", async (_req: Request, res: Response) => {
  const value = await getAppSetting(SPEAK_NAME_KEY);
  const enabled = value === null ? true : value !== "false";
  res.json({ enabled });
});

router.put("/speak-name-config", requireAdmin, async (req: Request, res: Response) => {
  const raw = (req.body as { enabled?: unknown } | undefined)?.enabled;
  if (typeof raw !== "boolean") {
    res.status(400).json({ error: "enabled (boolean) is required" });
    return;
  }
  await db
    .insert(appSettingsTable)
    .values({ key: SPEAK_NAME_KEY, value: String(raw) })
    .onConflictDoUpdate({
      target: appSettingsTable.key,
      set: { value: String(raw), updatedAt: new Date() },
    });
  res.json({ enabled: raw });
});

router.get("/sku-barcodes", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const rows = await db.select().from(skuBarcodesTable).orderBy(skuBarcodesTable.sku);
    res.json(rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// "Check Shopify now" on the Bin Locations page — kept as a fallback for the
// hourly check (lib/barcode-check-scheduler.ts). It READS every Shopify
// variant and runs the same rule as the hourly check: titles, SKUs and
// images refreshed for every variant (the bin map's catalogue); unlinked
// products' barcodes follow Shopify; a recipe's barcode is never changed
// (a difference shows as "Different in Shopify" on the Barcodes page);
// retired products stop claiming codes. Nothing is written to Shopify.
router.post("/sync-barcodes", requireAdmin, async (req: Request, res: Response) => {
  try {
    const [u] = req.session.userId
      ? await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, req.session.userId))
      : [];
    const report = await reconcileBarcodes({ mode: "check", dryRun: false, actor: { id: req.session.userId ?? null, name: u?.name ?? null } });
    res.json({
      synced: report.followed + report.counts.filled,
      followed: report.followed,
      differentInShopify: report.counts.conflict + report.counts.shopifyOnly,
      clashes: report.clashes.length,
      retiredCleared: report.retiredCleared,
      skippedNoBarcode: 0,
      skippedNoSku: 0,
      totalProducts: null,
    });
  } catch (err: any) {
    console.error("[Fulfilment] sync-barcodes error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// End-of-dispatch audit: for each order on this dispatch tag, report
// whether Shopify shows it fulfilled and whether the app applied each of
// its two completion tags. Lets the operator (or a future automated check)
// answer "did everything I packed today actually ship + decrement stock?"
// without manually opening each order in Shopify Admin.
router.get("/dispatch-audit", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required" });
    return;
  }
  try {
    const orders = await getOrdersByTag(tag);
    const rows = orders.map(o => {
      const tags = (o.tags ?? "").split(",").map(t => t.trim().toLowerCase());
      const fulfilledByApp = tags.includes(FULFILLED_BY_APP_TAG);
      const factoryAdjusted = tags.includes(FACTORY_NUMBER_TAG);
      const shopifyFulfilled = o.fulfillment_status === "fulfilled";
      // Status precedence: any failure is more interesting than success.
      let status: "ok" | "needs_decrement" | "needs_fulfilment" | "untouched" | "shopify_only";
      if (shopifyFulfilled && fulfilledByApp && factoryAdjusted) status = "ok";
      else if (shopifyFulfilled && !fulfilledByApp) status = "shopify_only";
      else if (fulfilledByApp && !factoryAdjusted) status = "needs_decrement";
      else if (!shopifyFulfilled && !fulfilledByApp) status = "needs_fulfilment";
      else status = "untouched";
      return {
        orderId: o.id,
        orderName: o.name,
        customerName: o.shipping_address?.name
          ?? (`${o.customer?.first_name ?? ""} ${o.customer?.last_name ?? ""}`.trim() || null),
        cancelledAt: o.cancelled_at,
        shopifyFulfillmentStatus: o.fulfillment_status,
        fulfilledByApp,
        factoryAdjusted,
        status,
      };
    });
    const summary = {
      total: rows.length,
      ok: rows.filter(r => r.status === "ok").length,
      needsFulfilment: rows.filter(r => r.status === "needs_fulfilment").length,
      needsDecrement: rows.filter(r => r.status === "needs_decrement").length,
      shopifyOnly: rows.filter(r => r.status === "shopify_only").length,
      untouched: rows.filter(r => r.status === "untouched").length,
    };
    res.json({ tag, summary, orders: rows });
  } catch (err: any) {
    console.error("[Fulfilment] dispatch-audit error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// Diagnostic — only operates on the user-confirmed test order #126508. Pulls
// the order + its fulfillment_orders via both REST and GraphQL so we can see
// exactly why Shopify won't accept fulfilment for this specific order.
// READ-ONLY — does not write to Shopify or to local DB.
router.get("/diagnose-test-order", requireAdmin, async (_req: Request, res: Response) => {
  const TEST_ORDER_ID = 13000825143670;
  try {
    // 1. REST endpoint we currently rely on
    const restFulfillmentOrders = (await shopifyGraphQL(`{
      order(id: "gid://shopify/Order/${TEST_ORDER_ID}") {
        id
        name
        displayFulfillmentStatus
        cancelledAt
        lineItems(first: 50) {
          edges { node {
            id
            title
            quantity
            requiresShipping
            variant { id sku inventoryItem { id tracked requiresShipping } }
            fulfillmentService { handle type }
          } }
        }
        fulfillmentOrders(first: 20) {
          edges { node {
            id
            status
            requestStatus
            assignedLocation { name location { id name } }
            supportedActions { action }
            lineItems(first: 50) {
              edges { node { id totalQuantity remainingQuantity } }
            }
          } }
        }
      }
    }`));
    res.json(restFulfillmentOrders);
  } catch (err: any) {
    res.status(502).json({ error: err.message });
  }
});

router.get("/dispatch-progress", async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required" });
    return;
  }

  try {
    // The counting (collections and chargeback holds left out) lives in
    // services/dispatch-progress.ts, shared with the shift close-down check.
    res.json(await dispatchProgressForTag(tag));
  } catch (err: any) {
    console.error("[Fulfilment] dispatch-progress error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// GET /service-codes?tag=YYYY-MM-DD — the codes that SHOULD appear on today's
// labels, per box size. Computed with pickServiceCode itself (same settings,
// same Friday/weekend dispatch rule) so the packer's label check can never
// drift from what booking actually uses. Feeds the first-two-per-size
// service-code check on the picking screen (Graeme, 2026-08-28).
router.get("/service-codes", async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  if (!tag || !/^\d{4}-\d{2}-\d{2}$/.test(tag)) {
    res.status(400).json({ error: "tag query param (YYYY-MM-DD) required" });
    return;
  }
  try {
    const [smallWeekday, largeWeekday, smallFriday, largeFriday, weightThreshStr] = await Promise.all([
      getAppSetting("apc_service_code_small_weekday"),
      getAppSetting("apc_service_code_large_weekday"),
      getAppSetting("apc_service_code_small_friday"),
      getAppSetting("apc_service_code_large_friday"),
      getAppSetting("apc_weight_threshold_grams"),
    ]);
    if (!smallWeekday || !largeWeekday || !smallFriday || !largeFriday) {
      res.json({ configured: false });
      return;
    }
    const codes = { smallWeekday, largeWeekday, smallFriday, largeFriday };
    const weightThresholdG = Number(weightThreshStr) || 1000;
    const deliveryDate = new Date(`${tag}T12:00:00Z`);
    // Synthetic orders: the box size is what varies, so ask pickServiceCode
    // for each size rather than restating its weekend rule here.
    const asOrder = (large: boolean) => ({
      tags: large ? "large box" : "small box",
      total_weight: large ? weightThresholdG + 1 : 0,
    } as ShopifyOrder);
    const small = pickServiceCode(asOrder(false), codes, weightThresholdG, deliveryDate);
    const large = pickServiceCode(asOrder(true), codes, weightThresholdG, deliveryDate);
    const dispatch = new Date(deliveryDate);
    dispatch.setDate(dispatch.getDate() - 1);
    res.json({
      configured: true,
      tag,
      small,
      large,
      weekendDispatch: small === smallFriday,
      dispatchDay: dispatch.toLocaleDateString("en-GB", { weekday: "long" }),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] service-codes error:", msg);
    res.status(500).json({ error: "Could not resolve service codes" });
  }
});

router.get("/desserts-report", async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required" });
    return;
  }

  try {
    const [dessertTitles, orders] = await Promise.all([
      getProductsByTag("Desserts"),
      getOrdersByTag(tag),
    ]);

    // One implementation, shared with the opening checklist's version.
    // `exclude` leaves out orders with no APC label yet (27 Nov 2026).
    const { buildDessertReport } = await import("../lib/desserts-report");
    const { parseExcludedOrderIds, withoutExcluded } = await import("../lib/dessert-label-exclusions");
    const report = buildDessertReport(withoutExcluded(orders, parseExcludedOrderIds(req.query.exclude)), dessertTitles);

    res.json({ tag, ...report, dessertProductCount: dessertTitles.size });
  } catch (err: any) {
    console.error("[Fulfilment] desserts-report error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// GET /service-check?tag=YYYY-MM-DD
// Pre-flight validation: for every unfulfilled order tagged with this
// delivery date, automatically picks the correct APC service code from
// Settings (based on weight/tags/delivery day) and checks with APC's
// PRODUCTION postcode-service endpoint whether the order can be shipped.
//
// Previously this was "weekend-service-check" and took a manual service
// code input, defaulting to "WL16". It now uses validateOrderPostcode
// which reads the configured codes from app_settings and picks per-order.
// It also always hits APC production (never training) so the results
// match what happens when you actually upload consignments.
router.get("/service-check", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { tag } = req.query as { tag?: string };

  if (!tag) {
    res.status(400).json({ error: "tag query param required (delivery date YYYY-MM-DD)" });
    return;
  }

  try {
    const orders = await getUnfulfilledOrdersByTag(tag);

    const results = await Promise.all(
      orders.map(async (order) => {
        const customerName =
          order.shipping_address?.name ||
          `${order.customer?.first_name ?? ""} ${order.customer?.last_name ?? ""}`.trim() ||
          "Unknown";

        const { available, reason, serviceCode } = await validateOrderPostcode(order, tag);

        return {
          orderName: order.name,
          customerName,
          postcode: order.shipping_address?.zip ?? "",
          available,
          reason,
          serviceCode,
        };
      }),
    );

    const available = results.filter(r => r.available).length;
    const unavailable = results.filter(r => !r.available).length;

    res.json({ tag, results, summary: { available, unavailable, total: results.length } });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Fulfilment] service-check error:", msg);
    res.status(502).json({ error: msg });
  }
});

// Keep the old endpoint name alive as an alias so any bookmarked/cached
// URLs don't break. Redirects to /service-check with the same query.
router.get("/weekend-service-check", requireFulfilmentAccess, (req: Request, res: Response) => {
  const qs = new URLSearchParams(req.query as Record<string, string>).toString();
  res.redirect(307, `/api/fulfilment/service-check${qs ? `?${qs}` : ""}`);
});

router.get("/config-status", requireFulfilmentAccess, async (_req: Request, res: Response) => {
  try {
    const [smallWeekday, largeWeekday, smallFriday, largeFriday, testModeSetting, apcMode, bookOnOpenSetting] = await Promise.all([
      getAppSetting("apc_service_code_small_weekday"),
      getAppSetting("apc_service_code_large_weekday"),
      getAppSetting("apc_service_code_small_friday"),
      getAppSetting("apc_service_code_large_friday"),
      getAppSetting("apc_test_mode"),
      getApcMode(),
      getAppSetting("apc_book_on_open"),
    ]);

    const isTestMode = testModeSetting === "true";
    // apcEnabled is kept for backwards compatibility with the existing UI
    // checks and means "some courier integration is active". apcMode is the
    // one to branch on: "full" books labels via the API, "reconcile" verifies
    // a hand-raised consignment by scanning its printed label.
    const apcEnabled = apcMode !== "off";
    res.json({
      apcEnabled,
      apcMode,
      apcCredentialsConfigured: isApcConfigured(),
      serviceCodesConfigured: !!(smallWeekday && largeWeekday && smallFriday && largeFriday),
      // False = batch-book only: opening an order fetches an existing label
      // but never creates a consignment.
      bookOnOpen: bookOnOpenSetting !== "false",
      testMode: isTestMode,
      trainingCredentialsMissing: isTestMode && !trainingCredentialsConfigured(),
      // Base for Shopify admin deep links, so every order number on the page
      // can open the order without each list having to carry its own URL.
      // Sent once here rather than per order: the packing screen renders
      // several hundred order rows in a wave.
      shopifyAdminOrderBase: shopifyAdminOrderBase(),
      serviceCodes: {
        smallWeekday: smallWeekday ?? "",
        largeWeekday: largeWeekday ?? "",
        smallFriday: smallFriday ?? "",
        largeFriday: largeFriday ?? "",
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Tag audit: find unfulfilled orders with missing or malformed date tags ───

router.get("/tag-audit", requireFulfilmentAccess, async (_req: Request, res: Response) => {
  try {
    // Fetch ALL unfulfilled orders (up to 365 days back to cover everything)
    const orders = await getRecentUnfulfilledOrders(365);

    const problems: Array<{
      orderId: number;
      orderName: string;
      createdAt: string;
      customerName: string | null;
      issue: "no_date_tag" | "bad_format";
      tags: string[];
      badTag?: string;
      suggestedFix?: string;
    }> = [];

    for (const order of orders) {
      const tags = (order.tags ?? "").split(",").map(t => t.trim()).filter(Boolean);
      const dateTags = tags.filter(t => DATE_TAG_RE.test(t));

      if (dateTags.length === 0) {
        // Check if there's a tag that LOOKS like a date but is malformed
        const badDateTag = tags.find(t => {
          // Matches things like "2026/04/13", "13-04-2026", "20260413", "2026-4-13", etc.
          return /\d{4}.*\d{2}.*\d{2}/.test(t) && !DATE_TAG_RE.test(t);
        });

        // Try to parse a corrected date from the bad tag
        let suggestedFix: string | undefined;
        if (badDateTag) {
          // Extract all digit groups
          const digits = badDateTag.match(/\d+/g);
          if (digits && digits.length >= 3) {
            const [a, b, c] = digits.map(Number);
            // Try to figure out format: YYYY-MM-DD, DD-MM-YYYY, YYYY/MM/DD, etc.
            if (a > 1000) {
              // First number is year: YYYY-?-?
              const m = String(b).padStart(2, "0");
              const d = String(c).padStart(2, "0");
              if (b >= 1 && b <= 12 && c >= 1 && c <= 31) suggestedFix = `${a}-${m}-${d}`;
            } else if (c > 1000) {
              // Last number is year: DD-MM-YYYY
              const m = String(b).padStart(2, "0");
              const d = String(a).padStart(2, "0");
              if (b >= 1 && b <= 12 && a >= 1 && a <= 31) suggestedFix = `${c}-${m}-${d}`;
            }
          }
        }

        problems.push({
          orderId: order.id,
          orderName: order.name,
          createdAt: order.created_at,
          customerName: order.customer
            ? `${order.customer.first_name ?? ""} ${order.customer.last_name ?? ""}`.trim() || null
            : null,
          issue: badDateTag ? "bad_format" : "no_date_tag",
          tags,
          badTag: badDateTag ?? undefined,
          suggestedFix,
        });
      }
    }

    // Sort: bad format first, then no tag, then by created date desc
    problems.sort((a, b) => {
      if (a.issue !== b.issue) return a.issue === "bad_format" ? -1 : 1;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    res.json({
      totalUnfulfilled: orders.length,
      problemCount: problems.length,
      problems,
    });
  } catch (err: any) {
    console.error("[fulfilment/tag-audit]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Fix a bad date tag on a Shopify order
router.post("/tag-fix", requireFulfilmentAccess, async (req: Request, res: Response) => {
  const { orderId, currentTags, badTag, correctTag } = req.body as {
    orderId: number;
    currentTags: string;
    badTag: string;
    correctTag: string;
  };

  if (!orderId || !correctTag || !DATE_TAG_RE.test(correctTag)) {
    res.status(400).json({ error: "orderId and a valid correctTag (YYYY-MM-DD) are required" });
    return;
  }

  try {
    const tagsStr = Array.isArray(currentTags) ? currentTags.join(", ") : (currentTags ?? "");
    const updatedTags = await replaceTagOnOrder(orderId, tagsStr, badTag ?? "", correctTag);
    // The delivery date changed: no consignment from before may be reused
    // (incident #136845). Logged, never fails the fix.
    try {
      await supersedeOrderConsignments(orderId, `date tag fixed ${badTag || "(none)"} → ${correctTag}`);
    } catch (retireErr) {
      console.error(`[fulfilment/tag-fix] could not retire old consignments for ${orderId}:`, retireErr instanceof Error ? retireErr.message : retireErr);
    }
    res.json({ ok: true, updatedTags });
  } catch (err: any) {
    console.error("[fulfilment/tag-fix]", err.message);
    res.status(500).json({ error: err.message });
  }
});

export default router;
