/**
 * Orders booked twice at APC on the same day (Graeme, 7 Dec 2026: two
 * computers ran the day's booking at once and 89 orders got two live
 * consignments, same reference). Which one is the spare?
 *
 * The packing screen prints an order's NEWEST live consignment
 * (decideAcrossRows in apc-consignment-reuse.ts) and sends that waybill to
 * the customer. So the one to keep is the one already used (label printed
 * or sent to Shopify), else the newest; every other live one is a spare that
 * will never be printed, and is safe to cancel at APC. An order with more
 * than one already used is left alone for a person to look at.
 *
 * Pure; the database and APC are in routes/apc-duplicate-consignments.ts.
 * Objective C.
 */
export interface LiveConsignment {
  waybill: string;
  orderId: number;
  orderName: string | null;
  /** ISO time it was booked. */
  createdAt: string;
  labelPrinted: boolean;
  sentToShopify: boolean;
}

export interface DuplicateOrder { orderId: number; orderName: string | null; keep: string; spares: string[] }
export interface LeftAlone { orderId: number; orderName: string | null; why: string }

export function spareConsignments(rows: readonly LiveConsignment[]): { orders: DuplicateOrder[]; leftAlone: LeftAlone[] } {
  const byOrder = new Map<number, LiveConsignment[]>();
  for (const r of rows) byOrder.set(r.orderId, [...(byOrder.get(r.orderId) ?? []), r]);
  const orders: DuplicateOrder[] = [];
  const leftAlone: LeftAlone[] = [];
  for (const [orderId, list] of byOrder) {
    if (list.length < 2) continue;
    // Newest first; the waybill breaks a tie so the answer never flips.
    const newestFirst = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.waybill.localeCompare(a.waybill));
    const used = newestFirst.filter(r => r.labelPrinted || r.sentToShopify);
    const orderName = newestFirst[0]!.orderName;
    if (used.length > 1) {
      leftAlone.push({ orderId, orderName, why: "More than one of its labels has already been printed or sent — check it by hand" });
      continue;
    }
    const keep = used[0] ?? newestFirst[0]!;
    orders.push({ orderId, orderName, keep: keep.waybill, spares: newestFirst.filter(r => r.waybill !== keep.waybill).map(r => r.waybill) });
  }
  return { orders, leftAlone };
}

/** Of the waybills someone asked to cancel, the ones that are still spares
 *  right now — never the one being kept, never one that has since been used. */
export function stillSpare(asked: readonly string[], orders: readonly DuplicateOrder[]): string[] {
  const spares = new Set(orders.flatMap(o => o.spares));
  return [...new Set(asked)].filter(w => spares.has(w));
}

/** What a cancelled spare's row says, so the day's cancelled spares can be
 *  counted afterwards (the packing screen says "Duplicates cancelled" for
 *  the rest of that day). */
export const SPARE_CANCELLED_REASON = "booked twice — spare cancelled";
export const spareCancelledReason = (who: string | null): string => `${SPARE_CANCELLED_REASON}${who ? ` by ${who}` : ""}`;
