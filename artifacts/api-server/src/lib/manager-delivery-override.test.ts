import { describe, it, expect } from "vitest";
import { isManagerOverrideDeliveryDay, managerOverrideDeliveryDays } from "./manager-delivery-override";

const none = { nonDispatchDates: new Set<string>() };

// Regression (Graeme, Wednesday 2026-12-09): a wholesale order made today
// could only be given Saturday delivery, because the checkout had already
// closed Friday to customers. Make today, despatch Thursday, deliver Friday
// must be choosable.
describe("managerOverrideDeliveryDays", () => {
  it("offers Thursday and Friday on a Wednesday when the normal list starts on Saturday", () => {
    expect(managerOverrideDeliveryDays("2026-12-09", none, ["2026-12-12", "2026-12-15"])).toEqual(["2026-12-10", "2026-12-11"]);
  });

  it("adds nothing when the normal list already has those days", () => {
    expect(managerOverrideDeliveryDays("2026-12-09", none, ["2026-12-10", "2026-12-11", "2026-12-12"])).toEqual([]);
  });

  it("never offers a Sunday or Monday delivery", () => {
    // Friday 11 Dec: next three days are Sat, Sun, Mon
    expect(managerOverrideDeliveryDays("2026-12-11", none)).toEqual(["2026-12-12"]);
  });

  it("still respects our own closures, on the delivery day or its despatch day", () => {
    const xmas = { nonDispatchDates: new Set(["2026-12-25"]) };
    // Wed 23 Dec: Thu 24 fine; Fri 25 closed; Sat 26 would despatch on the 25th
    expect(managerOverrideDeliveryDays("2026-12-23", xmas)).toEqual(["2026-12-24"]);
  });
});

describe("isManagerOverrideDeliveryDay", () => {
  it("is false for today, the past, and anything beyond the window", () => {
    expect(isManagerOverrideDeliveryDay("2026-12-09", "2026-12-09", none)).toBe(false);
    expect(isManagerOverrideDeliveryDay("2026-12-08", "2026-12-09", none)).toBe(false);
    expect(isManagerOverrideDeliveryDay("2026-12-15", "2026-12-09", none)).toBe(false);
    expect(isManagerOverrideDeliveryDay("2026-12-11", "2026-12-09", none)).toBe(true);
  });
});
