import { describe, expect, it } from "vitest";
import { statusAfterRemoval } from "./invoice-delete-plan";

describe("statusAfterRemoval", () => {
  it("a transaction whose only invoice was the wrong file needs its invoice again", () => {
    expect(statusAfterRemoval("matched", 0)).toBe("open");
    expect(statusAfterRemoval("done", 0)).toBe("open");
    expect(statusAfterRemoval("identified", 0)).toBe("open");
  });
  it("stays matched while another document is still on it", () => {
    expect(statusAfterRemoval("matched", 1)).toBe("matched");
    expect(statusAfterRemoval("done", 2)).toBe("matched");
  });
  it("leaves statuses documents didn't decide", () => {
    expect(statusAfterRemoval("open", 0)).toBe("open");
    expect(statusAfterRemoval("not_needed", 0)).toBe("not_needed");
  });
});
