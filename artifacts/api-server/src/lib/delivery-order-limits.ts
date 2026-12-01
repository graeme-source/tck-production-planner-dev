/**
 * Order limits per DELIVERY weekday (Graeme, 1 Dec 2026): the same numbers
 * as Zapiet's "Maximum number of orders per day" (Zapiet's API doesn't share
 * them, so they're kept here too — "Update order limits" on the end-of-week
 * card). A despatch day's orders are for the NEXT day's delivery, so Friday's
 * despatch is capped by the Saturday limit. Objective C.
 *
 * app_settings 'delivery_order_limits_weekday' = { "tuesday": 200, ... }.
 */
export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type OrderLimits = Partial<Record<Weekday, number>>;

/** Stored JSON → limits; anything malformed is dropped. */
export function parseOrderLimits(raw: string | null | undefined): OrderLimits {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const out: OrderLimits = {};
    for (const day of WEEKDAYS) {
      const n = v?.[day];
      if (typeof n === "number" && Number.isInteger(n) && n >= 0) out[day] = n;
    }
    return out;
  } catch {
    return {};
  }
}

/** The weekday name of a YYYY-MM-DD date. */
export function weekdayOf(date: string): Weekday {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
}

/** The order limit for a delivery date, or null when none is set. */
export function limitForDelivery(deliveryDate: string, limits: OrderLimits): number | null {
  return limits[weekdayOf(deliveryDate)] ?? null;
}

/** Packs still sellable for a delivery date: the orders left under its limit
 *  × packs per order. null when the day has no limit. */
export function roomLeftPacks(limit: number | null, ordersPlaced: number, packsPerOrder: number): number | null {
  if (limit == null) return null;
  return Math.max(0, limit - Math.max(0, ordersPlaced)) * Math.max(0, packsPerOrder);
}
