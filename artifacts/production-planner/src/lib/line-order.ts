/**
 * Putting a list's lines into a saved order (sub-recipe lines — Graeme,
 * 11 Dec 2026; Objective B). Pure, so the make checklist and the editor
 * order the same way. Server: routes/sub-recipe-line-order.ts.
 */

/** `items` in the saved `order`. A line the order doesn't know (added since)
 *  goes to the end, in the order it arrived; a key with no line is ignored. */
export function applyLineOrder<T extends { key: string }>(items: readonly T[], order: readonly string[] | null | undefined): T[] {
  if (!order || order.length === 0) return [...items];
  const pos = new Map(order.map((k, i) => [k, i]));
  return items
    .map((item, i) => ({ item, i, p: pos.get(item.key) }))
    .sort((a, b) => {
      if (a.p != null && b.p != null) return a.p - b.p;
      if ((a.p == null) !== (b.p == null)) return a.p == null ? 1 : -1;
      return a.i - b.i;
    })
    .map(x => x.item);
}

/** `keys` with the one at `index` moved one place up (-1) or down (+1).
 *  A move off either end changes nothing. */
export function moveLine(keys: readonly string[], index: number, delta: -1 | 1): string[] {
  const to = index + delta;
  if (index < 0 || index >= keys.length || to < 0 || to >= keys.length) return [...keys];
  const next = [...keys];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}
