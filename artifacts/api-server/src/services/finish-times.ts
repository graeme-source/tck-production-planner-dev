/**
 * Finish times — the database half (Graeme, 3 Dec 2026; Objective G). Reads
 * the facts the founder's dashboard panel turns into "at the standard rate
 * we finish at 15:15": what's left on the building line, the breaks not yet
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
 * part (named in `problems`), not the whole panel. Read only.
 */
import { db, appSettingsTable, batchCompletionsTable } from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { BUILDING_TARGET_BATCHES_PER_HOUR, type FinishBreak } from "@workspace/production-schedule";
import { isOnDayTimeline } from "../lib/timing-health";
import { buildLiveSchedule } from "../lib/live-schedule";
import { getStandardBreakConfig } from "../lib/batches-per-hour";
import { londonDateString, londonMinuteOfDay } from "../lib/london-time";
import { addDaysIso } from "../lib/team-efficiency-labour";
import {
  CLEAN_DOWN_SETTING, cleanDownMinutes, lineBreaksAhead, prepCheck, standardDayBreaks, stationCount, typicalPrepRate,
  type PrepCheck, type PrepHistoryDay, type StationCount, type TypicalPrepRate,
} from "../lib/finish-times";
import type { StandardsSet } from "../lib/prep-kpi";
import { teamRunRateForPlan } from "./team-run-rate";
import { loadRoomConfig } from "./room-kpi-job";
import { roomForDay } from "./room-live";
import { prepKpiDays, prepKpiToday, prepStandards } from "./prep-kpi";

export interface LineFacts {
  planId: number;
  /** Building has started today. */
  started: boolean;
  /** When the remaining building carries on from, minutes since midnight. */
  clockMinutes: number;
  /** The standard: batches an hour, both tables together. */
  standardPerHour: number;
  /** Today's team run rate so far; null until it can be measured. */
  todayPerHour: number | null;
  building: StationCount;
  doughSheeting: StationCount;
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
}

export interface PrepFacts {
  /** Standard minutes per prep item (the prep KPI's), and its 100% line. */
  standards: Pick<StandardsSet, "items" | "fallbackMinutes" | "standardRatio" | "setOn">;
  /** People on a prep shift today; null when not known. */
  people: number | null;
  /** "One person preps about N batches an hour" from recent days. */
  typical: TypicalPrepRate | null;
  /** The estimate checked against recent days, and the ratio they give. */
  check: PrepCheck | null;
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
  /** Parts that couldn't be read just now, in plain words. */
  problems: string[];
}

const HISTORY_DAYS = 28;

async function lineFacts(planId: number, now: Date, std: Awaited<ReturnType<typeof getStandardBreakConfig>>): Promise<LineFacts | null> {
  const live = await buildLiveSchedule(planId, now);
  if (!live || !live.isToday) return null;
  const itemIds = live.recipes.map(r => r.planItemId);
  const sheeted = itemIds.length
    ? await db
        .select({ planItemId: batchCompletionsTable.planItemId, n: sql<number>`count(*)::int` })
        .from(batchCompletionsTable)
        .where(and(inArray(batchCompletionsTable.planItemId, itemIds), eq(batchCompletionsTable.stationType, "dough_sheeting")))
        .groupBy(batchCompletionsTable.planItemId)
    : [];
  const sheetedById = new Map(sheeted.map(r => [r.planItemId, Number(r.n) || 0]));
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
    doughSheeting: stationCount(live.recipes.map(r => ({ target: r.batches, done: sheetedById.get(r.planItemId) ?? 0 }))),
    breaksAhead: lineBreaksAhead(live.breaksNotTaken, std),
  };
}

async function roomFacts(today: string): Promise<RoomFacts> {
  const [config, live] = await Promise.all([loadRoomConfig(), roomForDay(today).catch(() => null)]);
  return {
    wrappingPerHour: config.weights.wrappingPerHour,
    packingPerHour: config.weights.packingPerHour,
    todayWrappingPerHour: live?.packsPerHour ?? null,
    todayPackingPerHour: live?.boxesPerHour ?? null,
  };
}

/** Calzone batches prepped for, by prep day (the plan's prep date, else its own date). */
async function batchesByPrepDay(from: string, to: string): Promise<Map<string, number>> {
  const r = await db.execute<{ day: string; batches: string; category: string | null }>(sql`
    SELECT COALESCE(p.prep_date, p.plan_date)::text AS day, pi.batches_target::text AS batches, r.category
      FROM production_plans p
      JOIN production_plan_items pi ON pi.plan_id = p.id
      JOIN recipes r ON r.id = pi.recipe_id
     WHERE COALESCE(p.prep_date, p.plan_date) BETWEEN ${from} AND ${to}
       AND pi.batches_target > 0
  `);
  const out = new Map<string, number>();
  for (const row of r.rows) {
    if (!isOnDayTimeline(row.category)) continue;
    const day = String(row.day).slice(0, 10);
    out.set(day, (out.get(day) ?? 0) + (Number(row.batches) || 0));
  }
  return out;
}

async function prepFacts(today: string): Promise<PrepFacts> {
  const from = addDaysIso(today, -HISTORY_DAYS);
  const to = addDaysIso(today, -1);
  const [standards, todayKpi, days, batches] = await Promise.all([
    prepStandards(),
    prepKpiToday().catch(() => null),
    prepKpiDays(from, to).catch(() => []),
    batchesByPrepDay(from, to).catch(() => new Map<string, number>()),
  ]);
  const history: PrepHistoryDay[] = days.map(d => ({
    date: d.date,
    batches: batches.get(d.date) ?? 0,
    paidHours: d.paidHours,
    teamHours: d.earnedHours,
    helpHours: d.helpHours,
    pending: d.pending,
  }));
  return {
    standards: { items: standards.items, fallbackMinutes: standards.fallbackMinutes, standardRatio: standards.standardRatio, setOn: standards.setOn },
    people: todayKpi && todayKpi.people > 0 ? todayKpi.people : null,
    typical: typicalPrepRate(history),
    check: prepCheck(history, standards.standardRatio),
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
  const [std, cleanRow] = await Promise.all([
    getStandardBreakConfig(),
    db.select({ value: appSettingsTable.value }).from(appSettingsTable).where(eq(appSettingsTable.key, CLEAN_DOWN_SETTING)).limit(1),
  ]);
  const [line, room, prep] = await Promise.all([
    planId != null ? part("the production line", () => lineFacts(planId, now, std)) : Promise.resolve(null),
    part("the packing room's rates", () => roomFacts(today)),
    part("the prep standards", () => prepFacts(today)),
  ]);
  return {
    date: today,
    nowMinutes: londonMinuteOfDay(now),
    dayBreaks: standardDayBreaks(std),
    cleanDownMinutes: cleanDownMinutes(cleanRow[0]?.value ?? null),
    line, room, prep, problems,
  };
}
