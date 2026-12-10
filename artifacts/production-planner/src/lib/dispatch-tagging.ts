/** Step one of the packing day: approving the day's orders for dispatch.
 *
 *  This lives outside the page because the rule it encodes is easy to get
 *  wrong and expensive when it is: the tag button used to inherit the pick
 *  filters below it, so a packer who had narrowed the list to one box size
 *  would tag only that slice and silently leave the rest of the day
 *  untagged — and an untagged order never gets an APC label (Graeme,
 *  2026-08-26). Tagging now has its own scope, defaulting to every untagged
 *  order of the day, and knows nothing about the pick filters.
 */

export type BoxCategory = "small box" | "large box" | "wholesale" | "local delivery" | "collection" | "other";

/** What the tag button will act on: the whole day, or one box size. */
export type TagScope = "all" | BoxCategory;

/** Orders tagged local-delivery go on the van, not APC — no consignment to
 *  book or look up, no label to print or verify. The tag is put on the order
 *  in Shopify when the local delivery is arranged. */
export const LOCAL_DELIVERY_TAG = "local-delivery";

/** Orders the customer collects from the unit (Graeme's website collections
 *  feature, 2026-08-28): packed into a BROWN PAPER BAG, never a box, bag
 *  label stuck on, left in the fridge. Never booked with APC. The website
 *  applies the tag at checkout. */
export const COLLECTION_TAGS = ["collections", "collection", "collection order"];

/** The Shopify tag that means "approved to go out today". */
export const DISPATCH_TAG = "dispatch";

/** Shopify hands tags back as one comma-separated string, cased however they
 *  were typed. Everything here compares lower-cased and trimmed. */
export function orderTags(tags: string): string[] {
  return tags.split(",").map(t => t.trim().toLowerCase()).filter(Boolean);
}

/** "local-delivery", however it was typed — draft orders get "Local
 *  Delivery" by hand (#138553, 2 Nov 2026: shown as a courier order needing
 *  an APC label). Case, spaces and punctuation don't matter, and it can sit inside a longer tag. Same
 *  rule on the server (api-server lib/dispatch-tag.ts isLocalDeliveryTag). */
export function isLocalDeliveryTag(tag: string): boolean {
  // Letters only, any case: "Local Delivery", "local-delivery", "LOCAL_DELIVERY",
  // "Local. delivery", "Local Delivery – Wed" all count (Graeme, 2 Nov 2026:
  // "if someone mistypes, we don't want this to go wrong").
  return tag.toLowerCase().replace(/[^a-z]+/g, "").includes("localdelivery");
}

export function isLocalDelivery(order: { tags: string }): boolean {
  return orderTags(order.tags).some(isLocalDeliveryTag);
}

/** Local deliveries are packed last, after wholesale, large and small boxes
 *  (Graeme, 10 Dec 2026: "it should always be the last one to be packed").
 *  Takes the pick list in the order the packer sees it and
 *  moves the local deliveries to the end, everything else (and the local
 *  deliveries among themselves) keeping its place. Applied after "Newest
 *  first" has flipped the list, so they are last either way round. */
export function localDeliveriesLast<T extends { tags: string }>(orders: T[]): T[] {
  return [...orders.filter(o => !isLocalDelivery(o)), ...orders.filter(isLocalDelivery)];
}

export function isCollection(order: { tags: string }): boolean {
  const tags = orderTags(order.tags);
  return COLLECTION_TAGS.some(t => tags.includes(t));
}

export function isDispatchTagged(order: { tags: string }): boolean {
  return orderTags(order.tags).includes(DISPATCH_TAG);
}

/** The setting holding the large-box limit, and its value when never set —
 *  the same fallback label booking uses (api-server lib/parcel-weight.ts). */
export const LARGE_BOX_THRESHOLD_SETTING = "apc_weight_threshold_grams";
export function largeBoxThresholdFrom(settingValue: string | null | undefined): number {
  return Number(settingValue) || 1000;
}

/**
 * Which pile an order sits in on the packing screen.
 *
 * `largeFromGrams` is the large-box limit (Settings → APC weight threshold).
 * When given, a "Small Box" tag is overruled for an order at or over it, so
 * the pile matches the label the order is booked on. Issue #424 (Grant
 * Macleod, 2 Dec 2026): #141135 kept its Small Box tag after a post-purchase
 * upsell took it to 9 "kg"; the label said large box (ND16), the screen said
 * small. Same rule on the server: api-server lib/parcel-weight.ts
 * boxSizeCategory — change both together. Left out (limit not loaded yet),
 * the tag alone decides, as before.
 */
export function boxCategoryOf(order: { tags: string; total_weight?: number | null }, largeFromGrams?: number | null): BoxCategory {
  const tags = orderTags(order.tags);
  // Collection wins over everything — it never leaves the building in a
  // box; then local delivery — however big, it goes on the van.
  if (COLLECTION_TAGS.some(t => tags.includes(t))) return "collection";
  if (tags.some(isLocalDeliveryTag)) return "local delivery";
  if (tags.includes("wholesale")) return "wholesale";
  if (tags.includes("large box")) return "large box";
  if (tags.includes("small box")) {
    const overLimit = largeFromGrams != null && largeFromGrams > 0 && (order.total_weight ?? 0) >= largeFromGrams;
    return overLimit ? "large box" : "small box";
  }
  return "other";
}

/** The orders the tag button will tag. `all` is the default and the normal
 *  day: every order still awaiting approval, whatever the pick filters
 *  below happen to be showing. */
export function ordersForTagging<T extends { tags: string; total_weight?: number | null }>(orders: T[], scope: TagScope, largeFromGrams?: number | null): T[] {
  const untagged = orders.filter(o => !isDispatchTagged(o));
  return scope === "all" ? untagged : untagged.filter(o => boxCategoryOf(o, largeFromGrams) === scope);
}

/** The Labels row on the packing bench (Graeme, 29 Oct 2026): how each order
 *  leaves the building. "No label" and "Booked" are COURIER orders only —
 *  local deliveries go on the van and collections are handed over, so neither
 *  ever has an APC label and neither belongs in either count. Wholesale bags
 *  do go by courier (booked on the large-box code); their button narrows to
 *  them whether booked or not. */
export type LabelFilter = "all" | "unbooked" | "booked" | "local" | "collection" | "wholesale";

/** Filters that pick a kind of order rather than a label state — choosing
 *  one clears the box-size filter, which would otherwise hide them all. */
export const LABEL_KIND_FILTERS: ReadonlySet<LabelFilter> = new Set<LabelFilter>(["local", "collection", "wholesale"]);

export function isCourierOrder(order: { tags: string }): boolean {
  return !isLocalDelivery(order) && !isCollection(order);
}

export function passesLabelFilter(order: { tags: string }, filter: LabelFilter, booked: boolean): boolean {
  switch (filter) {
    case "all": return true;
    case "booked": return isCourierOrder(order) && booked;
    case "unbooked": return isCourierOrder(order) && !booked;
    case "local": return boxCategoryOf(order) === "local delivery";
    case "collection": return isCollection(order);
    case "wholesale": return boxCategoryOf(order) === "wholesale";
  }
}
