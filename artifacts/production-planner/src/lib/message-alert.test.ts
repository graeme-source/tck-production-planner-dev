import { describe, expect, it } from "vitest";
import { CHIME_GAP_MS, chimeDue, unreadWentUp } from "./message-alert";

describe("new-message alert (Graeme, 30 Nov 2026)", () => {
  it("dings when the unread count goes up, not on the first look or when it falls", () => {
    expect(unreadWentUp(null, 3)).toBe(false);
    expect(unreadWentUp(2, 3)).toBe(true);
    expect(unreadWentUp(3, 3)).toBe(false);
    expect(unreadWentUp(3, 0)).toBe(false);
  });

  it("plays one chime however many places notice the same message", () => {
    expect(chimeDue(10_000, -Infinity)).toBe(true);
    expect(chimeDue(10_000 + CHIME_GAP_MS - 1, 10_000)).toBe(false);
    expect(chimeDue(10_000 + CHIME_GAP_MS, 10_000)).toBe(true);
  });
});
