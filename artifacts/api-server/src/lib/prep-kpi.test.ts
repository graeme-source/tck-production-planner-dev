import { describe, expect, it } from "vitest";
import {
  buildStandards, calibratePrepRatio, describeStandard, earnedForDay, fitLine, fitTrimmed, prepRatio,
  standardFor, standardMinutes, teamShare, MIN_FIT_SESSIONS, MIN_TEAM_SHARE_TO_SCORE, MIN_TEAM_SHARE_TO_CALIBRATE, type TimedSession,
} from "./prep-kpi";

const kg = (itemKey: string, minutes: number, kgs: number): TimedSession => ({ itemKey, minutes, grams: kgs * 1000, count: null, countUnit: null });

// Graeme, 1 Dec 2026: a really accurate prep KPI from the silent timing.
describe("fitting an item's standard: fixed minutes + minutes per kg", () => {
  it("recovers set-up + per-kg time from clean data", () => {
    const pts = [1, 2, 4, 6, 8].map(a => ({ amount: a, minutes: 3 + 2 * a }));
    const f = fitLine(pts)!;
    expect(f.fixed).toBeCloseTo(3, 6);
    expect(f.perUnit).toBeCloseTo(2, 6);
  });

  it("never goes negative: bigger-isn't-slower is a flat time; no set-up goes through zero", () => {
    const flat = fitLine([{ amount: 1, minutes: 6 }, { amount: 5, minutes: 4 }])!;
    expect(flat.perUnit).toBe(0);
    expect(flat.fixed).toBe(5);
    const zero = fitLine([{ amount: 1, minutes: 1 }, { amount: 10, minutes: 30 }])!;
    expect(zero.fixed).toBe(0);
    expect(zero.perUnit).toBeGreaterThan(0);
  });

  it("an interrupted session (far off the line) is trimmed before the final fit", () => {
    const pts = [1, 2, 3, 4, 5, 6, 7, 8].map(a => ({ amount: a, minutes: 2 + a }));
    const f = fitTrimmed([...pts, { amount: 2, minutes: 60 }])!;
    expect(f.used).toBe(8);
    expect(f.fixed).toBeCloseTo(2, 6);
    expect(f.perUnit).toBeCloseTo(1, 6);
  });
});

describe("standards", () => {
  it("enough sessions → a fitted line; too few → the item's typical minutes per prep", () => {
    const many = Array.from({ length: MIN_FIT_SESSIONS }, (_, i) => kg("ingredient:1", 4 + 2.5 * (i + 1), i + 1));
    expect(standardFor(many)).toMatchObject({ kind: "kg", fixedMinutes: 4, perUnitMinutes: 2.5 });
    expect(standardFor([kg("ingredient:2", 3, 0.1), kg("ingredient:2", 5, 0.2)])).toMatchObject({ kind: "per_prep", fixedMinutes: 4 });
  });

  it("Dijon-sized jobs aren't judged per kg: 2 min for 0.1 kg stays 2 min", () => {
    const dijon = Array.from({ length: 10 }, (_, i) => kg("ingredient:3", 2 + (i % 2) * 0.2, 0.08 + i * 0.005));
    const set = buildStandards(dijon, "2026-12-01");
    const m = standardMinutes({ itemKey: "ingredient:3", grams: 100, count: null, countUnit: null }, set);
    expect(m.minutes).toBeGreaterThan(1.8);
    expect(m.minutes).toBeLessThan(2.4);
  });

  it("an item never timed earns the typical prep; counted items fit per unit", () => {
    const set = buildStandards([kg("ingredient:1", 6, 1), kg("ingredient:1", 10, 3)], "2026-12-01");
    expect(standardMinutes({ itemKey: "ingredient:99", grams: 500, count: null, countUnit: null }, set)).toEqual({ minutes: 8, how: "fallback" });
    const tins: TimedSession[] = Array.from({ length: 8 }, (_, i) => ({ itemKey: "sub_recipe:4", minutes: 1 + 0.5 * (i + 2), grams: null, count: i + 2, countUnit: "tins" }));
    expect(standardFor(tins)).toMatchObject({ kind: "count", countUnit: "tins", perUnitMinutes: 0.5 });
  });

  it("says a standard plainly", () => {
    expect(describeStandard({ kind: "kg", fixedMinutes: 3, perUnitMinutes: 2.13, countUnit: null, sessions: 40 })).toBe("3 min + 2.1 min a kg");
    expect(describeStandard({ kind: "per_prep", fixedMinutes: 4.5, perUnitMinutes: 0, countUnit: null, sessions: 3 })).toBe("4.5 min a prep");
  });
});

describe("the day's score", () => {
  it("earned hours add up every prep's standard, opened first or not", () => {
    const set = { items: { "ingredient:1": { kind: "kg" as const, fixedMinutes: 6, perUnitMinutes: 2, countUnit: null, sessions: 30 } }, fallbackMinutes: 5 };
    const e = earnedForDay([
      { itemKey: "ingredient:1", grams: 12000, count: null, countUnit: null }, // 6 + 24 = 30
      { itemKey: "ingredient:7", grams: null, count: null, countUnit: null },  // fallback 5
    ], set);
    expect(e).toEqual({ earnedHours: Math.round((35 / 60) * 100) / 100, preps: 2, fallbackPreps: 1 });
  });

  it("ratio over paid hours; 100% = the median day", () => {
    expect(prepRatio(3, 6)).toBe(0.5);
    expect(prepRatio(3, 0)).toBeNull();
    expect(calibratePrepRatio([0.5, 0.6, 0.4, 0.55, 0.45, null])).toBe(0.5);
    expect(calibratePrepRatio([0.5, 0.6])).toBeNull();
  });
});

describe("prep done by other stations", () => {
  it("the prep team's share of the day's prep decides whether the day is scored", () => {
    // 12 Nov 2026 on the local copy: 0.38 h by the prep shift, 4.48 h helped.
    expect(teamShare(0.38, 4.48)!).toBeLessThan(MIN_TEAM_SHARE_TO_SCORE);
    expect(teamShare(4.96, 0)).toBe(1);
    expect(teamShare(4.86, 1.98)!).toBeGreaterThan(MIN_TEAM_SHARE_TO_CALIBRATE - 0.05);
    expect(teamShare(0, 0)).toBeNull();
  });
});
