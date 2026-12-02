import { describe, expect, it } from "vitest";
import { mergeDefaultOrder } from "./production-order-default";

// Graeme, 2 Dec 2026: reordering on the pack report updates the default order.
describe("mergeDefaultOrder", () => {
  it("the plan's recipes take the new order in their own slots; others stay put", () => {
    // Default 1,2,3,4,5; today's plan is 1,3,5 dragged to 5,1,3; 2 and 4 weren't on it.
    expect(mergeDefaultOrder([1, 2, 3, 4, 5], [5, 1, 3])).toEqual([5, 2, 1, 4, 3]);
  });

  it("a recipe new to the default goes after the one dragged above it", () => {
    expect(mergeDefaultOrder([1, 2, 3], [3, 9, 1])).toEqual([3, 9, 2, 1]);
    // Dragged to the top: before the next plan recipe.
    expect(mergeDefaultOrder([1, 2], [7, 1])).toEqual([7, 1, 2]);
  });

  it("no default yet: the plan's order becomes it", () => {
    expect(mergeDefaultOrder([], [4, 2, 8])).toEqual([4, 2, 8]);
  });
});
