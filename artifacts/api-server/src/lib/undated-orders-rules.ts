/**
 * Orders with no delivery date — the managers' dashboard warning (Graeme,
 * 23 Nov 2026). Pure, tested (undated-orders-rules.test.ts); the Shopify
 * read and writes are in undated-orders.ts. Objectives F and G.
 *
 * The delivery-date tag decides what goes out. Website orders get theirs a
 * few minutes after they're placed, and subscription renewals held for later
 * carry "waiting" instead. So an unfulfilled order that is more than ten
 * minutes old with neither is one whose date wasn't added properly: it will
 * never reach a packing list unless someone acts. A manager either gives it
 * a delivery date here (the date tag is written to Shopify for them) or
 * marks it as fine (a test order, say), which takes it off the list for good.
 *
 * Giving it a date also emails the customer, unless the manager unticks it
 * (Graeme, 29 Nov 2026): the day it's booked for, and the website
 * assistant's "choose a delivery day" link so they can pick another —
 * the same link and the same date writes as the reschedule pop-up.
 *
 * Wholesale and 8-pack orders are left out: they wait on the dashboard's
 * own wholesale list until someone processes them, which adds their date.
 */
import { zapietDeliveryDate, isWaiting } from "./dispatch-cutoff-rules";
import { isEightPackLine } from "./eight-pack-bags";
import { isDeliveryDay } from "./production-cutoff";
import { addDaysToDateString } from "./london-time";
import { firstDateTag, hasWholesaleTag } from "./wholesale-order-tags";
import { isOpenDeliveryDate, type DeliveryCalendar } from "./next-delivery-after-weekend";
import { friendlyDate, plainEmailHtml } from "./order-reschedule";

/** The date tag takes a few minutes to arrive, so younger orders are left alone. */
export const MIN_AGE_MINUTES = 10;
/** How long a "marked as fine" is remembered — well past the scan window. */
export const DISMISSED_KEEP_DAYS = 60;

export interface UndatedCheckOrder {
  id: number;
  name: string;
  tags?: string | null;
  created_at: string;
  note?: string | null;
  email?: string | null;
  contact_email?: string | null;
  customer?: { first_name?: string | null; last_name?: string | null; email?: string | null } | null;
  note_attributes?: Array<{ name?: string | null; value?: string | null }> | null;
  line_items?: Array<{ title?: string | null; variant_title?: string | null; quantity?: number | null }> | null;
}

export interface UndatedOrder {
  id: number;
  name: string;
  customer: string | null;
  placedAt: string;
  /** The day the customer booked at checkout (Zapiet), if they did. */
  bookedDate: string | null;
  note: string | null;
  /** Whether there's an address to email about the delivery day. */
  hasEmail: boolean;
  items: Array<{ title: string; variant: string | null; quantity: number }>;
}

/** Unfulfilled orders that should have a delivery date by now and don't,
 *  oldest first. `dismissed` holds the ids a manager marked as fine. */
export function undatedOrders(orders: UndatedCheckOrder[], now: Date, dismissed: ReadonlySet<number>): UndatedOrder[] {
  const oldEnough = now.getTime() - MIN_AGE_MINUTES * 60_000;
  const out: UndatedOrder[] = [];
  for (const o of orders) {
    const placed = new Date(o.created_at).getTime();
    if (Number.isNaN(placed) || placed > oldEnough) continue;
    if (firstDateTag(o.tags) != null || isWaiting(o.tags) || dismissed.has(o.id)) continue;
    const lines = o.line_items ?? [];
    // Nothing to send (a gift card or membership on its own): no date needed.
    if (lines.length === 0) continue;
    // Wholesale and 8-pack orders have their own list to be processed from.
    if (hasWholesaleTag(o.tags) || lines.some(isEightPackLine)) continue;
    out.push({
      id: o.id,
      name: o.name,
      customer: [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(" ") || null,
      placedAt: o.created_at,
      bookedDate: zapietDeliveryDate(o.note_attributes),
      note: o.note?.trim() || null,
      hasEmail: !!(o.email ?? o.contact_email ?? o.customer?.email),
      items: lines.map(li => ({ title: li.title ?? "Item", variant: li.variant_title ?? null, quantity: li.quantity ?? 1 })),
    });
  }
  return out.sort((a, b) => a.placedAt.localeCompare(b.placedAt));
}

/** The next `count` delivery days (Tue–Sat) from `earliest`, which is
 *  itself the first one that can still be despatched for. With `calendar`
 *  (the checkout's Zapiet calendar plus our closures, the same one the
 *  reschedule pop-up and the Friday dispatch check use) blackout days are
 *  left out, so one can never be offered or picked (Graeme, 29 Nov 2026:
 *  it suggested Tuesday 1 December, a blackout — an order set to a blackout
 *  day doesn't get sent). */
export function deliveryDayOptions(earliest: string, count: number, calendar: DeliveryCalendar | null = null): string[] {
  const out: string[] = [];
  let d = earliest;
  // Far enough to get past a long shutdown (Christmas) and still fill the list.
  for (let guard = 0; out.length < count && guard < count * 3 + 42; guard++) {
    if (isDeliveryDay(d) && (!calendar || isOpenDeliveryDate(d, calendar))) out.push(d);
    d = addDaysToDateString(d, 1);
  }
  return out;
}

/** `day` if it's one of the open days, else the first open day after it —
 *  so a default that lands on a blackout slides to the next day that's
 *  open rather than being offered. Falls back to `day` if nothing is. */
export function firstOpenDayFrom(day: string, openDays: readonly string[]): string {
  return openDays.find(d => d >= day) ?? day;
}

/** The date to offer first: the day the customer booked, or one read from
 *  the order note, when it can still be delivered; otherwise the earliest. */
export function suggestedDeliveryDate(bookedDate: string | null, noteDate: string | null, options: readonly string[]): string | null {
  if (bookedDate && options.includes(bookedDate)) return bookedDate;
  if (noteDate && options.includes(noteDate)) return noteDate;
  return options[0] ?? null;
}

/** The order's tags with the delivery date added, or null when it already
 *  has a date tag (someone dated it in Shopify in the meantime). */
export function tagsWithDeliveryDate(currentTags: string | null | undefined, deliveryDate: string): string | null {
  if (firstDateTag(currentTags) != null) return null;
  const tags = (currentTags ?? "").split(",").map(t => t.trim()).filter(Boolean);
  return [...tags, deliveryDate].join(", ");
}

/** Whether the customer needs telling about the day. Not when it's the day
 *  they chose themselves at checkout: nothing has changed for them. */
export function customerNeedsTelling(bookedDate: string | null, deliveryDate: string): boolean {
  return bookedDate !== deliveryDate;
}

/**
 * The email a customer gets when their order is given a delivery day here.
 * With the assistant's "choose a delivery day" link they pick another day
 * themselves; without one (the assistant didn't answer) they're asked to
 * reply instead. Only the names, the order number, the date and the link
 * are substituted — edit the wording in place.
 */
export function undatedOrderEmail(opts: {
  customerFirstName: string; senderFirstName: string; orderName: string; deliveryDate: string; link?: string | null;
}): { subject: string; body: string; html: string } {
  const change = opts.link
    ? `If that day doesn't suit you, you can choose a different day here — it only takes a minute:

${opts.link}`
    : `If that day doesn't suit you, please reply to this email with the day you'd prefer and we'll change it for you.`;
  const body = `Hi ${opts.customerFirstName}

Thank you for your order ${opts.orderName}. A delivery day wasn't saved with it when it was placed, so I've booked it in for delivery on ${friendlyDate(opts.deliveryDate)}.

${change}

Apologies for any confusion, and please let us know if you have any questions.

Kind regards
${opts.senderFirstName}`;
  return {
    subject: `Your Calzone Kitchen order ${opts.orderName} — your delivery day`,
    body,
    html: plainEmailHtml(body),
  };
}

export interface DismissedOrder {
  id: number;
  name: string;
  by: string | null;
  at: string;
}

/** Add one "marked as fine", dropping any older than DISMISSED_KEEP_DAYS. */
export function withDismissed(list: readonly DismissedOrder[], entry: DismissedOrder, now: Date): DismissedOrder[] {
  const cutoff = now.getTime() - DISMISSED_KEEP_DAYS * 24 * 60 * 60_000;
  const kept = list.filter(d => d.id !== entry.id && new Date(d.at).getTime() >= cutoff);
  return [...kept, entry];
}
