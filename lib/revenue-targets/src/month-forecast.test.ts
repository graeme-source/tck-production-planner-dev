import { describe, expect, it } from "vitest";
import { monthForecast } from "./month-forecast";

describe("monthly forecast (Graeme, 29 Nov 2026)", () => {
  it("counts a slow morning as a normal day, not a £600 day", () => {
    // 28 finished days at £4,700 = £131,600; £600 in by 7am on the 29th of 30.
    const f = monthForecast({ monthToDate: 132200, todaySoFar: 600, dayCount: 29, daysInMonth: 30 });
    expect(f.finishedDayAverage).toBe(4700);
    expect(f.todayCountedAs).toBe(4700);
    expect(f.estimatedMonthlyRevenue).toBe(131600 + 4700 + 4700);
    // The old way: 132,200 ÷ 29 × 30 = £136,758.62 — £4,241 short.
    expect(f.estimatedMonthlyRevenue).toBeGreaterThan(132200 / 29 * 30);
  });

  it("uses today's real sales once they beat the average", () => {
    const f = monthForecast({ monthToDate: 140000, todaySoFar: 8400, dayCount: 29, daysInMonth: 30 });
    expect(f.todayCountedAs).toBe(8400);
    // Days to come run at the daily rate including today: 140,000 ÷ 29 × 30.
    expect(f.estimatedMonthlyRevenue).toBe(144827.59);
  });

  it("on the last day, it's the finished days plus today at the average or better", () => {
    expect(monthForecast({ monthToDate: 100000, todaySoFar: 1000, dayCount: 30, daysInMonth: 30 }).estimatedMonthlyRevenue)
      .toBeCloseTo(99000 + 99000 / 29, 2);
  });

  it("on the 1st, with no finished days, today's pace (else so far) stands in", () => {
    expect(monthForecast({ monthToDate: 2000, todaySoFar: 2000, dayCount: 1, daysInMonth: 31 }))
      .toEqual({ estimatedMonthlyRevenue: 62000, todayCountedAs: 2000, todayBasis: "so-far", finishedDayAverage: null });
    expect(monthForecast({ monthToDate: 2000, todaySoFar: 2000, dayCount: 1, daysInMonth: 31, todayEnd: 4000 }).estimatedMonthlyRevenue).toBe(124000);
  });

  it("£5,000 by 10am against a £4,700 average: today counts where its pace ends", () => {
    // Pace says a normal day is ~55% done by 10am → £9,091 by tonight.
    const f = monthForecast({ monthToDate: 136600, todaySoFar: 5000, dayCount: 29, daysInMonth: 30, todayEnd: 5000 / 0.55 });
    expect(f.todayBasis).toBe("pace");
    expect(f.todayCountedAs).toBe(9090.91);
    expect(f.estimatedMonthlyRevenue).toBeCloseTo((131600 + 5000 / 0.55) / 29 * 30, 1);
  });

  it("a slow morning with a low pace still counts as near enough a normal day", () => {
    // £600 by 7am, pace says £2,000 → 30% of the day done; the other 70% at
    // the £4,700 average: 600 + 3,290 = £3,890 — not £2,000, and not £600.
    const f = monthForecast({ monthToDate: 132200, todaySoFar: 600, dayCount: 29, daysInMonth: 30, todayEnd: 2000 });
    expect(f.todayBasis).toBe("rest-at-average");
    expect(f.todayCountedAs).toBe(3890);
  });

  it("regression (Graeme, 2 Dec 2026): the forecast moves with today's sales instead of freezing at days × yesterday", () => {
    // 1 Dec finished on £10,726.13. On the 2nd the old rule floored today at
    // that "average", so the forecast sat at 31 × £10,726.13 = £332,510.03
    // all day whatever came in.
    const at = (todaySoFar: number, todayEnd: number) =>
      monthForecast({ monthToDate: 10726.13 + todaySoFar, todaySoFar, dayCount: 2, daysInMonth: 31, todayEnd });
    const afternoon = at(3714.10, 5667);
    expect(afternoon.estimatedMonthlyRevenue).not.toBe(332510.03);
    expect(afternoon.todayBasis).toBe("rest-at-average");
    expect(afternoon.todayCountedAs).toBeLessThan(10726.13);
    expect(afternoon.todayCountedAs).toBeGreaterThan(5667);
    // Later the same day, same pace: more of the day is real, so it has moved.
    const evening = at(5100, 5667);
    expect(evening.estimatedMonthlyRevenue).toBeLessThan(afternoon.estimatedMonthlyRevenue);
    // Day done: today counts at what it took, and the forecast is simply
    // the month's daily average × days in the month.
    const done = at(5667, 5667);
    expect(done.todayCountedAs).toBe(5667);
    expect(done.estimatedMonthlyRevenue).toBeCloseTo((10726.13 + 5667) / 2 * 31, 2);
  });
});
