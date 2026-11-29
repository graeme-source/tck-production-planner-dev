import { monthForecast } from "@workspace/revenue-targets";
import { Router } from "express";
import { getOrdersByTag, getProducts, countProductsByTag, getOrdersByLondonDays, countOrdersByTag, getOnlineStoreConversion, type ShopifyOrder, type ProductCount } from "../services/shopify";
import { db, recipesTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { requireFounderArea } from "../middleware/founder-area-access";
import { londonDateString, londonStartOfDay, londonWeekdayName } from "../lib/london-time";
import { FRIED_CHICKEN_CATEGORY } from "./fried-chicken";
import { CLUB_SPECIAL_TITLE_LC } from "@workspace/barcodes";
import {
  averageOrderValue, CUSTOMER_TYPE_TAGS, getNetRevenue, getRefundTotal, isCountableOrder, isPaidOrder, newVsReturningTotals, orderHasTag,
} from "../lib/order-revenue";

const WEEKDAY_TO_NUM: Record<string, number> = { Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 };
const londonWeekdayNumber = (d: Date) => WEEKDAY_TO_NUM[londonWeekdayName(d)] ?? 0;

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// The Numbers page's Shopify reads: the founder, or someone he has granted
// Business Numbers to (founder.numbers). An admin alone is not enough.
const requireNumbers = requireFounderArea("founder.numbers");

function toDateTag(d: Date): string {
  // YYYY-MM-DD as seen in London — Shopify order tags follow the kitchen's
  // wall-clock day, not Railway's UTC.
  return londonDateString(d);
}

const router = Router();

router.get("/products", async (req, res) => {
  try {
    const products = await getProducts();
    res.json(products);
  } catch (err: any) {
    console.error("[Shopify] products error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

router.get("/orders", async (req, res) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required (e.g. ?tag=2026-03-20)" });
    return;
  }
  try {
    const orders = await getOrdersByTag(tag);
    res.json(orders);
  } catch (err: any) {
    console.error("[Shopify] orders error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

router.get("/order-summary", async (req, res) => {
  const { tag } = req.query as { tag?: string };
  if (!tag) {
    res.status(400).json({ error: "tag query param required (e.g. ?tag=2026-03-20)" });
    return;
  }
  try {
    const [[counts, orders], specialRows] = await Promise.all([
      Promise.all([countProductsByTag(tag), getOrdersByTag(tag)]),
      db.select({ id: recipesTable.id, name: recipesTable.name })
        .from(recipesTable)
        .where(eq(recipesTable.isCurrentSpecial, true))
        .limit(1),
    ]);

    const specialRecipe = specialRows[0] ?? null;
    const SPECIAL_KEY = CLUB_SPECIAL_TITLE_LC;

    // Entries absorbed from the "Calzone Club Special" listing carry the
    // special's quantity along so the UI can badge it.
    let products: Array<ProductCount & { specialCount?: number }> = counts;
    if (specialRecipe) {
      const specialEntry = counts.find(p => p.productTitle.toLowerCase().trim() === SPECIAL_KEY);
      if (specialEntry) {
        const specialQty = specialEntry.totalQuantity;
        const withoutSpecialEntry = products.filter(p => p.productTitle.toLowerCase().trim() !== SPECIAL_KEY);
        const existingIdx = withoutSpecialEntry.findIndex(p =>
          p.productTitle.toLowerCase().includes(specialRecipe.name.toLowerCase()) ||
          specialRecipe.name.toLowerCase().includes(p.productTitle.toLowerCase())
        );
        if (existingIdx !== -1) {
          products = withoutSpecialEntry.map((p, i) => i === existingIdx
            ? {
                ...p,
                totalQuantity: p.totalQuantity + specialQty,
                orderCount: p.orderCount + specialEntry.orderCount,
                fulfilledQuantity: (p.fulfilledQuantity ?? 0) + (specialEntry.fulfilledQuantity ?? 0),
                unfulfilledQuantity: (p.unfulfilledQuantity ?? 0) + (specialEntry.unfulfilledQuantity ?? 0),
                specialCount: specialQty,
                variants: [...p.variants, ...specialEntry.variants],
              }
            : p
          );
        } else {
          products = [
            ...withoutSpecialEntry,
            { ...specialEntry, productTitle: specialRecipe.name, specialCount: specialQty },
          ];
        }
      }
    }

    res.json({
      tag,
      orderCount: orders.length,
      products,
      currentSpecialRecipeName: specialRecipe?.name ?? null,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Shopify] order-summary error:", msg);
    res.status(502).json({ error: msg });
  }
});

router.get("/weekly-orders", async (req, res) => {
  try {
    const weekStartParam = req.query.weekStart as string | undefined;
    let monday: Date;

    if (weekStartParam) {
      monday = new Date(weekStartParam + "T00:00:00Z");
    } else {
      const today = londonStartOfDay();
      const dayOfWeek = londonWeekdayNumber(today);
      const diff = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      monday = new Date(today);
      monday.setUTCDate(monday.getUTCDate() + diff);
    }

    // packCount = "packs going out the door". Mirrors the filters
    // applied on the Dispatches page (include "2 Pack" variants,
    // exclude "8 Pack Bag" variants and "F2F" products) and sums
    // line-item quantities directly — so a calzone order of qty 3
    // of a "2 Pack" variant counts as 3 packs, not 6 singles.
    // Previously this multiplied quantity by recipe pack_size, which
    // double-counted and disagreed with the Dispatches page total.
    const INCLUDE_VARIANT = "2 pack";
    const EXCLUDE_VARIANT = "8 pack bag";
    const EXCLUDE_TITLE = "f2f";

    // Fried chicken isn't calzone packs (Graeme, 2026-09-14) — it runs on
    // its own station with its own units, so its line items are excluded
    // from the pack count entirely. Category-driven via the recipe
    // mappings, not product names, so new fried chicken flavours are
    // excluded automatically.
    const fcRows = await db.execute<{ shopify_variant_id: string | null }>(sql`
      SELECT m.shopify_variant_id
        FROM recipe_shopify_mappings m
        JOIN recipes r ON r.id = m.recipe_id
       WHERE r.category = ${FRIED_CHICKEN_CATEGORY} AND m.shopify_variant_id IS NOT NULL
    `);
    const friedChickenVariantIds = new Set((fcRows.rows ?? []).map(r => String(r.shopify_variant_id)));

    // Pull each day's orders with line_items so we can compute pack count
    // alongside the order count. getOrdersByTag is REST-paginated; the
    // previous OOM concern was about pulling unfiltered 250-page slices
    // — tag filtering keeps each day's result bounded to that day's
    // deliveries (~50-100 orders typically).
    const results = await Promise.all(
      Array.from({ length: 7 }, async (_, i) => {
        const dispatchDay = new Date(monday);
        dispatchDay.setDate(monday.getDate() + i);

        const deliveryDay = new Date(monday);
        deliveryDay.setDate(monday.getDate() + i + 1);

        const tag = toDateTag(deliveryDay);
        const orders = await getOrdersByTag(tag);

        let orderCount = 0;
        let fulfilledCount = 0;
        let packCount = 0;
        for (const o of orders) {
          orderCount += 1;
          if (o.fulfillment_status === "fulfilled") fulfilledCount += 1;
          for (const li of o.line_items ?? []) {
            const productTitle = (li.title ?? "").toLowerCase();
            const variantTitle = (li.variant_title ?? "").toLowerCase();
            if (li.variant_id != null && friedChickenVariantIds.has(String(li.variant_id))) continue;
            if (EXCLUDE_TITLE && productTitle.includes(EXCLUDE_TITLE)) continue;
            if (EXCLUDE_VARIANT && variantTitle.includes(EXCLUDE_VARIANT)) continue;
            if (INCLUDE_VARIANT && !variantTitle.includes(INCLUDE_VARIANT)) continue;
            packCount += li.quantity || 0;
          }
        }

        return {
          date: toDateTag(dispatchDay),
          deliveryDate: tag,
          day: DAY_NAMES[londonWeekdayNumber(dispatchDay)],
          orderCount,
          fulfilledCount,
          unfulfilledCount: orderCount - fulfilledCount,
          packCount,
        };
      })
    );

    res.json({ weekStart: toDateTag(monday), days: results });
  } catch (err: any) {
    console.error("[Shopify] weekly-orders error:", err.message);
    res.status(502).json({ error: err.message });
  }
});

// ── Founder View: Sales Summary ───────────────────────────────────────────────
// GET /api/shopify/sales-summary?from=YYYY-MM-DD&to=YYYY-MM-DD
// Returns aggregated revenue stats for the period + today's revenue.
// Days are whole LONDON days (getOrdersByLondonDays), like every founder
// Numbers endpoint: until 2026-09-25 they were UTC days, so in summer
// "Yesterday" ran 1am to 1am and "Today's Sales" (London day) could
// disagree with the Order Analysis "Today" tile.
router.get("/sales-summary", requireNumbers, async (req, res) => {
  const { from, to } = req.query as { from?: string; to?: string };
  if (!from || !to) {
    res.status(400).json({ error: "from and to query params required (YYYY-MM-DD)" });
    return;
  }
  try {
    const todayStr = toDateTag(new Date());
    const [periodOrders, todayOrders] = await Promise.all([
      getOrdersByLondonDays(from, to),
      todayStr >= from && todayStr <= to
        ? Promise.resolve(null)
        : getOrdersByLondonDays(todayStr, todayStr),
    ]);

    // Deduplicate by order ID in case pagination returns duplicates
    const deduped = [...new Map(periodOrders.map(o => [o.id, o])).values()];
    const validPeriod = deduped.filter(isCountableOrder);

    const todayOrdersFinal = todayOrders
      ? [...new Map(todayOrders.map(o => [o.id, o])).values()].filter(isCountableOrder)
      : validPeriod.filter(o => o.created_at.slice(0, 10) === todayStr);

    const totalRevenue = validPeriod.reduce((sum, o) => sum + getNetRevenue(o), 0);
    const todayRevenue = todayOrdersFinal.reduce((sum, o) => sum + getNetRevenue(o), 0);

    // ── Diagnostics ──
    const grossTotal = validPeriod.reduce((s, o) => s + parseFloat(o.total_price || "0"), 0);
    const totalRefundAmt = validPeriod.reduce((s, o) => s + getRefundTotal(o), 0);
    const partiallyRefundedCount = validPeriod.filter(o => o.financial_status === "partially_refunded").length;
    console.log(`[sales-summary] ${from}→${to}: ${validPeriod.length} orders, gross £${grossTotal.toFixed(2)}, refunds -£${totalRefundAmt.toFixed(2)}, net £${totalRevenue.toFixed(2)}, partially_refunded: ${partiallyRefundedCount}`);

    // Calculate days elapsed in the period (from → min(to, today))
    const fromDate = new Date(from + "T00:00:00Z");
    const toDate = new Date(to + "T23:59:59Z");
    const nowDate = new Date();
    const effectiveTo = toDate < nowDate ? toDate : nowDate;
    const msPerDay = 24 * 60 * 60 * 1000;
    const dayCount = Math.max(1, Math.ceil((effectiveTo.getTime() - fromDate.getTime()) / msPerDay));

    const averageDailyRevenue = totalRevenue / dayCount;

    // Days in the current calendar month
    const now = new Date();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    // Today counts at the finished days' average or better, not at its
    // half-day so far (Graeme, 29 Nov 2026 — @workspace/revenue-targets
    // monthForecast). The Numbers page adds today's hourly pace on top.
    const includesToday = todayStr >= from && todayStr <= to;
    const estimatedMonthlyRevenue = includesToday
      ? monthForecast({ monthToDate: totalRevenue, todaySoFar: todayRevenue, dayCount, daysInMonth }).estimatedMonthlyRevenue
      : averageDailyRevenue * daysInMonth;

    // AOV divides by PAID orders only — £0 resends/replacements count as
    // orders but not as baskets (lib/order-revenue.ts averageOrderValue).
    const roundedTotal = Math.round(totalRevenue * 100) / 100;
    const roundedToday = Math.round(todayRevenue * 100) / 100;
    const paidOrderCount = validPeriod.filter(isPaidOrder).length;
    const todayPaidOrderCount = todayOrdersFinal.filter(isPaidOrder).length;
    // New customers today — the SAME orders as Today's Sales, split by the
    // "new-customer" tag, so new-customer revenue/orders never exceed it.
    const todayNew = newVsReturningTotals(todayOrdersFinal);

    res.json({
      from,
      to,
      totalRevenue: roundedTotal,
      orderCount: validPeriod.length,
      paidOrderCount,
      aov: averageOrderValue(roundedTotal, paidOrderCount),
      dayCount,
      averageDailyRevenue: Math.round(averageDailyRevenue * 100) / 100,
      estimatedMonthlyRevenue: Math.round(estimatedMonthlyRevenue * 100) / 100,
      todayRevenue: roundedToday,
      todayOrderCount: todayOrdersFinal.length,
      todayPaidOrderCount,
      todayAov: averageOrderValue(roundedToday, todayPaidOrderCount),
      todayNewCustomerRevenue: todayNew.newCustomerRevenue,
      todayNewCustomerOrderCount: todayNew.newCustomerOrders,
      todayNewCustomerRevenueSharePercent: todayNew.newRevenueSharePercent,
      todayNewCustomerOrderSharePercent: todayNew.newOrderSharePercent,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Shopify] sales-summary error:", msg);
    res.status(502).json({ error: msg });
  }
});

// ── Founder View: Orders by Customer Type ─────────────────────────────────────
// GET /api/shopify/orders-by-type?from=YYYY-MM-DD&to=YYYY-MM-DD
// Returns counts + order lists grouped by the four customer-type tags.
// CUSTOMER_TYPE_TAGS lives in lib/order-revenue.ts, shared with the trend graphs.

router.get("/orders-by-type", requireNumbers, async (req, res) => {
  const { from, to } = req.query as { from?: string; to?: string };
  if (!from || !to) {
    res.status(400).json({ error: "from and to query params required (YYYY-MM-DD)" });
    return;
  }
  try {
    const allOrders = (await getOrdersByLondonDays(from, to)).filter(isCountableOrder);

    const groups = CUSTOMER_TYPE_TAGS.map(tag => {
      const matchingOrders = allOrders.filter(o => orderHasTag(o, tag));
      return {
        tag,
        count: matchingOrders.length,
        orders: matchingOrders.map(o => ({
          id: o.id,
          orderNumber: o.name,
          customerName: o.customer
            ? `${o.customer.first_name} ${o.customer.last_name}`.trim()
            : "Guest",
          date: o.created_at.slice(0, 10),
          total: getNetRevenue(o),
          fulfillmentStatus: o.fulfillment_status ?? "unfulfilled",
        })),
      };
    });

    res.json({ from, to, groups });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Shopify] orders-by-type error:", msg);
    res.status(502).json({ error: msg });
  }
});

// ── Founder View: Conversion (Shopify's own metric) ───────────────────────────
// GET /api/shopify/conversion?from=YYYY-MM-DD&to=YYYY-MM-DD
// Returns Shopify's OWN online-store conversion rate + session count via
// ShopifyQL — the identical number the Shopify Admin analytics home shows.
// Session-based, so subscription recurring orders are inherently excluded
// (a renewal never creates a storefront session). `orderCount` is the
// implied converted-session count (rate × sessions), kept for the card's
// sub-label and for response-shape compatibility.
router.get("/conversion", requireNumbers, async (req, res) => {
  const { from, to } = req.query as { from?: string; to?: string };
  if (!from || !to) {
    res.status(400).json({ error: "from and to query params required (YYYY-MM-DD)" });
    return;
  }
  try {
    const { sessions, conversionRate } = await getOnlineStoreConversion(from, to);
    const orderCount = sessions != null && conversionRate != null
      ? Math.round(sessions * conversionRate)
      : null;
    res.json({ from, to, sessions, orderCount, conversionRate });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Shopify] conversion error:", msg);
    res.status(502).json({ error: msg });
  }
});

// ── Founder View: Tag Summary (for custom panels) ─────────────────────────────
// GET /api/shopify/tag-summary?tag=...&from=YYYY-MM-DD&to=YYYY-MM-DD
// Returns order count + total value for any single Shopify tag.
router.get("/tag-summary", requireNumbers, async (req, res) => {
  const { tag, from, to } = req.query as { tag?: string; from?: string; to?: string };
  if (!tag || !from || !to) {
    res.status(400).json({ error: "tag, from, and to are required" });
    return;
  }
  try {
    const allOrders = (await getOrdersByLondonDays(from, to)).filter(isCountableOrder);
    const matching = allOrders.filter(o => orderHasTag(o, tag));
    const totalValue = matching.reduce((s, o) => s + getNetRevenue(o), 0);
    res.json({ tag, from, to, count: matching.length, totalValue });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Shopify] tag-summary error:", msg);
    res.status(502).json({ error: msg });
  }
});

// ── Recipe → Shopify variant mapping — bulk read (used by stations) ───────────

// GET /recipe-mappings — all mappings with recipe names (per-recipe CRUD is at /api/recipes/:id/shopify-mapping)
router.get("/recipe-mappings", async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT rsm.id, rsm.recipe_id, rsm.shopify_variant_id, rsm.shopify_product_title,
             rsm.shopify_variant_title, rsm.created_at, r.name AS recipe_name
      FROM recipe_shopify_mappings rsm
      JOIN recipes r ON rsm.recipe_id = r.id
      ORDER BY r.name
    `);
    res.json(rows.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

export default router;
