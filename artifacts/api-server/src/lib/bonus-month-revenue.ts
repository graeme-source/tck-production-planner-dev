// A month's revenue for the bonus (Graeme, 6 Nov 2026): the month's sales after
// refunds, the same orders and rules as Month to Date on Numbers. Pure, tested.
import { getNetRevenue, isCountableOrder } from "./order-revenue";

type RevenueOrder = Parameters<typeof getNetRevenue>[0] & Parameters<typeof isCountableOrder>[0] & { id: number };

/** London days of a month, stopping at today while it's running. */
export function monthDays(month: string, today: string): { from: string; to: string; complete: boolean } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
  return { from: `${month}-01`, to: last < today ? last : today, complete: last < today };
}

export function monthRevenue(orders: RevenueOrder[]): { total: number; orders: number } {
  const counted = [...new Map(orders.map(o => [o.id, o])).values()].filter(isCountableOrder);
  const pence = counted.reduce((sum, o) => sum + Math.round(getNetRevenue(o) * 100), 0);
  return { total: pence / 100, orders: counted.length };
}

/**
 * Best-ever month (Graeme, 29 Nov 2026): "when the stretch target is a lot
 * more than our best-ever month, calculate it as if we set the stretch
 * target to the best-ever month." The bonus curve tops out at the best
 * FINISHED month before the one being worked out, so a month's bonus never
 * moves because a later month broke the record. Months the orders mirror
 * only partly covers (they start before coverageStart) are left out.
 */
export function monthlyRevenueTotals(rows: Array<RevenueOrder & { month: string }>): Map<string, number> {
  const byMonth = new Map<string, RevenueOrder[]>();
  for (const r of rows) {
    const list = byMonth.get(r.month) ?? [];
    list.push(r);
    byMonth.set(r.month, list);
  }
  return new Map([...byMonth].map(([m, orders]) => [m, monthRevenue(orders).total]));
}

export function bestMonthBefore(
  totals: ReadonlyMap<string, number>,
  before: string,
  coverageStart: string | null,
): { month: string; revenue: number } | null {
  let best: { month: string; revenue: number } | null = null;
  for (const [month, revenue] of totals) {
    if (month >= before) continue;
    if (coverageStart != null && `${month}-01` < coverageStart) continue;
    if (best == null || revenue > best.revenue) best = { month, revenue };
  }
  return best;
}

/**
 * For a month still running, what the projection needs (Graeme, 29 Nov 2026:
 * "a projected bonus number, based on the projected revenue for this
 * month"): today's sales so far, the day of the month and the month's
 * length. The page projects with @workspace/revenue-targets monthForecast and
 * today's hourly pace — the same forecast as Numbers.
 */
export function runningMonth(
  orders: Array<RevenueOrder & { created_at: string }>,
  today: string,
  londonDay: (iso: string) => string,
): { todaySoFar: number; dayCount: number; daysInMonth: number } {
  const [y, m] = today.split("-").map(Number);
  return {
    todaySoFar: monthRevenue(orders.filter(o => londonDay(o.created_at) === today)).total,
    dayCount: Number(today.slice(8, 10)),
    daysInMonth: new Date(Date.UTC(y!, m!, 0)).getUTCDate(),
  };
}
