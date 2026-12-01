// When the month-end report sends itself (Graeme, 1 Dec 2026): on the 3rd of
// the following month (moved from the 1st the same day), so the last days'
// shifts have all been worked and punched. Pure, tested. Objective I.

/** The day and hour (London) it goes. */
export const AUTO_SEND_DAY = 3;
export const AUTO_SEND_HOUR = 8;
/** If the 3rd's send fails (Planday down), it keeps trying each hour up to
 *  this day of the month. */
export const LAST_RETRY_DAY = 5;

/** "2026-12-01" → "2026-11-30": the month end before a date's month. */
export function previousMonthEndOf(londonDate: string): string {
  const [y, m] = londonDate.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1, 0));
  return d.toISOString().slice(0, 10);
}

/** The month end to send now, or null: on/after 08:00 on the 3rd (to the
 *  5th, if it hasn't gone yet), never twice. */
export function monthEndDueNow(londonDate: string, londonHour: number, alreadySent: (monthEnd: string) => boolean): string | null {
  const day = Number(londonDate.slice(8, 10));
  if (day < AUTO_SEND_DAY || day > LAST_RETRY_DAY) return null;
  if (day === AUTO_SEND_DAY && londonHour < AUTO_SEND_HOUR) return null;
  const monthEnd = previousMonthEndOf(londonDate);
  return alreadySent(monthEnd) ? null : monthEnd;
}
