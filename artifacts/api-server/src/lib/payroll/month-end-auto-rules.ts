// When the month-end report sends itself (Graeme, 1 Dec 2026: "turn it on
// for automatically running it and sending it on the first day of the
// following month ... to the accountant's email address"). Pure, tested.
// Objective I.

/** The hour (London) on the 1st it goes — after the 25th → month-end shifts
 *  are all in Planday, before the accountant's day starts. */
export const AUTO_SEND_HOUR = 8;
/** If the 1st's send fails (Planday or Shopify down), it keeps trying each
 *  hour up to this day of the month. */
export const LAST_RETRY_DAY = 3;

/** "2026-12-01" → "2026-11-30": the month end before a date's month. */
export function previousMonthEndOf(londonDate: string): string {
  const [y, m] = londonDate.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1, 0));
  return d.toISOString().slice(0, 10);
}

/** The month end to send now, or null: on/after 08:00 on the 1st (to the
 *  3rd, if it hasn't gone yet), never twice. */
export function monthEndDueNow(londonDate: string, londonHour: number, alreadySent: (monthEnd: string) => boolean): string | null {
  const day = Number(londonDate.slice(8, 10));
  if (day < 1 || day > LAST_RETRY_DAY) return null;
  if (day === 1 && londonHour < AUTO_SEND_HOUR) return null;
  const monthEnd = previousMonthEndOf(londonDate);
  return alreadySent(monthEnd) ? null : monthEnd;
}
