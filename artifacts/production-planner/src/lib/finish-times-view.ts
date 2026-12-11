// ── Finish times: the "Est. finish" on the dashboard's tiles ───────────────
//
// What time each station is due to finish (Graeme, 3 Dec 2026; Objective G),
// shown small on its own Core Production tile — "I just need a little
// estimated finish time on the actual relevant dashboard items, not a new
// panel" — with the working kept to the tile's tooltip:
//
//   left ÷ the rate, from now, plus the breaks still to come,
//   plus the clean-down where the station has one
//
// Packing and wrapping are ONE time too, shown on both tiles — "This is one
// shift: it's packing and wrapping … They both pack, and then they both
// wrap": the orders left, then the packs left, plus the deliveries still due
// in, at the room's standards.
//
// The production line is ONE time, shown on Sheeting, Building and Ovens
// alike — "they pretty much will finish at the same time. We'll just do
// building as the measurement" — and it runs at TODAY's run rate, not the
// standard: "do it based on whatever the run rate is today, and then apply
// that run rate to the rest of the batches". The standard only stands in
// until today's rate can be measured.
//
// Nothing here looks at shift hours or any KPI score. The rule is
// @workspace/production-schedule finish-time.ts; the facts come from
// GET /api/finish-times/today. Pure.
import { breaksStillAhead, finishFrom, formatClock, formatDuration, minutesAtRate, prepDayMinutes, type FinishBreak } from "@workspace/production-schedule";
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
    breaksAhead: FinishBreak[];
  } | null;
  room: {
    wrappingPerHour: number;
    packingPerHour: number;
    todayWrappingPerHour: number | null;
    todayPackingPerHour: number | null;
    /** Goods-in is the room's work too: minutes a delivery, and a line on it. */
    deliveryMinutes?: number;
    lineMinutes?: number;
    /** Booked for today and not yet received. */
    deliveriesLeft?: number;
    deliveryLinesLeft?: number;
    /** The team has closed the packing and wrapping shift down for today. */
    closedDown?: boolean;
  } | null;
  prep: {
    /** The prep day's standard: `batches` is a full day of `hours`
     *  (`goodDayBatches` on a good day), `fixedMinutes` of it the same
     *  whatever the day's size. */
    standard: { batches: number; goodDayBatches: number; hours: number; fixedMinutes?: number };
    /** Item timings — only to share the day between its tasks. */
    standards: PrepStandards;
    people: number | null;
  } | null;
  /** Today's morning estimates still to be kept (hooks/use-finish-times.ts
   *  sends the dashboard's totals for the missing stations). */
  morningRecord?: { open: boolean; missing: string[] };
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
  /** "14:56" — when the work itself is done, where a clean-down follows it
   *  (Graeme, 11 Dec 2026: 14 batches left read as an hour and a half
   *  because the 45-minute clean-down was inside the one time). The tile
   *  then shows both: "Est. finish 14:56", and under it "Clean down by 15:41". */
  workDone?: string;
}

/** A finished station: when it really finished against the morning's
 *  prediction (Graeme, 3 Dec 2026: "what time we did actually finish and
 *  what the prediction was at the start of the day … did we finish early,
 *  did we finish late"). Nothing else — no working, no tooltip. */
export interface TileFinished {
  /** "15:12" */
  finished: string;
  /** "15:30"; null when no prediction was kept this morning. */
  predicted: string | null;
  /** "18m early", "12m late", "On time"; null without a prediction. */
  difference: string | null;
  tone: "early" | "late" | "on-time" | null;
}

/** What a tile shows under its number: the estimate while there's work
 *  left, the result once it's finished. */
export type TileTime = TileFinish | TileFinished;
export const isFinished = (t: TileTime | null | undefined): t is TileFinished => t != null && "finished" in t;

export type FinishTileKey = "prep" | "packing" | "wrapping" | "dough_sheeting" | "building" | "ovens";

/** The stations the morning's record is kept for. "room" is the packing and
 *  wrapping shift. */
export type FinishStation = "line" | "room" | "prep";

/** Which record each tile reads: the line's one time on all three of its
 *  tiles, the room's on both of its. */
export const TILE_STATION: Record<FinishTileKey, FinishStation> = {
  prep: "prep", packing: "room", wrapping: "room", dough_sheeting: "line", building: "line", ovens: "line",
};

/** Within this many minutes of the prediction reads as on time (the KPI report's own line). */
export const ON_TIME_WITHIN_MINUTES = 5;

/** The finished line for a tile; null until the station's last tap is known. */
export function tileFinished(f: { actualMinutes: number | null; predictedMinutes: number | null } | null | undefined): TileFinished | null {
  if (!f || f.actualMinutes == null) return null;
  const finished = formatClock(f.actualMinutes);
  if (f.predictedMinutes == null) return { finished, predicted: null, difference: null, tone: null };
  const diff = Math.round(f.actualMinutes - f.predictedMinutes);
  const tone = diff > ON_TIME_WITHIN_MINUTES ? "late" : diff < -ON_TIME_WITHIN_MINUTES ? "early" : "on-time";
  return {
    finished,
    predicted: formatClock(f.predictedMinutes),
    difference: tone === "on-time" ? "On time" : `${formatDuration(Math.abs(diff))} ${tone}`,
    tone,
  };
}

/** The stations with all of today's work done, from the dashboard's own counts. */
export function finishedStations(facts: FinishTimesFacts, counts: RoomCounts, prepWork: { tasks: number; tasksLeft: number } | null): FinishStation[] {
  const done = (c: StationCount | null) => c != null && c.total > 0 && c.left === 0;
  const out: FinishStation[] = [];
  if (facts.line && done(facts.line.building)) out.push("line");
  // The room: closed down for the day, or every order packed and every pack wrapped.
  const orders = countOf(counts.ordersPacked, counts.ordersTotal);
  const packs = countOf(counts.packsWrapped, counts.packsTotal);
  const allDone = orders != null && packs != null && orders.total + packs.total > 0 && orders.left === 0 && packs.left === 0;
  if (facts.room?.closedDown || allDone) out.push("room");
  if (prepWork && prepWork.tasks > 0 && prepWork.tasksLeft === 0) out.push("prep");
  return out;
}

export const NO_TILE_FINISHES: Record<FinishTileKey, TileFinish | null> = {
  prep: null, packing: null, wrapping: null, dough_sheeting: null, building: null, ovens: null,
};

const rate = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const tile = (minutes: number, detail: string): TileFinish => ({ minutes, time: formatClock(minutes), detail });
const withBreaks = (labels: string[]) => (labels.length ? `, ${labels.join(" and ").toLowerCase()} still to come` : "");

/** Work left at a rate from `clock`, with breaks and any clean-down. Null
 *  when there's nothing planned, nothing left, or no rate to time it with. */
function stationFinish(
  count: StationCount, unit: string, perHour: number | null | undefined,
  clockMinutes: number, breaks: readonly FinishBreak[], cleanDown: number | undefined,
  rateNote = "",
): TileFinish | null {
  if (!(count.total > 0) || !(count.left > 0)) return null;
  const work = minutesAtRate(count.left, perHour);
  if (work == null) return null;
  const f = finishFrom({ clockMinutes, workMinutes: work, breaks });
  if (!f) return null;
  const clean = cleanDown != null && cleanDown > 0 ? cleanDown : 0;
  const detail = `${count.left} ${unit} left at ${rate(perHour!)} an hour${rateNote}: done ${formatClock(f.finishMinutes)}`
    + withBreaks(f.breaksAdded.map(b => b.label))
    + (clean ? `, cleaned down ${formatClock(f.finishMinutes + clean)} (${clean} min)` : "");
  return clean ? { ...tile(f.finishMinutes + clean, detail), workDone: formatClock(f.finishMinutes) } : tile(f.finishMinutes + clean, detail);
}

export interface RoomCounts {
  packsWrapped: number | null;
  packsTotal: number | null;
  ordersPacked: number | null;
  ordersTotal: number | null;
}

// ── The production line ─────────────────────────────────────────────────────

type Line = NonNullable<FinishTimesFacts["line"]>;

/** The rate the rest of the line's day is timed at: today's run rate once it
 *  can be measured, the standard until then. */
function lineRate(l: Line): { perHour: number; note: string } {
  return l.todayPerHour != null && l.todayPerHour > 0
    ? { perHour: l.todayPerHour, note: " (today's run rate)" }
    : { perHour: l.standardPerHour, note: " (the standard, until today's run rate is in)" };
}

/** The line's one finish time: the batches still to build at today's run
 *  rate, the breaks it hasn't taken, then building's clean-down. */
function lineFinish(facts: FinishTimesFacts): TileFinish | null {
  const l = facts.line;
  if (!l) return null;
  const r = lineRate(l);
  return stationFinish(l.building, "batches", r.perHour, l.clockMinutes, l.breaksAhead, facts.cleanDownMinutes.building, r.note);
}

const countOf = (done: number | null, total: number | null): StationCount | null =>
  done == null || total == null ? null : { done, total, left: Math.max(0, total - done) };

// ── The packing and wrapping shift ──────────────────────────────────────────

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The room's one finish time: the orders still to pack, then the packs still
 * to wrap, plus the deliveries still due in — and never before the line has
 * built its last batch, whose packs are the last to wrap. Null until both
 * counts are in, and once there's nothing left to pack or wrap.
 */
function roomFinish(facts: FinishTimesFacts, counts: RoomCounts): TileFinish | null {
  const r = facts.room;
  const orders = countOf(counts.ordersPacked, counts.ordersTotal);
  const packs = countOf(counts.packsWrapped, counts.packsTotal);
  if (!r || !orders || !packs || orders.left + packs.left <= 0) return null;
  const packing = orders.left > 0 ? minutesAtRate(orders.left, r.packingPerHour) : 0;
  const wrapping = packs.left > 0 ? minutesAtRate(packs.left, r.wrappingPerHour) : 0;
  if (packing == null || wrapping == null) return null;
  const deliveries = Math.max(0, r.deliveriesLeft ?? 0);
  const goodsIn = deliveries * Math.max(0, r.deliveryMinutes ?? 0) + Math.max(0, r.deliveryLinesLeft ?? 0) * Math.max(0, r.lineMinutes ?? 0);
  // The room has no signal like the line's: a break whose time hasn't come is still to come.
  const f = finishFrom({ clockMinutes: facts.nowMinutes, workMinutes: packing + wrapping + goodsIn, breaks: breaksStillAhead(facts.dayBreaks, facts.nowMinutes) });
  if (!f) return null;
  const left = [
    orders.left > 0 ? `${plural(orders.left, "order", "orders")} to pack at ${rate(r.packingPerHour)} an hour` : null,
    packs.left > 0 ? `${plural(packs.left, "pack", "packs")} to wrap at ${rate(r.wrappingPerHour)} an hour` : null,
    deliveries > 0 ? `${plural(deliveries, "delivery", "deliveries")} still due in (${formatDuration(goodsIn)})` : null,
  ].filter(Boolean).join(", ");
  const detail = `${left}: done ${formatClock(f.finishMinutes)}${withBreaks(f.breaksAdded.map(b => b.label))}`;
  const l = facts.line;
  const lastBuilt = packs.left > 0 && l && l.building.left > 0
    ? finishFrom({ clockMinutes: l.clockMinutes, workMinutes: minutesAtRate(l.building.left, lineRate(l).perHour) ?? NaN, breaks: l.breaksAhead })
    : null;
  return lastBuilt && lastBuilt.finishMinutes > f.finishMinutes
    ? tile(lastBuilt.finishMinutes, `${detail} — but the line's last batch isn't built until ${formatClock(lastBuilt.finishMinutes)}`)
    : tile(f.finishMinutes, detail);
}

// ── Prep ────────────────────────────────────────────────────────────────────

export interface PrepReading {
  batches: number;
  /** The whole prep day at the standard, in working minutes. */
  totalMinutes: number;
  /** The same on a good day. */
  goodDayMinutes: number;
  /** What's still to do: the whole, less the share of it already ticked
   *  (shared by what each task takes, so the raw meat counts for more than
   *  the basil). */
  leftMinutes: number;
  finish: TileFinish | null;
}

/**
 * Prep against the day's standard (prepDayMinutes): 130 batches is a full
 * 8-hour day. The item timings never set the day's length (that came out at
 * 18 hours for an 85-batch day); they only say what share of it is left.
 * The people on the rota don't shorten it either (7 Dec 2026: two on the
 * rota showed 12:03 for a 130-batch day that finishes about 15:30).
 */
export function prepReading(facts: FinishTimesFacts, work: PrepWork | null, batches: number): PrepReading | null {
  const p = facts.prep;
  if (!p || !(batches > 0)) return null;
  const total = prepDayMinutes(batches, p.standard);
  const goodDay = prepDayMinutes(batches, { ...p.standard, batches: Math.max(p.standard.batches, p.standard.goodDayBatches) });
  if (total == null || goodDay == null) return null;
  const leftShare = !work ? 1
    : work.totalMinutes > 0 ? Math.min(1, Math.max(0, work.leftMinutes / work.totalMinutes))
    : work.tasks > 0 ? work.tasksLeft / work.tasks : 1;
  const left = total * leftShare;
  const f = left > 0 ? finishFrom({
    clockMinutes: facts.nowMinutes,
    workMinutes: left,
    breaks: breaksStillAhead(facts.dayBreaks, facts.nowMinutes),
  }) : null;
  const std = `${rate(p.standard.batches)} batches is a full ${rate(p.standard.hours)}-hour day`;
  return {
    batches,
    totalMinutes: total,
    goodDayMinutes: goodDay,
    leftMinutes: left,
    finish: f ? tile(f.finishMinutes,
      `${batches} batches is ${formatDuration(total)} of prep (${std}; ${formatDuration(goodDay)} on a good day). `
      + `${formatDuration(left)} left`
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
  // Sheeting, building and the ovens finish together: building's time on all three.
  out.building = out.dough_sheeting = out.ovens = lineFinish(facts);
  // Packing and wrapping are one shift: the room's time on both.
  out.packing = out.wrapping = roomFinish(facts, counts);
  if (prep) out.prep = prepReading(facts, prep.work, prep.batches)?.finish ?? null;
  return out;
}
