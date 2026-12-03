// ── Finish times: the morning's estimate against what happened ─────────────
//
// Graeme, 3 Dec 2026 (Objective G): "keep a record every morning of the
// estimated finish times before we start anything, and then have a
// comparison report (so we can see what the difference of the actual finish
// time is for any given day on all of these different predictions)". The
// record and the sums are the server's (GET /api/finish-times/record); this
// file only puts them into words for Analytics → KPIs → Finish times. Pure.
import { formatClock, formatDuration } from "@workspace/production-schedule";

/** "room" is the packing and wrapping shift: one team, one finish time. */
export const RECORD_STATIONS = ["line", "room", "prep"] as const;
export type RecordStation = (typeof RECORD_STATIONS)[number];

export const RECORD_STATION_NAMES: Record<RecordStation, string> = {
  line: "Production line",
  room: "Packing & wrapping",
  prep: "Prep",
};

export interface ReportStation {
  estimateMinutes: number;
  cleanDownMinutes: number;
  actualMinutes: number | null;
  /** + later than estimated; null without an actual, and for today. */
  differenceMinutes: number | null;
}

export interface StationSummary {
  days: number;
  averageDifference: number | null;
  typicalMiss: number | null;
  later: number;
  earlier: number;
}

export interface FinishTimeReport {
  from: string;
  to: string;
  today: string;
  days: Array<{ date: string; today: boolean; stations: Partial<Record<RecordStation, ReportStation>> }>;
  summary: Record<RecordStation, StationSummary>;
}

/** Within this many minutes of the estimate reads as on time (the server's own line). */
export const ON_TIME_WITHIN_MINUTES = 5;

export type DifferenceTone = "later" | "earlier" | "on-time" | "none";

export function differenceTone(minutes: number | null | undefined): DifferenceTone {
  if (minutes == null) return "none";
  if (minutes > ON_TIME_WITHIN_MINUTES) return "later";
  if (minutes < -ON_TIME_WITHIN_MINUTES) return "earlier";
  return "on-time";
}

/** "16m later", "1h 5m earlier", "On time", "—". */
export function differenceWords(minutes: number | null | undefined): string {
  const tone = differenceTone(minutes);
  if (tone === "none") return "—";
  if (tone === "on-time") return "On time";
  return `${formatDuration(Math.abs(minutes!))} ${tone}`;
}

/** The time a station's work was estimated / really done: "14:34", "—". */
export function clockOrDash(minutes: number | null | undefined): string {
  return minutes == null ? "—" : formatClock(minutes);
}

/** A station's run of days in a line: "12m later on average". */
export function summaryHeadline(s: StationSummary): string {
  if (s.days === 0 || s.averageDifference == null) return "No finished days yet";
  const tone = differenceTone(s.averageDifference);
  return tone === "on-time" ? "On time on average" : `${formatDuration(Math.abs(s.averageDifference))} ${tone} on average`;
}

/** "9 days · a typical day is 14m out". */
export function summaryDetail(s: StationSummary): string {
  if (s.days === 0) return "";
  const days = `${s.days} ${s.days === 1 ? "day" : "days"}`;
  return s.typicalMiss == null ? days : `${days} · a typical day is ${formatDuration(s.typicalMiss)} out`;
}
