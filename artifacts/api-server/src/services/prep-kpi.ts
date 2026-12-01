/**
 * The prep KPI (Graeme, 1 Dec 2026) — the database half. Rules: lib/prep-kpi.ts.
 *
 *   - Standards: built once from the silent timing (cleaned sessions, the
 *     last 90 days — services/prep-times-report.ts) and kept in app_settings
 *     'prep_kpi_standards' with the 100% line, so the score shows real change.
 *     Reset from the KPIs page (founder).
 *   - Prepped: every prep session with a completion (opened or not) on the
 *     London day of its latest tick — counted for the prep team only when
 *     the person was on a prep shift that day (app_users.planday_employee_id).
 *     Builders, ovens and others often help with prep; their preps are shown
 *     as help, not credited against the prep shifts' hours (that's what made
 *     early-November days look like 246%).
 *   - Paid: Planday shifts on the prep positions ('prep_kpi_positions',
 *     default Prep + Mixing Prep), approved times, else punch clock, else rota
 *     — the same hours rule as the packing room (lib/room-kpi.ts).
 * Read only: database + Planday. Worked out on read, cached a few minutes.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { getPlandayPayrollRows, getPlandayShifts, getPlandayPositions, getPlandayShiftTypes, getPlandayPunchClockShifts, isPlandayConfigured } from "./planday";
import { loadSessions } from "./prep-times-report";
import { cleanSessions, sessionAmount } from "../lib/prep-timing";
import { prepItemKey } from "../lib/prep-usage";
import { roomHoursByDay, roomScore, roomBand } from "../lib/room-kpi";
import { londonDateString, londonLocalTimestamp } from "../lib/london-time";
import { addDaysIso } from "../lib/team-efficiency-labour";
import {
  buildStandards, calibratePrepRatio, describeStandard, earnedForDay, prepRatio, teamShare,
  MIN_TEAM_SHARE_TO_CALIBRATE, MIN_TEAM_SHARE_TO_SCORE,
  type PrepDone, type StandardsSet,
} from "../lib/prep-kpi";

const STANDARDS_KEY = "prep_kpi_standards";
const POSITIONS_KEY = "prep_kpi_positions";
export const DEFAULT_PREP_POSITIONS = ["Prep", "Mixing Prep"];
const CHUNK_DAYS = 28;
const CALIBRATION_DAYS = 28;

async function getSetting(key: string): Promise<string | null> {
  const r = await db.execute<{ value: string | null }>(sql`SELECT value FROM app_settings WHERE key = ${key}`);
  return r.rows[0]?.value ?? null;
}
async function setSetting(key: string, value: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO app_settings (key, value, updated_at) VALUES (${key}, ${value}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `);
}

export async function prepPositions(): Promise<string[]> {
  try {
    const p = JSON.parse((await getSetting(POSITIONS_KEY)) ?? "null");
    if (Array.isArray(p) && p.length && p.every(x => typeof x === "string")) return p;
  } catch { /* default */ }
  return DEFAULT_PREP_POSITIONS;
}

async function storedStandards(): Promise<StandardsSet | null> {
  try {
    const s = JSON.parse((await getSetting(STANDARDS_KEY)) ?? "null") as StandardsSet | null;
    return s && typeof s === "object" && s.items ? s : null;
  } catch { return null; }
}

/** What was prepped each London day in [from, to]: one entry per prep
 *  session that completed something (its ticks added up). */
type PrepByPerson = PrepDone & { plandayEmployeeId: number | null };

async function prepsByDay(from: string, to: string): Promise<Map<string, PrepByPerson[]>> {
  const r = await db.execute<{ id: number; ingredient_id: number | null; sub_recipe_id: number | null; day: string; quantity: string | null; quantity_unit: string | null; planday_employee_id: string | null }>(sql`
    WITH last_tick AS (
      SELECT session_id, MAX(completed_at) AS at FROM prep_session_completions GROUP BY session_id
    )
    SELECT s.id, s.ingredient_id, s.sub_recipe_id,
           ((lt.at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/London')::date::text AS day,
           c.quantity::text AS quantity, c.quantity_unit, u.planday_employee_id::text AS planday_employee_id
      FROM prep_sessions s
      JOIN last_tick lt ON lt.session_id = s.id
      JOIN prep_session_completions c ON c.session_id = s.id
      LEFT JOIN app_users u ON u.id = s.user_id
     WHERE lt.at >= ${from}::date - INTERVAL '1 day' AND lt.at < ${to}::date + INTERVAL '2 days'
  `);
  const sessions = new Map<number, { itemKey: string; day: string; person: number | null; amounts: Array<{ quantity: number | null; unit: string | null }> }>();
  for (const row of r.rows) {
    if (row.day < from || row.day > to) continue;
    const key = row.ingredient_id != null ? prepItemKey("ingredient", row.ingredient_id) : prepItemKey("sub_recipe", row.sub_recipe_id!);
    const s = sessions.get(row.id) ?? { itemKey: key, day: row.day, person: row.planday_employee_id != null ? Number(row.planday_employee_id) : null, amounts: [] };
    const q = row.quantity != null ? Number(row.quantity) : null;
    s.amounts.push({ quantity: q != null && Number.isFinite(q) ? q : null, unit: row.quantity_unit });
    sessions.set(row.id, s);
  }
  const out = new Map<string, PrepByPerson[]>();
  for (const s of sessions.values()) {
    const a = sessionAmount(s.amounts);
    out.set(s.day, [...(out.get(s.day) ?? []), { itemKey: s.itemKey, grams: a.grams, count: a.count, countUnit: a.countUnit, plandayEmployeeId: s.person }]);
  }
  return out;
}

/** Paid prep hours per day (≤ 28-day Planday windows). */
type PaidDay = { paidHours: number; people: number; pending: boolean; employees: Set<number> };

async function paidByDay(from: string, to: string, now?: string): Promise<Map<string, PaidDay>> {
  const out = new Map<string, PaidDay>();
  if (!isPlandayConfigured()) return out;
  const positionNames = await prepPositions();
  const [positions, shiftTypes] = await Promise.all([getPlandayPositions(), getPlandayShiftTypes()]);
  for (let start = from; start <= to; start = addDaysIso(start, CHUNK_DAYS)) {
    const end = addDaysIso(start, CHUNK_DAYS - 1) < to ? addDaysIso(start, CHUNK_DAYS - 1) : to;
    const [payroll, rota, punches] = await Promise.all([
      getPlandayPayrollRows(start, end, { approvedOnly: false }),
      getPlandayShifts(start, end),
      getPlandayPunchClockShifts(start, end).catch(() => []),
    ]);
    if (!payroll) throw new Error(`Planday payroll unavailable for ${start} → ${end}`);
    const hours = roomHoursByDay({
      payroll: payroll.map(r => ({ ...r, breaks: r.breaks ?? [] })),
      rota: rota.map(s => ({ id: s.id, date: s.date, status: s.status ?? null, shiftTypeId: s.shiftTypeId ?? null, positionId: s.positionId ?? null })),
      positions, shiftTypes, positionNames, now, punches,
    });
    // Who was on a prep shift each day — their preps are the prep team's.
    const wanted = new Set(positionNames.map(n => n.trim().toLowerCase()));
    const prepPositionIds = new Set(positions.filter(p => wanted.has(p.name.trim().toLowerCase())).map(p => p.id));
    const employees = new Map<string, Set<number>>();
    for (const row of payroll) {
      if (row.positionId == null || !prepPositionIds.has(row.positionId)) continue;
      employees.set(row.date, (employees.get(row.date) ?? new Set<number>()).add(row.employeeId));
    }
    for (const [d, h] of hours) out.set(d, { paidHours: h.paidHours, people: h.people, pending: h.pending, employees: employees.get(d) ?? new Set() });
  }
  return out;
}

export interface PrepKpiDay {
  date: string;
  preps: number;
  fallbackPreps: number;
  earnedHours: number;
  paidHours: number;
  people: number;
  /** Shifts not yet approved: hours from the punch clock or rota. */
  pending: boolean;
  /** Prep done by people not on a prep shift that day (builders, ovens…): shown, not scored. */
  helpPreps: number;
  helpHours: number;
  /** Why there's no score, when there isn't one. */
  noScoreReason?: "mostly_help" | "no_shift" | null;
  score: number | null;
  band: "platinum" | "green" | "amber" | "red" | "neutral";
  live?: boolean;
}

/** A day's preps split into the prep team's and other people's help. */
function splitDay(preps: PrepByPerson[], team: Set<number>): { team: PrepDone[]; help: PrepDone[] } {
  const out = { team: [] as PrepDone[], help: [] as PrepDone[] };
  for (const p of preps) (p.plandayEmployeeId != null && team.has(p.plandayEmployeeId) ? out.team : out.help).push(p);
  return out;
}

function scoreDays(preps: Map<string, PrepByPerson[]>, paid: Map<string, PaidDay>, set: StandardsSet): PrepKpiDay[] {
  const days = [...new Set([...preps.keys(), ...paid.keys()])].sort();
  return days.map(date => {
    const p = paid.get(date) ?? { paidHours: 0, people: 0, pending: false, employees: new Set<number>() };
    const split = splitDay(preps.get(date) ?? [], p.employees);
    const e = earnedForDay(split.team, set);
    const help = earnedForDay(split.help, set);
    const share = teamShare(e.earnedHours, help.earnedHours);
    const noScoreReason = !(p.paidHours > 0) ? "no_shift" as const
      : share != null && share < MIN_TEAM_SHARE_TO_SCORE ? "mostly_help" as const : null;
    const score = noScoreReason ? null : roomScore(prepRatio(e.earnedHours, p.paidHours), set.standardRatio);
    return {
      date, ...e, paidHours: p.paidHours, people: p.people, pending: p.pending,
      helpPreps: help.preps, helpHours: help.earnedHours, noScoreReason, score, band: roomBand(score),
    };
  });
}

/** Build the standards from the timing so far and the 100% line from the
 *  last four weeks' finished days; saved, then kept fixed. */
export async function recalibratePrepKpi(): Promise<StandardsSet> {
  const today = londonDateString();
  const { sessions, breaks } = await loadSessions();
  const { clean } = cleanSessions(sessions, breaks);
  const set = buildStandards(clean.map(s => ({ itemKey: s.itemKey, minutes: s.minutes, grams: s.grams, count: s.count, countUnit: s.countUnit })), today);
  const from = addDaysIso(today, -CALIBRATION_DAYS);
  const to = addDaysIso(today, -1);
  const [preps, paid] = await Promise.all([prepsByDay(from, to), paidByDay(from, to)]);
  const ratios = [...paid.entries()]
    .filter(([, p]) => !p.pending)
    .map(([d, p]) => {
      const split = splitDay(preps.get(d) ?? [], p.employees);
      const team = earnedForDay(split.team, set).earnedHours;
      const share = teamShare(team, earnedForDay(split.help, set).earnedHours);
      // Only days the prep team clearly ran set the 100% line.
      return share != null && share >= MIN_TEAM_SHARE_TO_CALIBRATE ? prepRatio(team, p.paidHours) : null;
    });
  set.standardRatio = calibratePrepRatio(ratios);
  await setSetting(STANDARDS_KEY, JSON.stringify(set));
  cache = null;
  todayCache = null;
  return set;
}

let firstBuild: Promise<StandardsSet> | null = null;
export async function prepStandards(): Promise<StandardsSet> {
  const stored = await storedStandards();
  if (stored) return stored;
  // First read on a new server: build once, however many screens ask at once.
  firstBuild ??= recalibratePrepKpi().finally(() => { firstBuild = null; });
  return firstBuild;
}

let cache: { at: number; key: string; days: PrepKpiDay[] } | null = null;

/** Finished days in [from, to] (never today), newest first. */
export async function prepKpiDays(from: string, to: string): Promise<PrepKpiDay[]> {
  const last = addDaysIso(londonDateString(), -1);
  if (to > last) to = last;
  const key = `${from}|${to}`;
  if (cache && cache.key === key && Date.now() - cache.at < 15 * 60_000) return cache.days;
  const set = await prepStandards();
  const [preps, paid] = await Promise.all([prepsByDay(from, to), paidByDay(from, to)]);
  const days = scoreDays(preps, paid, set).reverse();
  cache = { at: Date.now(), key, days };
  return days;
}

/** Today so far: each shift only up to now. null when nobody's on prep yet. */
let todayCache: { at: number; day: PrepKpiDay | null } | null = null;
let todayLoading: Promise<PrepKpiDay | null> | null = null;

export async function prepKpiToday(): Promise<PrepKpiDay | null> {
  // Every prep iPad asks every few minutes: one Planday read per 2 minutes.
  if (todayCache && Date.now() - todayCache.at < 2 * 60_000) return todayCache.day;
  todayLoading ??= workOutToday()
    .then(day => { todayCache = { at: Date.now(), day }; return day; })
    .finally(() => { todayLoading = null; });
  return todayLoading;
}

async function workOutToday(): Promise<PrepKpiDay | null> {
  const today = londonDateString();
  const set = await prepStandards();
  const [preps, paid] = await Promise.all([prepsByDay(today, today), paidByDay(today, today, londonLocalTimestamp())]);
  const day = scoreDays(preps, paid, set).find(d => d.date === today);
  return day ? { ...day, live: true } : null;
}

/** The standards, named, for the page — biggest users of time first. */
export async function describedStandards(): Promise<Array<{ itemKey: string; name: string; standard: string; sessions: number; kind: string }>> {
  const set = await prepStandards();
  const r = await db.execute<{ key: string; name: string }>(sql`
    SELECT 'ingredient:' || id AS key, name FROM ingredients
    UNION ALL SELECT 'sub_recipe:' || id AS key, name FROM sub_recipes
  `);
  const names = new Map(r.rows.map(x => [x.key, x.name]));
  return Object.entries(set.items)
    .map(([itemKey, st]) => ({ itemKey, name: names.get(itemKey) ?? itemKey, standard: describeStandard(st), sessions: st.sessions, kind: st.kind }))
    .sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name));
}
