import { describe, expect, it } from "vitest";
import { breaksStillAhead, finishFrom, formatDuration, minutesAtRate, prepDayMinutes, type FinishBreak } from "./finish-time";

const snack: FinishBreak = { id: "morning", label: "Morning break", anchorMinutes: 9 * 60 + 15, minutes: 22 };
const lunch: FinishBreak = { id: "lunch", label: "Lunch", anchorMinutes: 12 * 60 + 15, minutes: 42 };

describe("finishFrom", () => {
  it("adds the work to the clock when no break is in the way", () => {
    // 13:00, 40 batches left at 20 an hour = 2 hours → 15:00.
    const r = finishFrom({ clockMinutes: 13 * 60, workMinutes: minutesAtRate(40, 20)!, breaks: [] });
    expect(r).toEqual({ finishMinutes: 15 * 60, workMinutes: 120, breaksAdded: [] });
  });

  it("adds lunch when it is still to come before the finish", () => {
    // 11:00 with 3 hours of work: lunch at 12:15 falls inside, so 14:00 + 42.
    const r = finishFrom({ clockMinutes: 11 * 60, workMinutes: 180, breaks: [lunch] })!;
    expect(r.finishMinutes).toBe(14 * 60 + 42);
    expect(r.breaksAdded.map(b => b.id)).toEqual(["lunch"]);
  });

  it("leaves out a break that starts after the work is done", () => {
    // 11:00 with 1 hour of work finishes at 12:00, before the 12:15 lunch.
    const r = finishFrom({ clockMinutes: 11 * 60, workMinutes: 60, breaks: [lunch] })!;
    expect(r.finishMinutes).toBe(12 * 60);
    expect(r.breaksAdded).toEqual([]);
  });

  it("lets the morning break pull lunch inside the day", () => {
    // 08:00 with 4h 10m of work ends 12:10 — before lunch — but the snack's
    // 22 minutes push it to 12:32, past the 12:15 lunch, which then counts.
    const r = finishFrom({ clockMinutes: 8 * 60, workMinutes: 250, breaks: [lunch, snack] })!;
    expect(r.finishMinutes).toBe(8 * 60 + 250 + 22 + 42);
    expect(r.breaksAdded.map(b => b.id)).toEqual(["morning", "lunch"]);
  });

  it("is finished now when nothing is left, whatever breaks remain", () => {
    expect(finishFrom({ clockMinutes: 600, workMinutes: 0, breaks: [lunch] })).toEqual({ finishMinutes: 600, workMinutes: 0, breaksAdded: [] });
  });

  it("is null when the work can't be measured", () => {
    expect(finishFrom({ clockMinutes: 600, workMinutes: Number.NaN })).toBeNull();
    expect(finishFrom({ clockMinutes: 600, workMinutes: -5 })).toBeNull();
  });
});

describe("minutesAtRate", () => {
  it("turns units and a rate into minutes", () => {
    expect(minutesAtRate(115, 115)).toBe(60);
    expect(minutesAtRate(0, 55)).toBe(0);
  });
  it("is null without a usable rate", () => {
    expect(minutesAtRate(10, 0)).toBeNull();
    expect(minutesAtRate(10, null)).toBeNull();
    expect(minutesAtRate(-1, 20)).toBeNull();
  });
});

describe("breaksStillAhead", () => {
  it("keeps only breaks whose start hasn't been reached", () => {
    expect(breaksStillAhead([snack, lunch], 10 * 60).map(b => b.id)).toEqual(["lunch"]);
    expect(breaksStillAhead([snack, lunch], 12 * 60 + 15)).toEqual([]);
  });
});

describe("formatDuration", () => {
  it("reads as hours and minutes", () => {
    expect(formatDuration(160)).toBe("2h 40m");
    expect(formatDuration(120)).toBe("2h");
    expect(formatDuration(45)).toBe("45m");
    expect(formatDuration(-3)).toBe("0m");
  });
});

describe("prepDayMinutes", () => {
  const std = { batches: 130, hours: 8, fixedMinutes: 180 };
  it("130 batches is the full 8-hour day (Graeme, 7 Dec 2026)", () => {
    expect(prepDayMinutes(130, std)).toBe(480);
  });
  it("keeps the fixed part on a smaller day: 80 batches is about 6 hours, not under 5", () => {
    expect(Math.round(prepDayMinutes(80, std)!)).toBe(365);
    expect(Math.round(prepDayMinutes(80, { batches: 130, hours: 8 })!)).toBe(295);
  });
  it("is nothing for no batches, and null for an unusable standard", () => {
    expect(prepDayMinutes(0, std)).toBe(0);
    expect(prepDayMinutes(100, { batches: 0, hours: 8 })).toBeNull();
    expect(prepDayMinutes(-1, std)).toBeNull();
    // A fixed part longer than the day is capped at the day.
    expect(prepDayMinutes(65, { batches: 130, hours: 2, fixedMinutes: 500 })).toBe(120);
  });
});
