/**
 * Order sources for Numbers → Every order (Graeme, 9 Dec 2026). Objective I.
 *
 * Reads Shopify's customer journey for the orders asked about — READ-ONLY
 * Admin GraphQL, 50 orders a call — keeps it in shopify_order_sources
 * (migration 0429) and answers from there after that. A journey Shopify
 * hadn't finished ("ready": false) is asked for again after ten minutes, for
 * up to three days after the order (needsRefetch). The channel is worked out on the way
 * out (lib/order-source.ts), so changing those rules needs no re-fetch.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { shopifyGraphQL } from "../services/shopify";
import { needsRefetch, orderSource, type OrderJourney, type OrderSource } from "./order-source";

const BATCH = 50;

const VISIT = "source sourceType landingPage referrerUrl utmParameters { source medium campaign }";
const QUERY = `query OrderSources($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Order {
      legacyResourceId
      createdAt
      sourceName
      customerJourneySummary { ready firstVisit { ${VISIT} } lastVisit { ${VISIT} } }
    }
  }
}`;

interface Node {
  legacyResourceId?: string;
  createdAt?: string;
  sourceName?: string | null;
  customerJourneySummary?: OrderJourney | null;
}

type Stored = { order_id: string; source_name: string | null; ready: boolean; journey: OrderJourney | null; fetched_at: string };

async function readStored(ids: number[]): Promise<Map<number, Stored>> {
  if (ids.length === 0) return new Map();
  const rows = await db.execute<Stored>(sql`
    SELECT order_id::text AS order_id, source_name, ready, journey, fetched_at
      FROM shopify_order_sources
     WHERE order_id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})
  `);
  return new Map(rows.rows.map(r => [Number(r.order_id), r]));
}

async function fetchAndStore(ids: number[]): Promise<void> {
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const data = await shopifyGraphQL<{ nodes: Array<Node | null> }>(QUERY, { ids: chunk.map(id => `gid://shopify/Order/${id}`) });
    const found = (data.nodes ?? []).filter((n): n is Node => !!n?.legacyResourceId);
    if (found.length === 0) continue;
    const values = found.map(n => {
      const j = n.customerJourneySummary ?? null;
      return sql`(${Number(n.legacyResourceId)}, ${n.sourceName ?? null}, ${j?.ready === true}, ${j ? JSON.stringify(j) : null}::jsonb, NOW())`;
    });
    await db.execute(sql`
      INSERT INTO shopify_order_sources (order_id, source_name, ready, journey, fetched_at)
      VALUES ${sql.join(values, sql`, `)}
      ON CONFLICT (order_id) DO UPDATE SET
        source_name = EXCLUDED.source_name, ready = EXCLUDED.ready,
        journey = EXCLUDED.journey, fetched_at = NOW()
    `);
  }
}

/**
 * The source of each order asked about (at most a few pages' worth — the
 * caller passes the orders on screen). createdAt per id, when the caller has
 * it, lets a not-ready journey stop being asked for.
 */
export async function loadOrderSources(ids: number[], createdAt: ReadonlyMap<number, string> = new Map()): Promise<Record<string, OrderSource>> {
  const unique = [...new Set(ids.filter(n => Number.isSafeInteger(n) && n > 0))];
  let stored = await readStored(unique);
  const now = Date.now();
  const wanted = unique.filter(id => needsRefetch(stored.get(id), createdAt.get(id) ?? null, now));
  if (wanted.length > 0) {
    try {
      await fetchAndStore(wanted);
      stored = await readStored(unique);
    } catch (err) {
      // Shopify down or throttled: show what we have, ask again next time.
      console.error("[order-sources] fetch failed:", err instanceof Error ? err.message : err);
    }
  }
  const out: Record<string, OrderSource> = {};
  for (const id of unique) {
    const s = stored.get(id);
    if (s) out[String(id)] = orderSource(s.journey, s.source_name);
  }
  return out;
}
