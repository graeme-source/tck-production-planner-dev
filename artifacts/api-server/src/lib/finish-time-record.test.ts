import { describe, expect, it } from "vitest";
import { differenceMinutes, morningEstimates, recordIsOpen, summarise, type MorningInputs } from "./finish-time-record";

const snack = { id: "morning", label: "Morning break", anchorMinutes: 9 * 60 + 15, minutes: 22 };
const lunch = { id: "lunch", label: "Lunch", anchorMinutes: 12 * 60 + 15, minutes: 42 };

const weights = { packingPerHour: 55, wrappingPerHour: 115, deliveryMinutes: 10, lineMinutes: 2 };

const inputs = (over: Partial<MorningInputs> = {}): MorningInputs => ({
  startMinutes: 7 * 60,
  breaks: [snack, lunch],
  cleanDownMinutes: { building: 45 },
  line: { batches: 130, perHour: 20 },
  room: { orders: 110, packs: 460, deliveries: 0, deliveryLines: 0, weights },
  prep: { batches: 130, standard: { batches: 130, goodDayBatches: 138, hours: 8, fixedMinutes: 180 }, people: 1 },
  ...over,
});

const of = (i: MorningInputs, station: string) => morningEstimates(i).find(e => e.station === station);

describe("the morning estimate", () => {
  it("line: the whole plan at the standard from the start time, with both breaks — clean-down kept beside it", () => {
    // 130 ÷ 20 = 6h30: 07:00 → 13:30, + 22 + 42 = 14:34.
    const line = of(inputs(), "line")!;
    expect(line.estimateMinutes).toBe(14 * 60 + 34);
    expect(line.cleanDownMinutes).toBe(45);
    expect(line.basis).toEqual({ startMinutes: 420, amount: 130, unit: "batches", perHour: 20, workMinutes: 390, breakMinutes: 64 });
  });

  // Graeme, 3 Dec 2026: "This is one shift: it's packing and wrapping … how
  // long does it take to pack and wrap based on the orders and the production
  // that needs wrapping that day, and also the deliveries that come in?"
  it("the packing and wrapping shift: the orders, then the packs, then the deliveries — one time", () => {
    // 110 ÷ 55 = 2h packing + 460 ÷ 115 = 4h wrapping = 6h: 07:00 → 13:00, + 22 + 42 = 14:04.
    const room = of(inputs({ line: null }), "room")!;
    expect(room.estimateMinutes).toBe(14 * 60 + 4);
    expect(room.basis).toMatchObject({ amount: 110, unit: "orders", perHour: 55, packs: 460, packsPerHour: 115, workMinutes: 360, breakMinutes: 64 });
    // Three deliveries of four lines each: 3 × 10 + 12 × 2 = 54 minutes more.
    const busy = of(inputs({ line: null, room: { orders: 110, packs: 460, deliveries: 3, deliveryLines: 12, weights } }), "room")!;
    expect(busy.estimateMinutes).toBe(14 * 60 + 58);
    expect(busy.basis).toMatchObject({ deliveries: 3, deliveryLines: 12, deliveryWorkMinutes: 54, workMinutes: 414 });
    // There is no separate packing or wrapping estimate any more.
    expect(morningEstimates(inputs()).map(e => e.station)).toEqual(["line", "room", "prep"]);
  });

  it("the shift is held to the line's last batch when its own work would be done sooner", () => {
    // 55 orders (1h) + 230 packs (2h): 10:00 + 22 = 10:22 — but the line builds until 14:34.
    const r = of(inputs({ room: { orders: 55, packs: 230, deliveries: 0, deliveryLines: 0, weights } }), "room")!;
    expect(r.estimateMinutes).toBe(14 * 60 + 34);
    expect(r.basis.waitsForLine).toBe(true);
    // A packing-only day (nothing to wrap) doesn't wait for the line.
    const packOnly = of(inputs({ room: { orders: 55, packs: 0, deliveries: 0, deliveryLines: 0, weights } }), "room")!;
    expect(packOnly.estimateMinutes).toBe(8 * 60);
    expect(packOnly.basis.waitsForLine).toBeUndefined();
  });

  it("prep: the day's standard, not shared between the people on the rota", () => {
    // 130 batches is the 8-hour day: 07:00 → 15:00, + 64 of breaks = 16:04.
    expect(of(inputs(), "prep")!.estimateMinutes).toBe(16 * 60 + 4);
    // Regression (7 Dec 2026): two on the rota halved it (12:03 on the tile).
    const two = of(inputs({ prep: { ...inputs().prep!, people: 2 } }), "prep")!;
    expect(two.estimateMinutes).toBe(16 * 60 + 4);
    expect(two.basis).toMatchObject({ peopleOnRota: 2, perHour: 16.25, fixedMinutes: 180, workMinutes: 480 });
    expect(of(inputs({ prep: { ...inputs().prep!, people: null } }), "prep")!.basis.peopleOnRota).toBeUndefined();
    // A smaller day keeps its three fixed hours: 80 batches is 180 + 80/130 × 300 = 365 minutes.
    expect(of(inputs({ prep: { ...inputs().prep!, batches: 80 } }), "prep")!.basis.workMinutes).toBe(365);
  });

  it("doesn't depend on when it is worked out — nothing in it looks at the clock or at progress", () => {
    expect(morningEstimates(inputs())).toEqual(morningEstimates(inputs()));
  });

  it("has no estimate for a station with nothing to do or no rate", () => {
    const e = morningEstimates(inputs({ line: null, room: { orders: 0, packs: 100, deliveries: 0, deliveryLines: 0, weights: { ...weights, wrappingPerHour: 0 } }, prep: null }));
    expect(e).toEqual([]);
    // Deliveries alone aren't a packing and wrapping day.
    expect(morningEstimates(inputs({ line: null, room: { orders: 0, packs: 0, deliveries: 4, deliveryLines: 9, weights }, prep: null }))).toEqual([]);
  });
});

describe("when the record opens", () => {
  it("opens half an hour before the start time and stays open", () => {
    expect(recordIsOpen(6 * 60 + 29, 7 * 60)).toBe(false);
    expect(recordIsOpen(6 * 60 + 30, 7 * 60)).toBe(true);
    expect(recordIsOpen(15 * 60, 7 * 60)).toBe(true);
  });
});

describe("estimate against actual", () => {
  it("is + when we finished later than estimated, − when earlier, nothing without an actual", () => {
    expect(differenceMinutes(14 * 60 + 34, 14 * 60 + 50)).toBe(16);
    expect(differenceMinutes(14 * 60 + 34, 14 * 60 + 10)).toBe(-24);
    expect(differenceMinutes(14 * 60 + 34, null)).toBeNull();
  });

  it("summarises a run of days: the average says which way to correct, the typical miss how far out a day is", () => {
    expect(summarise([20, 10, -6, null, 0])).toEqual({ days: 4, averageDifference: 6, typicalMiss: 9, later: 2, earlier: 1 });
    expect(summarise([null])).toEqual({ days: 0, averageDifference: null, typicalMiss: null, later: 0, earlier: 0 });
  });
});
