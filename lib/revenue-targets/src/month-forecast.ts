/**
 * The Numbers "Forecast — estimated monthly" figure (Graeme, 29 Nov 2026;
 * reworked 2 Dec 2026).
 *
 * It used to be (month so far ÷ days so far) × days in the month, with
 * today's half-finished day counted as a whole day — so at 7am, with £600
 * in, the forecast assumed the day would END on £600 and dragged the month
 * down. "Forecast that the day ends today at the current daily average ...
 * we will do probably at least the average, if not more, today."
 *
 * The first fix floored today at the finished days' average. On 2 Dec that
 * froze the whole forecast: one finished day (£10,726) was "the average",
 * today could never count below it, so the figure sat at 31 × £10,726 from
 * midnight on whatever today's sales did ("my forecast hasn't changed since
 * last night ... it doesn't match our average daily" — Graeme, 2 Dec 2026).
 *
 *   today    = the biggest of:
 *                · where today will finish at its usual pace (todayEnd — the
 *                  Today's Sales tile's forecast), when that's known;
 *                · what today has taken so far PLUS the finished days'
 *                  average for the part of the day still to come;
 *                · what today has actually taken so far.
 *              (No pace known — too early, or the server — today counts at
 *              the finished days' average, or so far if that's more.)
 *   forecast = (finished days' sales + today) ÷ days so far × days in month
 *
 * So a slow morning still counts as near enough a normal day (at 7am almost
 * the whole day is "still to come" at the average), a strong day counts at
 * its pace ("if we're already on £5,000 today, but the average is £4,700,
 * and it's only 10:00, then we know that we're probably going to do another
 * £3,000 or £4,000 at least"), and a day running behind the average slides
 * down towards what it really took as the hours pass — the forecast moves
 * with every sale. The days to come run at the daily rate INCLUDING today,
 * so one unusual finished day can't set the whole month on its own.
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
  /** Why: today's pace beat the average ("pace"); taken so far plus the
   *  average for the rest of the day ("rest-at-average"); the average, no
   *  pace known ("average"); or today so far. */
  todayBasis: "pace" | "rest-at-average" | "average" | "so-far";
  /** Daily average over the finished days; null on the 1st. */
  finishedDayAverage: number | null;
}

export function monthForecast(i: MonthForecastInput): MonthForecast {
  const finishedDays = Math.max(0, i.dayCount - 1);
  const finishedSales = i.monthToDate - i.todaySoFar;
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
  let today: number;
  let todayBasis: MonthForecast["todayBasis"];
  if (pace != null && pace > 0) {
    // Share of a normal day already done, as the pace forecast sees it.
    const shareDone = Math.min(1, Math.max(0, i.todaySoFar / pace));
    const restAtAverage = i.todaySoFar + average * (1 - shareDone);
    if (pace >= average) { today = pace; todayBasis = "pace"; }
    else if (restAtAverage > i.todaySoFar) { today = restAtAverage; todayBasis = "rest-at-average"; }
    else { today = i.todaySoFar; todayBasis = "so-far"; }
  } else {
    today = Math.max(i.todaySoFar, average);
    todayBasis = i.todaySoFar > average ? "so-far" : "average";
  }
  return {
    estimatedMonthlyRevenue: round((finishedSales + today) / i.dayCount * i.daysInMonth),
    todayCountedAs: round(today),
    todayBasis,
    finishedDayAverage: round(average),
  };
}

const round = (n: number) => Math.round(n * 100) / 100;
