import { describe, expect, it } from "vitest";
import { LockBody } from "./staff-bonus-schemas";

// What the page's lockFigures() sends (production-planner lib/staff-bonus.ts).
const lock = {
  revenue: 136849, profit: 10000, profitSource: "quickbooks",
  minimum: 120000, stretch: 180000, curveTop: 148021, bestMonth: { month: "2026-09", revenue: 148021 },
  scheme: { atMinimum: 50, atStretch: 500, curve: 2, step: 5000, perStep: 50, maxBonus: 750, profitFloorPct: 5, employerNiPct: 15 },
  revenueBonus: 213, paid: 213, cost: 245,
};

describe("locking in a bonus (29 Nov 2026)", () => {
  it("accepts the page's lock, best month or none", () => {
    expect(LockBody.safeParse(lock).success).toBe(true);
    expect(LockBody.safeParse({ ...lock, bestMonth: null, curveTop: 180000 }).success).toBe(true);
  });
  it("refuses a lock missing what was decided or carrying stray fields", () => {
    const { paid: _paid, ...noPaid } = lock;
    expect(LockBody.safeParse(noPaid).success).toBe(false);
    expect(LockBody.safeParse({ ...lock, lockedAt: "2026-12-15" }).success).toBe(false);
    expect(LockBody.safeParse({ ...lock, profitSource: "guess" }).success).toBe(false);
  });
});
