/**
 * The morning's finish estimates, kept, against what really happened — the
 * database half (Graeme, 3 Dec 2026; Objective G). Rules and the reasons for
 * them: lib/finish-time-record.ts.
 *
 * WRITING. The dashboard knows the day's totals (orders to pack and packs to
 * wrap — the room's one estimate — and batches to prep for) from the same reads its tiles use, so it sends
 * them here once the record is open; the estimate itself is worked out on
 * the server from the standards. First estimate of the day per station wins
 * (unique index + ON CONFLICT DO NOTHING), so many screens posting at once
 * is harmless and nothing is ever overwritten.
 *
 * READING. The actual finish is the station's last tap that day, read from
 * the tables that already hold the taps. A finished day's actual is stored
 * the first time the report asks, so the report is one query after that
 * (packing's is a Shopify read). Today's is worked out live and not stored.
 */
import { db, appSettingsTable, batchCompletionsTable, finishTimeRecordsTable, prepSessionCompletionsTable, type FinishTimeRecord } from "@workspace/db";
import { and, asc, eq, gte, inArray, isNull, lt, lte, max } from "drizzle-orm";
import { BUILDING_TARGET_BATCHES_PER_HOUR, DEFAULT_START_TIME, parseClock } from "@workspace/production-schedule";
import { getStandardBreakConfig } from "../lib/batches-per-hour";
import { buildPlanSchedule } from "../lib/day-schedule";
import { BUILDING_STATIONS } from "../lib/live-schedule";
import { londonDateString, londonDaysWindowUtc, londonMinuteOfDay } from "../lib/london-time";
import { CLEAN_DOWN_SETTING, PREP_STANDARD_SETTING, cleanDownMinutes, prepStandard, standardDayBreaks } from "../lib/finish-times";
import {
  RECORD_STATIONS, differenceMinutes, isRecordStation, morningEstimates, recordIsOpen, summarise,
  type RecordStation, type StationSummary,
} from "../lib/finish-time-record";
import { fulfilledOrders, packingDeliveryTag, packingTimestamps } from "../lib/packing-orders-per-hour";
import { getOrdersByTag } from "./shopify";
import { loadRoomConfig } from "./room-kpi-job";
import { loadWrappingSubs } from "./room-live";
import { prepKpiDays } from "./prep-kpi";
import { roomDeliveriesToday } from "./room-deliveries";

const START_TIME_SETTING = "building_start_time";

/** The day's start time (Settings → building start time), minutes since midnight. */
export function dayStartMinutes(saved: string | null | undefined): number {
  return parseClock(saved ?? DEFAULT_START_TIME) ?? parseClock(DEFAULT_START_TIME)!;
}

// ── Is today's record still wanted? ─────────────────────────────────────────

export interface MorningRecordState {
  /** The record has opened for today (half an hour before the start time). */
  open: boolean;
  /** Stations with no estimate kept for today yet. */
  missing: RecordStation[];
}

async function recordedToday(today: string): Promise<Set<string>> {
  const rows = await db.select({ station: finishTimeRecordsTable.station }).from(finishTimeRecordsTable).where(eq(finishTimeRecordsTable.day, today));
  return new Set(rows.map(r => r.station));
}

export async function morningRecordState(today: string, nowMinutes: number, savedStartTime: string | null): Promise<MorningRecordState> {
  const open = recordIsOpen(nowMinutes, dayStartMinutes(savedStartTime));
  if (!open) return { open, missing: [] };
  const have = await recordedToday(today);
  return { open, missing: RECORD_STATIONS.filter(s => !have.has(s)) };
}

// ── Keeping the morning's estimates ─────────────────────────────────────────

export interface MorningTotals {
  /** Today's plan on the line, if any. */
  planId: number | null;
  ordersTotal: number | null;
  packsTotal: number | null;
  prepBatches: number | null;
}

/** Today's batches on the line, from the plan itself — never the caller's word. */
async function lineBatches(planId: number, today: string): Promise<number | null> {
  const plan = await buildPlanSchedule(planId);
  if (!plan || String(plan.planDate).slice(0, 10) !== today) return null;
  return plan.recipes.reduce((sum, r) => sum + (Number(r.batches) || 0), 0);
}

/** People on the rota for prep today (the whole day, not just up to now). */
async function prepPeopleToday(today: string): Promise<number | null> {
  const day = (await prepKpiDays(today, today)).find(d => d.date === today);
  return day && day.people > 0 ? day.people : null;
}

export async function recordMorningEstimates(totals: MorningTotals, userId: number | null, now: Date = new Date()): Promise<{ open: boolean; recorded: RecordStation[] }> {
  const today = londonDateString(now);
  const settings = await db.select({ key: appSettingsTable.key, value: appSettingsTable.value }).from(appSettingsTable)
    .where(inArray(appSettingsTable.key, [START_TIME_SETTING, CLEAN_DOWN_SETTING, PREP_STANDARD_SETTING]));
  const saved = (key: string) => settings.find(r => r.key === key)?.value ?? null;
  const startMinutes = dayStartMinutes(saved(START_TIME_SETTING));
  if (!recordIsOpen(londonMinuteOfDay(now), startMinutes)) return { open: false, recorded: [] };

  const have = await recordedToday(today);
  const wanted = (s: RecordStation) => !have.has(s);
  if (!RECORD_STATIONS.some(wanted)) return { open: true, recorded: [] };

  const positive = (n: number | null) => (n != null && n > 0 ? n : null);
  // The room is one estimate from both of its totals, so it waits until the
  // dashboard has both (a day with nothing to pack or wrap sends 0).
  const roomWanted = wanted("room") && totals.ordersTotal != null && totals.packsTotal != null
    && (totals.ordersTotal > 0 || totals.packsTotal > 0);
  const prepFor = wanted("prep") ? positive(totals.prepBatches) : null;
  // The line is read even when only the room is wanted: its last packs wait for it.
  const needLine = totals.planId != null && (wanted("line") || roomWanted);
  const [std, batches, room, deliveries, people] = await Promise.all([
    getStandardBreakConfig(),
    needLine ? lineBatches(totals.planId!, today).catch(() => null) : Promise.resolve(null),
    roomWanted ? loadRoomConfig() : Promise.resolve(null),
    // Unreadable deliveries cost the estimate its goods-in, not the estimate.
    roomWanted ? roomDeliveriesToday(today).then(d => d.expected).catch(() => ({ deliveries: 0, lines: 0 })) : Promise.resolve(null),
    prepFor != null ? prepPeopleToday(today).catch(() => null) : Promise.resolve(null),
  ]);

  const estimates = morningEstimates({
    startMinutes,
    breaks: standardDayBreaks(std),
    cleanDownMinutes: cleanDownMinutes(saved(CLEAN_DOWN_SETTING)),
    line: batches != null ? { batches, perHour: BUILDING_TARGET_BATCHES_PER_HOUR } : null,
    room: roomWanted && room && deliveries
      ? { orders: totals.ordersTotal!, packs: totals.packsTotal!, deliveries: deliveries.deliveries, deliveryLines: deliveries.lines, weights: room.weights }
      : null,
    prep: prepFor != null ? { batches: prepFor, standard: prepStandard(saved(PREP_STANDARD_SETTING)), people } : null,
  }).filter(e => wanted(e.station));
  if (estimates.length === 0) return { open: true, recorded: [] };

  const rows = await db.insert(finishTimeRecordsTable)
    .values(estimates.map(e => ({
      day: today, station: e.station, estimateMinutes: e.estimateMinutes, cleanDownMinutes: e.cleanDownMinutes,
      basis: e.basis, recordedBy: userId,
    })))
    .onConflictDoNothing()
    .returning({ station: finishTimeRecordsTable.station });
  return { open: true, recorded: rows.map(r => r.station).filter(isRecordStation) };
}

// ── The actual finish: the station's last tap that day ──────────────────────

const lastOf = (stamps: readonly number[]): number | null => (stamps.length ? londonMinuteOfDay(new Date(Math.max(...stamps))) : null);

async function actualFinish(day: string, station: RecordStation): Promise<number | null> {
  const { start, end } = londonDaysWindowUtc(day, day);
  if (station === "line") {
    const [row] = await db.select({ at: max(batchCompletionsTable.completedAt) }).from(batchCompletionsTable)
      .where(and(inArray(batchCompletionsTable.stationType, BUILDING_STATIONS), gte(batchCompletionsTable.completedAt, start), lt(batchCompletionsTable.completedAt, end)));
    return row?.at ? londonMinuteOfDay(new Date(row.at)) : null;
  }
  if (station === "prep") {
    const [row] = await db.select({ at: max(prepSessionCompletionsTable.completedAt) }).from(prepSessionCompletionsTable)
      .where(and(gte(prepSessionCompletionsTable.completedAt, start), lt(prepSessionCompletionsTable.completedAt, end)));
    return row?.at ? londonMinuteOfDay(new Date(row.at)) : null;
  }
  // The room: the later of its last order packed and its last pack wrapped.
  // Packing is the day's orders, the moments they were fulfilled on the day itself.
  const [wraps, orders] = await Promise.all([loadWrappingSubs(day), getOrdersByTag(packingDeliveryTag(day))]);
  const packed = packingTimestamps(fulfilledOrders(orders)).filter(t => t >= start.getTime() && t < end.getTime());
  return lastOf([...wraps.map(s => s.ts), ...packed]);
}

// ── Today's finished stations, for the dashboard's tiles ────────────────────

export interface FinishedStation {
  /** The morning's estimate of when the work would be done (null = none kept today). */
  predictedMinutes: number | null;
  /** The last tap so far today (null = none, or it couldn't be read). */
  actualMinutes: number | null;
}

/** A finished station's last tap doesn't move, and packing's is a Shopify
 *  read: one read a minute per station is plenty for every screen. */
const FINISHED_TTL_MS = 60_000;
const finishedCache = new Map<string, { at: number; value: number | null }>();

/**
 * For the stations the dashboard says are finished: what time each really
 * finished and what the morning said (Graeme, 3 Dec 2026: "what time we did
 * actually finish and what the prediction was at the start of the day").
 * Whether a station IS finished is the dashboard's call, from its own counts.
 */
export async function finishedToday(stations: readonly RecordStation[], now: Date = new Date()): Promise<{ date: string; stations: Partial<Record<RecordStation, FinishedStation>> }> {
  const today = londonDateString(now);
  const wanted = [...new Set(stations)];
  if (wanted.length === 0) return { date: today, stations: {} };
  for (const key of finishedCache.keys()) if (!key.startsWith(`${today}|`)) finishedCache.delete(key);
  const rows = await db.select({ station: finishTimeRecordsTable.station, estimateMinutes: finishTimeRecordsTable.estimateMinutes })
    .from(finishTimeRecordsTable)
    .where(and(eq(finishTimeRecordsTable.day, today), inArray(finishTimeRecordsTable.station, wanted)));
  const out: Partial<Record<RecordStation, FinishedStation>> = {};
  await Promise.all(wanted.map(async s => {
    const key = `${today}|${s}`;
    const hit = finishedCache.get(key);
    let actual: number | null;
    if (hit && Date.now() - hit.at < FINISHED_TTL_MS) actual = hit.value;
    else {
      try {
        actual = await actualFinish(today, s);
        finishedCache.set(key, { at: Date.now(), value: actual });
      } catch (err) {
        // Not cached: the next read tries again.
        console.warn(`[finish-time-record] today's finish for ${s} failed:`, err instanceof Error ? err.message : err);
        actual = null;
      }
    }
    out[s] = { predictedMinutes: rows.find(r => r.station === s)?.estimateMinutes ?? null, actualMinutes: actual };
  }));
  return { date: today, stations: out };
}

// ── The comparison report ───────────────────────────────────────────────────

export interface ReportStation {
  /** When the work was estimated to be done, minutes since midnight. */
  estimateMinutes: number;
  cleanDownMinutes: number;
  /** The last tap; null when there wasn't one (or it couldn't be read). */
  actualMinutes: number | null;
  /** + later than estimated. Null without an actual, and for today. */
  differenceMinutes: number | null;
  basis: FinishTimeRecord["basis"];
}

export interface FinishTimeReport {
  from: string;
  to: string;
  today: string;
  /** Newest first. Today's actuals are "so far" and stay out of the summary. */
  days: Array<{ date: string; today: boolean; stations: Partial<Record<RecordStation, ReportStation>> }>;
  summary: Record<RecordStation, StationSummary>;
}

/** The room's actual is a Shopify read per day (its packing): this many a
 *  report, one at a time, so a long range opened after months can't flood Shopify (the rest
 *  settle on the next reads). */
const PACKING_SETTLES_PER_REPORT = 10;

/** Fill in the actual finish on finished days that don't have one yet. */
async function settleActuals(rows: FinishTimeRecord[], today: string): Promise<void> {
  const settle = async (r: FinishTimeRecord) => {
    try {
      const actual = await actualFinish(r.day, r.station as RecordStation);
      // actual_set_at marks the day as looked at, so a station that never
      // tapped isn't read again on every report.
      const at = new Date();
      await db.update(finishTimeRecordsTable).set({ actualMinutes: actual, actualSetAt: at })
        .where(and(eq(finishTimeRecordsTable.id, r.id), isNull(finishTimeRecordsTable.actualSetAt)));
      r.actualMinutes = actual;
      r.actualSetAt = at;
    } catch (err) {
      // Left unsettled: the next report tries again.
      console.warn(`[finish-time-record] actual for ${r.day} ${r.station} failed:`, err instanceof Error ? err.message : err);
    }
  };
  const unsettled = rows.filter(r => r.day < today && r.actualSetAt == null && isRecordStation(r.station));
  await Promise.all(unsettled.filter(r => r.station !== "room").map(settle));
  // Newest first, so the days being looked at are the ones filled in.
  const packing = unsettled.filter(r => r.station === "room").sort((x, y) => y.day.localeCompare(x.day));
  for (const r of packing.slice(0, PACKING_SETTLES_PER_REPORT)) await settle(r);
}

export async function finishTimeReport(from: string, to: string, now: Date = new Date()): Promise<FinishTimeReport> {
  const today = londonDateString(now);
  const rows = await db.select().from(finishTimeRecordsTable)
    .where(and(gte(finishTimeRecordsTable.day, from), lte(finishTimeRecordsTable.day, to)))
    .orderBy(asc(finishTimeRecordsTable.day));
  await settleActuals(rows, today);

  // Today so far: the last tap up to now, shown but not judged.
  const live = new Map<string, number | null>();
  await Promise.all(rows.filter(r => r.day === today && isRecordStation(r.station)).map(async r => {
    live.set(r.station, await actualFinish(today, r.station as RecordStation).catch(() => null));
  }));

  const byDay = new Map<string, Partial<Record<RecordStation, ReportStation>>>();
  const differences: Record<RecordStation, Array<number | null>> = { line: [], room: [], prep: [] };
  for (const r of rows) {
    if (!isRecordStation(r.station)) continue;
    const isToday = r.day === today;
    const actual = isToday ? live.get(r.station) ?? null : r.actualMinutes;
    const diff = isToday ? null : differenceMinutes(r.estimateMinutes, actual);
    if (!isToday) differences[r.station].push(diff);
    byDay.set(r.day, {
      ...byDay.get(r.day),
      [r.station]: { estimateMinutes: r.estimateMinutes, cleanDownMinutes: r.cleanDownMinutes, actualMinutes: actual, differenceMinutes: diff, basis: r.basis },
    });
  }
  return {
    from, to, today,
    days: [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([date, stations]) => ({ date, today: date === today, stations })),
    summary: { line: summarise(differences.line), room: summarise(differences.room), prep: summarise(differences.prep) },
  };
}
