/**
 * The order of a sub-recipe's lines (Graeme, 11 Dec 2026; Objective B).
 *
 * A sub-recipe's lines live in two tables — ingredients and the sub-recipes
 * inside it — and share one list on the make checklist. `sort_order`
 * (migration 0435) is a line's position in that one list. Pure rules here;
 * the routes do the reading and writing.
 *
 * A line's key is the one the make checklist already ticks by:
 * `ing-<row id>` or `comp-<row id>`.
 */

export type LineKind = "ing" | "comp";

export interface OrderedLine {
  kind: LineKind;
  /** Row id in its own table. */
  id: number;
  sortOrder: number | null;
}

export const lineKey = (l: { kind: LineKind; id: number }): string => `${l.kind}-${l.id}`;

/** Ordered lines first (by position), then never-ordered ones as before:
 *  ingredients, then sub-recipes, each in the order they were typed. */
export function sortLines<T extends OrderedLine>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => {
    if (a.sortOrder != null && b.sortOrder != null && a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    if ((a.sortOrder == null) !== (b.sortOrder == null)) return a.sortOrder == null ? 1 : -1;
    if (a.kind !== b.kind) return a.kind === "ing" ? -1 : 1;
    return a.id - b.id;
  });
}

/**
 * Check a submitted order against the lines the sub-recipe has now. It must
 * name every line exactly once — anything else means the recipe was edited
 * since the list was opened, and saving would scramble it.
 */
export function checkSubmittedOrder(submitted: readonly string[], current: readonly OrderedLine[]): boolean {
  const have = new Set(current.map(lineKey));
  if (submitted.length !== have.size) return false;
  const seen = new Set<string>();
  for (const k of submitted) {
    if (!have.has(k) || seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

export interface LineIdentity {
  kind: LineKind;
  /** ingredient id, or the component sub-recipe's id. */
  refId: number;
  quantity: number;
}

/**
 * The big sub-recipe save deletes every line and writes them again, so the
 * saved order has to be carried across by what each line IS, not its row id.
 *
 * `oldLines` are the lines before the save, already in display order.
 * `newLines` are the lines being written. Returns a sort_order for each new
 * line (same index): a line that was there before keeps its place, new lines
 * go to the end in the order they were added. The same ingredient listed
 * twice (red onions sweated, red onions caramelised) is matched by amount
 * first, then by turn.
 */
export function carryOverOrder(oldLines: readonly LineIdentity[], newLines: readonly LineIdentity[]): number[] {
  const taken = new Array<boolean>(oldLines.length).fill(false);
  const rank = new Array<number | null>(newLines.length).fill(null);
  const same = (a: LineIdentity, b: LineIdentity) => a.kind === b.kind && a.refId === b.refId;
  const claim = (exact: boolean) => {
    newLines.forEach((n, i) => {
      if (rank[i] != null) return;
      const j = oldLines.findIndex((o, oi) => !taken[oi] && same(o, n) && (!exact || Math.abs(o.quantity - n.quantity) < 1e-9));
      if (j >= 0) { taken[j] = true; rank[i] = j; }
    });
  };
  claim(true);
  claim(false);
  const order = newLines
    .map((n, i) => ({ i, rank: rank[i], kind: n.kind }))
    .sort((a, b) => {
      if (a.rank != null && b.rank != null) return a.rank - b.rank;
      if ((a.rank == null) !== (b.rank == null)) return a.rank == null ? 1 : -1;
      if (a.kind !== b.kind) return a.kind === "ing" ? -1 : 1;
      return a.i - b.i;
    });
  const out = new Array<number>(newLines.length).fill(0);
  order.forEach((o, pos) => { out[o.i] = pos + 1; });
  return out;
}
