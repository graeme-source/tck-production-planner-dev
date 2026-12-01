/**
 * The next few days, each marked open or closed for delivery — what the
 * website's announcement bar reads so its "until cutoff for tomorrow's
 * delivery" countdown switches itself off when tomorrow is a blackout day
 * (Graeme, 1 Dec 2026: Wednesday and Thursday were blacked out and it was
 * still counting down to them). Objectives C and F. Pure; tested.
 *
 * A day is open when it is a delivery day (Tue–Sat) and open on the
 * checkout's delivery calendar: Zapiet's blackouts plus our own closures,
 * the same calendar the reschedule pop-up and the dashboard pickers use.
 */
import { addDaysToDateString } from "./london-time";
import { isOpenDeliveryDate, type DeliveryCalendar } from "./next-delivery-after-weekend";
import { isDeliveryDay } from "./production-cutoff";

export interface DeliveryCalendarDay {
  /** YYYY-MM-DD */
  date: string;
  /** Whether an order can be delivered on this day. */
  open: boolean;
}

/** `count` days starting at `from` (a YYYY-MM-DD London date), in order. */
export function deliveryCalendarDays(from: string, count: number, calendar: DeliveryCalendar): DeliveryCalendarDay[] {
  const out: DeliveryCalendarDay[] = [];
  for (let i = 0; i < count; i++) {
    const date = addDaysToDateString(from, i);
    out.push({ date, open: isDeliveryDay(date) && isOpenDeliveryDate(date, calendar) });
  }
  return out;
}
