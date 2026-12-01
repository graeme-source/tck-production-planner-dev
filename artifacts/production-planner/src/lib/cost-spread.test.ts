import { describe, expect, it } from "vitest";
import { optionValue, spreadOf, spreadSummary } from "./cost-spread";

describe("cost spread on the page", () => {
  it("reads a stored spread and says it plainly", () => {
    const s = spreadOf({ spreadKind: "prepayment", spreadMonths: 12, spreadFrom: "2026-11-01" })!;
    expect(s).toEqual({ kind: "prepayment", months: 12, from: "2026-11" });
    expect(spreadSummary(s)).toBe("Prepayment · 12 months from Nov 2026");
    expect(spreadSummary({ kind: "capital", months: 60, from: "2026-12" })).toBe("Capital · 5 years from Dec 2026");
    expect(optionValue(s)).toBe("prepayment-12");
  });

  it("not spread, or an unknown setting, is null", () => {
    expect(spreadOf({})).toBeNull();
    expect(spreadOf({ spreadKind: "prepayment", spreadMonths: 7, spreadFrom: "2026-11-01" })).toBeNull();
  });
});
