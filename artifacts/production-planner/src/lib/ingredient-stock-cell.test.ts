import { describe, expect, it } from "vitest";
import { countedLabel, formatStock, parseCount } from "./ingredient-stock-cell";

describe("formatStock", () => {
  it("keeps whole numbers whole and trims long decimals", () => {
    expect(formatStock(540)).toBe("540");
    expect(formatStock(12.5)).toBe("12.5");
    expect(formatStock(1234.567)).toBe("1,234.57");
  });
});

describe("countedLabel", () => {
  const now = new Date("2026-12-03T16:00:00Z");
  it("says today for a count made today in London", () => {
    expect(countedLabel("2026-12-03T15:53:00Z", now)).toBe("counted today");
  });
  it("gives the day otherwise", () => {
    expect(countedLabel("2026-12-02T14:54:00Z", now)).toBe("counted 2 Dec");
  });
  it("is empty when never counted", () => {
    expect(countedLabel(null, now)).toBeNull();
  });
});

describe("parseCount", () => {
  it("reads whole and decimal counts", () => {
    expect(parseCount("540")).toBe(540);
    expect(parseCount(" 12.5 ")).toBe(12.5);
    expect(parseCount("1,200")).toBe(1200);
    expect(parseCount("0")).toBe(0);
  });
  it("refuses anything that isn't a count", () => {
    expect(parseCount("")).toBeNull();
    expect(parseCount("-3")).toBeNull();
    expect(parseCount("about 5")).toBeNull();
  });
});
