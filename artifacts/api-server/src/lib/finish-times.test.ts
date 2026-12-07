import { describe, expect, it } from "vitest";
import {
  cleanDownMinutes, lineBreaksAhead, prepStandard, standardDayBreaks, stationCount,
} from "./finish-times";
import type { StandardBreakConfig } from "./run-rate";

const std: StandardBreakConfig = {
  morning: { anchorMinutes: 555, minutes: 15 },
  lunch: { anchorMinutes: 735, minutes: 35 },
  allowanceMinutes: 7,
  lunchGapMinutes: 40,
};

describe("cleanDownMinutes", () => {
  it("starts from Graeme's figure: 45 on building, which the whole line's time uses", () => {
    expect(cleanDownMinutes(null)).toEqual({ building: 45 });
  });
  it("takes saved values over the defaults and ignores nonsense", () => {
    expect(cleanDownMinutes('{"building":30,"packing":20,"wrapping":-5,"prep":"lots"}'))
      .toEqual({ building: 30, packing: 20 });
    expect(cleanDownMinutes("not json")).toEqual({ building: 45 });
    expect(cleanDownMinutes("[1,2]")).toEqual({ building: 45 });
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

describe("prepStandard", () => {
  it("starts from Graeme's figures: 130 batches is a full 8-hour day, 138 on a good day", () => {
    // Regression (7 Dec 2026): 110 in 8 hours for one person, divided by the
    // rota, gave 18:01 or 12:03 for a 130-batch day that finishes about 15:30.
    expect(prepStandard(null)).toEqual({ batches: 130, goodDayBatches: 138, hours: 8, fixedMinutes: 180 });
  });
  it("takes saved values over the defaults and ignores nonsense", () => {
    expect(prepStandard('{"batches":120,"hours":8.25,"fixedMinutes":150}')).toEqual({ batches: 120, goodDayBatches: 138, hours: 8.25, fixedMinutes: 150 });
    expect(prepStandard('{"batches":-5,"hours":"all day","goodDayBatches":0,"fixedMinutes":-1}')).toEqual({ batches: 130, goodDayBatches: 138, hours: 8, fixedMinutes: 180 });
    expect(prepStandard("not json")).toEqual({ batches: 130, goodDayBatches: 138, hours: 8, fixedMinutes: 180 });
    // The fixed part can't be longer than the day.
    expect(prepStandard('{"hours":2,"fixedMinutes":500}').fixedMinutes).toBe(120);
  });
  it("never lets a good day be slower than a comfortable one", () => {
    expect(prepStandard('{"batches":150}').goodDayBatches).toBe(150);
  });
});
