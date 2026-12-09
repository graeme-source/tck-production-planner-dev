/**
 * Bulk order changes — the Shopify reads, the per-order move and email, and
 * the record (Graeme, 9 Dec 2026). Rules: lib/bulk-order-changes-rules.ts.
 * Objective C.
 *
 * Each order goes through THE delivery-date move (order-delivery-move.ts) —
 * the same tags, Zapiet attribute, single Shopify write and consignment
 * retirement as the reschedule pop-up — and gets the website assistant's
 * "choose a delivery day" link (lib/cs-agent-links.ts), as every other
 * reschedule email does. What is new here is only doing many at once with
 * words the sender edits.
 *
 * Every order is re-read from Shopify at send time and left alone if it has
 * been sent, cancelled, moved by someone else, or holds made-to-order
 * products. One row per order per run goes in bulk_order_changes, written
 * BEFORE the email, so a retried request never moves or emails twice.
 */
import { db, bulkOrderChangesTable } from "@workspace/db";
import { and, desc, eq, gte } from "drizzle-orm";
import { getOrderForReschedule, getRecentUnfulfilledOrders, shopifyAdminOrderUrl, shopifyWritesBlocked, type ShopifyOrder } from "./shopify";
import { applyDeliveryMove, planDeliveryMove } from "./order-delivery-move";
import { sendEmail } from "../lib/email";
import { SUBSCRIPTION_TAGS, orderHasTag } from "../lib/order-revenue";
import { DEFAULT_REPLY_TO } from "../lib/lucky-order/engine";
import { chooseDayLinkExpiry, rescheduleLinkFor } from "../lib/cs-agent-links";
import { loadDateLockedProducts } from "../lib/date-locked-products";
import { lockedLines, lockedReason } from "../lib/date-locked-products-rules";
import { isWaiting } from "../lib/dispatch-cutoff-rules";
import { loadDeliveryCalendar } from "../lib/next-delivery-calendar";
import { isOpenDeliveryDate, openDeliveryDays } from "../lib/next-delivery-after-weekend";
import { firstNameOf, friendlyDate, greetingNameOf } from "../lib/order-reschedule";
import { addDaysToDateString, londonDateString } from "../lib/london-time";
import {
  DEFAULT_BODY, DEFAULT_SUBJECT, EMAIL_ONLY_BODY, EMAIL_ONLY_SUBJECT, PLACEHOLDERS, emailProblems, orderDeliveryDate, renderEmail, searchOrders, searchSummary, skipReason,
  type BulkAction, type BulkOrderRow, type BulkOrderSearch, type RenderedEmail,
} from "../lib/bulk-order-changes-rules";

/** Orders placed up to this long ago are searched (Christmas orders are booked weeks ahead). */
const SCAN_DAYS_BACK = 90;
const ORDERS_TTL_MS = 60_000;
/** The most orders one search shows (and so the most one run can change). */
const MAX_SHOWN = 500;
/** The name customers see on the email. */
const FROM_NAME = "The Calzone Kitchen";

let cache: { at: number; orders: ShopifyOrder[] } | null = null;

async function unfulfilledOrders(fresh = false): Promise<ShopifyOrder[]> {
  if (!fresh && cache && Date.now() - cache.at < ORDERS_TTL_MS) return cache.orders;
  const orders = await getRecentUnfulfilledOrders(SCAN_DAYS_BACK);
  cache = { at: Date.now(), orders };
  return orders;
}

async function allRows(fresh = false): Promise<BulkOrderRow[]> {
  const [orders, locked] = await Promise.all([unfulfilledOrders(fresh), loadDateLockedProducts()]);
  return orders.map(o => {
    const d = orderDeliveryDate(o.tags, o.note_attributes);
    const lines = (o.line_items ?? []).filter(l => l.current_quantity !== 0);
    return {
      id: o.id,
      name: o.name,
      customerName: o.shipping_address?.name || [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(" ") || "—",
      hasEmail: !!(o.email || o.contact_email || o.customer?.email),
      postcode: o.shipping_address?.zip ?? null,
      town: o.shipping_address?.city ?? null,
      orderedAt: o.created_at,
      orderedDay: londonDateString(new Date(o.created_at)),
      tags: (o.tags ?? "").split(",").map(t => t.trim()).filter(Boolean),
      subscription: SUBSCRIPTION_TAGS.some(t => orderHasTag(o, t)),
      deliveryDate: d.date,
      dateSource: d.source,
      lines: lines.map(l => ({ title: [l.title, l.variant_title].filter(Boolean).join(" – "), quantity: l.current_quantity ?? l.quantity })),
      waiting: isWaiting(o.tags),
      lockedReason: lockedReason(lockedLines(lines, locked)),
      adminUrl: shopifyAdminOrderUrl(o.id),
    };
  });
}

export interface BulkSearchResult {
  today: string;
  orders: BulkOrderRow[];
  /** How many matched; `orders` holds at most MAX_SHOWN of them. */
  total: number;
  /** How far back orders are looked at, days. */
  scanDays: number;
  /** Open delivery days to move to, soonest first. */
  dateChoices: Array<{ date: string; label: string }>;
  /** False when Zapiet's calendar couldn't be read, so blackout days aren't left out. */
  blackoutsChecked: boolean;
  /** This server won't write to Shopify or send email (staging). */
  writesBlocked: boolean;
  defaults: { subject: string; body: string; emailOnlySubject: string; emailOnlyBody: string; placeholders: readonly string[] };
}

export async function searchBulkOrders(search: BulkOrderSearch, opts: { fresh?: boolean } = {}): Promise<BulkSearchResult> {
  const today = londonDateString();
  const [rows, { calendar, zapiet }] = await Promise.all([allRows(opts.fresh), loadDeliveryCalendar()]);
  const found = searchOrders(rows, search);
  return {
    today,
    orders: found.slice(0, MAX_SHOWN),
    total: found.length,
    scanDays: SCAN_DAYS_BACK,
    dateChoices: openDeliveryDays(today, calendar, null, 35).map(d => ({ date: d.delivery, label: friendlyDate(d.delivery) })),
    blackoutsChecked: zapiet,
    writesBlocked: shopifyWritesBlocked(),
    defaults: { subject: DEFAULT_SUBJECT, body: DEFAULT_BODY, emailOnlySubject: EMAIL_ONLY_SUBJECT, emailOnlyBody: EMAIL_ONLY_BODY, placeholders: PLACEHOLDERS },
  };
}

export interface BulkSelection { id: number; shownDate: string | null }

/**
 * The "choose a delivery day" link for one order. A reschedule always gets
 * one; an email only gets one only where the words ask for it ({link}), good
 * until the order's own date is being packed.
 */
async function linkFor(
  order: { id: number; name: string }, action: BulkAction, toDate: string | null, currentDate: string | null, body: string,
): Promise<{ url: string | null; error: string | null }> {
  const forDate = action === "email_only" ? currentDate : toDate;
  if (!forDate || (action === "email_only" && !body.includes("{link}"))) return { url: null, error: null };
  return rescheduleLinkFor({ orderId: order.id, orderName: order.name, expiresAt: chooseDayLinkExpiry(forDate), excludeWeekdays: [] });
}

export interface BulkPreview {
  action: BulkAction;
  toDate: string | null;
  toDateLabel: string | null;
  /** Stops the send: the words can't go as they are. */
  problems: string[];
  warnings: string[];
  willMove: number;
  willEmail: number;
  noEmail: Array<{ id: number; name: string }>;
  leftAlone: Array<{ id: number; name: string; reason: string }>;
  /** The email as the first customer would get it (the link is a real one for that order). */
  sample: (RenderedEmail & { orderName: string }) | null;
  replyTo: string;
  fromName: string;
}

/** What a send would do. Reads only; the one thing it creates is the sample's link, which changes nothing. */
export async function previewBulkChange(
  input: { action: BulkAction; orders: BulkSelection[]; toDate: string | null; subject: string; body: string; sendEmail: boolean },
  senderFullName: string,
): Promise<BulkPreview> {
  const emailOnly = input.action === "email_only";
  const sending = emailOnly || input.sendEmail;
  const [rows, { calendar, zapiet }] = await Promise.all([allRows(), loadDeliveryCalendar()]);
  const byId = new Map(rows.map(r => [r.id, r]));
  const today = londonDateString();
  const leftAlone: BulkPreview["leftAlone"] = [];
  const moving: BulkOrderRow[] = [];
  for (const sel of input.orders) {
    const r = byId.get(sel.id);
    if (!r) { leftAlone.push({ id: sel.id, name: `order ${sel.id}`, reason: "No longer waiting to be sent." }); continue; }
    const reason = skipReason({ shownDate: sel.shownDate, currentDate: r.deliveryDate, toDate: input.toDate, lockedReason: r.lockedReason, fulfilled: false, cancelled: false, action: input.action, hasEmail: r.hasEmail });
    if (reason) leftAlone.push({ id: r.id, name: r.name, reason }); else moving.push(r);
  }

  const warnings: string[] = [];
  const toDate = input.toDate;
  if (!emailOnly && toDate) {
    if (toDate <= today) warnings.push(`${friendlyDate(toDate)} isn't in the future.`);
    else if (toDate === addDaysToDateString(today, 1)) warnings.push(`${friendlyDate(toDate)} is tomorrow — these would need to go out today.`);
    if (!isOpenDeliveryDate(toDate, calendar)) warnings.push(`${friendlyDate(toDate)} is closed on the checkout's delivery calendar (a Zapiet blackout or one of our closures).`);
    if (!zapiet) warnings.push("Couldn't read Zapiet's delivery calendar, so its blackout dates aren't checked.");
    const earlier = moving.filter(r => r.deliveryDate! > toDate).length;
    if (earlier) warnings.push(`${earlier} of these would arrive EARLIER than booked.`);
    const waiting = moving.filter(r => r.waiting).length;
    if (waiting) warnings.push(waiting === 1 ? `1 is a subscription order still marked "waiting".` : `${waiting} are subscription orders still marked "waiting".`);
  }
  if (shopifyWritesBlocked()) warnings.push("This is the test server: nothing will be written to Shopify and no email will be sent.");

  const problems = sending ? emailProblems(input.subject, input.body, input.action) : [];
  if (!emailOnly && !toDate) problems.push("Choose the new delivery date.");
  const withEmail = moving.filter(r => r.hasEmail);
  let sample: BulkPreview["sample"] = null;
  const first = withEmail[0];
  if (sending && first && problems.length === 0) {
    const order = await getOrderForReschedule(first.id);
    if (order) {
      const link = await linkFor(order, input.action, toDate, first.deliveryDate, input.body);
      if (link.error) warnings.push(`No "choose a delivery day" link could be made (${link.error}) — the email would ask them to reply instead.`);
      sample = {
        orderName: order.name,
        ...renderEmail(input.subject, input.body, {
          firstName: greetingNameOf({ first: order.customerFirstName, last: order.customerLastName, full: order.shippingName }, "there"),
          orderName: order.name, oldDate: first.deliveryDate, newDate: emailOnly ? null : toDate,
          senderName: firstNameOf(senderFullName, FROM_NAME), link: link.url, addLinkIfMissing: !emailOnly,
        }),
      };
    }
  }
  return {
    action: input.action,
    toDate: emailOnly ? null : toDate,
    toDateLabel: !emailOnly && toDate ? friendlyDate(toDate) : null,
    problems,
    warnings,
    willMove: emailOnly ? 0 : moving.length,
    willEmail: sending ? withEmail.length : 0,
    noEmail: sending ? moving.filter(r => !r.hasEmail).map(r => ({ id: r.id, name: r.name })) : [],
    leftAlone,
    sample,
    replyTo: DEFAULT_REPLY_TO,
    fromName: FROM_NAME,
  };
}

/**
 * Sends the first customer's email to the person pressing the button, so the
 * words, the filled-in names and dates and the link can be seen in a real
 * inbox before any customer gets it (Graeme, 9 Dec 2026). Nothing on any
 * order changes and no customer is emailed. The link is that order's REAL
 * link: opening it is harmless, choosing a day in it moves that order.
 */
export async function sendBulkTestEmail(
  input: Parameters<typeof previewBulkChange>[0],
  to: { name: string; email: string },
): Promise<{ sentTo: string; orderName: string; withLink: boolean; problems: string[] }> {
  const preview = await previewBulkChange({ ...input, sendEmail: true }, to.name);
  if (preview.problems.length || !preview.sample) {
    return { sentTo: to.email, orderName: "", withLink: false, problems: preview.problems.length ? preview.problems : ["None of the ticked orders can be emailed, so there is nothing to test with."] };
  }
  const s = preview.sample as RenderedEmail & { orderName: string };
  await sendEmail({ to: to.email, subject: `[TEST] ${s.subject}`, text: s.body, html: s.html, fromName: FROM_NAME, replyTo: DEFAULT_REPLY_TO });
  return { sentTo: to.email, orderName: s.orderName, withLink: s.withLink, problems: [] };
}

export interface BulkOrderResult {
  id: number;
  name: string;
  outcome: "moved" | "emailed" | "skipped" | "failed";
  detail: string | null;
  fromDate: string | null;
  emailed: boolean;
  emailWithLink: boolean;
  emailError: string | null;
  /** True when this order was already done earlier in the same run (a retry). */
  repeat: boolean;
}

export interface BulkApplyInput {
  runId: string;
  action: BulkAction;
  orders: BulkSelection[];
  /** Null for an email only. */
  toDate: string | null;
  subject: string;
  body: string;
  sendEmail: boolean;
  search: BulkOrderSearch;
}

const dateText = (d: string | Date | null): string | null => (d == null ? null : String(d).slice(0, 10));

async function applyOne(sel: BulkSelection, input: BulkApplyInput, by: { userId: number | null; name: string }, lockedById: Map<number, string | null>): Promise<BulkOrderResult> {
  const [done] = await db.select().from(bulkOrderChangesTable)
    .where(and(eq(bulkOrderChangesTable.runId, input.runId), eq(bulkOrderChangesTable.shopifyOrderId, sel.id))).limit(1);
  if (done) {
    return {
      id: sel.id, name: done.orderName, outcome: done.outcome as BulkOrderResult["outcome"], detail: done.detail, fromDate: dateText(done.fromDate),
      emailed: done.emailed, emailWithLink: done.emailWithLink, emailError: done.emailError, repeat: true,
    };
  }

  const emailOnly = input.action === "email_only";
  const toDate = emailOnly ? null : input.toDate;
  const base = { runId: input.runId, action: input.action, shopifyOrderId: sel.id, toDate, searchSummary: searchSummary(input.search), byUserId: by.userId, byName: by.name };
  const order = await getOrderForReschedule(sel.id);
  if (!order) {
    const detail = "Couldn't read the order from Shopify.";
    await db.insert(bulkOrderChangesTable).values({ ...base, orderName: `order ${sel.id}`, outcome: "failed", detail }).onConflictDoNothing();
    return { id: sel.id, name: `order ${sel.id}`, outcome: "failed", detail, fromDate: null, emailed: false, emailWithLink: false, emailError: null, repeat: false };
  }
  const current = orderDeliveryDate(order.tags, order.noteAttributes).date;
  const common = { ...base, orderName: order.name, postcode: order.shippingPostcode, fromDate: current };
  const reason = skipReason({
    shownDate: sel.shownDate, currentDate: current, toDate,
    lockedReason: lockedById.get(sel.id) ?? null, fulfilled: order.fulfilled, cancelled: order.cancelled,
    action: input.action, hasEmail: !!order.email,
  });
  if (reason || (!emailOnly && (current == null || toDate == null))) {
    await db.insert(bulkOrderChangesTable).values({ ...common, outcome: "skipped", detail: reason }).onConflictDoNothing();
    return { id: sel.id, name: order.name, outcome: "skipped", detail: reason, fromDate: current, emailed: false, emailWithLink: false, emailError: null, repeat: false };
  }

  // The link first (making one changes nothing), so the email is ready the
  // moment the order has moved.
  let email: RenderedEmail | null = null;
  if ((emailOnly || input.sendEmail) && order.email) {
    const link = await linkFor(order, input.action, toDate, current, input.body);
    if (link.error) console.warn(`[bulk-order-changes] no choose-a-day link for ${order.name}: ${link.error}`);
    email = renderEmail(input.subject, input.body, {
      firstName: greetingNameOf({ first: order.customerFirstName, last: order.customerLastName, full: order.shippingName }, "there"),
      orderName: order.name, oldDate: current, newDate: toDate, senderName: firstNameOf(by.name, FROM_NAME), link: link.url, addLinkIfMissing: !emailOnly,
    });
  }

  // The Shopify write goes first: telling a customer about a date we then
  // failed to set is far worse than a moved order whose email didn't go.
  // (An email only writes nothing to Shopify.)
  if (!emailOnly && current && toDate) {
    try {
      await applyDeliveryMove(order, planDeliveryMove(order, current, toDate), current, toDate, `${by.name} (bulk change)`);
    } catch (err) {
      const detail = `Shopify wouldn't take the change: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500);
      await db.insert(bulkOrderChangesTable).values({ ...common, outcome: "failed", detail }).onConflictDoNothing();
      return { id: sel.id, name: order.name, outcome: "failed", detail, fromDate: current, emailed: false, emailWithLink: false, emailError: null, repeat: false };
    }
  }
  // Recorded before the email, so a retry of this request can't send twice.
  const [row] = await db.insert(bulkOrderChangesTable)
    .values({ ...common, outcome: emailOnly ? "emailed" : "moved", emailSubject: email?.subject ?? null, emailBody: email?.body ?? null })
    .onConflictDoNothing().returning({ id: bulkOrderChangesTable.id });

  let emailed = false;
  let emailError: string | null = null;
  if (email && order.email && row) {
    try {
      // fromName / replyTo: replies land in the customer service inbox, not
      // the planner's no-reply address.
      await sendEmail({ to: order.email, subject: email.subject, text: email.body, html: email.html, fromName: FROM_NAME, replyTo: DEFAULT_REPLY_TO });
      emailed = true;
    } catch (err) {
      emailError = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      console.error(`[bulk-order-changes] email failed for ${order.name}:`, emailError);
    }
    await db.update(bulkOrderChangesTable).set({ emailed, emailWithLink: emailed && email.withLink, emailError }).where(eq(bulkOrderChangesTable.id, row.id));
    if (emailOnly && !emailed) {
      await db.update(bulkOrderChangesTable).set({ outcome: "failed", detail: "The email didn't send." }).where(eq(bulkOrderChangesTable.id, row.id));
      return { id: sel.id, name: order.name, outcome: "failed", detail: "The email didn't send.", fromDate: current, emailed: false, emailWithLink: false, emailError, repeat: false };
    }
  } else if (input.sendEmail && !order.email && row) {
    emailError = "No email address on the order.";
    await db.update(bulkOrderChangesTable).set({ emailError }).where(eq(bulkOrderChangesTable.id, row.id));
  }
  return { id: sel.id, name: order.name, outcome: emailOnly ? "emailed" : "moved", detail: null, fromDate: current, emailed, emailWithLink: emailed && !!email?.withLink, emailError, repeat: false };
}

/** Moves (and emails) the listed orders, one after another. The browser sends a few at a time and shows progress. */
export async function applyBulkChange(input: BulkApplyInput, by: { userId: number | null; name: string }): Promise<BulkOrderResult[]> {
  const rows = await allRows();
  const lockedById = new Map(rows.map(r => [r.id, r.lockedReason]));
  const out: BulkOrderResult[] = [];
  for (const sel of input.orders) {
    try {
      out.push(await applyOne(sel, input, by, lockedById));
    } catch (err) {
      console.error(`[bulk-order-changes] order ${sel.id} failed:`, err);
      out.push({ id: sel.id, name: `order ${sel.id}`, outcome: "failed", detail: "Something went wrong — check this order in Shopify before trying again.", fromDate: null, emailed: false, emailWithLink: false, emailError: null, repeat: false });
    }
  }
  cache = null; // the next search reads the new dates
  return out;
}

export interface BulkRunSummary {
  runId: string;
  at: string;
  byName: string | null;
  action: string;
  toDate: string | null;
  searchSummary: string | null;
  moved: number;
  emailed: number;
  skipped: number;
  failed: number;
  emailSubject: string | null;
  orders: Array<{ id: number; name: string; postcode: string | null; fromDate: string | null; outcome: string; detail: string | null; emailed: boolean; emailError: string | null; adminUrl: string }>;
}

/** What has been done with this tool in the last `days` days, newest run first. */
export async function bulkChangeHistory(days = 60): Promise<BulkRunSummary[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db.select().from(bulkOrderChangesTable).where(gte(bulkOrderChangesTable.at, since)).orderBy(desc(bulkOrderChangesTable.at)).limit(2000);
  const runs = new Map<string, BulkRunSummary>();
  for (const r of rows) {
    let run = runs.get(r.runId);
    if (!run) {
      run = { runId: r.runId, at: r.at.toISOString(), byName: r.byName, action: r.action, toDate: dateText(r.toDate), searchSummary: r.searchSummary, moved: 0, emailed: 0, skipped: 0, failed: 0, emailSubject: null, orders: [] };
      runs.set(r.runId, run);
    }
    if (r.outcome === "moved") run.moved++; else if (r.outcome === "emailed") { /* counted by r.emailed below */ } else if (r.outcome === "skipped") run.skipped++; else run.failed++;
    if (r.emailed) run.emailed++;
    run.emailSubject ??= r.emailSubject;
    run.orders.push({ id: r.shopifyOrderId, name: r.orderName, postcode: r.postcode, fromDate: dateText(r.fromDate), outcome: r.outcome, detail: r.detail, emailed: r.emailed, emailError: r.emailError, adminUrl: shopifyAdminOrderUrl(r.shopifyOrderId) });
  }
  return [...runs.values()];
}
