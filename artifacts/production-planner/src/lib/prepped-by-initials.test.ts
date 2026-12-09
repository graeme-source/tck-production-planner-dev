import { describe, it, expect } from "vitest";
import { initialsOf, preppedBy } from "./prepped-by-initials";

describe("prepped-by initials", () => {
  it("makes two-letter initials", () => {
    expect(initialsOf("Graeme Carter")).toBe("GC");
    expect(initialsOf("  grant   macleod jones ")).toBe("GM");
    expect(initialsOf("Sam")).toBe("S");
  });
  it("lists each person once, in order, leaving out unnamed ticks", () => {
    expect(preppedBy([{ userName: "Sam Lee" }, { userName: null }, { userName: "Ann Wu" }, { userName: "Sam Lee" }, {}]))
      .toEqual([{ initials: "SL", fullName: "Sam Lee" }, { initials: "AW", fullName: "Ann Wu" }]);
    expect(preppedBy([])).toEqual([]);
  });
});
