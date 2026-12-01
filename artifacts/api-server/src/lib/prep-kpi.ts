/**
 * The prep KPI (Graeme, 1 Dec 2026: "use that data to build a really accurate
 * prep KPI") — the pure half. Objectives C and E.
 *
 * Same shape as the packing & wrapping room score (lib/room-kpi.ts):
 *
 *   earned hours = the STANDARD time for everything prepped that day
 *   ratio        = earned hours ÷ paid hours on the prep shifts (Planday
 *                  "Prep" + "Mixing Prep" by default — the whole shift, so
 *                  set-up and cleaning are in it)
 *   score        = ratio ÷ a typical day's ratio × 100%   (110 / 100 / 90 bands)
 *
 * The standards come from the silent prep timing (open → tick, cleaned of
 * breaks, pauses and overlaps — lib/prep-timing.ts). Each item's standard is
 *
 *   minutes = fixed + perUnit × amount        (amount in kg, or a count)
 *
 * fitted by least squares, so small jobs aren't judged by a per-kg rate built
 * for big ones (2.2 min for a little Dijon mustard is fine; it isn't "22 min a
 * kg"). Outlier sessions are trimmed first. Too few sessions → the item's
 * typical minutes per prep; never timed → the typical minutes of any prep.
 * Everything ticked earns its standard, opened first or not: the score is
 * about the work done, not the screen.
 *
 * The standards and the 100% line are set once and then kept fixed, so the
 * score shows real change (reset on the KPIs page).
 */
import { quantile } from "./prep-timing";

export type StandardKind = "kg" | "count" | "per_prep";

export interface PrepStandard {
  kind: StandardKind;
  /** Minutes every time it's prepped (set-up, getting it out, clean-up of the board). */
  fixedMinutes: number;
  /** Minutes per kg (kind kg) or per counted unit (kind count); 0 for per_prep. */
  perUnitMinutes: number;
  /** The counted unit ("pieces", "tins") for kind count. */
  countUnit: string | null;
  /** Timed sessions behind it. */
  sessions: number;
}

export interface StandardsSet {
  /** itemKey ("ingredient:12", "sub_recipe:4") → standard. */
  items: Record<string, PrepStandard>;
  /** Minutes for an item with no timing at all: the typical prep. */
  fallbackMinutes: number;
  /** 100% = this earned ÷ paid ratio (a typical day); null until set. */
  standardRatio: number | null;
  /** London date the standards were set. */
  setOn: string;
}

/** Fewer timed sessions than this and an item gets its typical minutes per prep instead of a fitted line. */
export const MIN_FIT_SESSIONS = 8;

const round = (n: number, dp = 3) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Least squares minutes = a + b × amount, with a ≥ 0 and b ≥ 0. */
export function fitLine(points: ReadonlyArray<{ minutes: number; amount: number }>): { fixed: number; perUnit: number } | null {
  const p = points.filter(x => x.amount > 0 && x.minutes > 0);
  if (p.length === 0) return null;
  const n = p.length;
  const mx = p.reduce((s, x) => s + x.amount, 0) / n;
  const my = p.reduce((s, x) => s + x.minutes, 0) / n;
  const sxx = p.reduce((s, x) => s + (x.amount - mx) ** 2, 0);
  const sxy = p.reduce((s, x) => s + (x.amount - mx) * (x.minutes - my), 0);
  let b = sxx > 0 ? sxy / sxx : 0;
  let a = my - b * mx;
  if (b < 0) { b = 0; a = my; }                          // bigger isn't slower: a flat time
  if (a < 0) {                                          // no fixed part: through zero
    a = 0;
    const sxx0 = p.reduce((s, x) => s + x.amount * x.amount, 0);
    b = sxx0 > 0 ? p.reduce((s, x) => s + x.amount * x.minutes, 0) / sxx0 : 0;
  }
  return { fixed: a, perUnit: b };
}

/** Fit, drop sessions whose time is far off the line (Tukey fences on the
 *  residuals), fit again. */
export function fitTrimmed(points: ReadonlyArray<{ minutes: number; amount: number }>): { fixed: number; perUnit: number; used: number } | null {
  const first = fitLine(points);
  if (!first) return null;
  const usable = points.filter(x => x.amount > 0 && x.minutes > 0);
  const resid = usable.map(x => x.minutes - (first.fixed + first.perUnit * x.amount));
  if (usable.length < 4) return { ...first, used: usable.length };
  const sorted = [...resid].sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;
  const kept = usable.filter((_, i) => resid[i] >= q1 - 1.5 * iqr && resid[i] <= q3 + 1.5 * iqr);
  const second = fitLine(kept);
  return second ? { ...second, used: kept.length } : { ...first, used: usable.length };
}

export interface TimedSession {
  itemKey: string;
  /** Cleaned minutes (lib/prep-timing.ts cleanSessions). */
  minutes: number;
  grams: number | null;
  count: number | null;
  countUnit: string | null;
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return quantile(s, 0.5);
};

/** One item's standard from its timed sessions. */
export function standardFor(sessions: ReadonlyArray<TimedSession>): PrepStandard | null {
  if (sessions.length === 0) return null;
  const weighed = sessions.filter(s => s.grams != null && s.grams > 0);
  const units = new Map<string, number>();
  for (const s of sessions) if (s.count != null && s.count > 0 && s.countUnit) units.set(s.countUnit, (units.get(s.countUnit) ?? 0) + 1);
  const unit = [...units].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const counted = unit ? sessions.filter(s => s.countUnit === unit && s.count != null && s.count > 0) : [];
  const byWeight = weighed.length >= counted.length;
  const pts = byWeight
    ? weighed.map(s => ({ minutes: s.minutes, amount: s.grams! / 1000 }))
    : counted.map(s => ({ minutes: s.minutes, amount: s.count! }));
  if (pts.length >= MIN_FIT_SESSIONS) {
    const fit = fitTrimmed(pts);
    if (fit) {
      return {
        kind: byWeight ? "kg" : "count",
        fixedMinutes: round(fit.fixed),
        perUnitMinutes: round(fit.perUnit),
        countUnit: byWeight ? null : unit,
        sessions: sessions.length,
      };
    }
  }
  return { kind: "per_prep", fixedMinutes: round(median(sessions.map(s => s.minutes))), perUnitMinutes: 0, countUnit: null, sessions: sessions.length };
}

/** Standards for every item timed, plus the typical prep for the rest. */
export function buildStandards(sessions: ReadonlyArray<TimedSession>, setOn: string): StandardsSet {
  const byItem = new Map<string, TimedSession[]>();
  for (const s of sessions) byItem.set(s.itemKey, [...(byItem.get(s.itemKey) ?? []), s]);
  const items: Record<string, PrepStandard> = {};
  for (const [key, list] of byItem) {
    const st = standardFor(list);
    if (st) items[key] = st;
  }
  return { items, fallbackMinutes: round(median(sessions.map(s => s.minutes)) || 5), standardRatio: null, setOn };
}

/** What one prep (a person's work on one item: its ticks added up) was. */
export interface PrepDone {
  itemKey: string;
  grams: number | null;
  count: number | null;
  countUnit: string | null;
}

/** Standard minutes for one prep. */
export function standardMinutes(p: PrepDone, set: Pick<StandardsSet, "items" | "fallbackMinutes">): { minutes: number; how: "fitted" | "per_prep" | "fallback" } {
  const st = set.items[p.itemKey];
  if (!st) return { minutes: set.fallbackMinutes, how: "fallback" };
  if (st.kind === "kg" && p.grams != null && p.grams > 0) return { minutes: st.fixedMinutes + st.perUnitMinutes * (p.grams / 1000), how: "fitted" };
  if (st.kind === "count" && p.count != null && p.count > 0 && p.countUnit === st.countUnit) return { minutes: st.fixedMinutes + st.perUnitMinutes * p.count, how: "fitted" };
  if (st.kind === "per_prep") return { minutes: st.fixedMinutes, how: "per_prep" };
  // Fitted, but this prep's amount is in another unit or missing: the line at
  // the item's typical amount isn't known here, so its fixed part plus one
  // typical prep's worth is too clever — use the fallback honestly.
  return { minutes: Math.max(st.fixedMinutes, set.fallbackMinutes), how: "fallback" };
}

export interface PrepEarned {
  earnedHours: number;
  preps: number;
  /** Preps scored on a fallback (no fitted standard for the item). */
  fallbackPreps: number;
}

export function earnedForDay(preps: ReadonlyArray<PrepDone>, set: Pick<StandardsSet, "items" | "fallbackMinutes">): PrepEarned {
  let minutes = 0;
  let fallbackPreps = 0;
  for (const p of preps) {
    const m = standardMinutes(p, set);
    minutes += m.minutes;
    if (m.how === "fallback") fallbackPreps++;
  }
  return { earnedHours: Math.round((minutes / 60) * 100) / 100, preps: preps.length, fallbackPreps };
}

/** Share of the day's prep (in standard hours) done by the prep team. */
export function teamShare(teamHours: number, helpHours: number): number | null {
  const total = teamHours + helpHours;
  return total > 0 ? teamHours / total : null;
}

/** Below this the day isn't scored: most of the prep was done by other
 *  stations (early November, before the Prep position was in steady use),
 *  so the prep shifts' hours say nothing about the prep. */
export const MIN_TEAM_SHARE_TO_SCORE = 0.5;
/** Only days the prep team clearly ran set the 100% line. */
export const MIN_TEAM_SHARE_TO_CALIBRATE = 0.75;

/** Earned ÷ paid; null with no paid hours. */
export function prepRatio(earnedHours: number, paidHours: number): number | null {
  return paidHours > 0 ? earnedHours / paidHours : null;
}

/** 100% = the median day's ratio (typical, not best). */
export function calibratePrepRatio(ratios: ReadonlyArray<number | null>, minDays = 5): number | null {
  const r = ratios.filter((x): x is number => x != null && x > 0).sort((a, b) => a - b);
  if (r.length < minDays) return null;
  return Math.round(quantile(r, 0.5) * 1000) / 1000;
}

/** "3 min + 2.1 min a kg" — for the standards list. */
export function describeStandard(st: PrepStandard): string {
  const m = (n: number) => (n >= 10 ? Math.round(n).toString() : n.toFixed(1).replace(/\.0$/, ""));
  if (st.kind === "per_prep") return `${m(st.fixedMinutes)} min a prep`;
  const per = st.kind === "kg" ? "a kg" : `a ${st.countUnit ?? "unit"}`;
  return st.fixedMinutes >= 0.05 ? `${m(st.fixedMinutes)} min + ${m(st.perUnitMinutes)} min ${per}` : `${m(st.perUnitMinutes)} min ${per}`;
}
