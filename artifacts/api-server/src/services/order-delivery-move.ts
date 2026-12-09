/**
 * THE delivery-date move for one Shopify order — the one way the planner
 * changes an order's delivery day (Objective C). Used by the reschedule
 * pop-up (routes/fulfilment.ts) and by bulk order changes
 * (services/bulk-order-changes.ts), so the two can never drift:
 *
 *   1. the date tag, weekday tag, dispatch / no-service tags and "delayed"
 *      (lib/order-reschedule.ts rescheduleTags);
 *   2. Zapiet's Delivery-Date order attribute, every other attribute kept
 *      (withDeliveryDate);
 *   3. both written to Shopify in ONE request;
 *   4. any APC consignment booked for the old date retired, so its label can
 *      never be reused on the new one (incident #136845).
 *
 * Emails and the record of who did it stay with the caller.
 */
import { rescheduleTags, withDeliveryDate, type NoteAttribute, type TagChange } from "../lib/order-reschedule";
import { supersedeOrderConsignments } from "../lib/apc-consignment-ledger";
import { updateOrderTagsAndAttributes } from "./shopify";

export interface DeliveryMovePlan {
  tagChange: TagChange;
  attrChange: { attributes: NoteAttribute[]; previous: string | null; changed: boolean };
}

/** What the move will change. Pure — nothing is written. */
export function planDeliveryMove(
  order: { tags: string; noteAttributes: readonly NoteAttribute[] | null | undefined },
  fromDate: string,
  toDate: string,
): DeliveryMovePlan {
  return { tagChange: rescheduleTags(order.tags, fromDate, toDate), attrChange: withDeliveryDate(order.noteAttributes, toDate) };
}

/**
 * Writes the move to Shopify, then retires the old date's APC consignments.
 * Throws if the Shopify write fails (nothing else has happened then). A
 * failure to retire a consignment is logged, not thrown: the order HAS moved,
 * and the packing-time date rule still refuses an other-day booking.
 */
export async function applyDeliveryMove(
  order: { id: number; name: string },
  plan: DeliveryMovePlan,
  fromDate: string,
  toDate: string,
  byName: string,
): Promise<Array<{ waybill: string; collectionDate: string | null }>> {
  await updateOrderTagsAndAttributes(order.id, plan.tagChange.after, plan.attrChange.attributes);
  console.log(`[delivery-move] ${order.name} moved ${fromDate} → ${toDate} by ${byName}`);
  try {
    return await supersedeOrderConsignments(order.id, `rescheduled ${fromDate} → ${toDate} by ${byName}`);
  } catch (err) {
    console.error(`[delivery-move] could not retire ${order.name}'s old consignment:`, err instanceof Error ? err.message : err);
    return [];
  }
}
