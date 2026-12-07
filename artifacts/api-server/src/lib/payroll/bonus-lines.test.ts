import { describe, expect, it } from "vitest";
import { bonusMonthForPeriod, bonusMonthLabel, lockKeyPerson, lockedPaid, payrollBonuses } from "./bonus-lines";

describe("bonusMonthForPeriod", () => {
  it("December's payroll (25 Nov – 24 Dec) carries November", () => {
    expect(bonusMonthForPeriod("2026-12-24")).toBe("2026-11");
  });
  it("January's payroll carries December of the year before", () => {
    expect(bonusMonthForPeriod("2027-01-24")).toBe("2026-12");
  });
  it("names the month", () => {
    expect(bonusMonthLabel("2026-11")).toBe("November 2026");
  });
});

describe("lockedPaid", () => {
  it("reads a locked month", () => {
    expect(lockedPaid(JSON.stringify({ profit: null, lock: { paid: 504, lockedAt: "2026-12-10T09:00:00Z" } }))).toEqual({ paid: 504, lockedAt: "2026-12-10T09:00:00Z" });
  });
  it("an unlocked month adds nothing", () => {
    expect(lockedPaid(JSON.stringify({ profit: 30000, revenueOverride: null }))).toBeNull();
    expect(lockedPaid(JSON.stringify({ lock: null }))).toBeNull();
    expect(lockedPaid("not json")).toBeNull();
    expect(lockedPaid(null)).toBeNull();
  });
});

describe("lockKeyPerson", () => {
  it("finds the person for that month only", () => {
    expect(lockKeyPerson("staff_bonus_lock:12:2026-11", "2026-11")).toBe(12);
    expect(lockKeyPerson("staff_bonus_lock:12:2026-10", "2026-11")).toBeNull();
    expect(lockKeyPerson("staff_bonus_month:2026-11", "2026-11")).toBeNull();
  });
});

describe("payrollBonuses", () => {
  const people = [
    { plandayEmployeeId: 100, appUserId: 9, grossPay: 2000.5 },
    { plandayEmployeeId: 200, appUserId: null, grossPay: 1500 },
  ];
  it("adds the locked bonus to that person's gross pay", () => {
    const r = payrollBonuses("2026-11", [{ userId: 9, name: "Sample Person", plandayEmployeeId: 100, paid: 504, lockedAt: null }], people);
    expect(r.total).toBe(504);
    expect(r.bonuses[0]).toMatchObject({ appUserId: 9, monthLabel: "November 2026", amount: 504, grossPay: 2000.5, totalWithBonus: 2504.5 });
  });
  it("matches by Planday id when the report has no People id", () => {
    const r = payrollBonuses("2026-11", [{ userId: 4, name: "Other", plandayEmployeeId: 200, paid: 100, lockedAt: null }], people);
    expect(r.bonuses[0]?.totalWithBonus).toBe(1600);
  });
  it("still lists someone with no shifts in the period", () => {
    const r = payrollBonuses("2026-11", [{ userId: 77, name: "Salaried", plandayEmployeeId: null, paid: 250, lockedAt: null }], people);
    expect(r.bonuses[0]).toMatchObject({ grossPay: null, totalWithBonus: 250 });
  });
  it("leaves out a bonus locked at nothing", () => {
    expect(payrollBonuses("2026-11", [{ userId: 9, name: "Sample Person", plandayEmployeeId: 100, paid: 0, lockedAt: null }], people)).toEqual({ bonuses: [], total: 0 });
  });
});
