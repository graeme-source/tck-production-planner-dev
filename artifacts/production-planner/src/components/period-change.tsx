/**
 * The small "↗ 20%" beside a Numbers figure: up (green) or down (red) on the
 * previous period, like Shopify's (Graeme, 30 Nov 2026). Rules:
 * lib/period-compare.ts. Objective I.
 */
import { format } from "date-fns";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { useSalesTrend } from "@/hooks/use-sales-trend";
import { addDays, type PeriodWindow } from "@/lib/roas";
import { figuresUpToHour, percentChange, previousWindow, type PreviousWindow } from "@/lib/period-compare";
import type { TrendFigures } from "@/lib/sales-trend-view";
import { cn } from "@/lib/utils";

export interface PreviousPeriod {
  window: PreviousWindow | null;
  /** The previous period's figures — cut at the same time of day when the
   *  current period is still running. Null until loaded. */
  figures: TrendFigures | null;
  /** "vs 1 Oct – 30 Oct", "vs Sun 29 Nov to 14:30". */
  caption: string;
}

const day = (d: string, withWeekday: boolean) => format(new Date(`${d}T12:00:00`), withWeekday ? "EEE d MMM" : "d MMM");
const clock = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.floor((h % 1) * 60)).padStart(2, "0")}`;

export function previousCaption(w: PreviousWindow | null): string {
  if (!w) return "";
  const span = w.dayCount === 1 ? day(w.from, true) : `${day(w.from, false)} – ${day(w.to, false)}`;
  if (w.cutAtHour == null) return `vs ${span}`;
  return w.dayCount === 1 ? `vs ${span} to ${clock(w.cutAtHour)}` : `vs ${span}, to ${clock(w.cutAtHour)} on the last day`;
}

/** The previous period's figures for `period`, from the same trend read the
 *  graphs use (GET /api/founder-numbers/trend), so both sides are counted
 *  by the same rules. */
export function usePreviousPeriod(period: PeriodWindow, hoursGone: number): PreviousPeriod {
  const w = previousWindow(period, hoursGone);
  const cut = w?.cutAtHour != null;
  const whole = useSalesTrend(w?.from ?? "", w?.to ?? "", null, !!w && !cut);
  const finished = useSalesTrend(w?.from ?? "", w ? addDays(w.to, -1) : "", null, !!w && cut && w.dayCount > 1);
  const lastDay = useSalesTrend(w?.to ?? "", w?.to ?? "", null, !!w && cut);

  let figures: TrendFigures | null = null;
  if (w && !cut) figures = whole.data?.totals ?? null;
  else if (w && w.cutAtHour != null && lastDay.data && (w.dayCount === 1 || finished.data)) {
    figures = figuresUpToHour(w.dayCount > 1 ? finished.data!.totals : null, lastDay.data.buckets, w.cutAtHour);
  }
  return { window: w, figures, caption: previousCaption(w) };
}

/** Up or down on the previous period. Nothing at all when it can't be said. */
export function PeriodChange({
  current,
  previous,
  caption,
  formatValue,
  className,
}: {
  current: number | null | undefined;
  previous: number | null | undefined;
  /** previousCaption(), shown on hover with the previous figure. */
  caption: string;
  formatValue: (v: number) => string;
  className?: string;
}) {
  const pct = percentChange(current, previous);
  if (pct == null || previous == null) return null;
  const rounded = Math.round(pct);
  const Icon = rounded > 0 ? ArrowUpRight : rounded < 0 ? ArrowDownRight : null;
  const said = rounded > 0 ? "Up" : rounded < 0 ? "Down" : "No change";
  return (
    <span
      title={`${said} ${Math.abs(rounded)}% ${caption}: ${formatValue(previous)}`}
      aria-label={`${said} ${Math.abs(rounded)}% ${caption}`}
      className={cn(
        "inline-flex items-center gap-0.5 text-sm font-semibold tabular-nums whitespace-nowrap",
        rounded > 0 ? "text-emerald-600 dark:text-emerald-400" : rounded < 0 ? "text-red-600 dark:text-red-400" : "text-muted-foreground",
        className,
      )}
    >
      {Icon && <Icon className="w-4 h-4" aria-hidden="true" />}
      {Math.abs(rounded).toLocaleString("en-GB")}%
    </span>
  );
}
