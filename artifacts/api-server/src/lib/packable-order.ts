/**
 * What the packing bench has to send — one rule for every operational read.
 *
 * A line is packable when Shopify says it ships (requires_shipping isn't
 * false), it isn't a gift card, and it hasn't been refunded or edited off
 * (current_quantity 0). services/shopify.ts drops the other lines from every
 * order read by delivery-date tag (toPackableLineItems).
 *
 * An order with NO packable line has nothing to pack: a gift card on its
 * own, a Calzone Club membership fee, anything digital. Those orders still
 * carry a delivery-date tag (Loop tags a new membership with the subscriber's
 * first box date, e.g. #141290 "2026-12-06") and Shopify fulfils them the
 * moment they're paid — so they showed on the packing screen as "1 packed"
 * before anyone had packed a thing (Graeme, 1 Dec 2026). They're left out of
 * every tag read now: packing progress, the pack list, the APC label count.
 * An order with a digital item AND food is packed as normal — only the food
 * shows.
 *
 * Fields are optional-defensive: a line missing them counts as packable, and
 * an order whose payload has no line_items array is kept, so a slimmed or old
 * payload can never make real orders vanish.
 */

export interface PackableLineFields {
  quantity?: number;
  current_quantity?: number | null;
  requires_shipping?: boolean;
  gift_card?: boolean;
}

export function isPackableLine(li: PackableLineFields): boolean {
  if (li.current_quantity != null && li.current_quantity <= 0) return false;
  if (li.requires_shipping === false) return false;
  if (li.gift_card === true) return false;
  return true;
}

export function hasSomethingToPack(order: { line_items?: readonly PackableLineFields[] | null }): boolean {
  if (!Array.isArray(order.line_items)) return true;
  return order.line_items.some(isPackableLine);
}

const DATE_TAG = /^\d{4}-\d{2}-\d{2}$/;

function dayBefore(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Already sent for an EARLIER delivery date (Graeme, 2 Dec 2026). #140811, a
 * resend, carried both "2026-12-02" and "2026-12-03": it was packed and
 * labelled on 1 Dec for the 2nd, then sat in Thursday's packing as "1/206
 * packed" before anyone had packed a thing. An order read for delivery date
 * `tag` belongs to an earlier date instead when it ALSO carries an earlier
 * date tag and was fulfilled before `tag`'s despatch day (the day before
 * delivery). An order with two date tags that isn't fulfilled stays in both
 * — nothing real is ever hidden. `fulfilledDay` turns a fulfilment's
 * timestamp into its London date.
 */
export function sentForEarlierDate(
  order: { tags: string; fulfillment_status?: string | null; fulfillments?: ReadonlyArray<{ created_at: string }> | null },
  tag: string,
  fulfilledDay: (iso: string) => string,
): boolean {
  if (order.fulfillment_status !== "fulfilled") return false;
  const earlier = order.tags.split(",").map(t => t.trim()).some(t => DATE_TAG.test(t) && t < tag);
  if (!earlier) return false;
  const times = (order.fulfillments ?? []).map(f => f.created_at).filter(Boolean);
  if (times.length === 0) return false;
  const firstSent = times.map(fulfilledDay).sort()[0]!;
  return firstSent < dayBefore(tag);
}
