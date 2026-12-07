import { describe, expect, it } from "vitest";
import { bookingBusyMessage, runIsLive, type BookingRun } from "./apc-booking-run";

// Regression (Graeme, 7 Dec 2026): two computers booked the same day's
// labels at once and 89 orders got two consignments. A second run is now
// refused, with these words.
const run = (over: Partial<BookingRun> = {}): BookingRun => ({
  tag: "2026-12-08", byUserId: 2, byName: "Graeme", startedAt: "2026-12-07T08:01:00.000Z", total: 149, done: 15, ...over,
});

describe("bookingBusyMessage", () => {
  it("says who is booking and how far they've got", () => {
    expect(bookingBusyMessage(run())).toBe("Graeme is booking APC labels right now (15 of 149 done). Wait for that to finish — nothing was booked from here.");
  });
  it("still refuses when it can't say who", () => {
    expect(bookingBusyMessage(null)).toMatch(/^Someone else is booking APC labels right now\./);
    expect(bookingBusyMessage(run({ byName: " ", total: 0 }))).toBe("Someone else is booking APC labels right now. Wait for that to finish — nothing was booked from here.");
  });
});

describe("runIsLive", () => {
  const at = (iso: string) => Date.parse(iso);
  it("is live while it is going, and not after half an hour or with no run", () => {
    expect(runIsLive(run(), at("2026-12-07T08:03:00.000Z"))).toBe(true);
    expect(runIsLive(run(), at("2026-12-07T08:31:01.000Z"))).toBe(false);
    expect(runIsLive(null, at("2026-12-07T08:03:00.000Z"))).toBe(false);
  });
});
