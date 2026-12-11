import { describe, expect, it } from "vitest";
import { carryOverOrder, checkSubmittedOrder, lineKey, sortLines, type OrderedLine } from "./sub-recipe-line-order";

const ing = (id: number, sortOrder: number | null = null): OrderedLine => ({ kind: "ing", id, sortOrder });
const comp = (id: number, sortOrder: number | null = null): OrderedLine => ({ kind: "comp", id, sortOrder });

describe("sortLines", () => {
  it("never-ordered lines keep today's order: ingredients then sub-recipes, as typed", () => {
    expect(sortLines([comp(3), ing(12), ing(11)]).map(lineKey)).toEqual(["ing-11", "ing-12", "comp-3"]);
  });
  it("follows the saved order, across both kinds", () => {
    expect(sortLines([ing(11, 3), comp(3, 1), ing(12, 2)]).map(lineKey)).toEqual(["comp-3", "ing-12", "ing-11"]);
  });
  it("a line added since the list was ordered goes after the ordered ones", () => {
    expect(sortLines([ing(20), ing(11, 2), ing(12, 1)]).map(lineKey)).toEqual(["ing-12", "ing-11", "ing-20"]);
  });
});

describe("checkSubmittedOrder", () => {
  const current = [ing(1), ing(2), comp(1)];
  it("accepts every line exactly once", () => {
    expect(checkSubmittedOrder(["comp-1", "ing-2", "ing-1"], current)).toBe(true);
  });
  it("refuses a missing, unknown or repeated line", () => {
    expect(checkSubmittedOrder(["ing-1", "ing-2"], current)).toBe(false);
    expect(checkSubmittedOrder(["ing-1", "ing-2", "ing-9"], current)).toBe(false);
    expect(checkSubmittedOrder(["ing-1", "ing-1", "comp-1"], current)).toBe(false);
  });
});

describe("carryOverOrder", () => {
  const L = (kind: "ing" | "comp", refId: number, quantity: number) => ({ kind, refId, quantity });
  it("keeps the saved order when the recipe is saved again unchanged", () => {
    // Display order: wine, butter, a rub. The form sends ingredients then components.
    const old = [L("ing", 130, 2.02), L("comp", 7, 0.1), L("ing", 65, 105)];
    const next = [L("ing", 130, 2.02), L("ing", 65, 105), L("comp", 7, 0.1)];
    expect(carryOverOrder(old, next)).toEqual([1, 3, 2]);
  });
  it("a changed amount keeps its place; a new line goes to the end", () => {
    const old = [L("ing", 2, 1), L("ing", 1, 1)];
    const next = [L("ing", 1, 5), L("ing", 2, 1), L("ing", 3, 1)];
    expect(carryOverOrder(old, next)).toEqual([2, 1, 3]);
  });
  it("the same ingredient twice is matched by amount, so the two lots don't swap", () => {
    // Red onions: 0.4 kg (caramelised) was moved above 0.39 kg (sweated).
    const old = [L("ing", 13, 0.4), L("ing", 65, 105), L("ing", 13, 0.39)];
    const next = [L("ing", 65, 105), L("ing", 13, 0.39), L("ing", 13, 0.4)];
    expect(carryOverOrder(old, next)).toEqual([2, 3, 1]);
  });
  it("a first save with nothing before it numbers ingredients then sub-recipes", () => {
    expect(carryOverOrder([], [L("comp", 7, 1), L("ing", 1, 1), L("ing", 2, 1)])).toEqual([3, 1, 2]);
  });
});
