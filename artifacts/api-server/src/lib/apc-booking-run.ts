/**
 * One APC booking run at a time (Graeme, 7 Dec 2026). He started booking the
 * day's 149 labels; a second computer loaded the screen mid-run, saw only
 * the first few as booked, and booked "the rest" — which the first run was
 * still working through. 89 orders ended up with two consignments.
 *
 * The rule: while a run is going, nobody else can start one — the server
 * refuses, and every open screen shows who is booking and how far it has
 * got. Pure words and rules here; the lock itself is
 * services/apc-booking-run.ts. Objective C.
 */
export interface BookingRun {
  tag: string;
  byUserId: number | null;
  byName: string | null;
  /** ISO time the run started. */
  startedAt: string;
  /** Orders in the run, and how many it has dealt with so far. */
  total: number;
  done: number;
}

/** A run that has shown no sign of life for this long is not shown as going
 *  (the lock itself is released by the database when a run dies). */
export const BOOKING_RUN_STALE_MS = 30 * 60_000;

export function runIsLive(run: BookingRun | null, nowMs: number): run is BookingRun {
  if (!run) return false;
  const started = Date.parse(run.startedAt);
  return Number.isFinite(started) && nowMs - started < BOOKING_RUN_STALE_MS;
}

/** What someone else is told while a run is going. */
export function bookingBusyMessage(run: BookingRun | null): string {
  if (!run) return "Someone else is booking APC labels right now. Wait for them to finish — nothing was booked from here.";
  const who = run.byName?.trim() || "Someone else";
  const progress = run.total > 0 ? ` (${Math.min(run.done, run.total)} of ${run.total} done)` : "";
  return `${who} is booking APC labels right now${progress}. Wait for that to finish — nothing was booked from here.`;
}
