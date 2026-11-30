/**
 * "Up or down on the previous period" — the small green / red percentage on
 * every Numbers card (Graeme, 30 Nov 2026: "If we're looking at the last 30
 * days, we look at the 30 days before that. Very much like on Shopify").
 * Objective I.
 *
 * The rules, all here so the cards can't drift apart:
 *
 *   - The previous period is the same length, straight before. Last 30 days
 *     → the 30 days before that. Yesterday → the day before.
 *   - Months go by the calendar, as Shopify does: Last month → the month
 *     before; Month to date (1–30 Nov) → the same days of last month
 *     (1–30 Oct, clamped to its last day); Last 3/6/12 months → the 3/6/12
 *     months before.
 *   - A period still running (it ends today) is compared with the previous
 *     period up to the SAME time of day, so 10am today is never set against
 *     the whole of yesterday. Ad spend is only known by the day, so spend
 *     and ROAS get no arrow while today is running.
 *   - No arrow when there's nothing honest to divide by (previous figure
 *     missing or zero).
 */
import { addDays, addMonths, daysBetween, endOfMonth, startOfMonth, type DayString, type PeriodWindow } from "./roas";
import type { TrendBucket, TrendFigures } from "./sales-trend-view";

export interface PreviousWindow {
  from: DayString;
  to: DayString;
  dayCount: number;
  /** The previous period's last day is cut at this London hour of day
   *  (e.g. 14.5 = 14:30), because the current period is still running. */
  cutAtHour: number | null;
}

/** The period to compare `period` with. Null for an empty period. */
export function previousWindow(period: PeriodWindow, hoursGone: number): PreviousWindow | null {
  if (period.empty) return null;
  let from: DayString;
  let to: DayString;
  switch (period.id) {
    case "lastMonth": {
      const prev = addMonths(period.from, -1);
      from = startOfMonth(prev);
      to = endOfMonth(prev);
      break;
    }
    case "monthToDate": {
      from = startOfMonth(addMonths(period.from, -1));
      const sameDay = addMonths(period.to, -1);
      // addMonths clamps 31 Mar → 28/29 Feb, which is the end of that month.
      to = sameDay < from ? endOfMonth(from) : sameDay;
      break;
    }
    case "last3Months":
    case "last6Months":
    case "last12Months": {
      const months = period.id === "last3Months" ? 3 : period.id === "last6Months" ? 6 : 12;
      to = addDays(period.from, -1);
      from = addMonths(period.from, -months);
      break;
    }
    default:
      to = addDays(period.from, -1);
      from = addDays(period.from, -period.dayCount);
  }
  return {
    from,
    to,
    dayCount: daysBetween(from, to).length,
    cutAtHour: period.includesToday ? Math.max(0, Math.min(24, hoursGone)) : null,
  };
}

/** Percentage change, current on previous. Null when it can't be said
 *  honestly: either side unknown, or nothing to divide by. */
export function percentChange(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current == null || previous == null) return null;
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return ((current - previous) / previous) * 100;
}

const ADDITIVE = [
  "revenue", "orders", "paidOrders", "newCustomerRevenue", "newCustomerOrders", "newCustomerPaidOrders",
  "returningOrders", "recurringSubOrders", "newSubOrders", "subscriptionRevenue", "subscriptionOrders",
] as const satisfies ReadonlyArray<keyof TrendFigures>;

/**
 * The previous period's figures up to `cutAtHour` on its last day: the
 * finished days' totals (null when the period is one day) plus that last
 * day's hours before the cut, and the matching share of the hour it falls
 * in. Ratios are worked out again from the sums, the server's rules
 * (lib/sales-trend.ts figures()). Spend is daily, so it can't be cut:
 * adSpend and ROAS come back null.
 */
export function figuresUpToHour(
  finishedDays: TrendFigures | null,
  lastDayHours: ReadonlyArray<Pick<TrendBucket, "hourOfDay"> & TrendFigures>,
  cutAtHour: number,
): TrendFigures {
  const sum = Object.fromEntries(ADDITIVE.map((k) => [k, finishedDays?.[k] ?? 0])) as Record<(typeof ADDITIVE)[number], number>;
  const whole = Math.floor(cutAtHour);
  const part = cutAtHour - whole;
  for (const b of lastDayHours) {
    if (b.hourOfDay == null) continue;
    const weight = b.hourOfDay < whole ? 1 : b.hourOfDay === whole ? part : 0;
    if (weight === 0) continue;
    for (const k of ADDITIVE) sum[k] += b[k] * weight;
  }
  return {
    ...sum,
    aov: sum.paidOrders > 0 ? sum.revenue / sum.paidOrders : null,
    newCustomerSharePercent: sum.paidOrders > 0 ? (Math.min(sum.newCustomerPaidOrders, sum.paidOrders) / sum.paidOrders) * 100 : null,
    newCustomerRevenueSharePercent: sum.revenue > 0 ? Math.min(100, Math.max(0, (sum.newCustomerRevenue / sum.revenue) * 100)) : null,
    adSpend: null,
    spendDaysRecorded: 0,
    spendDays: 0,
    roasPercent: null,
  };
}

/** Ad spend over a period, only when every day has a figure — a total over
 *  four of seven days must never be compared with a whole week. */
export function completeSpend(f: TrendFigures | null | undefined): number | null {
  if (!f || f.adSpend == null || f.spendDays === 0 || f.spendDaysRecorded < f.spendDays) return null;
  return f.adSpend;
}
