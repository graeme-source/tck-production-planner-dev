/**
 * Today's deliveries, for the packing and wrapping shift's finish time
 * (Graeme, 3 Dec 2026: "how long does it take to pack and wrap based on the
 * orders and the production that needs wrapping that day, and also the
 * deliveries that come in"). The room receives goods through the door, so
 * each delivery is part of its day — at the minutes the room's run rate
 * already credits (lib/room-kpi.ts).
 *
 *   still to come — open orders booked for today (not a collection or service)
 *   received      — delivery records made today
 *
 * Read only. Only what the Planner knows is due: a delivery nobody ordered
 * can't be foreseen.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

export interface DeliveryCount { deliveries: number; lines: number }

export interface RoomDeliveries {
  /** Booked for today and not yet received. */
  left: DeliveryCount;
  /** The whole day: received so far plus still to come. */
  expected: DeliveryCount;
}

export async function roomDeliveriesToday(today: string): Promise<RoomDeliveries> {
  const [open, received] = await Promise.all([
    db.execute<{ deliveries: string; lines: string }>(sql`
      SELECT COUNT(DISTINCT po.id)::text AS deliveries,
             COUNT(pol.id) FILTER (WHERE pol.quantity_ordered > pol.quantity_received)::text AS lines
      FROM purchase_orders po
      LEFT JOIN purchase_order_lines pol ON pol.purchase_order_id = po.id
      WHERE po.expected_delivery_date = ${today}::date
        AND po.status IN ('placed', 'partially_received')
        AND po.no_delivery = false
    `),
    db.execute<{ deliveries: string; lines: string }>(sql`
      SELECT COUNT(DISTINCT dr.id)::text AS deliveries,
             COUNT(pol.id) FILTER (WHERE pol.quantity_received > 0)::text AS lines
      FROM delivery_records dr
      LEFT JOIN purchase_order_lines pol ON pol.purchase_order_id = dr.purchase_order_id
      WHERE ((dr.received_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/London')::date = ${today}::date
    `),
  ]);
  const count = (r: { deliveries: string; lines: string } | undefined): DeliveryCount => ({ deliveries: Number(r?.deliveries) || 0, lines: Number(r?.lines) || 0 });
  const left = count(open.rows[0]);
  const got = count(received.rows[0]);
  return { left, expected: { deliveries: left.deliveries + got.deliveries, lines: left.lines + got.lines } };
}
