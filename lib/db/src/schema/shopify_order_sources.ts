/**
 * Where each Shopify order came from — Shopify's customer journey (first and
 * last visit: referrer, landing page, UTM tags), read once and kept so Every
 * order on Numbers can show a source pill (Graeme, 9 Dec 2026). The channel
 * is worked out when read (api-server lib/order-source.ts). Migration 0429.
 */
import { pgTable, bigint, boolean, text, timestamp, jsonb } from "drizzle-orm/pg-core";

export const shopifyOrderSourcesTable = pgTable("shopify_order_sources", {
  orderId: bigint("order_id", { mode: "number" }).primaryKey(),
  sourceName: text("source_name"),
  ready: boolean("ready").notNull().default(false),
  journey: jsonb("journey"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});
