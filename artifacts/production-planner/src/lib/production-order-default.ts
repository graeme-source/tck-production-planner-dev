/**
 * The default production order (app setting production_order_recipe_ids —
 * Create Plan sorts every new plan by it) follows a reorder made on the pack
 * report or the meeting's production slide (Graeme, 2 Dec 2026: "change it in
 * there. That updates the default order of production"). Objective C. Pure.
 *
 * The recipes on the reordered plan take their new order AMONG THEMSELVES, in
 * the slots they already held in the default; every recipe not on that plan
 * keeps its exact place — a day without The Donald doesn't lose its slot. A
 * recipe new to the default goes straight after the plan recipe dragged above
 * it (or before the one below it when it's first).
 */
export function mergeDefaultOrder(saved: readonly number[], planOrder: readonly number[]): number[] {
  const plan = [...new Set(planOrder)];
  const inPlan = new Set(plan);
  const known = new Set(saved);
  const out = [...saved];
  // 1) The plan's recipes already in the default fill their own slots, in the new order.
  const slots = out.map((id, i) => (inPlan.has(id) ? i : -1)).filter(i => i >= 0);
  const reordered = plan.filter(id => known.has(id));
  slots.forEach((slot, k) => { out[slot] = reordered[k]!; });
  // 2) New ones go after the plan recipe just above them.
  for (let i = 0; i < plan.length; i++) {
    const id = plan[i]!;
    if (known.has(id)) continue;
    const above = plan.slice(0, i).reverse().find(p => out.includes(p));
    const below = plan.slice(i + 1).find(p => out.includes(p));
    const at = above != null ? out.indexOf(above) + 1 : below != null ? out.indexOf(below) : out.length;
    out.splice(at, 0, id);
  }
  return out;
}
