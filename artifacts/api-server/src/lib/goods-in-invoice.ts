/**
 * The invoice photographed at goods-in, checked against the delivery
 * (Graeme, 1 Dec 2026) — the pure half. Objectives D and I.
 *
 * The invoice is what the supplier says they sent, so its numbers are the
 * SUGGESTION for what's marked received ("the butcher's 20 kg of pork is
 * 21.2 kg because that's how the cut comes"). A line we ordered that isn't on
 * the invoice was probably not sent (Brakes: "we haven't got any, we haven't
 * invoiced for it") — the suggestion is to mark it not received, i.e. missing.
 * The team still checks physically; this saves going line by line.
 *
 * Quantities: an invoice line's quantity × native_per_unit is in the
 * ingredient's own unit (kg, each…); the order line may be in packs or
 * pallets, so it's converted back into the line's unit.
 */

export interface OrderLineForCheck {
  lineId: number;
  ingredientId: number | null;
  name: string;
  /** purchase_order_lines.unit — "kg", "packs", "pallets", "bottles", "each"… */
  unit: string | null;
  quantityOrdered: number;
  /** What goods-in recorded, when it has (testing on old deliveries). */
  quantityReceived?: number | null;
  packWeight: number;
  palletSize: number | null;
}

export interface InvoiceLineForCheck {
  description: string;
  quantity: number | null;
  unit: string | null;
  isCharge: boolean;
  ingredientId: number | null;
  nativePerUnit: number | null;
}

export type CheckStatus = "matches" | "differs" | "not_invoiced" | "unclear" | "not_checked";

export interface CheckRow {
  lineId: number;
  name: string;
  unit: string | null;
  ordered: number;
  /** What goods-in recorded, null when not yet received. */
  received: number | null;
  /** What the invoice says, in the order line's unit (null when not invoiced / unclear). */
  invoiced: number | null;
  status: CheckStatus;
  /** What to mark received: the invoiced amount, 0 for not invoiced, null = leave it. */
  suggestReceived: number | null;
  /** The invoice's own wording for this item (for an unclear line). */
  invoiceText: string | null;
}

export interface InvoiceCheck {
  rows: CheckRow[];
  /** Goods on the invoice that aren't on our order. */
  extras: Array<{ description: string; quantity: number | null; unit: string | null }>;
}

/** Within half a percent counts as the same (rounding on weighed goods). */
const SAME = 0.005;

/** Native units (kg, each…) → the order line's unit. */
export function nativeToLineUnit(native: number, unit: string | null, packWeight: number, palletSize: number | null): number {
  const pack = packWeight > 0 ? packWeight : 1;
  if (unit === "pallets") return native / ((palletSize && palletSize > 0 ? palletSize : 1) * pack);
  if (unit === "packs" || unit === "bottles") return native / pack;
  return native;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function checkInvoiceAgainstOrder(order: OrderLineForCheck[], invoice: InvoiceLineForCheck[]): InvoiceCheck {
  const goods = invoice.filter((l) => !l.isCharge);
  const onOrder = new Set(order.map((l) => l.ingredientId).filter((id): id is number => id != null));

  // Invoiced amount per ingredient, in its own unit; and lines we couldn't convert.
  const nativeByIngredient = new Map<number, number>();
  const unclearByIngredient = new Map<number, string>();
  for (const l of goods) {
    if (l.ingredientId == null) continue;
    if (l.quantity == null || l.nativePerUnit == null) {
      unclearByIngredient.set(l.ingredientId, `${l.description}${l.quantity != null ? ` — ${l.quantity}${l.unit ? ` ${l.unit}` : ""}` : ""}`);
      continue;
    }
    nativeByIngredient.set(l.ingredientId, (nativeByIngredient.get(l.ingredientId) ?? 0) + l.quantity * l.nativePerUnit);
  }

  // Two order lines for the same ingredient share its invoiced amount in
  // proportion to what each ordered.
  const orderedByIngredient = new Map<number, number>();
  for (const l of order) if (l.ingredientId != null) orderedByIngredient.set(l.ingredientId, (orderedByIngredient.get(l.ingredientId) ?? 0) + Math.max(0, l.quantityOrdered));
  const linesPerIngredient = new Map<number, number>();
  for (const l of order) if (l.ingredientId != null) linesPerIngredient.set(l.ingredientId, (linesPerIngredient.get(l.ingredientId) ?? 0) + 1);

  const rows: CheckRow[] = order.map((l) => {
    const base = { lineId: l.lineId, name: l.name, unit: l.unit, ordered: l.quantityOrdered, received: l.quantityReceived ?? null, invoiceText: null as string | null };
    if (l.ingredientId == null) return { ...base, invoiced: null, status: "not_checked", suggestReceived: null };
    const native = nativeByIngredient.get(l.ingredientId);
    if (native == null) {
      const unclear = unclearByIngredient.get(l.ingredientId);
      if (unclear) return { ...base, invoiced: null, status: "unclear", suggestReceived: null, invoiceText: unclear };
      return { ...base, invoiced: null, status: "not_invoiced", suggestReceived: 0 };
    }
    const totalOrdered = orderedByIngredient.get(l.ingredientId) ?? 0;
    const share = (linesPerIngredient.get(l.ingredientId) ?? 1) > 1 && totalOrdered > 0 ? Math.max(0, l.quantityOrdered) / totalOrdered : 1;
    const invoiced = round2(nativeToLineUnit(native * share, l.unit, l.packWeight, l.palletSize));
    const same = l.quantityOrdered > 0 ? Math.abs(invoiced - l.quantityOrdered) / l.quantityOrdered <= SAME : invoiced === 0;
    return { ...base, invoiced, status: same ? "matches" : "differs", suggestReceived: invoiced };
  });

  const extras = goods
    .filter((l) => l.ingredientId == null || !onOrder.has(l.ingredientId))
    .map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit }));

  return { rows, extras };
}
