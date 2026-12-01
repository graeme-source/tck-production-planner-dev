/** The month end a pay period carries (Graeme, 1 Dec 2026: "the November one
 *  would go into the 25th October to 24th November ... we do the end-of-month
 *  report about 5 days later"): the last day of the month the period ends in.
 *  "2026-11-24" → "2026-11-30". */
export function monthEndForPeriodEnd(periodTo: string): string {
  const [y, m] = periodTo.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Ready once the month end has passed (London date), so every shift and
 *  order up to it is in. */
export function monthEndReady(monthEnd: string, londonToday: string): boolean {
  return londonToday > monthEnd;
}
