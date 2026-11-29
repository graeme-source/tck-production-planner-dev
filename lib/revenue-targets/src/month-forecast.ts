/**
 * The Numbers "Forecast — estimated monthly" figure (Graeme, 29 Nov 2026).
 *
 * It used to be (month so far ÷ days so far) × days in the month, with
 * today's half-finished day counted as a whole day — so at 7am, with £600
 * in, the forecast assumed the day would END on £600 and dragged the month
 * down. "Forecast that the day ends today at the current daily average ...
 * we will do probably at least the average, if not more, today."
 *
 *   forecast = finished days' sales
 *            + today at the biggest of: the finished days' daily average,
 *              where today will finish at its usual pace (todayEnd — the
 *              same end-of-day forecast as the Today's Sales tile), or what
 *              today has actually taken so far
 *            + the finished days' daily average × each day still to come
 *
 * Graeme: "If we're already on £5,000 today, but the average is £4,700, and
 * it's only 10:00, then we know that we're probably going to do another
 * £3,000 or £4,000 at least." The pace only ever RAISES today above the
 * average, never lowers it ("at least the average, if not more").
 *
 * On the 1st (no finished days yet) there's no average to lean on: today's
 * pace forecast, else today so far, stands in for it. Shared by the API and
 * the Numbers page. Pure — unit-tested.
 */
export interface MonthForecastInput {
  /** Sales so far this month, today included. */
  monthToDate: number;
  /** Today's sales so far. */
  todaySoFar: number;
  /** Days so far, today included (1 on the 1st). */
  dayCount: number;
  daysInMonth: number;
  /** Where today will finish at its usual hourly pace; null/absent when it's
   *  too early to say or the pace isn't known (the server). */
  todayEnd?: number | null;
}

export interface MonthForecast {
  estimatedMonthlyRevenue: number;
  /** What today is counted as. */
  todayCountedAs: number;
  /** Why: today's pace beat the average, the average, or today so far. */
  todayBasis: "pace" | "average" | "so-far";
  /** Daily average over the finished days; null on the 1st. */
  finishedDayAverage: number | null;
}

export function monthForecast(i: MonthForecastInput): MonthForecast {
  const finishedDays = Math.max(0, i.dayCount - 1);
  const finishedSales = i.monthToDate - i.todaySoFar;
  const daysAfterToday = Math.max(0, i.daysInMonth - i.dayCount);
  const pace = i.todayEnd != null && Number.isFinite(i.todayEnd) ? Math.max(i.todayEnd, i.todaySoFar) : null;
  if (finishedDays === 0) {
    const today = pace ?? i.todaySoFar;
    return {
      estimatedMonthlyRevenue: round(today * Math.max(1, i.daysInMonth)),
      todayCountedAs: round(today),
      todayBasis: pace != null ? "pace" : "so-far",
      finishedDayAverage: null,
    };
  }
  const average = finishedSales / finishedDays;
  const today = Math.max(i.todaySoFar, average, pace ?? 0);
  const todayBasis = pace != null && pace > average ? "pace" : i.todaySoFar > average ? "so-far" : "average";
  return {
    estimatedMonthlyRevenue: round(finishedSales + today + average * daysAfterToday),
    todayCountedAs: round(today),
    todayBasis,
    finishedDayAverage: round(average),
  };
}

const round = (n: number) => Math.round(n * 100) / 100;
