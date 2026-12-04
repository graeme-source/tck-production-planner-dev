import { describe, expect, it } from "vitest";
import { bonusMonths, lockKey, monthKey, resolveBonusPerson, schemeKey } from "./staff-bonus-people";

describe("bonusMonths — the whole year to date", () => {
  it("goes back to January, and three months ahead", () => {
    const months = bonusMonths("2026-12");
    expect(months[0]).toBe("2026-01");
    expect(months.at(-1)).toBe("2027-03");
    expect(months).toHaveLength(15);
    expect(months).toContain("2026-10");
  });

  it("still shows the two months before, early in a new year", () => {
    expect(bonusMonths("2027-01")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04"]);
    expect(bonusMonths("2027-02")[0]).toBe("2026-12");
    expect(bonusMonths("2027-03")[0]).toBe("2027-01");
  });
});

describe("one bonus per person", () => {
  it("keeps the original bonus where it always was", () => {
    const r = resolveBonusPerson(null, null);
    expect(r).toEqual({ ok: true, person: { kind: "first" } });
    if (!r.ok) return;
    expect(schemeKey(r.person)).toBe("staff_bonus_scheme");
    expect(lockKey(r.person, "2026-11")).toBeNull();
    expect(monthKey("2026-11")).toBe("staff_bonus_month:2026-11");
  });

  it("treats the person the first bonus is for as the original, by id", () => {
    expect(resolveBonusPerson(7, 7)).toEqual({ ok: true, person: { kind: "first" } });
  });

  it("gives anyone else their own scheme and locks", () => {
    const r = resolveBonusPerson(12, 7);
    expect(r).toEqual({ ok: true, person: { kind: "other", id: 12 } });
    if (!r.ok) return;
    expect(schemeKey(r.person)).toBe("staff_bonus_scheme:12");
    expect(lockKey(r.person, "2026-11")).toBe("staff_bonus_lock:12:2026-11");
  });

  it("won't guess whose the existing bonus is", () => {
    expect(resolveBonusPerson(12, null).ok).toBe(false);
  });
});
