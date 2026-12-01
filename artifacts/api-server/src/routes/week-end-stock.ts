/**
 * End-of-week factory number for the Dispatch Orders panel (Graeme,
 * 16 Oct 2026). Objective C — see where the fridge lands on Sunday night.
 *
 *   GET /week-end-stock?weekStart=YYYY-MM-DD   (the Monday)
 *
 * This week (or next): the inputs for weekEndFactoryNumber() in
 * @workspace/stock-prediction — the panel adds the orders already placed per
 * day from the SAME Shopify weekly-orders feed its green bars use, and runs
 * the maths:
 *   stock         calzone 2-packs in the production fridge now (latest
 *                 stock_entries reading per recipe, as Create Plan reads it)
 *   stillToWrap   today's production not yet in the fridge (loadStillToWrapToday)
 *   stillToDispatchToday  today's orders not yet scanned out (remainingFulfilmentPacks)
 *   days          today → Sunday: despatch day?, 2-packs planned net of 8-pack
 *                 bags, and the further orders normally still to come before
 *                 each despatch's cut-off (forecastLateOrders — the Create
 *                 Plan factory-number forecast, same orders + emails).
 * A finished week: what the fridge actually held at midnight on Sunday,
 * from the fridge change log (each recipe's last resulting count before
 * then), or null before the log began.
 *
 * "Calzone" = recipes on the calzone line (kitchenLine) packed in 2s — the
 * factory number's own unit — so mac cheese, fried chicken and 6-pack
 * desserts stay out, matching the panel's "calzone packs".
 *
 * READ ONLY: database, Shopify order reads, Klaviyo campaign reads.
 */
import { Router, type IRouter } from "express";
import * as z from "zod";
import { db, stockEntriesTable } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import {
  addDays, forecastLateOrders, indexOrdersByDate, salesMomentum, londonWallTimeMs, orderCutoffMs,
} from "@workspace/stock-prediction";
import { loadEmailWindow, loadForecastOrders } from "../lib/factory-forecast-data";
import { loadPlannedTwoPacksByDate, loadStillToWrapToday } from "../lib/plan-start-stock-inputs";
import { remainingFulfilmentPacks } from "../lib/remaining-fulfilment";
import { londonDateString } from "../lib/london-time";
import { calzoneRecipeIds, stockAt, FACTORY_PACK_SIZE } from "../lib/fridge-history";
import { getNonDispatchDates } from "./production-plans";
import { sql } from "drizzle-orm";
import { requireManagerOrAdmin } from "../middleware/roles";
import { validate } from "../middleware/validate";
import { WEEKDAYS, limitForDelivery, parseOrderLimits, roomLeftPacks, type OrderLimits } from "../lib/delivery-order-limits";
import { forgetDeliveryCalendar, loadDeliveryCalendar } from "../lib/next-delivery-calendar";
import { isOpenDeliveryDate } from "../lib/next-delivery-after-weekend";

const router: IRouter = Router();

/** Further ahead than next week the panel has no orders feed to pair with. */
const MAX_DAYS_AHEAD = 14;
/** forecastLateOrders needs this many past same-weekday days to predict. */
const MIN_FORECAST_SAMPLES = 4;

const Query = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(d => new Date(`${d}T12:00:00Z`).getUTCDay() === 1, "weekStart must be a Monday"),
});

/** Sum of each recipe's latest 2-pack production-fridge reading; null when
 *  none has ever been counted. */
async function stockNow(ids: number[]): Promise<{ packs: number; countedAt: string | null } | null> {
  if (ids.length === 0) return null;
  const rows = await db
    .select({ recipeId: stockEntriesTable.recipeId, quantity: stockEntriesTable.quantity, checkedAt: stockEntriesTable.checkedAt })
    .from(stockEntriesTable)
    .where(and(
      eq(stockEntriesTable.itemType, "recipe"),
      eq(stockEntriesTable.location, "production_fridge"),
      eq(stockEntriesTable.packSize, FACTORY_PACK_SIZE),
      inArray(stockEntriesTable.recipeId, ids),
    ));
  if (rows.length === 0) return null;
  const latest = new Map<number, { q: number; at: Date }>();
  for (const r of rows) {
    if (r.recipeId == null) continue;
    const cur = latest.get(r.recipeId);
    if (!cur || r.checkedAt > cur.at) latest.set(r.recipeId, { q: Number(r.quantity) || 0, at: r.checkedAt });
  }
  let packs = 0;
  let newest: Date | null = null;
  for (const v of latest.values()) {
    packs += v.q;
    if (!newest || v.at > newest) newest = v.at;
  }
  return { packs: Math.round(packs), countedAt: newest ? newest.toISOString() : null };
}

// ── Order limits per delivery weekday (Graeme, 1 Dec 2026) ─────────────────
// Kept in step with Zapiet's "Maximum number of orders per day" by hand —
// Zapiet's API doesn't share them. See lib/delivery-order-limits.ts.
const LIMITS_KEY = "delivery_order_limits_weekday";

async function readLimits(): Promise<OrderLimits> {
  const r = await db.execute<{ value: string }>(sql`SELECT value FROM app_settings WHERE key = ${LIMITS_KEY}`);
  return parseOrderLimits(r.rows[0]?.value);
}

const limitsBody = z.object({
  limits: z.object(Object.fromEntries(WEEKDAYS.map(d => [d, z.number().int().min(0).max(5000).nullable().optional()]))),
});

router.get("/limits", async (_req, res) => {
  res.json({ limits: await readLimits() });
});

router.put("/limits", requireManagerOrAdmin, validate(limitsBody), async (req, res) => {
  const body = (req.body as { limits: Record<string, number | null | undefined> }).limits;
  const next: OrderLimits = { ...(await readLimits()) };
  for (const d of WEEKDAYS) {
    if (!(d in body)) continue;
    const n = body[d];
    if (n == null) delete next[d]; else next[d] = n;
  }
  await db.execute(sql`
    INSERT INTO app_settings (key, value, updated_at) VALUES (${LIMITS_KEY}, ${JSON.stringify(next)}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `);
  // A raised limit usually means the day was reopened in Zapiet too: read
  // its calendar afresh so the prediction moves straight away.
  forgetDeliveryCalendar();
  res.json({ limits: next });
});

router.get("/", async (req, res) => {
  const q = Query.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: q.error.issues[0]?.message ?? "weekStart (a Monday, YYYY-MM-DD) required" }); return; }
  const { weekStart } = q.data;
  const weekEnd = addDays(weekStart, 6);
  const now = Date.now();
  const today = londonDateString(new Date(now));
  try {
    const ids = await calzoneRecipeIds();

    if (weekEnd < today) {
      const at = new Date(londonWallTimeMs(addDays(weekEnd, 1), "00:00"));
      const packs = at.getTime() <= now ? await stockAt(ids, at) : null;
      res.json({ phase: "past", weekStart, weekEnd, today, actualEnd: packs == null ? null : { packs, at: at.toISOString() } });
      return;
    }
    if (addDays(today, MAX_DAYS_AHEAD) < weekEnd) {
      res.json({ phase: "too-far", weekStart, weekEnd, today });
      return;
    }

    const dates: string[] = [];
    for (let d = today; d <= weekEnd; d = addDays(d, 1)) dates.push(d);
    const skip = await getNonDispatchDates();
    const isDispatchDay = (d: string) => {
      const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
      return wd >= 1 && wd <= 5 && !skip.has(d);
    };
    const dispatchDates = dates.filter(isDispatchDay);
    const lastCutoff = Math.max(now, ...dispatchDates.map(d => orderCutoffMs(addDays(d, 1))));

    const [stock, wrapByRecipe, planned, fulfilment, { orders }, emailWindow, delivery, limits] = await Promise.all([
      stockNow(ids),
      loadStillToWrapToday(today, ids),
      loadPlannedTwoPacksByDate(dates.filter(d => d > today), ids),
      isDispatchDay(today) ? remainingFulfilmentPacks(addDays(today, 1), { limitToRecipeIds: ids }) : Promise.resolve(null),
      loadForecastOrders(),
      loadEmailWindow(now, lastCutoff),
      loadDeliveryCalendar(),
      readLimits(),
    ]);
    // Packs per order, to turn the orders left under a limit into packs:
    // the last 28 days' orders.
    const since = now - 28 * 86_400_000;
    const recent = orders.filter(o => o.createdAt >= since && o.cancelledAt == null && o.packs > 0);
    const packsPerOrder = recent.length ? recent.reduce((n, o) => n + o.packs, 0) / recent.length : 2;
    const byDate = indexOrdersByDate(orders);
    const ordersPlacedFor = (deliveryDate: string) => (byDate.get(deliveryDate) ?? []).filter(o => o.cancelledAt == null).length;
    const sum = (rec: Record<number, number>) => Object.values(rec).reduce((s, n) => s + (Number(n) || 0), 0);

    const days = dates.map(date => {
      const deliveryDate = addDays(date, 1);
      const dispatch = isDispatchDay(date);
      let late: null | { latePacks: number; low: number; high: number; closed: boolean; samples: number; typicalDayPacks: number; deliveryClosed?: boolean; capPacks?: number | null } = null;
      if (dispatch) {
        const cutoff = orderCutoffMs(deliveryDate);
        const f = forecastLateOrders({
          byDate, deliveryDate, now,
          emailsInWindow: emailWindow.emails.filter(e => e.at <= cutoff).length,
          typicalEmailsPerHour: emailWindow.typicalPerHour,
        });
        if (f.closed || f.samples >= MIN_FORECAST_SAMPLES) {
          late = { latePacks: f.latePacks, low: f.low, high: f.high, closed: f.closed, samples: f.samples, typicalDayPacks: f.typicalDayPacks };
        }
        // Closed on the checkout calendar (Zapiet blackout, or full): no more
        // orders. Open: no more than the room left under the DELIVERY day's
        // order limit (Graeme, 1 Dec 2026 — Friday's despatch is Saturday's
        // limit).
        const deliveryClosed = delivery.zapiet && !isOpenDeliveryDate(deliveryDate, delivery.calendar);
        const capPacks = roomLeftPacks(limitForDelivery(deliveryDate, limits), ordersPlacedFor(deliveryDate), packsPerOrder);
        if (deliveryClosed) {
          late = { ...(late ?? { latePacks: 0, low: 0, high: 0, closed: false, samples: 0, typicalDayPacks: 0 }), deliveryClosed: true };
        } else if (late && capPacks != null) {
          late = { ...late, capPacks };
        }
      }
      return {
        date,
        deliveryDate,
        isDispatchDay: dispatch,
        plannedPacks: Math.round(planned[date] ?? 0),
        hasPlan: date in planned,
        late,
        orderLimit: dispatch ? limitForDelivery(deliveryDate, limits) : null,
        ordersPlaced: dispatch ? ordersPlacedFor(deliveryDate) : 0,
      };
    });

    res.json({
      phase: weekStart <= today ? "current" : "future",
      weekStart,
      weekEnd,
      today,
      generatedAt: new Date(now).toISOString(),
      stock,
      stillToWrapToday: Math.round(sum(wrapByRecipe)),
      stillToDispatchToday: fulfilment == null ? 0 : fulfilment.diagnostics.error ? null : Math.round(sum(fulfilment.byRecipe)),
      todayDispatchError: fulfilment?.diagnostics.error ?? null,
      days,
      // How sales are running vs the 4 weeks before — nudges the best guess.
      sales: salesMomentum(orders, now),
      klaviyoConnected: emailWindow.klaviyoConnected,
      // Whether Zapiet's calendar could be read (closed days are only known then).
      deliveryCalendarRead: delivery.zapiet,
      // The weekdays Zapiet delivers on — the order-limit pop-out lists these.
      deliveryWeekdays: WEEKDAYS.filter((_, i) => !delivery.calendar.disabledWeekdays.has(i)),
    });
  } catch (err) {
    console.error("[week-end-stock]", err);
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
