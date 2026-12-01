import { describe, expect, it } from "vitest";
import { ALL_DATES, inTxnRange, rangeForPreset, txnRangeLabel } from "./finance-date-filter";

const now = new Date("2026-12-01T09:00:00Z");

describe("inTxnRange", () => {
  it("All dates lets everything through", () => {
    expect(inTxnRange("2020-01-01", ALL_DATES)).toBe(true);
  });

  it("Last month is the whole of November on 1 December", () => {
    const r = rangeForPreset("lastMonth", now);
    expect([r.from, r.to]).toEqual(["2026-11-01", "2026-11-30"]);
    expect(inTxnRange("2026-11-01", r)).toBe(true);
    expect(inTxnRange("2026-11-30", r)).toBe(true);
    expect(inTxnRange("2026-10-31", r)).toBe(false);
    expect(inTxnRange("2026-12-01", r)).toBe(false);
  });

  it("Month to date includes today", () => {
    const r = rangeForPreset("monthToDate", now);
    expect(inTxnRange("2026-12-01", r)).toBe(true);
    expect(inTxnRange("2026-11-30", r)).toBe(false);
  });

  it("a custom range with one end missing is open on that side", () => {
    expect(inTxnRange("2026-11-29", { choice: "custom", from: "2026-11-15", to: "" })).toBe(true);
    expect(inTxnRange("2026-11-14", { choice: "custom", from: "2026-11-15", to: "" })).toBe(false);
  });
});

describe("txnRangeLabel", () => {
  it("names presets and custom ranges", () => {
    expect(txnRangeLabel(ALL_DATES, now)).toBe("All dates");
    expect(txnRangeLabel(rangeForPreset("lastMonth", now), now)).toBe("Last month");
    expect(txnRangeLabel({ choice: "custom", from: "2026-11-03", to: "2026-11-09" }, now)).toBe("3 Nov – 9 Nov");
  });
});
