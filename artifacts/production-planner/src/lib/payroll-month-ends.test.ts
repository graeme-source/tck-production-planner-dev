import { describe, expect, it } from "vitest";
import { monthEndForPeriodEnd, monthEndReady } from "./payroll-month-ends";

describe("monthEndForPeriodEnd", () => {
  it("25 Oct – 24 Nov carries the November month end", () => {
    expect(monthEndForPeriodEnd("2026-11-24")).toBe("2026-11-30");
  });
  it("handles February and the year end", () => {
    expect(monthEndForPeriodEnd("2027-02-24")).toBe("2027-02-28");
    expect(monthEndForPeriodEnd("2026-12-24")).toBe("2026-12-31");
  });
});

describe("monthEndReady", () => {
  it("is ready from the day after the month end", () => {
    expect(monthEndReady("2026-11-30", "2026-11-30")).toBe(false);
    expect(monthEndReady("2026-11-30", "2026-12-01")).toBe(true);
  });
});
