import { describe, it, expect } from "vitest";
import { crossSearchHref, crossSearchMatches } from "./recipe-cross-search";

const items = [
  { id: 1, name: "Red Wine Gravy" },
  { id: 2, name: "Tomato sauce" },
  { id: 3, name: "6 hour red wine reduction", archivedAt: "2026-01-01" },
  { id: 4, name: "Beef in RED WINE", isDraft: true },
];

describe("crossSearchMatches", () => {
  it("shows nothing until there is a search", () => {
    expect(crossSearchMatches(items, "")).toEqual([]);
    expect(crossSearchMatches(items, " r ")).toEqual([]);
    expect(crossSearchMatches(undefined, "red wine")).toEqual([]);
  });

  it("finds names containing the search in any letter case, archived last", () => {
    expect(crossSearchMatches(items, " red WINE ")).toEqual([
      { id: 4, name: "Beef in RED WINE", note: "draft" },
      { id: 1, name: "Red Wine Gravy", note: null },
      { id: 3, name: "6 hour red wine reduction", note: "archived" },
    ]);
  });

  it("returns nothing when no name matches", () => {
    expect(crossSearchMatches(items, "custard")).toEqual([]);
  });
});

describe("crossSearchHref", () => {
  it("opens the item's editor on the other page", () => {
    expect(crossSearchHref("sub-recipes", 12)).toBe("/sub-recipes?edit=12");
    expect(crossSearchHref("recipes", 7)).toBe("/recipes?edit=7");
  });
});
