/**
 * Finish times — the database half (Graeme, 3 Dec 2026; Objective G). Reads
 * the facts the dashboard's tiles turn into "we finish at 15:15": what's left on the building line, the breaks not yet
 * taken, the standard rates and today's own pace, the clean-down allowances,
 * and the prep standards. Rules: lib/finish-times.ts and
 * @workspace/production-schedule finish-time.ts.
 *
 * Every figure comes from the place that already owns it — the live schedule
 * (lib/live-schedule.ts), the team run rate (services/team-run-rate.ts), the
 * room standards (services/room-kpi-job.ts) and the prep KPI standards
 * (services/prep-kpi.ts) — so this can't disagree with the stations.
 *
 * Each part is read on its own: Planday or Shopify being down loses that
 * part (named in `problems`), not every tile's time. Read only.
 */
import { db, appSettingsTable } from "@workspace/db";
import { inArray } from "drizzle-orm";
import { BUILDING_TARGET_BATCHES_PER_HOUR, type FinishBreak } from "@workspace/production-schedule";
import { buildLiveSchedule } from "../lib/live-schedule";
import { getStandardBreakConfig } from "../lib/batches-per-hour";
import { londonDateString, londonMinuteOfDay } from "../lib/london-time";
import {
  CLEAN_DOWN_SETTING, PREP_STANDARD_SETTING, cleanDownMinutes, lineBreaksAhead, prepStandard, standardDayBreaks, stationCount,
  type PrepStandard, type StationCount,
} from "../lib/finish-times";
import type { StandardsSet } from "../lib/prep-kpi";
import { teamRunRateForPlan } from "./team-run-rate";
import { loadRoomConfig } from "./room-kpi-job";
import { roomForDay } from "./room-live";
import { prepKpiToday, prepStandards } from "./prep-kpi";
import { morningRecordState, type MorningRecordState } from "./finish-time-record";
import { roomDeliveriesToday } from "./room-deliveries";
import { loadCloseDowns } from "./shift-close-down";

export interface LineFacts {
  planId: number;
  /** Building has started today. */
  started: boolean;
  /** When the remaining building carries on from, minutes since midnight. */
  clockMinutes: number;
  /** The standard: batches an hour, both tables together. */
  standardPerHour: number;
  /** Today's team run rate so far — what the rest of the line's day is timed
   *  at; null until it can be measured (the standard stands in). */
  todayPerHour: number | null;
  building: StationCount;
  /** Breaks the line hasn't taken yet, at their standard cost. */
  breaksAhead: FinishBreak[];
}

export interface RoomFacts {
  /** Standards from Analytics → Production KPIs. */
  wrappingPerHour: number;
  packingPerHour: number;
  /** Today's own pace; null until it can be measured. */
  todayWrappingPerHour: number | null;
  todayPackingPerHour: number | null;
  /** Goods-in is the room's work too: minutes a delivery and a line on it. */
  deliveryMinutes: number;
  lineMinutes: number;
  /** Booked for today and not yet received. */
  deliveriesLeft: number;
  deliveryLinesLeft: number;
  /** The team has closed the packing and wrapping shift down for today. */
  closedDown: boolean;
}

export interface PrepFacts {
  /** How long a prep day is: Graeme's batches-in-a-day standard. */
  standard: PrepStandard;
  /** Standard minutes per prep item (the prep KPI's) — used only to share
   *  the day between its tasks, so a big job ticked counts for more. */
  standards: Pick<StandardsSet, "items" | "fallbackMinutes">;
  /** People on a prep shift today; null when not known. */
  people: number | null;
}

export interface FinishTimesFacts {
  date: string;
  nowMinutes: number;
  /** The day's two standard breaks (for the packing room and prep). */
  dayBreaks: FinishBreak[];
  /** Clean-down allowance by station key, minutes. */
  cleanDownMinutes: Record<string, number>;
  line: LineFacts | null;
  room: RoomFacts | null;
  prep: PrepFacts | null;
  /** Whether today's morning estimates are still to be kept — the dashboard
   *  sends its totals to POST /finish-times/morning for the missing ones. */
  morningRecord: MorningRecordState;
  /** Parts that couldn't be read just now, in plain words. */
  problems: string[];
}

async function lineFacts(planId: number, now: Date, std: Awaited<ReturnType<typeof getStandardBreakConfig>>): Promise<LineFacts | null> {
  const live = await buildLiveSchedule(planId, now);
  if (!live || !live.isToday) return null;
  const todayPerHour = await teamRunRateForPlan(planId, { now })
    .then(d => d.result.batchesPerHour)
    .catch(() => null);
  return {
    planId,
    started: live.started,
    clockMinutes: live.resumeMinutes,
    standardPerHour: BUILDING_TARGET_BATCHES_PER_HOUR,
    todayPerHour,
    // A recipe the builders have moved on from has nothing left, however
    // many batches it was short — the live schedule's own rule.
    building: stationCount(live.recipes.map(r => ({ target: r.batches, done: r.batches - r.remaining }))),
    breaksAhead: lineBreaksAhead(live.breaksNotTaken, std),
  };
}

async function roomFacts(today: string): Promise<RoomFacts> {
  const [config, live, deliveries, closeDowns] = await Promise.all([
    loadRoomConfig(),
    roomForDay(today).catch(() => null),
    roomDeliveriesToday(today).catch(() => null),
    loadCloseDowns(today, today).catch(() => null),
  ]);
  return {
    wrappingPerHour: config.weights.wrappingPerHour,
    packingPerHour: config.weights.packingPerHour,
    todayWrappingPerHour: live?.packsPerHour ?? null,
    todayPackingPerHour: live?.boxesPerHour ?? null,
    deliveryMinutes: config.weights.deliveryMinutes,
    lineMinutes: config.weights.lineMinutes,
    deliveriesLeft: deliveries?.left.deliveries ?? 0,
    deliveryLinesLeft: deliveries?.left.lines ?? 0,
    closedDown: closeDowns?.has(today) ?? false,
  };
}

async function prepFacts(savedStandard: string | null): Promise<PrepFacts> {
  const [standards, todayKpi] = await Promise.all([prepStandards(), prepKpiToday().catch(() => null)]);
  return {
    standard: prepStandard(savedStandard),
    standards: { items: standards.items, fallbackMinutes: standards.fallbackMinutes },
    people: todayKpi && todayKpi.people > 0 ? todayKpi.people : null,
  };
}

export async function finishTimesFacts(planId: number | null, now: Date = new Date()): Promise<FinishTimesFacts> {
  const today = londonDateString(now);
  const problems: string[] = [];
  const part = async <T>(name: string, read: () => Promise<T | null>): Promise<T | null> => {
    try { return await read(); } catch (err) {
      console.warn(`[finish-times] ${name} failed:`, err instanceof Error ? err.message : err);
      problems.push(name);
      return null;
    }
  };
  const [std, settings] = await Promise.all([
    getStandardBreakConfig(),
    db.select({ key: appSettingsTable.key, value: appSettingsTable.value }).from(appSettingsTable)
      .where(inArray(appSettingsTable.key, [CLEAN_DOWN_SETTING, PREP_STANDARD_SETTING, "building_start_time"])),
  ]);
  const saved = (key: string) => settings.find(r => r.key === key)?.value ?? null;
  const nowMinutes = londonMinuteOfDay(now);
  const [line, room, prep, morningRecord] = await Promise.all([
    planId != null ? part("the production line", () => lineFacts(planId, now, std)) : Promise.resolve(null),
    part("the packing room's rates", () => roomFacts(today)),
    part("the prep standards", () => prepFacts(saved(PREP_STANDARD_SETTING))),
    part("the morning record", () => morningRecordState(today, nowMinutes, saved("building_start_time"))),
  ]);
  return {
    date: today,
    nowMinutes,
    dayBreaks: standardDayBreaks(std),
    cleanDownMinutes: cleanDownMinutes(saved(CLEAN_DOWN_SETTING)),
    line, room, prep,
    morningRecord: morningRecord ?? { open: false, missing: [] },
    problems,
  };
}
