import { describe, expect, it } from "vitest";
import { clockOrDash, differenceTone, differenceWords, summaryDetail, summaryHeadline } from "./finish-times-report";

describe("the difference between the estimate and the actual finish", () => {
  it("reads later, earlier or on time", () => {
    expect(differenceWords(16)).toBe("16m later");
    expect(differenceWords(-65)).toBe("1h 5m earlier");
    expect(differenceWords(4)).toBe("On time");
    expect(differenceWords(-5)).toBe("On time");
    expect(differenceWords(null)).toBe("—");
  });

  it("gives each a tone for its colour", () => {
    expect(differenceTone(6)).toBe("later");
    expect(differenceTone(-6)).toBe("earlier");
    expect(differenceTone(0)).toBe("on-time");
    expect(differenceTone(undefined)).toBe("none");
  });

  it("shows a time or a dash", () => {
    expect(clockOrDash(14 * 60 + 34)).toBe("14:34");
    expect(clockOrDash(null)).toBe("—");
  });
});

describe("a station's run of days", () => {
  const s = (over = {}) => ({ days: 9, averageDifference: 12, typicalMiss: 14, later: 6, earlier: 1, ...over });

  it("leads with the average — the figure to correct the standard by", () => {
    expect(summaryHeadline(s())).toBe("12m later on average");
    expect(summaryHeadline(s({ averageDifference: -20 }))).toBe("20m earlier on average");
    expect(summaryHeadline(s({ averageDifference: 2 }))).toBe("On time on average");
  });

  it("then says how many days and how far out a typical one is", () => {
    expect(summaryDetail(s())).toBe("9 days · a typical day is 14m out");
    expect(summaryDetail(s({ days: 1, typicalMiss: 3 }))).toBe("1 day · a typical day is 3m out");
  });

  it("says so when there's nothing to judge yet", () => {
    const none = { days: 0, averageDifference: null, typicalMiss: null, later: 0, earlier: 0 };
    expect(summaryHeadline(none)).toBe("No finished days yet");
    expect(summaryDetail(none)).toBe("");
  });
});
