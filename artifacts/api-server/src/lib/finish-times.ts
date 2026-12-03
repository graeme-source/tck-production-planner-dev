/**
 * Finish times — the pure half of "what time will each station finish at the
 * standard rate?" (Graeme, 3 Dec 2026; Objective G). The rule itself is
 * @workspace/production-schedule finish-time.ts; this file shapes the facts
 * the founder's dashboard panel works from. services/finish-times.ts reads
 * the data.
 *
 * Independent of every KPI score and of shift hours on purpose: Graeme wants
 * one plain reading — "at the standard rate, we're due to finish at 3:15" —
 * to check against the day, before it is shown to the team.
 */
import type { FinishBreak } from "@workspace/production-schedule";
import type { StandardBreakConfig } from "./run-rate";

// ── Clean-down ──────────────────────────────────────────────────────────────

/** Minutes to clean a station down once its last batch is done, by station
 *  key. Graeme, 3 Dec 2026: 45 minutes on building, an hour on dough
 *  sheeting; prep varies too much to set one. Overridden by app_settings
 *  'finish_time_clean_down_minutes' (JSON, same shape). */
export const DEFAULT_CLEAN_DOWN_MINUTES: Readonly<Record<string, number>> = {
  building: 45,
  dough_sheeting: 60,
};

export const CLEAN_DOWN_SETTING = "finish_time_clean_down_minutes";

/** The saved clean-down minutes over the defaults; bad JSON or values keep the default. */
export function cleanDownMinutes(saved: string | null | undefined): Record<string, number> {
  const out: Record<string, number> = { ...DEFAULT_CLEAN_DOWN_MINUTES };
  if (!saved) return out;
  let parsed: unknown;
  try { parsed = JSON.parse(saved); } catch { return out; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 480) out[k] = v;
  }
  return out;
}

// ── Breaks ──────────────────────────────────────────────────────────────────

/** What a break costs the finish time: its standard length plus the restart
 *  allowance — the same deduction the run rate and the builders' target
 *  finish use (snack 15 + 7, lunch 35 + 7). */
function standardCost(id: string, ownMinutes: number, std: StandardBreakConfig): number {
  const length = id === "morning" ? std.morning.minutes : id === "lunch" ? std.lunch.minutes : ownMinutes;
  return Math.max(0, length) + Math.max(0, std.allowanceMinutes);
}

/** The building line's breaks not yet taken (the live schedule sees the line
 *  stop, so it knows), each at its standard cost. */
export function lineBreaksAhead(
  notTaken: ReadonlyArray<{ id: string; label: string; anchorMinutes: number; minutes: number }>,
  std: StandardBreakConfig,
): FinishBreak[] {
  return notTaken.map(b => ({ id: b.id, label: b.label, anchorMinutes: b.anchorMinutes, minutes: standardCost(b.id, b.minutes, std) }));
}

/** The day's two standard breaks at their usual times, for stations that
 *  can't see a break being taken (the packing room, prep): the panel counts
 *  the ones whose time hasn't come yet. */
export function standardDayBreaks(std: StandardBreakConfig): FinishBreak[] {
  return [
    { id: "morning", label: "Morning break", anchorMinutes: std.morning.anchorMinutes, minutes: standardCost("morning", 0, std) },
    { id: "lunch", label: "Lunch", anchorMinutes: std.lunch.anchorMinutes, minutes: standardCost("lunch", 0, std) },
  ];
}

// ── Station progress ────────────────────────────────────────────────────────

export interface StationCount { done: number; total: number; left: number }

/** Batches done and left at a station, capped per recipe so extra taps on
 *  one recipe can't hide batches still owed on another. */
export function stationCount(items: ReadonlyArray<{ target: number; done: number }>): StationCount {
  let done = 0;
  let total = 0;
  for (const it of items) {
    const target = Math.max(0, it.target || 0);
    total += target;
    done += Math.min(Math.max(0, it.done || 0), target);
  }
  return { done, total, left: total - done };
}

// ── Prep: the zoomed-out standard ───────────────────────────────────────────

export interface PrepHistoryDay {
  date: string;
  /** Calzone batches prepped for that day. */
  batches: number;
  /** Paid hours on the prep shifts. */
  paidHours: number;
  /** Standard hours of prep done by the prep team, and by other people helping. */
  teamHours: number;
  helpHours: number;
  /** Hours not final yet (shifts unapproved). */
  pending: boolean;
}

export interface TypicalPrepRate {
  /** Calzone batches one person preps in a paid hour, on a typical day. */
  batchesPerPaidHour: number;
  days: number;
}

/** Only days the prep team clearly ran count — the same line the prep KPI
 *  draws for its own 100% (lib/prep-kpi.ts MIN_TEAM_SHARE_TO_CALIBRATE). */
const MIN_TEAM_SHARE = 0.75;

/**
 * "One person preps about N batches in an hour" from recent days: total
 * batches ÷ total paid prep hours over the days the prep team did the prep
 * themselves. Total ÷ total, so a short day doesn't count the same as a big
 * one. Null on too little history.
 */
export function typicalPrepRate(days: ReadonlyArray<PrepHistoryDay>, minDays = 5): TypicalPrepRate | null {
  const usable = days.filter(d => {
    if (d.pending || !(d.batches > 0) || !(d.paidHours > 0)) return false;
    const all = d.teamHours + d.helpHours;
    return all > 0 && d.teamHours / all >= MIN_TEAM_SHARE;
  });
  if (usable.length < minDays) return null;
  const batches = usable.reduce((s, d) => s + d.batches, 0);
  const hours = usable.reduce((s, d) => s + d.paidHours, 0);
  if (!(hours > 0)) return null;
  return { batchesPerPaidHour: Math.round((batches / hours) * 100) / 100, days: usable.length };
}

// ── Prep: checking the estimate against what happened ───────────────────────

export interface PrepCheck {
  /** Days behind it. */
  days: number;
  /** Standard bench hours of the items the prep team ticked themselves —
   *  anything somebody else jumped in and did is left out — and the hours
   *  the prep team was paid over the same days. */
  teamBenchHours: number;
  paidHours: number;
  /** teamBenchHours ÷ paidHours: the share of a paid prep hour that is
   *  item time, on recent days. Paid hours for a job = its bench hours ÷ this. */
  ratio: number;
  /** How far the prep KPI's fixed 100% line would have been out over these
   *  days: +0.1 = the team took 10% longer than it said. Null with no line. */
  fixedLineBias: number | null;
  /** On a typical day, how far the recent ratio's estimate was from the paid
   *  hours (0.12 = 12% either way) — how much to trust one day's figure. */
  typicalMiss: number;
}

/**
 * The self-check (Graeme, 3 Dec 2026: "if we reliably go over that, we know
 * that something's going wrong, and we should re-evaluate"). For each recent
 * day: the standard time of the items the prep team did (who ticked what, so
 * a builder jumping in to do the basil takes the basil out of the prep
 * team's sum) against the hours the prep team was paid. Total ÷ total gives
 * the recent ratio the estimate uses, so it follows the kitchen as it
 * changes; the spread says how good one day's estimate is.
 */
export function prepCheck(days: ReadonlyArray<PrepHistoryDay>, fixedRatio: number | null | undefined, minDays = 5): PrepCheck | null {
  const usable = days.filter(d => !d.pending && d.paidHours > 0 && d.teamHours > 0);
  if (usable.length < minDays) return null;
  const bench = usable.reduce((s, d) => s + d.teamHours, 0);
  const paid = usable.reduce((s, d) => s + d.paidHours, 0);
  const ratio = bench / paid;
  if (!(ratio > 0)) return null;
  const misses = usable.map(d => Math.abs(d.teamHours / ratio - d.paidHours) / d.paidHours).sort((a, b) => a - b);
  const mid = Math.floor(misses.length / 2);
  const typicalMiss = misses.length % 2 ? misses[mid] : (misses[mid - 1] + misses[mid]) / 2;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    days: usable.length,
    teamBenchHours: r2(bench),
    paidHours: r2(paid),
    ratio: Math.round(ratio * 1000) / 1000,
    fixedLineBias: fixedRatio != null && fixedRatio > 0 ? r2(paid / (bench / fixedRatio) - 1) : null,
    typicalMiss: r2(typicalMiss),
  };
}
