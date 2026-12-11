import { describe, expect, it } from "vitest";
import { applyLineOrder, moveLine } from "./line-order";

const items = ["ing-1", "ing-2", "comp-1"].map(key => ({ key }));
const keys = (xs: Array<{ key: string }>) => xs.map(x => x.key);

describe("applyLineOrder", () => {
  it("leaves the list alone when no order is saved", () => {
    expect(keys(applyLineOrder(items, null))).toEqual(["ing-1", "ing-2", "comp-1"]);
    expect(keys(applyLineOrder(items, []))).toEqual(["ing-1", "ing-2", "comp-1"]);
  });
  it("follows the saved order", () => {
    expect(keys(applyLineOrder(items, ["comp-1", "ing-2", "ing-1"]))).toEqual(["comp-1", "ing-2", "ing-1"]);
  });
  it("a line the order doesn't know goes last; a stale key is ignored", () => {
    expect(keys(applyLineOrder(items, ["ing-2", "ing-99", "ing-1"]))).toEqual(["ing-2", "ing-1", "comp-1"]);
  });
});

describe("moveLine", () => {
  it("moves a line up or down one place", () => {
    expect(moveLine(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveLine(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
  });
  it("does nothing off either end", () => {
    expect(moveLine(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(moveLine(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  });
});
