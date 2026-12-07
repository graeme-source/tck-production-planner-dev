/**
 * Orders booked twice at APC today, and cancelling the spares (Graeme,
 * 7 Dec 2026). Mounted under /api/fulfilment. Rules:
 * lib/apc-duplicate-consignments.ts.
 *
 *   GET  /duplicate-consignments                today's orders with more than
 *                                               one live consignment (no APC call)
 *   POST /duplicate-consignments/cancel-spares  cancel the named spares at APC
 *                                               and mark them cancelled here
 *
 * Behind the "Book APC labels" ability. The cancel only ever touches a
 * consignment that is STILL a spare when it runs: never the one packing will
 * print, never one whose label has been printed or sent to the customer. It
 * holds the booking lock, so nothing can be booked while it works.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { validate } from "../middleware/validate";
import { requireFeature } from "../lib/feature-access";
import { londonDateString } from "../lib/london-time";
import { SPARE_CANCELLED_REASON, spareCancelledReason, spareConsignments, stillSpare, type LiveConsignment } from "../lib/apc-duplicate-consignments";
import { bookingBusyMessage } from "../lib/apc-booking-run";
import { acquireBookingRun } from "../services/apc-booking-run";
import { markCancelledInApc } from "../lib/apc-consignment-ledger";
import { cancelShipment, isConfigured as isApcConfigured, APC_TRAINING_BASE } from "../services/apc";

const router: IRouter = Router();
const requireCourier = requireFeature("ability.book_apc_labels");

async function todaysLive(): Promise<LiveConsignment[]> {
  const today = londonDateString();
  const r = await db.execute<{ waybill: string; order_id: string; order_name: string | null; created_at: Date | string; printed: boolean; sent: boolean }>(sql`
    SELECT waybill, shopify_order_id::text AS order_id, shopify_order_name AS order_name, created_at,
           (label_printed_at IS NOT NULL) AS printed, (pushed_to_shopify_at IS NOT NULL) AS sent
      FROM apc_consignments
     WHERE cancelled_at IS NULL AND superseded_at IS NULL AND shopify_order_id IS NOT NULL
       AND COALESCE(collection_date, (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/London')::date) = ${today}::date
  `);
  return r.rows.map(x => ({
    waybill: String(x.waybill), orderId: Number(x.order_id), orderName: x.order_name,
    createdAt: new Date(x.created_at).toISOString(), labelPrinted: x.printed === true, sentToShopify: x.sent === true,
  }));
}

async function apcBase(): Promise<string | undefined> {
  const r = await db.execute<{ value: string | null }>(sql`SELECT value FROM app_settings WHERE key = 'apc_test_mode'`);
  return r.rows[0]?.value === "true" ? APC_TRAINING_BASE : undefined;
}

router.get("/duplicate-consignments", requireCourier, async (_req: Request, res: Response) => {
  try {
    const { orders, leftAlone } = spareConsignments(await todaysLive());
    // Spares already cancelled today: the screen says so for the rest of the day.
    const done = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM apc_consignments
       WHERE cancelled_reason LIKE ${SPARE_CANCELLED_REASON + "%"}
         AND (cancelled_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/London')::date = ${londonDateString()}::date`);
    res.json({
      date: londonDateString(), orders, leftAlone,
      spareCount: orders.reduce((n, o) => n + o.spares.length, 0),
      cancelledToday: done.rows[0]?.n ?? 0,
    });
  } catch (err) {
    console.error("[apc-duplicates] list failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't check for orders booked twice" });
  }
});

const cancelBody = z.object({ waybills: z.array(z.string().min(6).max(40)).min(1).max(500) });

router.post("/duplicate-consignments/cancel-spares", requireCourier, validate(cancelBody), async (req: Request, res: Response) => {
  if (!isApcConfigured()) { res.status(503).json({ error: "APC credentials not configured." }); return; }
  const { waybills } = req.body as z.infer<typeof cancelBody>;
  const who = req.session.userId
    ? (await db.execute<{ name: string }>(sql`SELECT name FROM app_users WHERE id = ${req.session.userId}`)).rows[0]?.name ?? null
    : null;

  const lock = await acquireBookingRun({ tag: londonDateString(), byUserId: req.session.userId ?? null, byName: who, total: waybills.length });
  if (!lock.ok) { res.status(409).json({ error: bookingBusyMessage(lock.running) }); return; }
  try {
    // Worked out again now, under the lock: what was a spare when the screen
    // loaded may have been printed since.
    const { orders } = spareConsignments(await todaysLive());
    const toCancel = stillSpare(waybills, orders);
    const base = await apcBase();
    const cancelled: string[] = [];
    const failed: Array<{ waybill: string; error: string }> = [];
    for (const waybill of toCancel) {
      lock.progress(cancelled.length + failed.length);
      try {
        await cancelShipment(waybill, base);
        await markCancelledInApc(waybill, spareCancelledReason(who));
        cancelled.push(waybill);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[apc-duplicates] cancel failed for ${waybill}:`, msg);
        failed.push({ waybill, error: msg.slice(0, 200) });
      }
    }
    res.json({ asked: waybills.length, cancelled: cancelled.length, failed, skipped: waybills.length - toCancel.length });
  } catch (err) {
    console.error("[apc-duplicates] cancel-spares failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't cancel the spares — check again before retrying" });
  } finally {
    await lock.release();
  }
});

export default router;
