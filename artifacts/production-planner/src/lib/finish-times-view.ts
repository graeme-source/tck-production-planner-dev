// ── Finish times: the "Est. finish" on the dashboard's tiles ───────────────
//
// "It basically just tells us what time we will finish if we go at the
// standard rate" (Graeme, 3 Dec 2026; Objective G). One time per station,
// shown small on its own Core Production tile — "I just need a little
// estimated finish time on the actual relevant dashboard items, not a new
// panel" — with the working kept to the tile's tooltip:
//
//   left ÷ the standard rate, from now, plus the breaks still to come,
//   plus the clean-down where the station has one
//
// Nothing here looks at shift hours or any KPI score. The rule is
// @workspace/production-schedule finish-time.ts; the facts come from
// GET /api/finish-times/today. Pure.
import { breaksStillAhead, finishFrom, formatClock, formatDuration, minutesAtRate, type FinishBreak } from "@workspace/production-schedule";
import type { PrepStandards, PrepWork } from "./prep-work-left";

// ── Facts (GET /api/finish-times/today) ─────────────────────────────────────

export interface StationCount { done: number; total: number; left: number }

export interface FinishTimesFacts {
  date: string;
  nowMinutes: number;
  dayBreaks: FinishBreak[];
  cleanDownMinutes: Record<string, number>;
  line: {
    planId: number;
    started: boolean;
    clockMinutes: number;
    standardPerHour: number;
    todayPerHour: number | null;
    building: StationCount;
    doughSheeting: StationCount;
    breaksAhead: FinishBreak[];
  } | null;
  room: {
    wrappingPerHour: number;
    packingPerHour: number;
    todayWrappingPerHour: number | null;
    todayPackingPerHour: number | null;
  } | null;
  prep: {
    /** Graeme's standard: one person comfortably preps `batches` in `hours`
     *  (`goodDayBatches` on a good day). */
    standard: { batches: number; goodDayBatches: number; hours: number };
    /** Item timings — only to share the day between its tasks. */
    standards: PrepStandards;
    people: number | null;
  } | null;
  problems: string[];
}

// ── One tile's time ─────────────────────────────────────────────────────────

export interface TileFinish {
  /** Minutes since midnight. */
  minutes: number;
  /** "16:01" */
  time: string;
  /** How it was worked out, in a line — the tile's tooltip. */
  detail: string;
}

export type FinishTileKey = "prep" | "packing" | "wrapping" | "dough_sheeting" | "building";

export const NO_TILE_FINISHES: Record<FinishTileKey, TileFinish | null> = {
  prep: null, packing: null, wrapping: null, dough_sheeting: null, building: null,
};

const rate = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const tile = (minutes: number, detail: string): TileFinish => ({ minutes, time: formatClock(minutes), detail });
const withBreaks = (labels: string[]) => (labels.length ? `, ${labels.join(" and ").toLowerCase()} still to come` : "");

/** Work left at a rate from `clock`, with breaks and any clean-down. Null
 *  when there's nothing planned, nothing left, or no rate to time it with. */
function stationFinish(
  count: StationCount, unit: string, perHour: number | null | undefined,
  clockMinutes: number, breaks: readonly FinishBreak[], cleanDown: number | undefined,
): TileFinish | null {
  if (!(count.total > 0) || !(count.left > 0)) return null;
  const work = minutesAtRate(count.left, perHour);
  if (work == null) return null;
  const f = finishFrom({ clockMinutes, workMinutes: work, breaks });
  if (!f) return null;
  const clean = cleanDown != null && cleanDown > 0 ? cleanDown : 0;
  const detail = `${count.left} ${unit} left at ${rate(perHour!)} an hour: done ${formatClock(f.finishMinutes)}`
    + withBreaks(f.breaksAdded.map(b => b.label))
    + (clean ? `, cleaned down ${formatClock(f.finishMinutes + clean)} (${clean} min)` : "");
  return tile(f.finishMinutes + clean, detail);
}

export interface RoomCounts {
  packsWrapped: number | null;
  packsTotal: number | null;
  ordersPacked: number | null;
  ordersTotal: number | null;
}

const countOf = (done: number | null, total: number | null): StationCount | null =>
  done == null || total == null ? null : { done, total, left: Math.max(0, total - done) };

// ── Prep ────────────────────────────────────────────────────────────────────

export interface PrepReading {
  batches: number;
  /** One person's hours for the whole prep at the standard, in minutes. */
  totalPersonMinutes: number;
  /** The same on a good day. */
  goodDayPersonMinutes: number;
  /** What's still to do: the whole, less the share of it already ticked
   *  (shared by what each task takes, so the raw meat counts for more than
   *  the basil). */
  leftPersonMinutes: number;
  people: number;
  peopleKnown: boolean;
  finish: TileFinish | null;
}

/**
 * Prep at Graeme's standard: batches ÷ (110 batches in 8 hours) is the day
 * for one person. The item timings never set the day's length (that came out
 * at 18 hours for an 85-batch day); they only say what share of it is left.
 */
export function prepReading(facts: FinishTimesFacts, work: PrepWork | null, batches: number): PrepReading | null {
  const p = facts.prep;
  if (!p || !(batches > 0) || !(p.standard.batches > 0) || !(p.standard.hours > 0)) return null;
  const total = (batches / p.standard.batches) * p.standard.hours * 60;
  const goodDay = (batches / Math.max(p.standard.batches, p.standard.goodDayBatches)) * p.standard.hours * 60;
  const leftShare = !work ? 1
    : work.totalMinutes > 0 ? Math.min(1, Math.max(0, work.leftMinutes / work.totalMinutes))
    : work.tasks > 0 ? work.tasksLeft / work.tasks : 1;
  const left = total * leftShare;
  const people = p.people != null && p.people > 0 ? p.people : 1;
  const f = left > 0 ? finishFrom({
    clockMinutes: facts.nowMinutes,
    workMinutes: left / people,
    breaks: breaksStillAhead(facts.dayBreaks, facts.nowMinutes),
  }) : null;
  const std = `${rate(p.standard.batches)} batches in ${rate(p.standard.hours)} hours`;
  return {
    batches,
    totalPersonMinutes: total,
    goodDayPersonMinutes: goodDay,
    leftPersonMinutes: left,
    people,
    peopleKnown: p.people != null && p.people > 0,
    finish: f ? tile(f.finishMinutes,
      `${batches} batches is ${formatDuration(total)} for one person (${std}; ${formatDuration(goodDay)} on a good day). `
      + `${formatDuration(left)} left, ${people === 1 ? "one person" : `${people} people`} on prep`
      + withBreaks(f.breaksAdded.map(b => b.label)) + ".") : null,
  };
}

// ── All the tiles ───────────────────────────────────────────────────────────

/** The estimated finish for each tile that has one. A tile with nothing
 *  planned, nothing left, or no way of timing it gets none. */
export function tileFinishTimes(
  facts: FinishTimesFacts, counts: RoomCounts, prep: { work: PrepWork | null; batches: number } | null,
): Record<FinishTileKey, TileFinish | null> {
  const out = { ...NO_TILE_FINISHES };
  const l = facts.line;
  if (l) {
    out.building = stationFinish(l.building, "batches", l.standardPerHour, l.clockMinutes, l.breaksAhead, facts.cleanDownMinutes.building);
    out.dough_sheeting = stationFinish(l.doughSheeting, "batches", l.standardPerHour, l.clockMinutes, l.breaksAhead, facts.cleanDownMinutes.dough_sheeting);
  }
  const r = facts.room;
  if (r) {
    // The room has no signal like the line's: a break whose time hasn't come is still to come.
    const breaks = breaksStillAhead(facts.dayBreaks, facts.nowMinutes);
    const packs = countOf(counts.packsWrapped, counts.packsTotal);
    const orders = countOf(counts.ordersPacked, counts.ordersTotal);
    if (orders) out.packing = stationFinish(orders, "orders", r.packingPerHour, facts.nowMinutes, breaks, facts.cleanDownMinutes.packing);
    if (packs) {
      const wrap = stationFinish(packs, "packs", r.wrappingPerHour, facts.nowMinutes, breaks, facts.cleanDownMinutes.wrapping);
      // Wrapping can't finish before the line has built its last batch.
      const lastBuilt = l && l.building.left > 0
        ? finishFrom({ clockMinutes: l.clockMinutes, workMinutes: minutesAtRate(l.building.left, l.standardPerHour) ?? NaN, breaks: l.breaksAhead })
        : null;
      out.wrapping = wrap && lastBuilt && lastBuilt.finishMinutes > wrap.minutes
        ? tile(lastBuilt.finishMinutes, `${wrap.detail} — but the line's last batch isn't built until ${formatClock(lastBuilt.finishMinutes)}`)
        : wrap;
    }
  }
  if (prep) out.prep = prepReading(facts, prep.work, prep.batches)?.finish ?? null;
  return out;
}
