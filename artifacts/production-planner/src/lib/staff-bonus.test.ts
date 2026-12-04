import { describe, expect, it } from "vitest";
import { DEFAULT_BONUS_SCHEME as S, bonusFor, bonusLadder, bonusRevenue, monthsAwaitingProfit, revenueBonus } from "./staff-bonus";

describe("each month's figures", () => {
  it("lists finished months still waiting for their profit, oldest first", () => {
    const entries = { "2026-08": { profit: 7000, revenueOverride: null }, "2026-09": { profit: null, revenueOverride: 120000 } };
    expect(monthsAwaitingProfit(["2026-10", "2026-07", "2026-08", "2026-09", "2026-11"], "2026-10", entries)).toEqual(["2026-07", "2026-09"]);
  });
  it("counts a loss as entered", () => {
    expect(monthsAwaitingProfit(["2026-09"], "2026-10", { "2026-09": { profit: -1500, revenueOverride: null } })).toEqual([]);
  });
  it("uses a typed revenue over the actual figure, and the actual figure otherwise", () => {
    expect(bonusRevenue(138450.77, 140000)).toBe(140000);
    expect(bonusRevenue(138450.77, null)).toBe(138450.77);
    expect(bonusRevenue(0, null)).toBe(0);
    expect(bonusRevenue(null, undefined)).toBeNull();
  });
  it("doesn't wait on a month QuickBooks has a profit for", () => {
    const none = { profit: null, revenueOverride: null };
    expect(monthsAwaitingProfit(["2026-09", "2026-10"], "2026-11", { "2026-09": none, "2026-10": none }, { "2026-10": 7000 })).toEqual(["2026-09"]);
    expect(monthsAwaitingProfit(["2026-10"], "2026-11", { "2026-10": none }, { "2026-10": -500 })).toEqual([]);
  });
  it("uses a typed profit over QuickBooks, and QuickBooks otherwise", () => {
    expect(bonusRevenue(9000, 7500)).toBe(7500);
    expect(bonusRevenue(9000, null)).toBe(9000);
  });
});

describe("revenueBonus — the table agreed on 27 Oct (minimum £110k, stretch £130k)", () => {
  it.each([
    [109_999, 0], [110_000, 50], [115_000, 78], [120_000, 163], [125_000, 303],
    [130_000, 500], [135_000, 550], [140_000, 600], [155_000, 750], [200_000, 750],
  ])("£%i pays £%i", (revenue, bonus) => {
    expect(revenueBonus(revenue, 110_000, 130_000, S)).toBe(bonus);
  });

  it("a straight-line curve pays half-way at half-way", () => {
    expect(revenueBonus(120_000, 110_000, 130_000, { ...S, curve: 1 })).toBe(275);
  });
});

describe("bonusFor — the bonus never takes profit below 5% of revenue", () => {
  const base = { revenue: 130_000, minimum: 110_000, stretch: 130_000 };
  it("pays in full when there's room above the 5%", () => {
    expect(bonusFor({ ...base, profit: 7_000 }, S)).toMatchObject({ profitFloor: 6_500, room: 500, paid: 500, cost: 575, reason: "full" });
  });
  it("cuts it to the room left", () => {
    expect(bonusFor({ ...base, profit: 6_600 }, S)).toMatchObject({ room: 100, paid: 100, reason: "cut-by-profit" });
  });
  it("pays nothing below the 5%, or at a loss", () => {
    expect(bonusFor({ ...base, profit: 6_000 }, S)).toMatchObject({ paid: 0, reason: "no-profit-room" });
    expect(bonusFor({ ...base, profit: -2_000 }, S)).toMatchObject({ paid: 0 });
  });
  it("pays nothing under the minimum whatever the profit", () => {
    expect(bonusFor({ ...base, revenue: 100_000, profit: 50_000 }, S)).toMatchObject({ paid: 0, reason: "below-minimum" });
  });
});

describe("bonusLadder", () => {
  it("runs minimum → stretch in quarters, then steps to the cap, with the profit each needs", () => {
    const l = bonusLadder(110_000, 130_000, S);
    expect(l.map(r => r.revenue)).toEqual([110_000, 115_000, 120_000, 125_000, 130_000, 135_000, 140_000, 145_000, 150_000, 155_000]);
    expect(l[4]).toEqual({ revenue: 130_000, bonus: 500, profitNeeded: 7_000 });
    expect(l.at(-1)?.bonus).toBe(750);
  });
});

import { curveTop, DEFAULT_BONUS_SCHEME } from "./staff-bonus";

describe("curve tops out at the best-ever month (Graeme, 29 Nov 2026)", () => {
  it("uses the best month when it's between the minimum and the stretch", () => {
    expect(curveTop(120000, 180000, 148021)).toBe(148021);
  });
  it("keeps the stretch when the best month is higher, missing or under the minimum", () => {
    expect(curveTop(120000, 140000, 148021)).toBe(140000);
    expect(curveTop(120000, 180000, null)).toBe(180000);
    expect(curveTop(120000, 180000, 110000)).toBe(180000);
  });
  it("November 2026: £136,849 against a £148,021 best month pays £213, not £85", () => {
    const top = curveTop(120000, 180000, 148021);
    expect(bonusFor({ revenue: 136849, profit: 10000, minimum: 120000, stretch: top }, DEFAULT_BONUS_SCHEME).paid).toBe(213);
    expect(bonusFor({ revenue: 136849, profit: 10000, minimum: 120000, stretch: 180000 }, DEFAULT_BONUS_SCHEME).paid).toBe(85);
  });
  it("past the real stretch target it still adds £50 per £5k", () => {
    expect(revenueBonus(180000, 120000, 180000, DEFAULT_BONUS_SCHEME)).toBe(500);
    expect(revenueBonus(190000, 120000, 180000, DEFAULT_BONUS_SCHEME)).toBe(600);
    expect(revenueBonus(250000, 120000, 180000, DEFAULT_BONUS_SCHEME)).toBe(750);
  });
});

describe("past the record it keeps paying up to the stretch (Graeme, 4 Dec 2026)", () => {
  // "In November it stops going up at 168,000, but we have a stretch of
  // 180,000, and I want that to keep paying up to the stretch target."
  const top = curveTop(120000, 180000, 148021);
  const at = (revenue: number, s = DEFAULT_BONUS_SCHEME) => revenueBonus(revenue, 120000, top, s, true, 180000);
  const capped = (revenue: number) => revenueBonus(revenue, 120000, top, DEFAULT_BONUS_SCHEME, true);

  it("changes nothing up to the record", () => {
    for (const r of [119999, 120000, 136849, 148021]) expect(at(r)).toBe(capped(r));
  });
  it("no longer stops at the most-it-pays figure before the stretch", () => {
    const stopsAt = [150000, 155000, 160000, 165000, 170000].find(r => capped(r) === 750)!;
    expect(at(stopsAt + 5000)).toBeGreaterThan(750);
    expect(at(175000)).toBeGreaterThan(at(170000));
    expect(at(180000)).toBeGreaterThan(at(175000));
  });
  it("stops climbing at the stretch target", () => {
    expect(at(180000)).toBe(at(190000));
    expect(at(180000)).toBe(at(400000));
  });
  it("a most-it-pays figure above that still wins", () => {
    const high = { ...DEFAULT_BONUS_SCHEME, maxBonus: 5000 };
    expect(at(400000, high)).toBe(5000);
  });
  it("the ladder ends on the stretch target", () => {
    const ladder = bonusLadder(120000, top, DEFAULT_BONUS_SCHEME, true, 180000);
    expect(ladder.at(-1)).toMatchObject({ revenue: 180000, bonus: at(180000) });
  });
  it("a month locked under the 2 Dec rule keeps its cap", () => {
    const input = { revenue: 175000, profit: 50000, profitSource: "typed" as const, minimum: 120000, stretch: 180000, bestMonth: { month: "2026-09", revenue: 148021 } };
    const fresh = lockFigures(input, DEFAULT_BONUS_SCHEME);
    const toStretch = { ...fresh, curveTop: top, pastRecord: "curve-to-stretch" as const, revenueBonus: at(175000), paid: at(175000) };
    expect(lockedVsNow(toStretch, { revenue: null, profit: null }).difference).toBe(0);
    const old = { ...toStretch, pastRecord: "curve" as const, revenueBonus: 750, paid: 750 };
    expect(lockedVsNow(old, { revenue: null, profit: null }).wouldPay).toBe(750);
  });
});

describe("past the record the curve keeps getting steeper (Graeme, 2 Dec 2026)", () => {
  const gentle = { ...DEFAULT_BONUS_SCHEME, curve: 1.5 };
  const top = curveTop(120000, 180000, 148021);
  const at = (revenue: number, s = gentle) => revenueBonus(revenue, 120000, top, s, true);

  it("is the same figure at and below the record", () => {
    expect(at(148021)).toBe(500);
    expect(at(136849)).toBe(revenueBonus(136849, 120000, top, gentle));
  });
  it("carries the same curve on above it, where it used to go flat at £50 per £5k", () => {
    // £5k past the record: progress 1.178, ^1.5 = 1.279 → 50 + 450 × 1.279.
    expect(at(153021)).toBe(626);
    expect(revenueBonus(153021, 120000, top, gentle)).toBe(550); // the old steps
  });
  it("each £2k past the record adds more than the last", () => {
    const gains = [150021, 152021, 154021, 156021].map(r => at(r) - at(r - 2000));
    for (let i = 1; i < gains.length; i++) expect(gains[i]).toBeGreaterThanOrEqual(gains[i - 1]);
    expect(gains[0]).toBeGreaterThan(at(148021) - at(146021) - 1);
  });
  it("stops at the most it pays", () => {
    expect(at(160000)).toBe(750);
    expect(at(400000)).toBe(750);
    expect(at(400000, { ...gentle, maxBonus: 1500 })).toBe(1500);
  });
  it("the ladder and bonusFor use it too", () => {
    expect(bonusFor({ revenue: 153021, profit: 20000, minimum: 120000, stretch: top, curvePastTop: true }, gentle).paid).toBe(626);
    const ladder = bonusLadder(120000, top, gentle, true);
    expect(ladder[ladder.length - 1].bonus).toBe(750);
  });
  it("a month locked before the change keeps the extra per step; one locked under the curve rule keeps the curve", () => {
    const input = { revenue: 153021, profit: 20000, profitSource: "typed" as const, minimum: 120000, stretch: 180000, bestMonth: { month: "2026-09", revenue: 148021 } };
    const fresh = { ...lockFigures(input, gentle), curveTop: top, pastRecord: "curve-to-stretch" as const, revenueBonus: 626, paid: 626 };
    expect(lockedVsNow(fresh, { revenue: null, profit: null }).difference).toBe(0);
    const { pastRecord: _dropped, ...old } = { ...fresh, revenueBonus: 550, paid: 550 };
    expect(lockedVsNow(old, { revenue: null, profit: null }).wouldPay).toBe(550);
  });
});

import { lockFigures, lockedVsNow } from "./staff-bonus";

describe("locking in a month's bonus (Graeme, 29 Nov 2026)", () => {
  const lock = lockFigures({
    revenue: 136849, profit: 10000, profitSource: "quickbooks",
    minimum: 120000, stretch: 180000, bestMonth: { month: "2026-09", revenue: 148021 },
  }, DEFAULT_BONUS_SCHEME);

  it("keeps what was decided, with the best month it was measured against", () => {
    // The normal scale to the stretch; the best month wasn't reached, so no extra.
    expect(lock.paid).toBe(85);
    expect(lock.curveTop).toBe(180000);
    expect(lock.bestMonth?.month).toBe("2026-09");
    expect(lock.pastRecord).toBe("bonus");
    expect(lock.cost).toBe(98);
  });

  it("shows when a later P&L change means we overpaid", () => {
    // An old invoice posted later: profit drops to £6,900, room above 5% is £57.
    const v = lockedVsNow(lock, { revenue: 136849, profit: 6900 });
    expect(v.wouldPay).toBe(57);
    expect(v.difference).toBe(-28);
    expect(v.profitChange).toBe(-3100);
  });

  it("uses the scheme as locked, not today's", () => {
    const changed = { ...lock, scheme: { ...lock.scheme } };
    expect(lockedVsNow(changed, { revenue: 136849, profit: 10000 }).difference).toBe(0);
  });

  it("falls back to the locked figures when today's can't be read", () => {
    expect(lockedVsNow(lock, { revenue: null, profit: null })).toMatchObject({ wouldPay: 85, difference: 0, profitChange: 0 });
  });
});

import { bestMonthInPlay } from "./staff-bonus";

describe("the best-month switch (Graeme, 2 Dec 2026)", () => {
  const best = { month: "2026-09", revenue: 148021 };
  it("is on unless switched off", () => {
    expect(bestMonthInPlay({}, best)).toBe(best);
    expect(bestMonthInPlay({ useBestMonth: true }, best)).toBe(best);
    expect(bestMonthInPlay({}, undefined)).toBeNull();
  });
  it("off: the stretch target alone tops the curve, and a lock records no best month", () => {
    const off = { ...DEFAULT_BONUS_SCHEME, useBestMonth: false };
    const inPlay = bestMonthInPlay(off, best);
    expect(inPlay).toBeNull();
    expect(curveTop(120000, 180000, inPlay?.revenue)).toBe(180000);
    const lock = lockFigures({ revenue: 136849, profit: 10000, profitSource: "typed", minimum: 120000, stretch: 180000, bestMonth: inPlay }, off);
    expect(lock.paid).toBe(85);
    expect(lock.bestMonth).toBeNull();
    expect(lock.pastRecord).toBeUndefined();
    expect("useBestMonth" in lock.scheme).toBe(false);
  });
});

import { recordExtra, DEFAULT_RECORD_BONUS } from "./staff-bonus";

describe("the best-month extra: same scale to stretch, a fixed amount on top (Graeme, 4 Dec 2026)", () => {
  const S = DEFAULT_BONUS_SCHEME;
  it("the stretch pays the stretch bonus whatever the best month is", () => {
    // January: £100k minimum, £130k stretch, best month far above.
    expect(bonusFor({ revenue: 130000, profit: 99999, minimum: 100000, stretch: 130000, recordAt: 168000 }, S).paid).toBe(500);
    // November: £120k minimum, £180k stretch, best month under the stretch.
    expect(bonusFor({ revenue: 180000, profit: 99999, minimum: 120000, stretch: 180000, recordAt: 148021 }, S).paid).toBe(700);
  });
  it("under the best month the scale is untouched", () => {
    expect(bonusFor({ revenue: 148020, profit: 99999, minimum: 120000, stretch: 180000, recordAt: 148021 }, S).revenueBonus)
      .toBe(revenueBonus(148020, 120000, 180000, S));
  });
  it("reaching it adds the fixed extra, once, and the scale carries on the same", () => {
    expect(DEFAULT_RECORD_BONUS).toBe(200);
    for (const r of [148021, 160000, 175000, 200000]) {
      expect(bonusFor({ revenue: r, profit: 99999, minimum: 120000, stretch: 180000, recordAt: 148021 }, S).revenueBonus)
        .toBe(revenueBonus(r, 120000, 180000, S) + 200);
    }
    // Over "the most it pays": £750 + the extra.
    expect(bonusFor({ revenue: 300000, profit: 99999, minimum: 120000, stretch: 180000, recordAt: 148021 }, S).paid).toBe(950);
  });
  it("the amount is the scheme's, nothing under the minimum, and profit still protects it", () => {
    expect(recordExtra(150000, 120000, 148021, { recordBonus: 350 })).toBe(350);
    expect(recordExtra(110000, 120000, 100000, S)).toBe(0);
    expect(recordExtra(150000, 120000, null, S)).toBe(0);
    expect(bonusFor({ revenue: 150000, profit: 7600, minimum: 120000, stretch: 180000, recordAt: 148021 }, S).paid).toBe(100);
  });
  it("the table gives the best month its own row", () => {
    const ladder = bonusLadder(100000, 130000, S, false, null, 168000);
    expect(ladder.find(r => r.revenue === 130000)!.bonus).toBe(500);
    expect(ladder.at(-1)).toMatchObject({ revenue: 168000, bonus: 950 });
    const nov = bonusLadder(120000, 180000, S, false, null, 148021);
    expect(nov.find(r => r.revenue === 148021)!.bonus).toBe(revenueBonus(148021, 120000, 180000, S) + 200);
  });
  it("a lock keeps the extra and the amount it was locked with", () => {
    const lock = lockFigures({ revenue: 175000, profit: 50000, profitSource: "typed", minimum: 120000, stretch: 180000, bestMonth: { month: "2026-09", revenue: 148021 } }, S);
    expect(lock.paid).toBe(628);
    expect(lock.scheme.recordBonus).toBe(200);
    expect(lockedVsNow(lock, { revenue: null, profit: null }).difference).toBe(0);
    expect(lockedVsNow(lock, { revenue: 140000, profit: 50000 }).wouldPay).toBe(revenueBonus(140000, 120000, 180000, S));
  });
});

import { stretchPaysMost } from "./staff-bonus";

describe("the stretch pays the most, and the best month's own row shows its extra (Graeme, 4 Dec 2026)", () => {
  const S = stretchPaysMost(DEFAULT_BONUS_SCHEME);
  it("hitting the stretch pays the most it pays, and nothing climbs above it", () => {
    expect(revenueBonus(180000, 120000, 180000, S)).toBe(750);
    expect(revenueBonus(250000, 120000, 180000, S)).toBe(750);
    expect(revenueBonus(120000, 120000, 180000, S)).toBe(50);
  });
  it("the table stops at the stretch", () => {
    const ladder = bonusLadder(120000, 180000, S, false, null, 148021.37);
    expect(ladder.at(-1)).toMatchObject({ revenue: 180000, bonus: 950 });
  });
  it("a best month stored with pence still pays the extra on its own row", () => {
    const ladder = bonusLadder(120000, 180000, S, false, null, 148021.37);
    const row = ladder.find(r => r.revenue === 148021)!;
    expect(row.bonus).toBe(revenueBonus(148021, 120000, 180000, S) + 200);
    expect(recordExtra(148021, 120000, 148021.37, S)).toBe(200);
    expect(recordExtra(148020, 120000, 148021.37, S)).toBe(0);
  });
});

import { stretchOrDefault } from "./staff-bonus";

describe("a month with no stretch set uses the default (Graeme, 4 Dec 2026)", () => {
  it("£130,000 when none was set, the month's own when it was", () => {
    expect(stretchOrDefault(null, 110000)).toBe(130000);
    expect(stretchOrDefault(180000, 120000)).toBe(180000);
  });
  it("never under the minimum", () => {
    expect(stretchOrDefault(null, 140000)).toBe(140000);
  });
});
