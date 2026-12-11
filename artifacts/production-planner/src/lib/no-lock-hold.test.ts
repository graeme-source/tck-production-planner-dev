import { describe, expect, it } from "vitest";
import { idleAllowanceMs, noLockHeld, takeNoLockHold } from "./no-lock-hold";

describe("no-lock hold", () => {
  // Regression (11 Dec 2026): a delivery being checked in was PIN-locked
  // after 15 idle minutes and the typed use-by dates were lost.
  it("makes the idle allowance unlimited while a delivery is open", () => {
    expect(idleAllowanceMs(15 * 60_000)).toBe(15 * 60_000);
    const release = takeNoLockHold();
    expect(noLockHeld()).toBe(true);
    expect(3 * 3_600_000 >= idleAllowanceMs(15 * 60_000)).toBe(false);
    release();
    expect(idleAllowanceMs(15 * 60_000)).toBe(15 * 60_000);
  });

  it("counts holds, and releasing twice doesn't release someone else's", () => {
    const a = takeNoLockHold();
    const b = takeNoLockHold();
    a(); a();
    expect(noLockHeld()).toBe(true);
    b();
    expect(noLockHeld()).toBe(false);
  });
});
