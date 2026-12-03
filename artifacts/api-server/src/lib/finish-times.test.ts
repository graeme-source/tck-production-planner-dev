import { describe, expect, it } from "vitest";
import {
  cleanDownMinutes, lineBreaksAhead, prepCheck, standardDayBreaks, stationCount, typicalPrepRate, type PrepHistoryDay,
} from "./finish-times";
import type { StandardBreakConfig } from "./run-rate";

const std: StandardBreakConfig = {
  morning: { anchorMinutes: 555, minutes: 15 },
  lunch: { anchorMinutes: 735, minutes: 35 },
  allowanceMinutes: 7,
  lunchGapMinutes: 40,
};

describe("cleanDownMinutes", () => {
  it("starts from Graeme's figures: 45 on building, an hour on dough sheeting", () => {
    expect(cleanDownMinutes(null)).toEqual({ building: 45, dough_sheeting: 60 });
  });
  it("takes saved values over the defaults and ignores nonsense", () => {
    expect(cleanDownMinutes('{"building":30,"packing":20,"dough_sheeting":-5,"prep":"lots"}'))
      .toEqual({ building: 30, dough_sheeting: 60, packing: 20 });
    expect(cleanDownMinutes("not json")).toEqual({ building: 45, dough_sheeting: 60 });
    expect(cleanDownMinutes("[1,2]")).toEqual({ building: 45, dough_sheeting: 60 });
  });
});

describe("breaks", () => {
  it("costs a break still to come at its standard length plus the restart allowance", () => {
    const ahead = lineBreaksAhead([{ id: "lunch", label: "Lunch", anchorMinutes: 740, minutes: 35 }], std);
    expect(ahead).toEqual([{ id: "lunch", label: "Lunch", anchorMinutes: 740, minutes: 42 }]);
  });
  it("keeps a custom break card's own length", () => {
    expect(lineBreaksAhead([{ id: "card-1", label: "Meeting", anchorMinutes: 800, minutes: 20 }], std)[0].minutes).toBe(27);
  });
  it("lists the day's two standard breaks at their usual times", () => {
    expect(standardDayBreaks(std).map(b => [b.id, b.anchorMinutes, b.minutes])).toEqual([["morning", 555, 22], ["lunch", 735, 42]]);
  });
});

describe("stationCount", () => {
  it("caps each recipe at its target", () => {
    // 3 extra taps on the first recipe must not hide the 4 still owed on the second.
    expect(stationCount([{ target: 10, done: 13 }, { target: 8, done: 4 }])).toEqual({ done: 14, total: 18, left: 4 });
  });
});

describe("typicalPrepRate", () => {
  const day = (over: Partial<PrepHistoryDay>): PrepHistoryDay => ({ date: "2026-11-20", batches: 100, paidHours: 8, teamHours: 5, helpHours: 0, pending: false, ...over });
  it("is total batches over total paid hours", () => {
    const days = [day({}), day({}), day({}), day({}), day({ batches: 60, paidHours: 4 })];
    // 460 batches ÷ 36 hours.
    expect(typicalPrepRate(days)).toEqual({ batchesPerPaidHour: 12.78, days: 5 });
  });
  it("leaves out days other stations did most of the prep, unfinished hours and empty days", () => {
    const good = [day({}), day({}), day({}), day({}), day({})];
    const noise = [day({ teamHours: 1, helpHours: 4, batches: 400 }), day({ pending: true, batches: 400 }), day({ paidHours: 0 }), day({ batches: 0 })];
    expect(typicalPrepRate([...good, ...noise])).toEqual({ batchesPerPaidHour: 12.5, days: 5 });
  });
  it("needs enough days", () => {
    expect(typicalPrepRate([day({}), day({})])).toBeNull();
  });
});

describe("prepCheck", () => {
  const day = (over: Partial<PrepHistoryDay>): PrepHistoryDay => ({ date: "2026-11-20", batches: 100, paidHours: 8, teamHours: 4, helpHours: 0, pending: false, ...over });

  it("is the prep team's own item time over the hours they were paid, total over total", () => {
    const c = prepCheck([day({}), day({}), day({}), day({}), day({ teamHours: 2, paidHours: 8 })], 0.5)!;
    // 18 bench hours in 40 paid.
    expect(c.ratio).toBe(0.45);
    expect(c.days).toBe(5);
    expect(c.teamBenchHours).toBe(18);
    expect(c.paidHours).toBe(40);
  });

  it("leaves out what other people jumped in and did, so their basil isn't the prep team's", () => {
    // Same paid hours, same prep-team items; a builder did 3 hours' worth on top.
    const alone = prepCheck([day({}), day({}), day({}), day({}), day({})], 0.5)!;
    const helped = prepCheck([day({ helpHours: 3 }), day({ helpHours: 3 }), day({}), day({}), day({})], 0.5)!;
    expect(helped.ratio).toBe(alone.ratio);
  });

  it("says how far the fixed 100% line would have been out", () => {
    // The line says 18 bench hours is 36 paid; it was 40: 11% over.
    const c = prepCheck([day({}), day({}), day({}), day({}), day({ teamHours: 2, paidHours: 8 })], 0.5)!;
    expect(c.fixedLineBias).toBe(0.11);
    expect(prepCheck([day({}), day({}), day({}), day({}), day({})], null)!.fixedLineBias).toBeNull();
  });

  it("gives the typical day's miss, to show how much one day's figure can be trusted", () => {
    // Four days dead on the ratio would be 0; here one of five is well out.
    const c = prepCheck([day({}), day({}), day({}), day({}), day({ teamHours: 2, paidHours: 8 })], 0.5)!;
    // ratio 0.45: a 4-hour day is estimated at 8.89 against 8 paid = 11% out (the median).
    expect(c.typicalMiss).toBe(0.11);
  });

  it("skips unfinished hours and days with no prep shift or no prep, and needs enough days", () => {
    const good = [day({}), day({}), day({}), day({}), day({})];
    expect(prepCheck([...good, day({ pending: true, teamHours: 40 }), day({ paidHours: 0 }), day({ teamHours: 0 })], 0.5)!.days).toBe(5);
    expect(prepCheck([day({}), day({})], 0.5)).toBeNull();
  });
});
