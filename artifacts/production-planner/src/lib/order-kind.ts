/**
 * What sort of order it is, for the pill on The Business → Orders (Graeme,
 * 7 Dec 2026: "easily and visually identify new customer orders, new
 * subscription orders, and recurring subscription orders ... at a glance").
 * Read off the order's Shopify tags — the same tags Numbers groups by
 * (api-server lib/order-revenue.ts; they are Shopify's words, set by the
 * storefront and the subscription app). Pure, tested. Objective I.
 *
 * A recurring subscription order shows only REC. A new subscription from a
 * first-time customer is ONE pill, half green and half purple ("just show
 * one pill ... make it obvious that it's both" — Graeme, 7 Dec 2026).
 * Anything else is blank.
 */
export type OrderKind = "new" | "subs" | "new-subs" | "rec";

const NEW_CUSTOMER_TAG = "new-customer";
const NEW_SUB_TAG = "subscription new order";
const RECURRING_SUB_TAG = "subscription recurring order";

export function orderKind(tags: string | null | undefined): OrderKind | null {
  const has = new Set((tags ?? "").split(",").map(t => t.trim().toLowerCase()).filter(Boolean));
  if (has.has(RECURRING_SUB_TAG)) return "rec";
  const isNew = has.has(NEW_CUSTOMER_TAG), isSub = has.has(NEW_SUB_TAG);
  return isNew && isSub ? "new-subs" : isNew ? "new" : isSub ? "subs" : null;
}

/** Sorting the column: new customers (those subscribing first), new
 *  subscriptions, recurring, then the rest. */
export function orderKindRank(tags: string | null | undefined): number {
  const k = orderKind(tags);
  return k === "new-subs" ? 0 : k === "new" ? 1 : k === "subs" ? 2 : k === "rec" ? 3 : 4;
}

export const ORDER_KIND_PILL: Record<OrderKind, { text: string; title: string; className: string }> = {
  new: { text: "new", title: "New customer", className: "bg-green-600" },
  subs: { text: "subs", title: "New subscription", className: "bg-purple-600" },
  // Half green, half purple: a new customer AND a new subscription.
  "new-subs": { text: "N+S", title: "New customer starting a subscription", className: "bg-[linear-gradient(90deg,#16a34a_50%,#9333ea_50%)]" },
  rec: { text: "REC", title: "Recurring subscription order", className: "bg-blue-600" },
};
