import { describe, expect, it } from "vitest";
import { deliveryCalendarDays } from "./delivery-calendar-days";

const cal = (blocked: string[] = [], closures: string[] = []) => ({
  disabledWeekdays: new Set([0, 1]), blockedDates: new Set(blocked), nonDispatchDates: new Set(closures),
});
const open = (days: Array<{ date: string; open: boolean }>) => days.filter(d => d.open).map(d => d.date);

describe("deliveryCalendarDays", () => {
  // Graeme, 1 Dec 2026: Wednesday 2nd and Thursday 3rd were blacked out in
  // Zapiet, and the website still counted down to Wednesday's delivery.
  it("marks blackout days closed, so the website can switch its countdown off", () => {
    const days = deliveryCalendarDays("2026-12-01", 6, cal(["2026-12-02", "2026-12-03"]));
    expect(days.map(d => d.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(days.find(d => d.date === "2026-12-02")?.open).toBe(false);
    expect(days.find(d => d.date === "2026-12-03")?.open).toBe(false);
    expect(open(days)).toEqual(["2026-12-01", "2026-12-04", "2026-12-05"]);
  });

  it("never marks Sunday or Monday open: nothing is delivered then", () => {
    // Sat 5, Sun 6, Mon 7, Tue 8 December 2026.
    expect(open(deliveryCalendarDays("2026-12-05", 4, cal()))).toEqual(["2026-12-05", "2026-12-08"]);
  });

  it("closes one of our own closure days and the delivery day after it (nothing is despatched)", () => {
    // Closed Thu 3rd: no delivery that day, and none on Fri 4th either.
    expect(open(deliveryCalendarDays("2026-12-01", 5, cal([], ["2026-12-03"])))).toEqual(["2026-12-01", "2026-12-02", "2026-12-05"]);
  });

  it("opens only the listed days when the checkout calendar is an allow-list", () => {
    const allow = { disabledWeekdays: new Set<number>(), blockedDates: new Set<string>(), nonDispatchDates: new Set<string>(), allowedDates: new Set(["2026-12-04"]) };
    expect(open(deliveryCalendarDays("2026-12-01", 6, allow))).toEqual(["2026-12-04"]);
  });
});
