import { describe, expect, it } from "vitest";
import { inUseIds } from "./dpt-in-use";

describe("inUseIds", () => {
  it("keeps only recipes with packs sold", () => {
    expect([...inUseIds([1, 2, 3], { 1: 162, 2: 0 })]).toEqual([1]);
  });
  it("keeps a row that was showing when its number is cleared to 0 mid-edit", () => {
    expect([...inUseIds([1, 2, 3], { 1: 0, 2: 0 }, new Set([1]))]).toEqual([1]);
  });
  it("drops kept ids for recipes that no longer exist", () => {
    expect([...inUseIds([2], { 2: 5 }, new Set([1]))]).toEqual([2]);
  });
});
