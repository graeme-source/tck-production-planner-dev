// Delivery days a manager may choose by hand even though the website's
// checkout calendar no longer offers them (Graeme, 2026-12-09).
//
// The checkout (Zapiet) closes the next few days to CUSTOMERS because of its
// own lead time — on a Wednesday morning Friday was already gone, so a
// wholesale order made today could only be given Saturday. The kitchen can
// still make today, despatch tomorrow and deliver Friday, so for the next
// few days a manager processing an order is held only to OUR closures (the
// non-dispatch days), not to the checkout's lead time. Further out, the
// checkout's blackout days still apply as before.

import { addDaysToDateString } from "./london-time";
import { isDeliveryDay } from "./production-cutoff";
import type { DeliveryCalendar } from "./next-delivery-after-weekend";

/** How many days ahead of today the override reaches. */
export const OVERRIDE_WINDOW_DAYS = 3;

/** True when `delivery` is a Tue–Sat within the next few days and neither it
 *  nor its despatch day (the day before) is one of our own closures. */
export function isManagerOverrideDeliveryDay(delivery: string, today: string, calendar: Pick<DeliveryCalendar, "nonDispatchDates">): boolean {
  if (delivery <= today || delivery > addDaysToDateString(today, OVERRIDE_WINDOW_DAYS)) return false;
  if (!isDeliveryDay(delivery)) return false;
  const despatch = addDaysToDateString(delivery, -1);
  return !calendar.nonDispatchDates.has(delivery) && !calendar.nonDispatchDates.has(despatch);
}

/** The override days from `today`, earliest first, leaving out any day the
 *  normal list already offers. */
export function managerOverrideDeliveryDays(today: string, calendar: Pick<DeliveryCalendar, "nonDispatchDates">, alreadyOffered: readonly string[] = []): string[] {
  const out: string[] = [];
  for (let i = 1; i <= OVERRIDE_WINDOW_DAYS; i++) {
    const d = addDaysToDateString(today, i);
    if (isManagerOverrideDeliveryDay(d, today, calendar) && !alreadyOffered.includes(d)) out.push(d);
  }
  return out;
}
