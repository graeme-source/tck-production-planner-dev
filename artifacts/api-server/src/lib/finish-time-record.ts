/**
 * The morning's finish estimates, kept, against what really happened —
 * the pure half (Graeme, 3 Dec 2026; Objective G).
 *
 * "Can we keep a record every morning of the estimated finish times before
 * we start anything, and then have a comparison report (so we can see what
 * the difference of the actual finish time is for any given day on all of
 * these different predictions going forwards)?" — so that "if we reliably
 * go over that, we know that something's going wrong, and we should
 * reevaluate that and update our data. If we are reliably under, same thing."
 *
 * The MORNING ESTIMATE is the day as it stands before anything is done:
 *
 *   the day's start time
 *   + the whole day's work at the standard rate
 *   + each of the day's breaks that falls inside it
 *
 * It never looks at progress or at the clock, so it comes out the same
 * whenever in the day it is worked out — the first one of the day is kept.
 * The ACTUAL is the station's last tap that day. Both are when the work is
 * done; clean-down (which nothing records) is kept beside the estimate, not
 * inside it, so the two compare like for like.
 *
 * The rule is @workspace/production-schedule finish-time.ts, the same one
 * behind the dashboard's "Est. finish". services/finish-time-record.ts reads
 * and writes the data.
 */
import { finishFrom, minutesAtRate, prepDayMinutes, type FinishBreak } from "@workspace/production-schedule";
import type { FinishTimeBasis } from "@workspace/db";
import type { PrepStandard } from "./finish-times";
import { earnedHours, type RoomWeights } from "./room-kpi";

/** "room" is the packing and wrapping shift — one team, one finish time
 *  (Graeme, 3 Dec 2026: "This is one shift: it's packing and wrapping, so we
 *  need to combine it into one … They both pack, and then they both wrap").
 *  Packing and wrapping were kept apart on the first day only; those rows
 *  are no longer read. */
export const RECORD_STATIONS = ["line", "room", "prep"] as const;
export type RecordStation = (typeof RECORD_STATIONS)[number];

export const isRecordStation = (s: string): s is RecordStation => (RECORD_STATIONS as readonly string[]).includes(s);

/** The record opens this long before the day's start: late enough that the
 *  plan and the orders are the day's own, early enough to be "before we
 *  start anything". */
export const RECORD_OPENS_MINUTES_BEFORE_START = 30;

export function recordIsOpen(nowMinutes: number, startMinutes: number): boolean {
  return nowMinutes >= startMinutes - RECORD_OPENS_MINUTES_BEFORE_START;
}

// ── The morning estimate ────────────────────────────────────────────────────

export interface MorningInputs {
  /** The day's start, minutes since London midnight. */
  startMinutes: number;
  /** The day's standard breaks, at their standard cost. */
  breaks: readonly FinishBreak[];
  /** Clean-down allowance by station key. */
  cleanDownMinutes: Readonly<Record<string, number>>;
  /** Null (or nothing to do) = no estimate for that station today. */
  line: { batches: number; perHour: number } | null;
  /** The packing and wrapping shift's whole day: the orders to pack, the
   *  packs to wrap and the deliveries due in, at the room's own standards. */
  room: { orders: number; packs: number; deliveries: number; deliveryLines: number; weights: RoomWeights } | null;
  prep: { batches: number; standard: PrepStandard; people: number | null } | null;
}

export interface MorningEstimate {
  station: RecordStation;
  /** When the work is done. */
  estimateMinutes: number;
  cleanDownMinutes: number;
  basis: FinishTimeBasis;
}

function estimate(
  station: RecordStation, startMinutes: number, breaks: readonly FinishBreak[],
  amount: number, unit: string, perHour: number, workMinutes: number | null, extra: Partial<FinishTimeBasis> = {},
): MorningEstimate | null {
  if (!(amount > 0) || workMinutes == null || !(workMinutes > 0)) return null;
  const f = finishFrom({ clockMinutes: startMinutes, workMinutes, breaks });
  if (!f) return null;
  return {
    station,
    estimateMinutes: f.finishMinutes,
    cleanDownMinutes: 0,
    basis: {
      startMinutes, amount, unit, perHour,
      workMinutes: Math.round(workMinutes),
      breakMinutes: f.breaksAdded.reduce((sum, b) => sum + b.minutes, 0),
      ...extra,
    },
  };
}

/** Every station's estimate for the day, from the start time. A station with
 *  nothing to do (or no rate to time it with) has none. */
export function morningEstimates(inputs: MorningInputs): MorningEstimate[] {
  const { startMinutes, breaks } = inputs;
  const out: MorningEstimate[] = [];

  const line = inputs.line
    ? estimate("line", startMinutes, breaks, inputs.line.batches, "batches", inputs.line.perHour, minutesAtRate(inputs.line.batches, inputs.line.perHour))
    : null;
  if (line) {
    const clean = inputs.cleanDownMinutes.building;
    out.push({ ...line, cleanDownMinutes: clean != null && clean > 0 ? Math.round(clean) : 0 });
  }

  // The room: packing, then wrapping, with the day's deliveries — one after
  // the other, the same hours the room's run rate credits (lib/room-kpi.ts).
  const r = inputs.room;
  if (r) {
    const e = earnedHours({ boxes: Math.max(0, r.orders), packs: Math.max(0, r.packs), deliveries: Math.max(0, r.deliveries), deliveryLines: Math.max(0, r.deliveryLines) }, r.weights);
    // Deliveries alone aren't a packing and wrapping day.
    const benchMinutes = (e.packingHours + e.wrappingHours) * 60;
    const workMinutes = benchMinutes > 0 ? benchMinutes + e.deliveryHours * 60 : 0;
    const f = workMinutes > 0 ? finishFrom({ clockMinutes: startMinutes, workMinutes, breaks }) : null;
    if (f) {
      // The last packs can't be wrapped before the line has built its last batch.
      const held = r.packs > 0 && line != null && line.estimateMinutes > f.finishMinutes;
      out.push({
        station: "room",
        estimateMinutes: held ? line!.estimateMinutes : f.finishMinutes,
        cleanDownMinutes: 0,
        basis: {
          startMinutes, amount: r.orders, unit: "orders", perHour: r.weights.packingPerHour,
          packs: r.packs, packsPerHour: r.weights.wrappingPerHour,
          deliveries: r.deliveries, deliveryLines: r.deliveryLines, deliveryWorkMinutes: Math.round(e.deliveryHours * 60),
          workMinutes: Math.round(workMinutes),
          breakMinutes: f.breaksAdded.reduce((sum, b) => sum + b.minutes, 0),
          ...(held ? { waitsForLine: true } : {}),
        },
      });
    }
  }

  const p = inputs.prep;
  const prepMinutes = p ? prepDayMinutes(p.batches, p.standard) : null;
  if (p && prepMinutes != null) {
    // Not divided by the rota's headcount: the standard is the prep team as
    // it works (7 Dec 2026: two on the rota halved a 130-batch day to 12:03).
    const prep = estimate(
      "prep", startMinutes, breaks, p.batches, "batches",
      Math.round((p.standard.batches / p.standard.hours) * 100) / 100,
      prepMinutes,
      { fixedMinutes: p.standard.fixedMinutes, ...(p.people != null && p.people > 0 ? { peopleOnRota: p.people } : {}) },
    );
    if (prep) out.push(prep);
  }
  return out;
}

// ── Estimate against actual ─────────────────────────────────────────────────

/** Minutes the day ran past its estimate: + later than estimated, − earlier. */
export function differenceMinutes(estimateMinutes: number, actualMinutes: number | null | undefined): number | null {
  return actualMinutes == null || !Number.isFinite(actualMinutes) ? null : Math.round(actualMinutes - estimateMinutes);
}

export interface StationSummary {
  /** Days with both an estimate and a finished actual. */
  days: number;
  /** The average difference: + we finish later than estimated. The figure to
   *  correct the standard by when it stays one side of zero. */
  averageDifference: number | null;
  /** How far out a typical day is, either way. */
  typicalMiss: number | null;
  later: number;
  earlier: number;
}

/** A day within this many minutes of its estimate counts as neither later nor earlier. */
export const ON_TIME_WITHIN_MINUTES = 5;

export function summarise(differences: ReadonlyArray<number | null>): StationSummary {
  const d = differences.filter((x): x is number => x != null && Number.isFinite(x));
  if (d.length === 0) return { days: 0, averageDifference: null, typicalMiss: null, later: 0, earlier: 0 };
  return {
    days: d.length,
    averageDifference: Math.round(d.reduce((a, b) => a + b, 0) / d.length),
    typicalMiss: Math.round(d.reduce((a, b) => a + Math.abs(b), 0) / d.length),
    later: d.filter(x => x > ON_TIME_WITHIN_MINUTES).length,
    earlier: d.filter(x => x < -ON_TIME_WITHIN_MINUTES).length,
  };
}
