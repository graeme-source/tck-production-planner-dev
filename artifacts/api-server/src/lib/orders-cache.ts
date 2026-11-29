/**
 * Incremental Shopify orders mirror.
 *
 * The order-heavy pages (founder Numbers, P&L, surveys audience, delivery
 * planning) used to re-crawl the entire requested range from Shopify's REST
 * API on every load — 250 orders a page, several endpoints in parallel, ~10s
 * for a month. This module keeps a Postgres mirror (shopify_orders_cache)
 * and, per request, asks Shopify only "what changed since last sync?" via
 * the updated_at cursor — which catches refunds, cancellations and tag edits
 * as well as new orders, because Shopify bumps updated_at for all of them.
 *
 * Shape guarantee: the payload column stores the order JSON exactly as the
 * REST API returned it, fetched with the UNION of the field lists the old
 * direct fetchers used — so getOrdersByDateRange / getOrdersForPnl callers
 * see identical data, just ~100x faster after first warm.
 *
 * Coverage: shopify_orders_sync.coverage_start marks how far back the
 * mirror is complete. A request whose range starts earlier triggers a
 * one-off backfill of the missing older span, then coverage extends
 * permanently. last_synced_at is the incremental cursor; syncs overlap it
 * by 10 minutes so clock skew between us and Shopify can't drop an order.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { shopifyFetchRaw, parseNextPageInfo, type ShopifyOrder } from "../services/shopify";
import { addDaysToDateString, londonDaysWindowUtc } from "./london-time";

// Union of getOrdersByDateRange + getOrdersForPnl field lists, plus
// updated_at (the sync cursor) and shipping_address/note for future callers.
//
// fulfillments + total_tax added 27 Oct 2026 for the month-end deferred
// income (lib/payroll/month-end.ts), which needs each order's dispatch time.
// Before that, only rows that arrived on page 2+ of a fetch carried them:
// fetchOrdersPaged sends page_info alone after page 1, so later pages came
// back with EVERY field while page 1 and every small incremental sync got
// just this list. Result: ~0% of Sep–Oct 2026 orders had fulfilments in the
// mirror, ~90% of older ones did. refreshOrdersByIds fills the gaps.
const CACHE_FIELDS =
  "id,name,tags,created_at,updated_at,cancelled_at,financial_status,fulfillment_status," +
  "total_price,subtotal_price,total_discounts,total_weight,customer,shipping_address," +
  "line_items,refunds,note,note_attributes,source_name,fulfillments,total_tax";

interface CachedOrder extends ShopifyOrder {
  updated_at: string;
}

// Skip the network entirely when the mirror was synced this recently — four
// Numbers endpoints land within milliseconds of each other and only the
// first should pay for the sync.
const FRESH_WINDOW_MS = 30_000;
const SYNC_OVERLAP_MS = 10 * 60_000;

interface SyncState {
  lastSyncedAt: Date | null;
  coverageStart: string | null; // YYYY-MM-DD
}

let inFlight: Promise<void> | null = null;

async function readState(): Promise<SyncState> {
  const rows = await db.execute<{ last_synced_at: string | null; coverage_start: string | null }>(
    sql`SELECT last_synced_at, coverage_start FROM shopify_orders_sync WHERE id = 1`,
  );
  const row = rows.rows[0];
  return {
    lastSyncedAt: row?.last_synced_at ? new Date(row.last_synced_at) : null,
    coverageStart: row?.coverage_start ? String(row.coverage_start).slice(0, 10) : null,
  };
}

async function writeState(state: SyncState): Promise<void> {
  await db.execute(sql`
    INSERT INTO shopify_orders_sync (id, last_synced_at, coverage_start)
    VALUES (1, ${state.lastSyncedAt}, ${state.coverageStart})
    ON CONFLICT (id) DO UPDATE
      SET last_synced_at = ${state.lastSyncedAt}, coverage_start = ${state.coverageStart}
  `);
}

async function fetchOrdersPaged(firstPageParams: Record<string, string>): Promise<CachedOrder[]> {
  const all: CachedOrder[] = [];
  let pageInfo: string | null = null;
  do {
    // Shopify cursor pagination: page_info must be the ONLY filter param.
    const params: Record<string, string> = pageInfo
      ? { limit: "250", page_info: pageInfo }
      : { limit: "250", status: "any", fields: CACHE_FIELDS, ...firstPageParams };
    const res = await shopifyFetchRaw("/orders.json", params);
    const data = (await res.json()) as { orders: CachedOrder[] };
    all.push(...data.orders);
    pageInfo = parseNextPageInfo(res.headers.get("Link"));
  } while (pageInfo);
  return all;
}

async function upsertOrders(orders: CachedOrder[]): Promise<void> {
  // Chunked multi-row upserts: a month is ~1200 orders, payloads a few KB.
  const CHUNK = 100;
  for (let i = 0; i < orders.length; i += CHUNK) {
    const chunk = orders.slice(i, i + CHUNK);
    const values = chunk.map(o =>
      sql`(${o.id}, ${o.created_at}::timestamptz, ${o.updated_at}::timestamptz, ${JSON.stringify(o)}::jsonb, NOW())`,
    );
    await db.execute(sql`
      INSERT INTO shopify_orders_cache (id, created_at, updated_at, payload, synced_at)
      VALUES ${sql.join(values, sql`, `)}
      ON CONFLICT (id) DO UPDATE SET
        created_at = EXCLUDED.created_at,
        updated_at = EXCLUDED.updated_at,
        payload = EXCLUDED.payload,
        synced_at = NOW()
    `);
  }
}

/**
 * Bring the mirror up to date and make sure coverage reaches back to
 * fromDate. Concurrent callers share one in-flight sync.
 */
export async function ensureOrdersFresh(fromDate: string): Promise<void> {
  // Two rounds at most: after sharing someone else's sync, our own fromDate
  // may still predate coverage (their range was narrower) — then we run our
  // own round. A second shared wait can't still be uncovered after that.
  for (let round = 0; round < 3; round++) {
    if (inFlight) {
      await inFlight.catch(() => {});
      continue;
    }
    const state = await readState();
    const now = Date.now();
    const fresh = state.lastSyncedAt != null && now - state.lastSyncedAt.getTime() < FRESH_WINDOW_MS;
    const covered = state.coverageStart != null && fromDate >= state.coverageStart;
    if (fresh && covered) return;

    inFlight = (async () => {
      try {
        const syncStart = new Date();
        if (state.coverageStart == null) {
          // First ever sync: backfill the whole requested range.
          console.log(`[orders-cache] initial backfill from ${fromDate}`);
          const orders = await fetchOrdersPaged({ created_at_min: `${fromDate}T00:00:00Z` });
          await upsertOrders(orders);
          await writeState({ lastSyncedAt: syncStart, coverageStart: fromDate });
          console.log(`[orders-cache] initial backfill done: ${orders.length} orders`);
          return;
        }

        if (fromDate < state.coverageStart) {
          // Extend coverage back to fromDate (one-off for this older span).
          console.log(`[orders-cache] extending coverage ${state.coverageStart} -> ${fromDate}`);
          const orders = await fetchOrdersPaged({
            created_at_min: `${fromDate}T00:00:00Z`,
            // Overlap one day into existing coverage; upsert dedupes.
            created_at_max: `${state.coverageStart}T23:59:59Z`,
          });
          await upsertOrders(orders);
          state.coverageStart = fromDate;
        }

        if (!fresh) {
          const cursor = new Date((state.lastSyncedAt?.getTime() ?? Date.now()) - SYNC_OVERLAP_MS);
          const changed = await fetchOrdersPaged({ updated_at_min: cursor.toISOString() });
          await upsertOrders(changed);
          state.lastSyncedAt = syncStart;
          if (changed.length > 0) console.log(`[orders-cache] incremental sync: ${changed.length} changed orders`);
        }
        await writeState(state);
      } finally {
        inFlight = null;
      }
    })();
    await inFlight;
    return;
  }
}

/**
 * Re-read particular orders from Shopify (READ-ONLY GET, 250 ids a call)
 * and update their mirror rows — for rows saved before fulfillments were in
 * CACHE_FIELDS. Returns how many came back.
 */
export async function refreshOrdersByIds(ids: readonly number[]): Promise<number> {
  const unique = [...new Set(ids.filter(n => Number.isFinite(n) && n > 0))];
  let n = 0;
  for (let i = 0; i < unique.length; i += 250) {
    const orders = await fetchOrdersPaged({ ids: unique.slice(i, i + 250).join(",") });
    await upsertOrders(orders);
    n += orders.length;
  }
  return n;
}

/**
 * Drop-in replacement backing getOrdersByDateRange / getOrdersForPnl:
 * sync incrementally, then serve the range from Postgres. Range semantics
 * match the old direct fetch exactly (UTC day bounds on created_at).
 */
export async function getCachedOrders(fromDate: string, toDate: string): Promise<ShopifyOrder[]> {
  await ensureOrdersFresh(fromDate);
  const rows = await db.execute<{ payload: ShopifyOrder }>(sql`
    SELECT payload FROM shopify_orders_cache
    WHERE created_at >= ${`${fromDate}T00:00:00Z`}::timestamptz
      AND created_at <= ${`${toDate}T23:59:59Z`}::timestamptz
    ORDER BY created_at
  `);
  return rows.rows.map(r => r.payload);
}

/**
 * The same mirror read, but over whole LONDON days — what "Yesterday" or
 * "Wed 24 Sep" means to the kitchen, and what Shopify's own admin reports
 * use (the shop's timezone). getCachedOrders' UTC days start at 1am in
 * summer, so an order at 00:30 BST lands on the previous day there. The
 * founder Numbers page reads through this so its tiles, its trend graphs
 * and Shopify all agree on which day an order belongs to.
 *
 * Coverage is ensured from the day before `fromDate`, because in summer
 * London's day starts at 23:00 UTC the evening before.
 */
export async function getCachedOrdersLondonDays(fromDate: string, toDate: string): Promise<ShopifyOrder[]> {
  await ensureOrdersFresh(addDaysToDateString(fromDate, -1));
  const { start, end } = londonDaysWindowUtc(fromDate, toDate);
  const rows = await db.execute<{ payload: ShopifyOrder }>(sql`
    SELECT payload FROM shopify_orders_cache
    WHERE created_at >= ${start.toISOString()}::timestamptz
      AND created_at < ${end.toISOString()}::timestamptz
    ORDER BY created_at
  `);
  return rows.rows.map(r => r.payload);
}

/** The four fields a count-and-value report needs, without the payload. */
export interface OrderSummaryRow {
  createdAt: string;
  cancelledAt: string | null;
  tags: string | null;
  totalPrice: string | null;
}

/**
 * The same mirror read as getCachedOrders (UTC day bounds on created_at),
 * but only created_at, cancelled_at, tags and total_price — for reports
 * that count months of orders (Orders sold vs dispatched reads ~15k at a
 * time, too many full payloads to parse per request).
 */
export async function getCachedOrderSummaries(fromDate: string, toDate: string): Promise<OrderSummaryRow[]> {
  await ensureOrdersFresh(fromDate);
  const rows = await db.execute<{ created_at: string | Date; cancelled_at: string | null; tags: string | null; total_price: string | null }>(sql`
    SELECT created_at,
           payload->>'cancelled_at' AS cancelled_at,
           payload->>'tags' AS tags,
           payload->>'total_price' AS total_price
    FROM shopify_orders_cache
    WHERE created_at >= ${`${fromDate}T00:00:00Z`}::timestamptz
      AND created_at <= ${`${toDate}T23:59:59Z`}::timestamptz
  `);
  return rows.rows.map(r => ({
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : new Date(r.created_at).toISOString(),
    cancelledAt: r.cancelled_at,
    tags: r.tags,
    totalPrice: r.total_price,
  }));
}

/**
 * Every mirrored order with just what the month-revenue rule reads, bucketed
 * by London month — for the bonus calculator's best-ever month. Refunds are
 * slimmed to their successful refund transactions so ~30k orders stay cheap.
 * Reads only what's already mirrored (no Shopify sync or backfill); the
 * caller gets coverageStart to leave out a partly covered first month.
 */
export async function getCachedRevenueByMonth(): Promise<{
  coverageStart: string | null;
  rows: Array<{ id: number; month: string; total_price: string; cancelled_at: string | null; financial_status: string; refunds: ShopifyOrder["refunds"] }>;
}> {
  const state = await readState();
  const res = await db.execute<{ id: string | number; month: string; total_price: string | null; cancelled_at: string | null; financial_status: string | null; refund_txns: unknown }>(sql`
    SELECT id,
           to_char(created_at AT TIME ZONE 'Europe/London', 'YYYY-MM') AS month,
           payload->>'total_price' AS total_price,
           payload->>'cancelled_at' AS cancelled_at,
           payload->>'financial_status' AS financial_status,
           jsonb_path_query_array(payload, '$.refunds[*].transactions[*] ? (@.kind == "refund" && @.status == "success")') AS refund_txns
    FROM shopify_orders_cache
  `);
  return {
    coverageStart: state.coverageStart,
    rows: res.rows.map(r => ({
      id: Number(r.id),
      month: r.month,
      total_price: r.total_price ?? "0",
      cancelled_at: r.cancelled_at,
      financial_status: r.financial_status ?? "",
      refunds: (Array.isArray(r.refund_txns) && r.refund_txns.length > 0
        ? [{ transactions: r.refund_txns }]
        : []) as ShopifyOrder["refunds"],
    })),
  };
}

/**
 * Boot-time warm (fire and forget): pre-cover from the 1st of last month so
 * the first founder page load after a deploy doesn't pay the backfill.
 */
export function warmOrdersCache(): void {
  const now = new Date();
  const firstOfPrevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString().slice(0, 10);
  ensureOrdersFresh(firstOfPrevMonth).catch(err => {
    console.error("[orders-cache] warm failed (will retry on first request):", err instanceof Error ? err.message : String(err));
  });
}
