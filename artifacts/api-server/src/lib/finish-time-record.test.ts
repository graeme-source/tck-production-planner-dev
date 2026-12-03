import { describe, expect, it } from "vitest";
import { differenceMinutes, morningEstimates, recordIsOpen, summarise, type MorningInputs } from "./finish-time-record";

const snack = { id: "morning", label: "Morning break", anchorMinutes: 9 * 60 + 15, minutes: 22 };
const lunch = { id: "lunch", label: "Lunch", anchorMinutes: 12 * 60 + 15, minutes: 42 };

const inputs = (over: Partial<MorningInputs> = {}): MorningInputs => ({
  startMinutes: 7 * 60,
  breaks: [snack, lunch],
  cleanDownMinutes: { building: 45 },
  line: { batches: 130, perHour: 20 },
  packing: { orders: 110, perHour: 55 },
  wrapping: { packs: 460, perHour: 115 },
  prep: { batches: 110, standard: { batches: 110, goodDayBatches: 138, hours: 8 }, people: 1 },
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

  it("packing: only the breaks that fall inside its day", () => {
    // 110 ÷ 55 = 2h: 09:00 — the morning break hasn't come; no breaks.
    expect(of(inputs(), "packing")!.estimateMinutes).toBe(9 * 60);
    // 165 orders = 3h: 10:00, + the morning break = 10:22.
    expect(of(inputs({ packing: { orders: 165, perHour: 55 } }), "packing")!.estimateMinutes).toBe(10 * 60 + 22);
  });

  it("wrapping: held to the line's last batch when it would finish sooner", () => {
    // 460 ÷ 115 = 4h: 11:00 + 22 = 11:22 — but the line builds until 14:34.
    const w = of(inputs(), "wrapping")!;
    expect(w.estimateMinutes).toBe(14 * 60 + 34);
    expect(w.basis.waitsForLine).toBe(true);
    // With no line today its own time stands.
    expect(of(inputs({ line: null }), "wrapping")!.estimateMinutes).toBe(11 * 60 + 22);
  });

  it("prep: Graeme's standard, shared between the people on the rota", () => {
    // 110 batches is the 8-hour day: 07:00 → 15:00, + 64 of breaks = 16:04.
    expect(of(inputs(), "prep")!.estimateMinutes).toBe(16 * 60 + 4);
    // Two people: 4h each → 11:00 + 22 = 11:22.
    const two = of(inputs({ prep: { ...inputs().prep!, people: 2 } }), "prep")!;
    expect(two.estimateMinutes).toBe(11 * 60 + 22);
    expect(two.basis).toMatchObject({ people: 2, peopleKnown: true, perHour: 13.75 });
    // The rota can't say: one person, and the record says it was a guess.
    expect(of(inputs({ prep: { ...inputs().prep!, people: null } }), "prep")!.basis).toMatchObject({ people: 1, peopleKnown: false });
  });

  it("doesn't depend on when it is worked out — nothing in it looks at the clock or at progress", () => {
    expect(morningEstimates(inputs())).toEqual(morningEstimates(inputs()));
  });

  it("has no estimate for a station with nothing to do or no rate", () => {
    const e = morningEstimates(inputs({ line: null, packing: { orders: 0, perHour: 55 }, wrapping: { packs: 100, perHour: 0 }, prep: null }));
    expect(e).toEqual([]);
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
