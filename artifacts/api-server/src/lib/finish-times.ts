/**
 * Finish times — the pure half of "what time will each station finish?"
 * (Graeme, 3 Dec 2026; Objective G). The rule itself is
 * @workspace/production-schedule finish-time.ts; this file shapes the facts
 * the dashboard's tiles work from. services/finish-times.ts reads
 * the data.
 *
 * Independent of every KPI score and of shift hours on purpose: one plain
 * reading — "we're due to finish at 3:15" — to check against the day. (The
 * line's time runs at today's run rate; the packing room and prep at their
 * standards.)
 */
import type { FinishBreak } from "@workspace/production-schedule";
import type { StandardBreakConfig } from "./run-rate";

// ── Clean-down ──────────────────────────────────────────────────────────────

/** Minutes to clean a station down once its last batch is done, by station
 *  key. Graeme, 3 Dec 2026: 45 minutes on building; prep varies too much to
 *  set one. (Dough sheeting had an hour of its own, until he had the whole
 *  line — sheeting, building, ovens — show building's one time.) Overridden
 *  by app_settings 'finish_time_clean_down_minutes' (JSON, same shape). */
export const DEFAULT_CLEAN_DOWN_MINUTES: Readonly<Record<string, number>> = {
  building: 45,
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
 *  can't see a break being taken (the packing room, prep): the dashboard counts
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

/**
 * The prep day's standard. Graeme, 7 Dec 2026: "130 batches is definitely a
 * full day … we'd expect this to be somewhere around 4:00 or 3:30", and on
 * 3 Dec: "we can probably do 138 batches in 8 hours on a good day". So 130
 * batches is the 8-hour day, and three hours of every prep day are taken to
 * be the same whatever its size (the fit to 28 Oct to 4 Dec 2026: see
 * prepDayMinutes in @workspace/production-schedule).
 *
 * Two earlier versions were wrong. Hours built up from each item's timed
 * minutes said 18 hours for 85 batches. Then 110 batches in 8 hours for ONE
 * person, divided by the people on the rota, said 18:01 with the rota
 * unknown and 12:03 with two people on it, for the same 130 batches. The
 * item timings still only share the day between its tasks. Overridden by
 * app_settings 'finish_time_prep_standard' (JSON, same shape).
 */
export interface PrepStandard {
  /** Calzone batches that make a full prep day of `hours`. */
  batches: number;
  /** The same on a good day. */
  goodDayBatches: number;
  hours: number;
  /** Minutes of a prep day that don't depend on its size. */
  fixedMinutes: number;
}

export const DEFAULT_PREP_STANDARD: Readonly<PrepStandard> = { batches: 130, goodDayBatches: 138, hours: 8, fixedMinutes: 180 };

export const PREP_STANDARD_SETTING = "finish_time_prep_standard";

/** The saved prep standard over the default; bad JSON or values keep the default. */
export function prepStandard(saved: string | null | undefined): PrepStandard {
  const out: PrepStandard = { ...DEFAULT_PREP_STANDARD };
  if (!saved) return out;
  let parsed: unknown;
  try { parsed = JSON.parse(saved); } catch { return out; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  const take = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= max ? v : null);
  const p = parsed as Record<string, unknown>;
  out.batches = take(p.batches, 2000) ?? out.batches;
  out.hours = take(p.hours, 24) ?? out.hours;
  // A good day is never slower than a comfortable one.
  out.goodDayBatches = Math.max(out.batches, take(p.goodDayBatches, 2000) ?? out.goodDayBatches);
  const fixed = p.fixedMinutes;
  if (typeof fixed === "number" && Number.isFinite(fixed) && fixed >= 0) out.fixedMinutes = fixed;
  // The fixed part can't be longer than the day it is part of.
  out.fixedMinutes = Math.min(out.fixedMinutes, out.hours * 60);
  return out;
}
