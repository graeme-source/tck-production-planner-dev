// The locked-in bonuses a pay period pays (rules in bonus-lines.ts). Reads
// the Bonus calculator's own records (routes/staff-bonus.ts) — only the
// locked amount per person ever leaves here, never the scheme or the figures.
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { BONUS_FIRST_PERSON_KEY, monthKey } from "../staff-bonus-people";
import { bonusMonthForPeriod, lockKeyPerson, lockedPaid, payrollBonuses, type LockedBonus, type PayrollBonus } from "./bonus-lines";

export async function loadPayrollBonuses(
  periodTo: string,
  people: ReadonlyArray<{ plandayEmployeeId: number; appUserId: number | null; grossPay: number }>,
): Promise<{ bonuses: PayrollBonus[]; bonusTotal: number; bonusMonth: string }> {
  const month = bonusMonthForPeriod(periodTo);
  const rows = (await db.execute<{ key: string; value: string }>(sql`
    SELECT key, value FROM founder_settings
     WHERE key IN (${BONUS_FIRST_PERSON_KEY}, ${monthKey(month)}) OR key LIKE ${`staff_bonus_lock:%:${month}`}
  `)).rows;
  const paidBy = new Map<number, { paid: number; lockedAt: string | null }>();
  const first = Number(rows.find(r => r.key === BONUS_FIRST_PERSON_KEY)?.value);
  const firstLock = lockedPaid(rows.find(r => r.key === monthKey(month))?.value);
  if (firstLock && Number.isInteger(first) && first > 0) paidBy.set(first, firstLock);
  for (const r of rows) {
    const id = lockKeyPerson(r.key, month);
    const lock = id != null ? lockedPaid(r.value) : null;
    if (id != null && lock) paidBy.set(id, lock);
  }
  if (paidBy.size === 0) return { bonuses: [], bonusTotal: 0, bonusMonth: month };
  const users = (await db.execute<{ id: number; name: string; planday: number | null }>(sql`
    SELECT id, name, planday_employee_id AS planday FROM app_users
     WHERE id IN (${sql.join([...paidBy.keys()].map(id => sql`${id}`), sql`, `)})
  `)).rows;
  const locks: LockedBonus[] = users.map(u => ({
    userId: Number(u.id), name: u.name, plandayEmployeeId: u.planday != null ? Number(u.planday) : null, ...paidBy.get(Number(u.id))!,
  }));
  const r = payrollBonuses(month, locks, people);
  return { bonuses: r.bonuses, bonusTotal: r.total, bonusMonth: month };
}
