import { describe, expect, it } from "vitest";
import { limitForDelivery, parseOrderLimits, roomLeftPacks, weekdayOf } from "./delivery-order-limits";

// Graeme, 1 Dec 2026: Zapiet's limits are per DELIVERY day — Tue/Wed/Thu 200,
// Fri 175, Sat 150. Friday's despatch goes out for Saturday delivery.
const limits = parseOrderLimits(JSON.stringify({ tuesday: 200, wednesday: 200, thursday: 200, friday: 175, saturday: 150 }));

describe("order limits by delivery day", () => {
  it("maps a despatch day to the NEXT day's delivery limit", () => {
    // Fri 4 Dec 2026 despatch → Sat 5 Dec delivery → 150.
    expect(weekdayOf("2026-12-05")).toBe("saturday");
    expect(limitForDelivery("2026-12-05", limits)).toBe(150);
    // Mon 30 Nov despatch → Tue 1 Dec delivery → 200; Thu → Fri 175.
    expect(limitForDelivery("2026-12-01", limits)).toBe(200);
    expect(limitForDelivery("2026-12-04", limits)).toBe(175);
  });
  it("no limit set → null (no cap)", () => {
    expect(limitForDelivery("2026-12-06", limits)).toBeNull();
    expect(roomLeftPacks(null, 40, 2.5)).toBeNull();
  });
  it("room left = orders under the limit × packs per order, never negative", () => {
    expect(roomLeftPacks(150, 120, 2.5)).toBe(75);
    expect(roomLeftPacks(150, 160, 2.5)).toBe(0);
  });
  it("drops malformed values", () => {
    expect(parseOrderLimits('{"saturday":-1,"friday":"x","monday":3.5,"tuesday":10}')).toEqual({ tuesday: 10 });
    expect(parseOrderLimits("not json")).toEqual({});
  });
});
