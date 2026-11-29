/**
 * Orders with no delivery date, for the managers' dashboard (rules:
 * undated-orders-rules.ts). Reads Shopify's unfulfilled orders, remembers
 * which ones a manager marked as fine (app_settings, one list), and when a
 * manager picks a date writes it to Shopify (the date tag and Zapiet's
 * Delivery-Date together, as a reschedule does) and emails the customer the
 * day with the website assistant's "choose a delivery day" link.
 */
import { db, appSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  getOrderForReschedule, getRecentUnfulfilledOrders, shopifyAdminOrderUrl,
  updateOrderTagsAndAttributes, type ShopifyOrder,
} from "../services/shopify";
import { sendEmail } from "./email";
import { CUSTOMER_EMAIL_BCC } from "./apc-issue-emails";
import { chooseDayLinkExpiry, rescheduleLinkFor } from "./cs-agent-links";
import { zapietDeliveryDate } from "./dispatch-cutoff-rules";
import { ensureFreshDisputes, loadOpenDisputes } from "./order-disputes-store";
import { DISPUTE_ON_DEMAND_MIN_AGE_MS, isHeldForChargeback } from "./order-disputes";
import { londonDateString } from "./london-time";
import { suggestDeliveryDateFromNote } from "./note-delivery-date";
import { firstNameOf, greetingNameOf, withDeliveryDate } from "./order-reschedule";
import { earliestTagOnlyDeliveryDay } from "./production-cutoff";
import { loadDeliveryCalendar } from "./next-delivery-calendar";
import {
  customerNeedsTelling, deliveryDayOptions, suggestedDeliveryDate, tagsWithDeliveryDate, undatedOrderEmail, undatedOrders, withDismissed,
  type DismissedOrder, type UndatedOrder,
} from "./undated-orders-rules";

const KEY = "undated_orders_dismissed";
/** Older than this and an undated order is history, not something to send. */
const SCAN_DAYS_BACK = 14;
/** About three weeks of Tue–Sat delivery days to pick from. */
const DATE_OPTIONS = 15;
/** Every manager's dashboard asks once a minute; Shopify is read at most this often. */
const ORDERS_TTL_MS = 60_000;

let ordersCache: { at: number; orders: ShopifyOrder[] } | null = null;

async function unfulfilledOrders(): Promise<ShopifyOrder[]> {
  if (ordersCache && Date.now() - ordersCache.at < ORDERS_TTL_MS) return ordersCache.orders;
  // An order held for a chargeback is off the pack list on purpose.
  await ensureFreshDisputes(DISPUTE_ON_DEMAND_MIN_AGE_MS);
  const held = new Set((await loadOpenDisputes()).keys());
  const orders = (await getRecentUnfulfilledOrders(SCAN_DAYS_BACK)).filter(o => !isHeldForChargeback(o, held));
  ordersCache = { at: Date.now(), orders };
  return orders;
}

async function readDismissed(): Promise<DismissedOrder[]> {
  const [row] = await db.select({ value: appSettingsTable.value }).from(appSettingsTable).where(eq(appSettingsTable.key, KEY));
  if (!row?.value) return [];
  try {
    const list = JSON.parse(row.value) as unknown;
    return Array.isArray(list) ? (list as DismissedOrder[]) : [];
  } catch { return []; }
}

async function writeDismissed(list: DismissedOrder[]): Promise<void> {
  const value = JSON.stringify(list);
  await db.insert(appSettingsTable).values({ key: KEY, value })
    .onConflictDoUpdate({ target: appSettingsTable.key, set: { value, updatedAt: new Date() } });
}

export interface UndatedOrderRow extends UndatedOrder {
  adminUrl: string;
  /** The date offered first in the picker. */
  suggestedDate: string | null;
}

export interface UndatedOrdersPayload {
  orders: UndatedOrderRow[];
  /** Delivery days that can still be despatched for and are open on the
   *  checkout's delivery calendar, earliest first. */
  deliveryDates: string[];
  /** False when Zapiet's calendar couldn't be read, so its blackout days
   *  couldn't be left out — the panel says so. */
  blackoutsChecked: boolean;
}

/** The days an undated order can be given: still despatchable, and open on
 *  the checkout's delivery calendar (Zapiet's blackouts plus our closures). */
async function dateOptions(now: Date): Promise<{ dates: string[]; blackoutsChecked: boolean }> {
  const { calendar, zapiet } = await loadDeliveryCalendar();
  return { dates: deliveryDayOptions(earliestTagOnlyDeliveryDay(now), DATE_OPTIONS, calendar), blackoutsChecked: zapiet };
}

export async function listUndatedOrders(now: Date = new Date()): Promise<UndatedOrdersPayload> {
  const [orders, dismissed, options] = await Promise.all([unfulfilledOrders(), readDismissed(), dateOptions(now)]);
  const deliveryDates = options.dates;
  const today = londonDateString(now);
  const rows = undatedOrders(orders, now, new Set(dismissed.map(d => d.id))).map(o => {
    const noteDate = suggestDeliveryDateFromNote(o.note, londonDateString(new Date(o.placedAt)), today)?.date ?? null;
    return { ...o, adminUrl: shopifyAdminOrderUrl(o.id), suggestedDate: suggestedDeliveryDate(o.bookedDate, noteDate, deliveryDates) };
  });
  return { orders: rows, deliveryDates, blackoutsChecked: options.blackoutsChecked };
}

/** A manager is happy this one doesn't need sending: off the list for good.
 *  Returns the order's name for the log. */
export async function markUndatedOrderFine(orderId: number, by: string | null, now: Date = new Date()): Promise<string> {
  const name = ordersCache?.orders.find(o => o.id === orderId)?.name ?? `order ${orderId}`;
  await writeDismissed(withDismissed(await readDismissed(), { id: orderId, name, by, at: now.toISOString() }, now));
  return name;
}

/** Why a delivery date couldn't be set — `status` is the HTTP status to answer with. */
export class UndatedOrderError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** What happened about telling the customer. */
export interface UndatedOrderEmailResult {
  sent: boolean;
  to: string | null;
  /** Whether the email carried the "choose a delivery day" link. */
  withLink: boolean;
  /** Why nothing was sent, when nothing was. */
  skipped: "not_asked" | "no_address" | "day_they_chose" | null;
  error: string | null;
}

type RescheduleOrder = NonNullable<Awaited<ReturnType<typeof getOrderForReschedule>>>;

/** The email exactly as it's sent — one place, so the preview can't drift. */
function composeEmail(order: RescheduleOrder, deliveryDate: string, senderName: string | null, link: string | null) {
  return undatedOrderEmail({
    customerFirstName: greetingNameOf({ first: order.customerFirstName, last: order.customerLastName, full: order.shippingName }, "there"),
    senderFirstName: firstNameOf(senderName, "The Calzone Kitchen"),
    orderName: order.name,
    deliveryDate,
    link,
  });
}

/** Stands in for the choose-a-day link in a preview: the real one is only
 *  made when the email goes, so a preview never creates a live link. */
export const PREVIEW_LINK = "[a link to choose another day, made when the email is sent]";

export interface UndatedOrderEmailPreview {
  name: string;
  to: string | null;
  /** False when nothing would be sent (see skipped). */
  willSend: boolean;
  skipped: "no_address" | "day_they_chose" | null;
  subject: string;
  body: string;
}

/**
 * The email a manager is about to send, for reading before it goes
 * (Graeme, 29 Nov 2026: "I should be able to see a preview of the email so
 * I can read through and check it"). Reads the order; changes nothing.
 */
export async function previewUndatedOrderEmail(
  orderId: number, deliveryDate: string, senderName: string | null,
): Promise<UndatedOrderEmailPreview> {
  const order = await getOrderForReschedule(orderId);
  if (!order) throw new UndatedOrderError(502, "Couldn't read that order from Shopify. Try again in a moment.");
  const bookedDate = zapietDeliveryDate(order.noteAttributes);
  const skipped = !order.email ? "no_address" : !customerNeedsTelling(bookedDate, deliveryDate) ? "day_they_chose" : null;
  const message = composeEmail(order, deliveryDate, senderName, PREVIEW_LINK);
  return { name: order.name, to: order.email, willSend: skipped == null, skipped, subject: message.subject, body: message.body };
}

/**
 * Give the order its delivery date, then tell the customer.
 *
 * The date goes to Shopify the way a reschedule writes it: the date tag and
 * Zapiet's Delivery-Date in ONE request, so the planner, the website
 * assistant and the customer all see the same day (an order with no Zapiet
 * date gets one). The write goes first: if the email then fails, the order
 * is still correctly dated and the panel says the email didn't go.
 *
 * The email (on unless the manager unticked it) says which day it's booked
 * for and carries the assistant's "choose a delivery day" link, good until
 * 1:45pm on the dispatch day. Skipped when the day set is the one the
 * customer chose at checkout, or the order has no email address.
 */
export async function setUndatedOrderDeliveryDate(
  orderId: number,
  deliveryDate: string,
  opts: { emailCustomer: boolean; senderName: string | null },
  now: Date = new Date(),
): Promise<{ name: string; previousBookedDate: string | null; email: UndatedOrderEmailResult }> {
  if (!(await dateOptions(now)).dates.includes(deliveryDate)) {
    throw new UndatedOrderError(400, "That day isn't open for deliveries (it has passed, or it's a blackout day). Pick another day.");
  }
  const order = await getOrderForReschedule(orderId);
  if (!order) throw new UndatedOrderError(502, "Couldn't read that order from Shopify. Try again in a moment.");
  const tags = tagsWithDeliveryDate(order.tags, deliveryDate);
  if (tags == null) throw new UndatedOrderError(409, `${order.name} already has a delivery date. Nothing was changed.`);

  const bookedDate = zapietDeliveryDate(order.noteAttributes);
  const booking = withDeliveryDate(order.noteAttributes, deliveryDate);
  await updateOrderTagsAndAttributes(orderId, tags, booking.attributes);
  ordersCache = null;

  const email: UndatedOrderEmailResult = { sent: false, to: order.email, withLink: false, skipped: null, error: null };
  if (!opts.emailCustomer) email.skipped = "not_asked";
  else if (!order.email) email.skipped = "no_address";
  else if (!customerNeedsTelling(bookedDate, deliveryDate)) email.skipped = "day_they_chose";
  else {
    try {
      // No weekdays ruled out: nothing was wrong with any day, it just wasn't
      // saved. The assistant keeps Zapiet's blackouts and Tue–Sat itself.
      const link = await rescheduleLinkFor({
        orderId: order.id, orderName: order.name, expiresAt: chooseDayLinkExpiry(deliveryDate), excludeWeekdays: [],
      });
      if (!link.url) console.warn(`[undated-orders] no choose-a-day link for ${order.name}: ${link.error}`);
      const message = composeEmail(order, deliveryDate, opts.senderName, link.url);
      // Copied to the founder, as every customer email about a delivery
      // date is: a copy in a real inbox is the only proof it went.
      await sendEmail({ to: order.email, bcc: [CUSTOMER_EMAIL_BCC], subject: message.subject, text: message.body, html: message.html });
      email.sent = true;
      email.withLink = !!link.url;
    } catch (err) {
      email.error = err instanceof Error ? err.message : String(err);
      console.error(`[undated-orders] email failed for ${order.name}:`, email.error);
    }
  }
  return { name: order.name, previousBookedDate: booking.previous && bookedDate !== deliveryDate ? bookedDate ?? booking.previous : null, email };
}
