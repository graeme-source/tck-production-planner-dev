/**
 * How far ahead of delivery a made-to-order bag (8-pack) may be made.
 * Objective B. Shared by the planner's picker and the server's check so the
 * two can't disagree.
 *
 * The rule is three days before delivery at most (Graeme, Aug 2026: made
 * earlier, the bags arrive with too little life left). One exception
 * (Graeme, 10 Dec 2026): when that third day is a Saturday — a Tuesday
 * delivery — the Friday before can be chosen too, so the bags can go on
 * Friday's production and be sent on Monday. It is offered, never the
 * default.
 *
 * Dates are YYYY-MM-DD strings.
 */
function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const BAG_MAKE_DAYS_BEFORE_DELIVERY = 3;

/** The earliest day a bag for this delivery may be made. */
export function earliestBagMakeDay(deliveryDate: string): string {
  const third = addDays(deliveryDate, -BAG_MAKE_DAYS_BEFORE_DELIVERY);
  const saturday = new Date(`${third}T00:00:00Z`).getUTCDay() === 6;
  return saturday ? addDays(third, -1) : third;
}

/**
 * The days a bag for this delivery could be made, earliest first: from the
 * earliest make day to the despatch day (delivery − 1), never before
 * `notBefore`. `withFridayBefore: false` gives the plain three-day window,
 * which is what the DEFAULT make day is picked from.
 */
export function bagMakeDays(deliveryDate: string, notBefore: string, opts: { withFridayBefore?: boolean } = {}): string[] {
  const first = opts.withFridayBefore === false ? addDays(deliveryDate, -BAG_MAKE_DAYS_BEFORE_DELIVERY) : earliestBagMakeDay(deliveryDate);
  const out: string[] = [];
  for (let d = first; d < deliveryDate; d = addDays(d, 1)) if (d >= notBefore) out.push(d);
  return out;
}
