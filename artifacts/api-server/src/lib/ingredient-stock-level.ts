/**
 * The stock figure shown on the Ingredients and Supplies tables (Graeme,
 * 3 Dec 2026): what we have now, worked forward from the last count. Pure;
 * services/ingredient-stock.ts reads the data. Objective C.
 *
 *   stock = last count + deliveries booked in since − usage the app has seen
 *
 * A supply used per order (boxes, insulation, ice packs) takes the packaging
 * check's figure instead, which also takes one off for every order packed
 * since the count — the same number the Orders page warning works from.
 */
export interface StockLevel {
  /** In the item's own unit; null when it has never been counted. */
  stock: number | null;
  /** When the count it is worked from was made (ISO); null = never. */
  countedAt: string | null;
  /** False when the figure IS the count (nothing has moved since). */
  workedOut: boolean;
}

export interface LedgerFigure {
  basedOn: { at: number; qty: number };
  expected: number;
}

export interface PackagingFigure {
  stock: number | null;
  countedAt: string | null;
  countedQty: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function stockLevel(ledger: LedgerFigure | null, packaging?: PackagingFigure | null): StockLevel {
  if (packaging && packaging.stock != null) {
    return { stock: Math.max(0, round2(packaging.stock)), countedAt: packaging.countedAt, workedOut: packaging.countedQty == null || round2(packaging.countedQty) !== round2(packaging.stock) };
  }
  if (!ledger) return { stock: null, countedAt: null, workedOut: false };
  // Below zero means a delivery wasn't booked in or usage is over-estimated;
  // there is never less than nothing on the shelf.
  const stock = Math.max(0, round2(ledger.expected));
  return { stock, countedAt: new Date(ledger.basedOn.at).toISOString(), workedOut: stock !== round2(ledger.basedOn.qty) };
}
