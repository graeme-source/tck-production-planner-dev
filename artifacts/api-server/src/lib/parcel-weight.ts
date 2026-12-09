/**
 * What weight we declare to APC when booking a consignment.
 *
 * Shopify's `total_weight` is a VOLUME proxy, not a weight. Every calzone pack
 * is recorded as a flat 1kg because packs are a fixed size, so "over 7kg"
 * really means "more than 7 packs — won't fit a small box". The real parcel
 * weighs considerably less than the figure says, and we don't track what it
 * actually is.
 *
 * That proxy is right for choosing a box and wrong to hand to a courier. The
 * light services (LW16 weekday / WL16 weekend) carry up to 5kg and reject
 * anything above it outright with "NO Services available" — no mention of
 * weight, which is what made it look like a postcode-coverage problem. On
 * 2026-08-21 it blocked 13 of 44 bookings, including an 8-pack to a Liverpool
 * postcode that had booked happily at 5000g two days earlier.
 *
 * The ceiling is therefore tied to the SERVICE, not to the box size: if the
 * service codes are reconfigured the cap follows them, because it keys off the
 * code actually about to be sent.
 */

/** What the current-weight rule reads off an order — optional-defensive, so
 *  a slimmed or old payload can never break a booking. */
export interface WeighableOrder {
  /** Shopify's order weight. NOT reduced when an order edit removes lines. */
  total_weight?: number | null;
  line_items?: ReadonlyArray<{
    grams?: number | null;
    quantity?: number | null;
    /** Quantity after refunds and order edits — 0 means the line was removed. */
    current_quantity?: number | null;
    requires_shipping?: boolean;
    gift_card?: boolean;
  }> | null;
}

/**
 * THE order weight (grams) for box size, APC service, declared weight and
 * every screen that shows a weight: what is on the order NOW, after edits.
 *
 * Shopify's `total_weight` is never reduced when an order is edited. #141083
 * (9 Dec 2026): 5 packs, edited in Shopify admin to apply a discount, which
 * Shopify records as removing each line and adding it back. `total_weight`
 * stayed at 10000g — both the removed and the re-added lines — so a 5-pack
 * "Small Box" order was routed to the large-box service at 10kg and APC
 * offered no light service, which looked like a postcode problem. Shopify's
 * REST order has no current-weight field (GraphQL has currentTotalWeight),
 * so it is worked out from the lines: grams × current_quantity, leaving out
 * removed lines and anything that doesn't ship (the same lines the packing
 * bench packs — lib/packable-order.ts).
 *
 * When the lines can't answer, Shopify's figure stands — never a guess that
 * could make a big parcel look small:
 *   - no line_items on the payload, or none left that ship → total_weight
 *   - any shipping line with no `grams` field (a slimmed payload) → total_weight
 *   - neither available → null (declaredParcelWeightKg then books at its
 *     500g default, as it always has, so the order still ships)
 * A product genuinely set to 0g counts as 0, exactly as Shopify counts it.
 */
export function currentOrderWeightGrams(order: WeighableOrder): number | null {
  const fallback = typeof order.total_weight === "number" && Number.isFinite(order.total_weight) ? order.total_weight : null;
  if (!Array.isArray(order.line_items)) return fallback;
  let grams = 0;
  let counted = 0;
  for (const li of order.line_items) {
    const qty = li.current_quantity ?? li.quantity ?? 0;
    if (qty <= 0 || li.requires_shipping === false || li.gift_card === true) continue;
    if (typeof li.grams !== "number" || !Number.isFinite(li.grams)) return fallback;
    grams += li.grams * qty;
    counted++;
  }
  return counted > 0 ? grams : fallback;
}

/**
 * Is this a large box?
 *
 * WEIGHT decides, and the box-size tag can only ever PROMOTE to large — never
 * demote. That asymmetry is the whole point: forcing a genuinely large box
 * onto a light service puts a small-service label on a big parcel, which APC
 * can refuse at the depot. The order is then binned and remade, which is worse
 * than any booking failure. A mis-tagged order must still route by what is
 * actually in it (Graeme, 2026-08-21).
 *
 * The tag used to win outright, so a "Small Box"-tagged 8-pack was sent as a
 * small parcel. Before the 5kg cap that failed loudly at booking, which is how
 * the mis-tag got noticed; with the cap it would have booked silently on the
 * wrong service. Hence weight-first.
 *
 * `thresholdGrams` is a VOLUME rule in disguise — Shopify records every pack
 * as a flat 1kg, so 7001g means "more than 7 packs, won't fit a small box".
 */
export function isLargeBox(tags: string, weightGrams: number | null | undefined, thresholdGrams: number): boolean {
  const list = (tags ?? "").split(",").map(t => t.trim().toLowerCase());
  const hasLargeTag = list.includes("large box") || list.includes("wholesale");
  return hasLargeTag || (weightGrams ?? 0) >= thresholdGrams;
}

/** The setting that holds the large-box limit, and what it means when it has
 *  never been set — the same fallback label booking has always used. */
export const LARGE_BOX_THRESHOLD_SETTING = "apc_weight_threshold_grams";
export function largeBoxThresholdFrom(settingValue: string | null | undefined): number {
  return Number(settingValue) || 1000;
}

export type BoxSizeCategory = "wholesale" | "large box" | "small box" | "other";

/**
 * Which box-size pile an order belongs in on the packing screens.
 *
 * The SAME answer label booking gives (isLargeBox above): a "Small Box" tag
 * is overruled when the order is at or over the large-box limit. Issue #424
 * (Grant Macleod, 2 Dec 2026): #141135 was tagged Small Box at checkout, the
 * customer then added a post-purchase upsell taking it to 9 "kg", and Shopify
 * left the old tag on. The label was correctly booked as a large box (ND16)
 * but every packing screen read the tag alone, so the order sat under Small
 * boxes with a large-box label. One rule now feeds the scan queue, bulk
 * tagging, the label pre-flight and the progress counts.
 *
 * Only a Small Box tag is re-read by weight. An order with NO box-size tag
 * stays "other" whatever it weighs — that pile means "nobody has sized this"
 * and must stay visible as such.
 *
 * The packing screen's own copy of this rule is production-planner
 * lib/dispatch-tagging.ts boxCategoryOf — change both together.
 */
export function boxSizeCategory(tags: string, weightGrams: number | null | undefined, thresholdGrams: number): BoxSizeCategory {
  const list = (tags ?? "").split(",").map(t => t.trim().toLowerCase());
  if (list.includes("wholesale")) return "wholesale";
  if (list.includes("large box")) return "large box";
  if (list.includes("small box")) return isLargeBox(tags, weightGrams, thresholdGrams) ? "large box" : "small box";
  return "other";
}

/** Ceiling for the light services (LW16 weekday / WL16 weekend). Proven: no
 *  WL16 consignment has ever carried more, and every one that tried was
 *  refused. */
export const LIGHT_SERVICE_MAX_KG = 5;

/** Ceiling for the heavy services (ND16 weekday / WD16 weekend).
 *
 *  UNPROVEN, unlike the 5kg one. WD16 is known to have carried exactly 10kg
 *  successfully, and nothing heavier has been attempted, so this is insurance
 *  against repeating the WL16 surprise rather than a measured limit. It is a
 *  no-op for every order seen to date (the heaviest large box on the
 *  2026-08-22 batch declared 8.4kg). If APC confirms a different figure, this
 *  is the one line to change. */
export const HEAVY_SERVICE_MAX_KG = 10;

/**
 * @param nominalGrams  The order's current weight (currentOrderWeightGrams) — the volume proxy, not a weight.
 * @param serviceCode   The APC service code this consignment will be booked on.
 * @param lightServiceCodes  Codes capped at 5kg, from app settings.
 * @param heavyServiceCodes  Codes capped at 10kg, from app settings.
 */
export function declaredParcelWeightKg(
  nominalGrams: number | null | undefined,
  serviceCode: string,
  lightServiceCodes: readonly string[],
  heavyServiceCodes: readonly string[] = [],
): number {
  // 0.1kg floor: APC rejects a zero-weight parcel, and an order with no
  // weight recorded still has to ship.
  const nominalKg = Math.max(0.1, (nominalGrams ?? 500) / 1000);
  // An unset app setting reads as "", which must never match a service code —
  // otherwise a missing setting would silently cap every parcel.
  const matches = (codes: readonly string[]) => codes.some(c => c !== "" && c === serviceCode);

  if (matches(lightServiceCodes)) return Math.min(nominalKg, LIGHT_SERVICE_MAX_KG);
  if (matches(heavyServiceCodes)) return Math.min(nominalKg, HEAVY_SERVICE_MAX_KG);
  // An unrecognised code is sent as-is rather than guessed at.
  return nominalKg;
}
