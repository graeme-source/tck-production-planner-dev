// The month-end labour as an estimate over ALL shifts, not only approved ones
// (Graeme, 1 Dec 2026: "just do all shifts to get a rough estimate ... look at
// unapproved shifts but take their punch clock times"). On the 3rd most of the
// last week isn't approved yet, so approved-only came out far too low.
//
//   approved shift            → as Planday has it (approval already moved
//                                its times to the punch in/out);
//   not approved, punched     → from the later of clock-in and the rota start
//                                to the clock-out (as the room score reads
//                                it), at its rate, less the rota's unpaid
//                                breaks;
//   not approved, no punch    → the rota times (someone may have forgotten
//                                to punch) — counted, and said so.
// Pure, tested. Objective I.
import type { PlandayShiftPayroll } from "../../services/planday";
import { punchedTimes } from "../room-kpi";

export interface Punch { shiftId: number | null; employeeId: number; startDateTime: string; endDateTime: string | null }

export interface EstimateCounts { approved: number; punched: number; rota: number }

const HOURLY = /hour/i;

/** London day of a Planday date-time ("2026-11-27T07:02:00" → "2026-11-27"). */
const dayOf = (dt: string) => dt.slice(0, 10);

export function estimateRows(
  allRows: readonly PlandayShiftPayroll[],
  approvedIds: ReadonlySet<number>,
  punches: readonly Punch[],
): { rows: PlandayShiftPayroll[]; counts: EstimateCounts } {
  const byShift = new Map<number, Punch>();
  const byPersonDay = new Map<string, Punch[]>();
  for (const p of punches) {
    if (!p.endDateTime) continue; // still clocked in — no out time to use
    if (p.shiftId != null) byShift.set(p.shiftId, p);
    const k = `${p.employeeId}|${dayOf(p.startDateTime)}`;
    byPersonDay.set(k, [...(byPersonDay.get(k) ?? []), p]);
  }
  const counts: EstimateCounts = { approved: 0, punched: 0, rota: 0 };
  const rows = allRows.map((r) => {
    if (approvedIds.has(r.id)) { counts.approved++; return r; }
    const sameDay = byPersonDay.get(`${r.employeeId}|${dayOf(r.date)}`) ?? [];
    const p = byShift.get(r.id) ?? (sameDay.length === 1 ? sameDay[0] : undefined);
    if (!p || !HOURLY.test(r.wage?.type ?? "")) { counts.rota++; return r; }
    // The room score's rule (lib/room-kpi.ts): from the later of clock-in and
    // the rota start, to the clock-out — so both read a shift the same way.
    const t = punchedTimes(r, p);
    const hours = (Date.parse(t.end) - Date.parse(t.start)) / 3_600_000;
    if (!t.punched || !(hours > 0) || hours > 16) { counts.rota++; return r; }
    counts.punched++;
    return { ...r, start: t.start, end: t.end, salary: Math.round(hours * r.wage.rate * 100) / 100 };
  });
  return { rows, counts };
}

/** The line the report shows about it. */
export function estimateNote(c: EstimateCounts): string | null {
  const notYet = c.punched + c.rota;
  if (notYet === 0) return null;
  const parts = [c.punched ? `${c.punched} at their punch-clock times` : null, c.rota ? `${c.rota} at their rota times (no punch to go on)` : null].filter(Boolean);
  return `Estimate: ${notYet} shift${notYet === 1 ? " isn't" : "s aren't"} approved in Planday yet — counted ${parts.join(" and ")}.`;
}
