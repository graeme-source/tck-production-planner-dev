/**
 * What sort of order it is, for the pill on The Business → Orders (Graeme,
 * 7 Dec 2026: "easily and visually identify new customer orders, new
 * subscription orders, and recurring subscription orders ... at a glance").
 * Read off the order's Shopify tags — the same tags Numbers groups by
 * (api-server lib/order-revenue.ts; they are Shopify's words, set by the
 * storefront and the subscription app). Pure, tested. Objective I.
 *
 * A recurring subscription order shows only REC. A new subscription from a
 * first-time customer shows both "new" and "subs". Anything else is blank.
 */
export type OrderKind = "new" | "subs" | "rec";

const NEW_CUSTOMER_TAG = "new-customer";
const NEW_SUB_TAG = "subscription new order";
const RECURRING_SUB_TAG = "subscription recurring order";

export function orderKinds(tags: string | null | undefined): OrderKind[] {
  const has = new Set((tags ?? "").split(",").map(t => t.trim().toLowerCase()).filter(Boolean));
  if (has.has(RECURRING_SUB_TAG)) return ["rec"];
  const out: OrderKind[] = [];
  if (has.has(NEW_CUSTOMER_TAG)) out.push("new");
  if (has.has(NEW_SUB_TAG)) out.push("subs");
  return out;
}

/** Sorting the column: new customers, new subscriptions, recurring, then the rest. */
export function orderKindRank(tags: string | null | undefined): number {
  const k = orderKinds(tags);
  return k.includes("new") ? 0 : k.includes("subs") ? 1 : k.includes("rec") ? 2 : 3;
}

export const ORDER_KIND_PILL: Record<OrderKind, { text: string; title: string; className: string }> = {
  new: { text: "new", title: "New customer", className: "bg-green-600" },
  subs: { text: "subs", title: "New subscription", className: "bg-purple-600" },
  rec: { text: "REC", title: "Recurring subscription order", className: "bg-blue-600" },
};
