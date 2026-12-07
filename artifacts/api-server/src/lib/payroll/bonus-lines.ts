/**
 * Bonuses on the payroll report — PURE, no I/O (Graeme, 7 Dec 2026; Objective
 * I: payroll is people's pay). "At the end of December, we will include any
 * bonuses calculated and active in the bonuses section of the business page
 * for the month of November, and add them to that person's pay."
 *
 *   - A pay period carries the bonuses of the calendar month BEFORE the one
 *     it ends in: 25 Nov – 24 Dec (December's payroll) carries November.
 *   - Only a bonus Graeme has LOCKED IN on The Business → Bonus calculator
 *     counts. An unlocked month adds nothing, whatever it's forecast to pay.
 *   - The amount is the locked "paid" figure: gross, before tax and NI.
 *
 * Loading lives in bonus-load.ts.
 */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const round2 = (n: number) => Math.round(n * 100) / 100;

/** "2026-12-24" → "2026-11": the month whose bonuses this period pays. */
export function bonusMonthForPeriod(periodTo: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(periodTo);
  if (!m) throw new Error(`Not a date: "${periodTo}"`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 2, 1)).toISOString().slice(0, 7);
}

/** "2026-11" → "November 2026". */
export function bonusMonthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${y}`;
}

/** The locked-in amount inside a stored bonus record ({ lock: { paid } });
 *  null when the month isn't locked or the record can't be read. */
export function lockedPaid(value: string | null | undefined): { paid: number; lockedAt: string | null } | null {
  if (!value) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return null; }
  const lock = (parsed as { lock?: { paid?: unknown; lockedAt?: unknown } | null } | null)?.lock;
  if (!lock || typeof lock.paid !== "number" || !Number.isFinite(lock.paid)) return null;
  return { paid: lock.paid, lockedAt: typeof lock.lockedAt === "string" ? lock.lockedAt : null };
}

/** The person id in another person's lock key ("staff_bonus_lock:12:2026-11"). */
export function lockKeyPerson(key: string, month: string): number | null {
  const m = /^staff_bonus_lock:(\d+):(\d{4}-\d{2})$/.exec(key);
  return m && m[2] === month ? Number(m[1]) : null;
}

export interface LockedBonus { userId: number; name: string; plandayEmployeeId: number | null; paid: number; lockedAt: string | null }

export interface PayrollBonus {
  appUserId: number;
  plandayEmployeeId: number | null;
  name: string;
  /** The month it was earned in, "2026-11", and "November 2026". */
  month: string;
  monthLabel: string;
  /** Gross, before tax and NI. */
  amount: number;
  /** Their gross pay on this report (null: no shifts in the period). */
  grossPay: number | null;
  /** Gross pay + bonus: what the bureau pays them gross. */
  totalWithBonus: number;
}

/** The period's bonus lines, biggest first. A locked bonus of nothing is left
 *  out — there's nothing to add to anyone's pay. */
export function payrollBonuses(
  month: string,
  locks: readonly LockedBonus[],
  people: ReadonlyArray<{ plandayEmployeeId: number; appUserId: number | null; grossPay: number }>,
): { bonuses: PayrollBonus[]; total: number } {
  const bonuses = locks.filter(l => l.paid > 0).map(l => {
    const person = people.find(p => (p.appUserId != null && p.appUserId === l.userId)
      || (l.plandayEmployeeId != null && p.plandayEmployeeId === l.plandayEmployeeId));
    const grossPay = person ? person.grossPay : null;
    return {
      appUserId: l.userId, plandayEmployeeId: person?.plandayEmployeeId ?? l.plandayEmployeeId, name: l.name,
      month, monthLabel: bonusMonthLabel(month), amount: round2(l.paid),
      grossPay, totalWithBonus: round2((grossPay ?? 0) + l.paid),
    };
  }).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  return { bonuses, total: round2(bonuses.reduce((n, b) => n + b.amount, 0)) };
}
