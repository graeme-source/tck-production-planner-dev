import { describe, expect, it } from "vitest";
import { recentMonthEnds } from "./payroll-month-ends";

describe("recentMonthEnds", () => {
  it("on 1 December, opens on 30 November and goes back a month at a time", () => {
    expect(recentMonthEnds("2026-12-01", 4)).toEqual(["2026-11-30", "2026-10-31", "2026-09-30", "2026-08-31"]);
  });
  it("crosses the year and February", () => {
    expect(recentMonthEnds("2027-03-15", 3)).toEqual(["2027-02-28", "2027-01-31", "2026-12-31"]);
  });
});
