// ── Finish times: the readings the dashboard panel shows ───────────────────
//
// "It basically just tells us what time we will finish if we go at the
// standard rate" (Graeme, 3 Dec 2026; Objective G). One reading per station:
//
//   left ÷ the standard rate, from now, plus the breaks still to come
//   → finish time (→ cleaned down, where the station has a clean-down time)
//
// and the same sum at today's own pace beside it, so the two can be compared
// while Graeme checks the numbers. Nothing here looks at shift hours or any
// KPI score. The rule is @workspace/production-schedule finish-time.ts; the
// facts come from GET /api/finish-times/today; prep's work comes from
// lib/prep-work-left.ts. Pure.
import { breaksStillAhead, finishFrom, minutesAtRate, type FinishBreak } from "@workspace/production-schedule";
import { personMinutes, type PrepStandards, type PrepWork } from "./prep-work-left";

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
    standards: PrepStandards & { setOn?: string };
    people: number | null;
    typical: { batchesPerPaidHour: number; days: number } | null;
    /** The estimate checked against recent days (who ticked what ÷ paid hours). */
    check: PrepCheck | null;
  } | null;
  problems: string[];
}

export interface PrepCheck {
  days: number;
  teamBenchHours: number;
  paidHours: number;
  /** Share of a paid prep hour that is item time, on recent days. */
  ratio: number;
  /** How far the prep KPI's fixed line was out over those days (+ = took longer). */
  fixedLineBias: number | null;
  /** A typical day's miss, either way. */
  typicalMiss: number;
}

// ── One station's reading ───────────────────────────────────────────────────

export interface RateReading {
  perHour: number;
  /** Minutes since midnight. */
  finishMinutes: number;
  /** Breaks still to come that were added ("Lunch"). */
  breaks: string[];
}

export interface StationReading {
  key: string;
  label: string;
  /** What is counted: "batches", "packs", "orders". */
  unit: string;
  done: number;
  total: number;
  left: number;
  /** At the standard rate; null when it can't be worked out. */
  standard: RateReading | null;
  /** At today's own pace so far; null until there is one. */
  today: RateReading | null;
  /** Clean-down allowance, and the standard finish with it added. */
  cleanDownMinutes: number | null;
  cleanedDownMinutes: number | null;
}

function reading(left: number, perHour: number | null | undefined, clockMinutes: number, breaks: readonly FinishBreak[]): RateReading | null {
  const work = minutesAtRate(left, perHour);
  if (work == null) return null;
  const f = finishFrom({ clockMinutes, workMinutes: work, breaks });
  return f ? { perHour: perHour!, finishMinutes: f.finishMinutes, breaks: f.breaksAdded.map(b => b.label) } : null;
}

function station(
  key: string, label: string, unit: string, count: StationCount,
  rates: { standard: number | null; today: number | null },
  clockMinutes: number, breaks: readonly FinishBreak[], cleanDown: number | undefined,
): StationReading {
  const left = Math.max(0, count.left);
  const standard = reading(left, rates.standard, clockMinutes, breaks);
  const cleanDownMinutes = cleanDown != null && cleanDown > 0 ? cleanDown : null;
  return {
    key, label, unit, done: count.done, total: count.total, left,
    standard,
    today: reading(left, rates.today, clockMinutes, breaks),
    cleanDownMinutes,
    cleanedDownMinutes: standard && cleanDownMinutes != null ? standard.finishMinutes + cleanDownMinutes : null,
  };
}

/** The production line: building (the line's own finish) and dough sheeting,
 *  each with its clean-down. Null when there's no plan being built today. */
export function lineReadings(facts: FinishTimesFacts): { building: StationReading; doughSheeting: StationReading } | null {
  const l = facts.line;
  if (!l) return null;
  const rates = { standard: l.standardPerHour, today: l.todayPerHour };
  return {
    building: station("building", "Building", "batches", l.building, rates, l.clockMinutes, l.breaksAhead, facts.cleanDownMinutes.building),
    doughSheeting: station("dough_sheeting", "Dough sheeting", "batches", l.doughSheeting, rates, l.clockMinutes, l.breaksAhead, facts.cleanDownMinutes.dough_sheeting),
  };
}

export interface RoomCounts {
  packsWrapped: number;
  packsTotal: number;
  ordersPacked: number | null;
  ordersTotal: number | null;
}

/** Wrapping and packing. Their breaks go by the clock (a break whose time
 *  hasn't come is still to come) — the room has no signal like the line's. */
export function roomReadings(facts: FinishTimesFacts, counts: RoomCounts): { wrapping: StationReading; packing: StationReading | null } | null {
  const r = facts.room;
  if (!r) return null;
  const breaks = breaksStillAhead(facts.dayBreaks, facts.nowMinutes);
  const packs: StationCount = { done: counts.packsWrapped, total: counts.packsTotal, left: Math.max(0, counts.packsTotal - counts.packsWrapped) };
  const wrapping = station("wrapping", "Wrapping", "packs", packs, { standard: r.wrappingPerHour, today: r.todayWrappingPerHour }, facts.nowMinutes, breaks, facts.cleanDownMinutes.wrapping);
  const packing = counts.ordersTotal == null || counts.ordersPacked == null ? null : station(
    "packing", "Packing", "orders",
    { done: counts.ordersPacked, total: counts.ordersTotal, left: Math.max(0, counts.ordersTotal - counts.ordersPacked) },
    { standard: r.packingPerHour, today: r.todayPackingPerHour }, facts.nowMinutes, breaks, facts.cleanDownMinutes.packing,
  );
  return { wrapping, packing };
}

// ── Prep ────────────────────────────────────────────────────────────────────

export interface PrepReading {
  batches: number;
  tasks: number;
  tasksLeft: number;
  guessedTasks: number;
  /** One person's paid minutes for the whole prep, and for what's left —
   *  weighted by what today's recipes take. Null until there's a ratio to
   *  turn item time into paid time. */
  totalPersonMinutes: number | null;
  leftPersonMinutes: number | null;
  /** People on prep today (1 when not known), and the finish with them. */
  people: number;
  peopleKnown: boolean;
  finishMinutes: number | null;
  breaks: string[];
  /** Today's mix, as a rate: batches one person preps in an hour. */
  batchesPerHourToday: number | null;
  /** The zoomed-out standard from recent days, and what it would say for
   *  today's batches if every recipe weighed the same. */
  typicalBatchesPerHour: number | null;
  typicalDays: number;
  flatPersonMinutes: number | null;
  /** Each recipe's weight in one person's paid minutes per batch, heaviest first. */
  recipes: Array<{ recipeId: number; name: string; batches: number; minutesPerBatch: number | null; leftPersonMinutes: number | null; done: boolean }>;
  /** Bases made once for the plan, in paid minutes. */
  sharedPersonMinutes: number | null;
  /** Where the item-time → paid-time ratio came from: recent days (it
   *  corrects itself as they change) or, without enough of them, the prep
   *  KPI's fixed 100% line. */
  ratioFrom: "recent" | "kpi" | null;
  check: PrepCheck | null;
}

export function prepReading(facts: FinishTimesFacts, work: PrepWork, batches: number): PrepReading | null {
  const p = facts.prep;
  if (!p) return null;
  // Recent days first — that's what makes the figure correct itself.
  const recent = p.check && p.check.ratio > 0 ? p.check.ratio : null;
  const ratio = recent ?? p.standards.standardRatio;
  const total = personMinutes(work.totalMinutes, ratio);
  const left = personMinutes(work.leftMinutes, ratio);
  const people = p.people != null && p.people > 0 ? p.people : 1;
  const finish = left == null ? null : finishFrom({
    clockMinutes: facts.nowMinutes,
    workMinutes: left / people,
    breaks: breaksStillAhead(facts.dayBreaks, facts.nowMinutes),
  });
  const typical = p.typical?.batchesPerPaidHour ?? null;
  return {
    batches,
    tasks: work.tasks,
    tasksLeft: work.tasksLeft,
    guessedTasks: work.guessedTasks,
    totalPersonMinutes: total,
    leftPersonMinutes: left,
    people,
    peopleKnown: p.people != null && p.people > 0,
    finishMinutes: finish?.finishMinutes ?? null,
    breaks: finish?.breaksAdded.map(b => b.label) ?? [],
    batchesPerHourToday: total != null && total > 0 && batches > 0 ? batches / (total / 60) : null,
    typicalBatchesPerHour: typical,
    typicalDays: p.typical?.days ?? 0,
    flatPersonMinutes: typical != null && typical > 0 && batches > 0 ? (batches / typical) * 60 : null,
    recipes: work.byRecipe.map(r => ({
      recipeId: r.recipeId,
      name: r.name,
      batches: r.batches,
      minutesPerBatch: r.minutesPerBatch == null ? null : personMinutes(r.minutesPerBatch, ratio),
      leftPersonMinutes: personMinutes(r.leftMinutes, ratio),
      done: r.leftMinutes < 0.01,
    })),
    sharedPersonMinutes: personMinutes(work.shared.minutes, ratio),
    ratioFrom: recent != null ? "recent" : ratio != null && ratio > 0 ? "kpi" : null,
    check: p.check ?? null,
  };
}
