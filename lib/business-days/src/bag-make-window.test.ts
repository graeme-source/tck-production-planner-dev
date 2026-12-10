import { describe, it, expect } from "vitest";
import { bagMakeDays, earliestBagMakeDay } from "./bag-make-window";

describe("earliestBagMakeDay", () => {
  it("is three days before delivery", () => {
    expect(earliestBagMakeDay("2026-12-17")).toBe("2026-12-14"); // Thu → Mon
    expect(earliestBagMakeDay("2026-12-18")).toBe("2026-12-15"); // Fri → Tue
    expect(earliestBagMakeDay("2026-12-16")).toBe("2026-12-13"); // Wed → Sun, unchanged
  });
  // Order #142531, 10 Dec 2026: delivery Tue 15 Dec, and Friday 11 Dec's
  // production couldn't be chosen — only Sat, Sun and Mon were offered.
  it("lets a Tuesday delivery be made on the Friday before", () => {
    expect(earliestBagMakeDay("2026-12-15")).toBe("2026-12-11");
  });
});

describe("bagMakeDays", () => {
  it("offers Friday to Monday for a Tuesday delivery", () => {
    expect(bagMakeDays("2026-12-15", "2026-12-10")).toEqual(["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]);
  });
  it("keeps the plain three days for the default", () => {
    expect(bagMakeDays("2026-12-15", "2026-12-10", { withFridayBefore: false })).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
  });
  it("never offers a day before the earliest allowed", () => {
    expect(bagMakeDays("2026-12-15", "2026-12-13")).toEqual(["2026-12-13", "2026-12-14"]);
  });
  it("is unchanged for other delivery days", () => {
    expect(bagMakeDays("2026-12-17", "2026-12-01")).toEqual(["2026-12-14", "2026-12-15", "2026-12-16"]);
  });
});
