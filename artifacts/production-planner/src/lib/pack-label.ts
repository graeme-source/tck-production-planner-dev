/**
 * The pack a Shopify line is, from its variant title, in plain words:
 * "8 Pack Bag" → "8-pack bag", "2 Pack" → "2-pack" (Graeme, 1 Dec 2026:
 * "it doesn't tell me there if they're 2-packs or 8-packs"). Anything that
 * doesn't name a pack size is shown as Shopify has it; null when there's no
 * variant title. Also the bag/pack totals for an order's headline.
 */
export function packLabel(variantTitle: string | null | undefined): string | null {
  const t = variantTitle?.trim();
  if (!t) return null;
  const m = /(\d+)\s*-?\s*pack(\s*bags?)?/i.exec(t);
  if (!m) return t;
  return `${m[1]}-pack${m[2] ? " bag" : ""}`;
}

/** "2 × 8-pack bags, 1 × 2-pack" — how many of each pack, biggest first. */
export function packTotals(lines: ReadonlyArray<{ variantTitle: string | null; quantity: number }>): string {
  const totals = new Map<string, number>();
  for (const l of lines) {
    const label = packLabel(l.variantTitle) ?? "item";
    totals.set(label, (totals.get(label) ?? 0) + l.quantity);
  }
  const size = (label: string) => Number(/^(\d+)/.exec(label)?.[1] ?? 0);
  return [...totals]
    .sort((a, b) => size(b[0]) - size(a[0]))
    .map(([label, n]) => `${n} × ${label}${n === 1 ? "" : "s"}`)
    .join(", ");
}
