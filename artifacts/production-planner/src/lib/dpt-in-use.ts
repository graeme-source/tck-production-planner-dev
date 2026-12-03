/**
 * Default Production Targets: "in use only" filter (Graeme, 3 Dec 2026 —
 * "filter out anything that's on naught… so I can just see the stuff that
 * I'm actually using… a much smaller table that I can see all the numbers
 * in respect to each other"). Objective I (clear, usable screens).
 *
 * A recipe is in use when it has packs sold typed against it. A row that has
 * been in use while the filter is on stays put even if its number is cleared
 * to 0 — otherwise the row would vanish under your fingers mid-edit.
 */
export function inUseIds(
  recipeIds: readonly number[],
  packsSold: Readonly<Record<number, number>>,
  /** Rows already shown since the filter was switched on. */
  kept: ReadonlySet<number> = new Set(),
): Set<number> {
  const out = new Set<number>();
  for (const id of recipeIds) {
    if (kept.has(id) || (packsSold[id] ?? 0) > 0) out.add(id);
  }
  return out;
}
