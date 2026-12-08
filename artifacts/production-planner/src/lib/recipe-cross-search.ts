/**
 * Searching recipes also finds sub-recipes, and the other way round
 * (Graeme, 8 Dec 2026 — "I can't remember if it's a sub-recipe or a
 * top-level recipe"). Each page keeps its own table; these are the matches
 * from the OTHER list, shown in a separate panel only while searching.
 * Objective C.
 */

export interface CrossSearchItem {
  id: number;
  name: string;
  archivedAt?: string | null;
  isDraft?: boolean;
}

export interface CrossSearchMatch {
  id: number;
  name: string;
  /** Shown beside the name so a draft or archived recipe isn't a surprise. */
  note: "draft" | "archived" | null;
}

/** Fewer letters than this matches half the list, so nothing is shown. */
export const CROSS_SEARCH_MIN_LETTERS = 2;

/** Names containing the search, any letter case, A–Z; live ones before
 *  archived ones. Empty until there is something worth searching for. */
export function crossSearchMatches(items: readonly CrossSearchItem[] | undefined, query: string): CrossSearchMatch[] {
  const q = query.trim().toLowerCase();
  if (q.length < CROSS_SEARCH_MIN_LETTERS || !items) return [];
  return items
    .filter(i => i.name.toLowerCase().includes(q))
    .map(i => ({ id: i.id, name: i.name, note: i.archivedAt ? "archived" as const : i.isDraft ? "draft" as const : null }))
    .sort((a, b) => Number(a.note === "archived") - Number(b.note === "archived") || a.name.localeCompare(b.name));
}

/** Where a match opens: the other page, with that item's editor open. */
export function crossSearchHref(kind: "recipes" | "sub-recipes", id: number): string {
  return `/${kind}?edit=${id}`;
}
