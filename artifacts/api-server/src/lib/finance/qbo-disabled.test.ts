import { describe, expect, it } from "vitest";
import { qboDisabled } from "./qbo-disabled";

// Graeme, 2 Dec 2026: local servers must never touch QuickBooks (the local
// database holds the live tokens; a refresh would sign live out).
describe("QBO_DISABLED", () => {
  it("is on only when set to 1 or true", () => {
    expect(qboDisabled({ QBO_DISABLED: "1" })).toBe(true);
    expect(qboDisabled({ QBO_DISABLED: "true" })).toBe(true);
    expect(qboDisabled({})).toBe(false);
    expect(qboDisabled({ QBO_DISABLED: "0" })).toBe(false);
  });
});
