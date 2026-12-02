/**
 * Sales by DAY over a range, with the Numbers page's maths
 * (lib/sales-trend.ts), plus discounts by month. Cached for five minutes.
 * Shared by the MCP connector's tools and the investor report; callers add
 * the days up into months or weeks (mcp/tool-shapes groupDays). Asking the
 * trend builder for months directly falls back to days under 45 days, which
 * came back as one row per day labelled with the month (live check, 2 Dec
 * 2026).
 */
import { getOrdersByLondonDays } from "../services/shopify";
import { loadSpendDays } from "./ad-spend-days";
import { buildTrendSeries, type Granularity, type TrendSeries } from "./sales-trend";
import { isCountableOrder } from "./order-revenue";
import { londonDateString } from "./london-time";

const trendCache = new Map<string, { at: number; series: TrendSeries; discounts: Map<string, number> }>();

export async function loadDailyTrend(from: string, to: string, granularity: Granularity = "day") {
  const key = `${from}|${to}|${granularity}`;
  const hit = trendCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit;
  const [orders, spend] = await Promise.all([getOrdersByLondonDays(from, to), loadSpendDays(from, to)]);
  const series = buildTrendSeries({ from, to, granularity, orders, spend: spend.days.map(d => ({ date: d.date, amount: d.amount })), now: new Date() });
  const discounts = new Map<string, number>();
  for (const o of orders) {
    if (!isCountableOrder(o)) continue;
    const m = londonDateString(new Date(o.created_at)).slice(0, 7);
    discounts.set(m, (discounts.get(m) ?? 0) + (Number(o.total_discounts) || 0));
  }
  const value = { at: Date.now(), series, discounts };
  trendCache.set(key, value);
  if (trendCache.size > 20) trendCache.delete(trendCache.keys().next().value!);
  return value;
}
