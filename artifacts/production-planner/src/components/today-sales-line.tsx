/**
 * Today's sales by the hour, drawn small inside the Today's Sales tile
 * (Graeme, 2 Dec 2026: "put the line graph on the Today Sales") — today's
 * line, and the same weekday last week dashed behind it. The full graph still
 * opens by tapping the tile (or Trend). Objective I.
 */
import { format, parseISO } from "date-fns";
import { SalesTrendChart } from "@/components/sales-trend-chart";
import { useSalesTrend } from "@/hooks/use-sales-trend";
import { chartPoints } from "@/lib/sales-trend-view";

export function TodaySalesLine({ today, lastWeek }: { today: string; lastWeek: string }) {
  const trend = useSalesTrend(today, today, "hour");
  const comparison = useSalesTrend(lastWeek, lastWeek, "hour");
  if (!trend.data) return <div className="h-36" aria-hidden />;
  const points = chartPoints(trend.data, "revenue", comparison.data ?? null);
  const lastWeekName = `Last ${format(parseISO(lastWeek), "EEEE")}`;
  return (
    <div className="-mx-2 mt-auto">
      <SalesTrendChart compact points={points} format="money" seriesName="Today" compareName={comparison.data ? lastWeekName : undefined} />
      <p className="text-[11px] text-muted-foreground px-2">By the hour · {lastWeekName.toLowerCase()} dashed</p>
    </div>
  );
}
