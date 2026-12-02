/**
 * Reads the numbers an investor report needs (Graeme, 2 Dec 2026): every
 * month from the earliest comparison to the period's end. Money from
 * QuickBooks grouped like the P&L page (loadQboBuckets → pnlRows, the same
 * as the MCP connector's get_pnl); orders, AOV and new customers from
 * Shopify with the Numbers page's maths. Operating profit = net profit +
 * depreciation, interest and other (QuickBooks' Net Operating Income).
 * Objective I.
 */
import { factMonths, monthsBetween, type MonthFacts, type Period, type ReportFacts } from "@workspace/investor-report";
import { loadQboBuckets } from "./finance/profit-tracker-load";
import { loadDailyTrend } from "./sales-trend-load";
import { londonDateString } from "./london-time";
import { groupDays, monthEnd, monthStart, pnlRows, round2, type BucketTotals, type DayFigures } from "../mcp/tool-shapes";

export async function loadReportFacts(p: Period): Promise<ReportFacts> {
  const span = factMonths(p);
  const months = monthsBetween(span.from, span.to);
  const today = londonDateString();
  const [qbo, sales] = await Promise.all([
    loadQboBuckets(months, { fresh: true }),
    loadDailyTrend(monthStart(span.from), [monthEnd(span.to), today].sort()[0]!).catch(err => {
      // Sales are the extras (AOV, orders); the report still works on QuickBooks alone.
      console.error("[investor-report] sales read failed:", err instanceof Error ? err.message : err);
      return null;
    }),
  ]);
  const pnl = pnlRows(qbo.months, qbo.totals as unknown as BucketTotals);
  const byMonth = new Map(
    sales ? groupDays(sales.series.buckets.filter(b => !b.future) as unknown as DayFigures[], "month").map(r => [r.period, r]) : [],
  );
  const rows: MonthFacts[] = pnl.months.map(r => {
    const s = byMonth.get(r.month);
    const hasSales = !!s && s.paidOrders > 0;
    return {
      month: r.month,
      revenue: r.revenue,
      grossProfit: r.gross_profit,
      operatingProfit: round2(r.net_profit + r.other_below_line),
      netProfit: r.net_profit,
      adSpend: r.ad_spend,
      labour: r.production_labour,
      salesRevenue: hasSales ? s.revenue : null,
      paidOrders: hasSales ? s.paidOrders : null,
      newCustomers: hasSales ? s.newCustomerPaidOrders : null,
      subscriptionOrders: hasSales ? s.subscriptionOrders : null,
    };
  });
  return { readAt: new Date().toISOString(), months: rows };
}
