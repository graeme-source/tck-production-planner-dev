/** The last `n` finished month ends before a London date, newest first —
 *  the month-end report's choices on Finance → Payroll (1 Dec 2026). */
export function recentMonthEnds(today: string, n = 12): string[] {
  const [y, m] = today.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 0)).toISOString().slice(0, 10));
}
