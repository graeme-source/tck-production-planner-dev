/**
 * The monthly bonus scheme agreed for Tommy (Graeme, 27–29 Oct 2026), as
 * numbers the founder can tweak on The Business → Bonus calculator:
 *
 *   - Revenue = that month's sales after refunds (Month to Date on Numbers).
 *   - Under the minimum: nothing. At the minimum: `atMinimum` (£50). Then it
 *     climbs slowly and steeply near the top — atMinimum + (atStretch −
 *     atMinimum) × progress^curve, progress = how far from minimum to
 *     stretch (0–1) — to `atStretch` (£500) at that month's stretch.
 *   - Above stretch: + `perStep` (£50) for every full `step` (£5k), up to
 *     `maxBonus` (£750).
 *   - Profit protection: the bonus can never take that month's net operating
 *     profit below `profitFloorPct` (5%) of revenue — it's cut to whatever
 *     profit is left above that, or nothing.
 *
 * Pure — unit-tested.
 */

export interface BonusScheme {
  atMinimum: number;
  atStretch: number;
  /** 2 = the agreed "slow then steep" curve; 1 = a straight line. */
  curve: number;
  step: number;
  perStep: number;
  maxBonus: number;
  profitFloorPct: number;
  /** Employer NI on top of the bonus, for the cost line. */
  employerNiPct: number;
  /** The curve tops out at the best month so far when that's under the
   *  stretch (curveTop). Graeme's on/off switch, 2 Dec 2026; absent = on. */
  useBestMonth?: boolean;
  /** Fixed extra for a month that reaches the best month so far (Graeme,
   *  4 Dec 2026). Absent = DEFAULT_RECORD_BONUS. */
  recordBonus?: number;
}

export const DEFAULT_RECORD_BONUS = 200;

/** The stretch a month is worked out with when none was ever set for it
 *  (Graeme, 4 Dec 2026: the earlier months of the year "default to the
 *  default number, which is like 110 to 130"). Never under the minimum. */
export const DEFAULT_BONUS_STRETCH = 130_000;
export function stretchOrDefault(stretch: number | null | undefined, minimum: number): number {
  if (stretch != null && Number.isFinite(stretch) && stretch > 0) return stretch;
  return Math.max(DEFAULT_BONUS_STRETCH, minimum);
}

/**
 * The best-month extra (Graeme, 4 Dec 2026: "always do the same scale from
 * minimum to stretch, regardless of the best ever month. The best ever month
 * carries an additional on-top bonus… we pay an additional £200 on top of
 * that only when we hit that number"). A fixed amount on top of whatever the
 * normal scale pays, for a month at or above both the minimum and the best
 * month so far. This replaced bending the curve round the record (curveTop /
 * curvePastTop / climbUntil below), which now only re-works months locked
 * under those earlier rules.
 */
export function recordExtra(revenue: number, minimum: number, recordAt: number | null | undefined, s: Pick<BonusScheme, "recordBonus">): number {
  if (recordAt == null || !Number.isFinite(recordAt) || !(recordAt > 0)) return 0;
  // Whole pounds on both sides: the best month is stored with pence, and the
  // table's row for it is rounded — it showed "+£0" on its own row.
  if (!(minimum > 0) || !(revenue >= minimum) || !(Math.round(revenue) >= Math.round(recordAt))) return 0;
  return Math.max(0, Math.round(s.recordBonus ?? DEFAULT_RECORD_BONUS));
}

/** The best month the curve may top out at: none when the switch is off. */
/**
 * The scheme as it's worked out now (Graeme, 4 Dec 2026: "why does the
 * stretch target not max out the bonus?"). Hitting the stretch pays the most
 * it pays, and nothing climbs above it — the old "bonus at stretch, then an
 * extra per step up to the most" is gone. Only the best-month extra goes on
 * top. Locks store this scheme, so earlier locks keep their steps.
 */
export function stretchPaysMost(s: BonusScheme): BonusScheme {
  const most = Math.max(s.maxBonus, s.atStretch);
  return { ...s, atStretch: most, maxBonus: most, perStep: 0 };
}

export function bestMonthInPlay<T>(s: Pick<BonusScheme, "useBestMonth">, best: T | null | undefined): T | null {
  return s.useBestMonth === false ? null : best ?? null;
}

export const DEFAULT_BONUS_SCHEME: BonusScheme = {
  atMinimum: 50,
  atStretch: 500,
  curve: 2,
  step: 5000,
  perStep: 50,
  maxBonus: 750,
  profitFloorPct: 5,
  employerNiPct: 15,
};

/**
 * Where the curve tops out (Graeme, 29 Nov 2026): the stretch target, or the
 * best-ever month when that's lower — "the bonus structure the same up to the
 * best-ever month, as if we set the stretch target to the best-ever month",
 * so a big stretch target never makes a record month pay little. A best
 * month at or under the minimum changes nothing.
 *
 * Past a record that topped the curve, the SAME curve carries on (Graeme,
 * 2 Dec 2026: "when it goes past the record month, it still gets steeper
 * towards a higher ceiling") up to the most it pays — it used to switch to
 * the flat extra-per-step there, so the climb went shallow exactly when the
 * record was beaten. `curvePastTop` on revenueBonus/bonusFor. Past the real
 * stretch target it's still the extra per step.
 *
 * And it keeps paying all the way to the stretch (Graeme, 4 Dec 2026: "in
 * November it stops going up at 168,000, but we have a stretch of 180,000,
 * and I want that to keep paying up to the stretch target"). "The most it
 * ever pays" used to stop that climb early. Once the record is beaten the
 * climb now runs on to the real stretch target (`climbUntil`), where it
 * stops; the most-it-pays figure only holds it back when it's the higher of
 * the two. Never before the record — up to there nothing changes.
 */
export function curveTop(minimum: number, stretch: number, bestMonth: number | null | undefined): number {
  if (bestMonth == null || !Number.isFinite(bestMonth)) return stretch;
  return bestMonth > minimum && bestMonth < stretch ? Math.round(bestMonth) : stretch;
}

/** The bonus the revenue earns, before the profit check (whole pounds). */
export function revenueBonus(
  revenue: number, minimum: number, stretch: number, s: BonusScheme, curvePastTop = false,
  /** The real stretch target, when `stretch` is a record that topped the
   *  curve: past the record the climb runs on to here (4 Dec 2026). */
  climbUntil?: number | null,
): number {
  if (!(revenue >= minimum) || !(minimum > 0)) return 0;
  if (curvePastTop && stretch > minimum && revenue >= stretch) {
    const onCurve = (r: number) => s.atMinimum + (s.atStretch - s.atMinimum) * Math.pow((r - minimum) / (stretch - minimum), Math.max(0.1, s.curve));
    const cap = Math.max(s.maxBonus, s.atStretch);
    const ceiling = climbUntil != null && climbUntil > stretch ? Math.max(cap, onCurve(climbUntil)) : cap;
    return Math.round(Math.min(ceiling, Math.max(s.atStretch, onCurve(revenue))));
  }
  if (stretch <= minimum || revenue >= stretch) {
    const top = Math.max(stretch, minimum);
    const steps = s.step > 0 ? Math.floor((revenue - top) / s.step) : 0;
    return Math.round(Math.min(Math.max(s.maxBonus, s.atStretch), s.atStretch + steps * s.perStep));
  }
  const progress = (revenue - minimum) / (stretch - minimum);
  return Math.round(s.atMinimum + (s.atStretch - s.atMinimum) * Math.pow(progress, Math.max(0.1, s.curve)));
}

export interface BonusResult {
  /** 0–1 from minimum to stretch (1 at or above stretch). */
  progress: number;
  revenueBonus: number;
  /** Profit kept no matter what: floor% of revenue. */
  profitFloor: number;
  /** Profit above the floor — the most the bonus can be. */
  room: number;
  paid: number;
  /** Bonus + employer NI. */
  cost: number;
  /** Why the paid figure is what it is, in plain words. */
  reason: "below-minimum" | "full" | "cut-by-profit" | "no-profit-room";
}

export function bonusFor(input: {
  revenue: number; profit: number; minimum: number; stretch: number;
  /** `stretch` here is a record month that topped the curve: carry the curve on past it. */
  curvePastTop?: boolean;
  /** …all the way to the real stretch target (revenueBonus climbUntil). */
  climbUntil?: number | null;
  /** The best month so far: reaching it adds the fixed extra (recordExtra). */
  recordAt?: number | null;
}, s: BonusScheme): BonusResult {
  const { revenue, profit, minimum, stretch } = input;
  const earned = revenueBonus(revenue, minimum, stretch, s, input.curvePastTop, input.climbUntil) + recordExtra(revenue, minimum, input.recordAt, s);
  const progress = revenue < minimum ? 0 : stretch <= minimum ? 1 : Math.min(1, (revenue - minimum) / (stretch - minimum));
  const profitFloor = Math.round(Math.max(0, revenue) * s.profitFloorPct) / 100;
  const room = Math.max(0, Math.floor(profit - profitFloor));
  const paid = Math.min(earned, room);
  return {
    progress,
    revenueBonus: earned,
    profitFloor,
    room,
    paid,
    cost: Math.round(paid * (1 + s.employerNiPct / 100)),
    reason: earned === 0 ? "below-minimum" : paid === earned ? "full" : paid > 0 ? "cut-by-profit" : "no-profit-room",
  };
}

/** What's been typed for a month (routes/staff-bonus.ts MonthEntry). */
export interface BonusMonthEntry {
  profit: number | null;
  revenueOverride: number | null;
  /** Set once the month's bonus is locked in. */
  lock?: BonusLock | null;
}

/** Finished months (before `thisMonth`) with no net operating profit: none
 *  typed, and none from QuickBooks. Oldest first. */
export function monthsAwaitingProfit(
  months: readonly string[],
  thisMonth: string,
  entries: Readonly<Record<string, BonusMonthEntry | undefined>>,
  qboProfits: Readonly<Record<string, number | null | undefined>> = {},
): string[] {
  return months.filter(m => m < thisMonth && entries[m]?.profit == null && qboProfits[m] == null).sort();
}

/** A typed figure if there is one, else the worked-out or QuickBooks figure.
 *  null = neither yet. Used for both revenue and profit. */
export function bonusRevenue(worked: number | null | undefined, typed: number | null | undefined): number | null {
  if (typed != null && Number.isFinite(typed)) return typed;
  return worked != null && Number.isFinite(worked) ? worked : null;
}

/** Revenue points for the "what it pays" table: the minimum, quarters to
 *  stretch, then each step above stretch until the cap. */
export function bonusLadder(minimum: number, stretch: number, s: BonusScheme, curvePastTop = false, climbUntil?: number | null, recordAt?: number | null): Array<{ revenue: number; bonus: number; profitNeeded: number }> {
  const points: number[] = [];
  if (stretch > minimum) for (const f of [0, 0.25, 0.5, 0.75, 1]) points.push(Math.round(minimum + (stretch - minimum) * f));
  else points.push(minimum);
  const top = Math.max(stretch, minimum);
  // Past a record the climb runs to the real stretch: show that point exactly.
  const until = curvePastTop && climbUntil != null && climbUntil > top ? climbUntil : null;
  const most = until != null ? revenueBonus(until, minimum, stretch, s, curvePastTop, climbUntil) : Math.max(s.maxBonus, s.atStretch);
  for (let r = top + s.step; s.step > 0 && (s.perStep > 0 || until != null) && points.length < 14; r += s.step) {
    if (until != null && r >= until) { points.push(until); break; }
    points.push(r);
    if (revenueBonus(r, minimum, stretch, s, curvePastTop, climbUntil) >= most) break;
  }
  // The best month gets its own row, wherever it falls, so the extra shows.
  if (recordAt != null && Number.isFinite(recordAt) && recordAt > minimum && !points.includes(Math.round(recordAt))) {
    points.push(Math.round(recordAt));
    points.sort((a, b) => a - b);
  }
  return points.map(revenue => {
    const bonus = revenueBonus(revenue, minimum, stretch, s, curvePastTop, climbUntil) + recordExtra(revenue, minimum, recordAt, s);
    return { revenue, bonus, profitNeeded: Math.ceil(revenue * s.profitFloorPct / 100 + bonus) };
  });
}

/**
 * "Fix the bonus and lock it in" (Graeme, 29 Nov 2026). What was decided for
 * a finished month, kept as it stood — figures, targets and the scheme — so
 * later changes to QuickBooks or refunds never change what was paid. The
 * page shows the latest figures beside it: "actual profit is this, but we
 * paid this".
 */
export interface BonusLockFigures {
  revenue: number;
  profit: number;
  profitSource: "quickbooks" | "typed";
  minimum: number;
  stretch: number;
  curveTop: number;
  bestMonth: { month: string; revenue: number } | null;
  /** "curve": locked under the 2 Dec 2026 rule — the curve carries on past
   *  the record, up to the most it pays. "curve-to-stretch": the 4 Dec 2026
   *  rule — it carries on to the stretch target. Absent on earlier locks,
   *  which keep the extra per step. A lock keeps the rule it was made under. */
  /** "bonus": the 4 Dec 2026 rule that replaced both — the normal scale to
   *  the stretch, plus the scheme's fixed extra at `bestMonth`. */
  pastRecord?: "curve" | "curve-to-stretch" | "bonus";
  scheme: BonusScheme;
  revenueBonus: number;
  paid: number;
  cost: number;
}
export interface BonusLock extends BonusLockFigures { lockedAt: string }

/** Just the scheme's own numbers, so a lock never carries stray fields. */
export function schemeNumbers(s: BonusScheme): BonusScheme {
  return {
    atMinimum: s.atMinimum, atStretch: s.atStretch, curve: s.curve, step: s.step, perStep: s.perStep,
    maxBonus: s.maxBonus, profitFloorPct: s.profitFloorPct, employerNiPct: s.employerNiPct,
    ...(s.recordBonus != null ? { recordBonus: s.recordBonus } : {}),
  };
}

export function lockFigures(input: {
  revenue: number; profit: number; profitSource: "quickbooks" | "typed";
  minimum: number; stretch: number; bestMonth: { month: string; revenue: number } | null;
}, scheme: BonusScheme): BonusLockFigures {
  const best = input.bestMonth ?? null;
  const locked = { ...scheme, recordBonus: scheme.recordBonus ?? DEFAULT_RECORD_BONUS };
  const r = bonusFor({ revenue: input.revenue, profit: input.profit, minimum: input.minimum, stretch: input.stretch, recordAt: best?.revenue }, locked);
  return {
    revenue: input.revenue, profit: input.profit, profitSource: input.profitSource,
    minimum: input.minimum, stretch: input.stretch, curveTop: input.stretch,
    bestMonth: best,
    ...(best ? { pastRecord: "bonus" as const } : {}),
    scheme: schemeNumbers(locked), revenueBonus: r.revenueBonus, paid: r.paid, cost: r.cost,
  };
}

/**
 * The locked bonus against today's figures, worked out with the scheme and
 * targets AS LOCKED — so the only thing that can differ is the figures.
 * A missing figure today (QuickBooks down) falls back to the locked one.
 * difference > 0: today's figures would pay more (we underpaid).
 */
export function lockedVsNow(lock: BonusLockFigures, now: { revenue: number | null; profit: number | null }) {
  const revenueNow = now.revenue ?? lock.revenue;
  const profitNow = now.profit ?? lock.profit;
  const wouldPay = (lock.pastRecord === "bonus"
    ? bonusFor({ revenue: revenueNow, profit: profitNow, minimum: lock.minimum, stretch: lock.stretch, recordAt: lock.bestMonth?.revenue }, lock.scheme)
    : bonusFor({
        revenue: revenueNow, profit: profitNow, minimum: lock.minimum, stretch: lock.curveTop,
        curvePastTop: lock.pastRecord != null, climbUntil: lock.pastRecord === "curve-to-stretch" ? lock.stretch : null,
      }, lock.scheme)).paid;
  return {
    revenueNow,
    profitNow,
    revenueChange: Math.round(revenueNow - lock.revenue),
    profitChange: Math.round(profitNow - lock.profit),
    wouldPay,
    difference: wouldPay - lock.paid,
  };
}
