/**
 * The months an investor report covers (Graeme, 2 Dec 2026: "every 3 months
 * for the previous 3 months"). Months are "YYYY-MM" keys. Pure.
 */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const isMonthKey = (m: unknown): m is string => typeof m === "string" && MONTH.test(m);

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}

/** Every month from `from` to `to`, inclusive. Empty when `from` is after `to`. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 240; m = addMonths(m, 1)) out.push(m);
  return out;
}

export const monthName = (m: string) => NAMES[Number(m.slice(5, 7)) - 1]!;
/** "SEP" — the chart's column label. */
export const monthShort = (m: string) => monthName(m).slice(0, 3).toUpperCase();

/** "September–November 2026"; "December 2026–February 2027"; "November 2026". */
export function periodLabel(from: string, to: string): string {
  const fy = from.slice(0, 4);
  const ty = to.slice(0, 4);
  if (from === to) return `${monthName(from)} ${fy}`;
  return fy === ty ? `${monthName(from)}–${monthName(to)} ${ty}` : `${monthName(from)} ${fy}–${monthName(to)} ${ty}`;
}

/** "Sep–Nov 2026" — for cards and tile captions. */
export function shortPeriodLabel(from: string, to: string): string {
  const s = (m: string) => monthName(m).slice(0, 3);
  if (from === to) return `${s(from)} ${from.slice(0, 4)}`;
  return from.slice(0, 4) === to.slice(0, 4) ? `${s(from)}–${s(to)} ${to.slice(0, 4)}` : `${s(from)} ${from.slice(0, 4)}–${s(to)} ${to.slice(0, 4)}`;
}

export interface Period { from: string; to: string }

/** The last `length` finished months before today's month: the next report's default. */
export function lastFinishedMonths(today: string, length = 3): Period {
  const to = addMonths(today.slice(0, 7), -1);
  return { from: addMonths(to, -(length - 1)), to };
}

/** The last month the reports made before the planner covered: the July
 *  2026 report (made in InDesign) ran January–May 2026. Only used until a
 *  report made here has been finalised. */
export const LAST_MONTH_REPORTED_BEFORE_PLANNER = "2026-05";

/** The next report (Graeme, 2 Dec 2026: "default from the month after the
 *  last month reported and for 3 full calendar months"). `lastReportedTo` is
 *  the last month of the latest report made final or sent. */
export function nextReportPeriod(lastReportedTo: string | null, length = 3): Period {
  const from = addMonths(lastReportedTo ?? LAST_MONTH_REPORTED_BEFORE_PLANNER, 1);
  return { from, to: addMonths(from, length - 1) };
}

/** True once every month of the period has ended. */
export const periodFinished = (p: Period, today: string) => p.to < today.slice(0, 7);

export const periodLength = (p: Period) => monthsBetween(p.from, p.to).length;

/** The same number of months straight before. */
export function previousPeriod(p: Period): Period {
  const n = periodLength(p);
  return { from: addMonths(p.from, -n), to: addMonths(p.from, -1) };
}

export const lastYearPeriod = (p: Period): Period => ({ from: addMonths(p.from, -12), to: addMonths(p.to, -12) });

/** January to the period's last month: the "year to date" chart. */
export const yearToDate = (p: Period): Period => ({ from: `${p.to.slice(0, 4)}-01`, to: p.to });

/** Every month the report's numbers need: the period, the one before, the
 *  same months last year and the year to date. */
export function factMonths(p: Period): Period {
  const starts = [p.from, previousPeriod(p).from, lastYearPeriod(p).from, yearToDate(p).from].sort();
  return { from: starts[0]!, to: p.to };
}

/** A month's books are often still being finished in the first fortnight
 *  after it ends: true while the period's last month is that fresh. */
export function booksMayBeOpen(p: Period, today: string): boolean {
  const next = addMonths(p.to, 1);
  return today.slice(0, 7) <= next && today < `${next}-15`;
}
