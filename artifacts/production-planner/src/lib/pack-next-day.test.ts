import { describe, expect, it } from "vitest";
import { nextDayStock } from "./pack-next-day";

// Graeme, 2 Dec 2026: slide the pack report's last columns to tomorrow.
describe("pack report — the next despatch day", () => {
  it("tomorrow starts with what's left tonight; tomorrow's make covers tomorrow's pack", () => {
    // Garlic Cheese: 91 in the fridge, 47 still to wrap, 89 left today → 49 tomorrow.
    const s = nextDayStock({ stockNow: 91, stillToWrapToday: 47, leftToDispatchToday: 89, nextDispatch: 60, nextPlannedPacks: 35 });
    expect(s).toEqual({ have: 49, need: 60, surplus: -11, tone: "bad", cover: 24, prodTone: "ok" });
  });

  it("a shortfall today carries into tomorrow as a negative", () => {
    const s = nextDayStock({ stockNow: 10, stillToWrapToday: 0, leftToDispatchToday: 25, nextDispatch: 5, nextPlannedPacks: 0 });
    expect(s.have).toBe(-15);
    expect(s.tone).toBe("bad");
    expect(s.prodTone).toBe("bad");
  });

  it("within 10 spare is amber, like today's", () => {
    expect(nextDayStock({ stockNow: 40, stillToWrapToday: 0, leftToDispatchToday: 0, nextDispatch: 32, nextPlannedPacks: 0 }).tone).toBe("warn");
  });
});
