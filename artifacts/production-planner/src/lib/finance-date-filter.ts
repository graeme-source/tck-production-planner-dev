/**
 * The date filter on Finance → Outstanding transactions (Graeme, 1 Dec 2026:
 * "look for everything this month, for example, or last month"). The periods
 * are the app's standard ones (lib/roas.ts PERIOD_PRESETS, the one picker),
 * plus "All dates", which is where the list opens — nothing hidden until
 * someone picks a period.
 */
import { customWindow, periodWindow, type PeriodPresetId } from "./roas";

export type TxnDateChoice = PeriodPresetId | "custom" | "all";

export interface TxnDateRange {
  choice: TxnDateChoice;
  /** YYYY-MM-DD, inclusive. Ignored for "all". */
  from: string;
  to: string;
}

export const ALL_DATES: TxnDateRange = { choice: "all", from: "", to: "" };

export function rangeForPreset(id: PeriodPresetId, now: Date = new Date()): TxnDateRange {
  const w = periodWindow(id, now);
  return { choice: id, from: w.from, to: w.to };
}

/** True when a transaction's date (YYYY-MM-DD) falls in the range. A range
 *  with a missing end is open on that side; From after To matches nothing. */
export function inTxnRange(lineDate: string, range: TxnDateRange): boolean {
  if (range.choice === "all") return true;
  const day = lineDate.slice(0, 10);
  if (range.from && day < range.from) return false;
  if (range.to && day > range.to) return false;
  return true;
}

/** The button's words: "All dates", "Last month", "1 Nov – 30 Nov". */
export function txnRangeLabel(range: TxnDateRange, now: Date = new Date()): string {
  if (range.choice === "all") return "All dates";
  if (range.choice !== "custom") return periodWindow(range.choice, now).label;
  const d = (s: string) =>
    s ? new Date(`${s}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "…";
  if (range.from && range.from === range.to) return d(range.from);
  return `${d(range.from)} – ${d(range.to)}`;
}

/** The PeriodWindow the shared picker shows for a range ("all" shows the
 *  current month, so its dates start somewhere sensible). */
export function pickerWindow(range: TxnDateRange, now: Date = new Date()) {
  if (range.choice === "all") return periodWindow("monthToDate", now);
  if (range.choice === "custom") return customWindow(range.from, range.to, now);
  return periodWindow(range.choice, now);
}
