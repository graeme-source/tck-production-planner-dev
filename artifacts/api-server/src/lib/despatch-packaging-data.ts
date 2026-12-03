/**
 * Big-week packaging check — the database side (Graeme, 2 Dec 2026).
 * Rules and the reasoning: lib/despatch-packaging-rules.ts.
 *
 * Gathers, for each supply flagged as used per order: the boxes booked to go
 * out (the Shopify orders mirror), its stock (last count + deliveries since −
 * what the orders sent since then used), what's on order, its kanban card and
 * its supplier — and hands them to the pure projection. Reads only.
 * Objective C.
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  db, appSettingsTable, ingredientsTable, kanbanItemsTable, purchaseOrderLinesTable, purchaseOrdersTable, suppliersTable,
} from "@workspace/db";
import { formatCount, kanbanOrderPacks, packNoun, unitWord } from "@workspace/units";
import { computeIcePacksToday } from "../routes/ice-packs";
import {
  BOX_USES, boxesByDay, boxesSinceCount, cardOrdersToCover, ordersUsing, projectStock, unitsUsed, weekVolume, windowDays,
  type BoxUse, type CachedOrder, type IcePacks, type PackagingLink, type Projection, type WeekVolume,
} from "./despatch-packaging-rules";
import { stockQuantityForReceipt } from "./goods-in-stock";
import { kanbanPullLevel, supplierOrderWeekdays } from "./kanban-stock-left";
import { londonDateString, londonMinuteOfDay } from "./london-time";
import { ensureOrdersFresh } from "./orders-cache";
import { expectedAt } from "./stock-ledger";
import { loadStockLedgers } from "./stock-ledger-data";
import { addDaysIso } from "./team-efficiency-labour";

const DAY_MS = 86_400_000;
/** How far back counts and deliveries are read. A count older than this is
 *  too old to work forward from. */
const HISTORY_DAYS = 120;
const DEFAULT_THRESHOLD_GRAMS = 7001;

const isBoxUse = (v: unknown): v is BoxUse => BOX_USES.includes(v as BoxUse);

export interface PackagingStockBasis {
  countedQty: number;
  countedOn: string;
  /** When the count was made (ISO time). */
  countedAt: string;
  /** Each delivery booked in since the count, oldest first. */
  receipts: Array<{ at: string; qty: number }>;
  receivedSince: number;
  usedSince: number;
  ordersSince: number;
}

export interface PackagingItemForecast {
  ingredientId: number;
  name: string;
  /** The item's unit word for 2+ ("boxes", "each"). */
  unit: string;
  supplierName: string | null;
  box: BoxUse;
  iceRule: boolean;
  /** "not_counted": no count in the last four months to work forward from. */
  status: Projection["status"] | "not_counted";
  stock: number | null;
  basis: PackagingStockBasis | null;
  need: number;
  inboundDue: number;
  /** Everything on order, whenever it's due. */
  onOrder: number;
  /** Each open order line counted, in the item's unit (date null = undated). */
  inbound: Array<{ date: string | null; qty: number }>;
  /** The kanban card's safety stock in the item's unit (null = no usable card). */
  kanbanLevel: number | null;
  leadTimeDays: number;
  runsOutOn: string | null;
  shortBy: number;
  orderBy: string | null;
  urgency: Projection["urgency"];
  /** The walk, a day at a time (empty when never counted). */
  projection: Projection["days"];
  /** The card is pulled or ordered already. */
  cardPulled: boolean;
  /** "1 pallet" / "3 boxes" — whole kanban orders that cover the shortfall. */
  suggestedOrder: string | null;
}

export interface DespatchPackagingForecast {
  /** At least one supply is flagged as used per order. */
  setUp: boolean;
  today: string;
  week: WeekVolume | null;
  days: Array<{ date: string; booked: number; usual: number }>;
  /** Ice packs per small / large box today (null = rule off or unknown). */
  icePacks: IcePacks | null;
  /** False when Shopify couldn't be asked for the latest orders just now. */
  ordersFresh: boolean;
  items: PackagingItemForecast[];
}

async function loadIcePacks(): Promise<IcePacks | null> {
  try {
    const r = await computeIcePacksToday();
    const small = Number(r["smallBoxPacks"]);
    const large = Number(r["largeBoxPacks"]);
    return r["enabled"] && Number.isFinite(small) && Number.isFinite(large) ? { small, large } : null;
  } catch (err) {
    console.warn("[despatch-packaging] ice pack rule unavailable:", err instanceof Error ? err.message : err);
    return null;
  }
}

async function loadThresholdGrams(): Promise<number> {
  const [row] = await db.select({ value: appSettingsTable.value }).from(appSettingsTable).where(eq(appSettingsTable.key, "apc_weight_threshold_grams")).limit(1);
  const n = Number(row?.value);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_THRESHOLD_GRAMS;
}

/** Every order in the mirror that could be boxed from HISTORY_DAYS ago to
 *  the end of the window: only the three fields the rule reads. */
async function loadOrders(today: string): Promise<CachedOrder[]> {
  // Created well before the earliest despatch day we count (pre-orders).
  const createdFrom = addDaysIso(today, -(HISTORY_DAYS + 90));
  // packed_ms: the first fulfilment that wasn't cancelled — when it was boxed.
  const rows = await db.execute<{ tags: string | null; cancelled_at: string | null; total_weight: number | null; packed_ms: number | null }>(sql`
    SELECT payload->>'tags' AS tags, payload->>'cancelled_at' AS cancelled_at,
           (payload->>'total_weight')::float8 AS total_weight,
           (SELECT (extract(epoch FROM min((f->>'created_at')::timestamptz)) * 1000)::float8
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payload->'fulfillments') = 'array' THEN payload->'fulfillments' ELSE '[]'::jsonb END) f
             WHERE COALESCE(f->>'status', '') <> 'cancelled' AND f->>'created_at' IS NOT NULL) AS packed_ms
      FROM shopify_orders_cache
     WHERE created_at >= ${createdFrom}::date
  `);
  return rows.rows.map(r => {
    const packed = r.packed_ms == null ? NaN : Number(r.packed_ms);
    return { tags: r.tags, cancelledAt: r.cancelled_at, totalWeightGrams: Number(r.total_weight) || 0, packedAt: Number.isFinite(packed) ? packed : null };
  });
}

export async function loadDespatchPackagingForecast(now: Date = new Date()): Promise<DespatchPackagingForecast> {
  const today = londonDateString(now);
  const linked = await db
    .select({
      id: ingredientsTable.id, name: ingredientsTable.name, unit: ingredientsTable.unit,
      packWeight: ingredientsTable.packWeight, palletSize: ingredientsTable.palletSize, packName: ingredientsTable.packName,
      kanbanEnabled: ingredientsTable.kanbanEnabled, kanbanQuantity: ingredientsTable.kanbanQuantity,
      kanbanUnit: ingredientsTable.kanbanUnit, kanbanOrderAmount: ingredientsTable.kanbanOrderAmount,
      supplierId: ingredientsTable.supplierId,
      box: ingredientsTable.despatchUseBox, perOrder: ingredientsTable.despatchUsePerOrder, iceRule: ingredientsTable.despatchUseIceRule,
    })
    .from(ingredientsTable)
    .where(isNotNull(ingredientsTable.despatchUseBox));
  const items = linked.filter(i => isBoxUse(i.box));
  if (items.length === 0) {
    return { setUp: false, today, week: null, days: [], icePacks: null, ordersFresh: true, items: [] };
  }
  const ids = items.map(i => i.id);

  let ordersFresh = true;
  try {
    await ensureOrdersFresh(addDaysIso(today, -HISTORY_DAYS));
  } catch (err) {
    // The mirror is still read — it is at most one sync behind.
    ordersFresh = false;
    console.warn("[despatch-packaging] orders sync failed, using the mirror as it is:", err instanceof Error ? err.message : err);
  }

  const supplierIds = [...new Set(items.map(i => i.supplierId).filter((n): n is number => n != null))];
  const [orders, thresholdGrams, icePacks, ledgers, openLines, cards, suppliers] = await Promise.all([
    loadOrders(today),
    loadThresholdGrams(),
    loadIcePacks(),
    loadStockLedgers({ since: new Date(now.getTime() - HISTORY_DAYS * DAY_MS), until: now, ingredientIds: ids }),
    db.select({
        ingredientId: purchaseOrderLinesTable.ingredientId, ordered: purchaseOrderLinesTable.quantityOrdered,
        received: purchaseOrderLinesTable.quantityReceived, unit: purchaseOrderLinesTable.unit, date: purchaseOrdersTable.expectedDeliveryDate,
      })
      .from(purchaseOrderLinesTable)
      .innerJoin(purchaseOrdersTable, eq(purchaseOrderLinesTable.purchaseOrderId, purchaseOrdersTable.id))
      .where(and(inArray(purchaseOrderLinesTable.ingredientId, ids), inArray(purchaseOrdersTable.status, ["placed", "partially_received"]))),
    db.select({ ingredientId: kanbanItemsTable.ingredientId, status: kanbanItemsTable.status })
      .from(kanbanItemsTable)
      .where(and(inArray(kanbanItemsTable.ingredientId, ids), eq(kanbanItemsTable.sourceType, "ingredient"))),
    supplierIds.length === 0 ? Promise.resolve([] as Array<typeof suppliersTable.$inferSelect>) : db.select().from(suppliersTable).where(inArray(suppliersTable.id, supplierIds)),
  ]);

  const byDay = boxesByDay(orders, thresholdGrams);
  const days = windowDays(today, byDay);
  const nowMinute = londonMinuteOfDay(now);
  // The same grace as the Orders page: an order more than 3 days overdue is
  // treated as lost, so it can't prop the forecast up for ever.
  const inboundCutoff = addDaysIso(today, -3);

  const out: PackagingItemForecast[] = items.map(i => {
    const link: PackagingLink = { box: i.box as BoxUse, perOrder: Number(i.perOrder) > 0 ? Number(i.perOrder) : 1, iceRule: i.iceRule };
    const pack = Number(i.packWeight) > 0 ? Number(i.packWeight) : 1;
    const sup = suppliers.find(s => s.id === i.supplierId);
    const inbound = openLines
      .filter(l => l.ingredientId === i.id && !(l.date && l.date < inboundCutoff))
      .map(l => {
        const remaining = Number(l.ordered) - Number(l.received);
        // Counted as exactly what receiving it will add to stock (the goods-in
        // rule), so an order saved in packs, bottles or pallets is never
        // under-counted — the check used its own narrower rule until 3 Dec 2026.
        return { date: l.date ?? null, qty: stockQuantityForReceipt(remaining, { unit: l.unit, packWeight: i.packWeight, ingredientUnit: i.unit }).quantity };
      })
      .filter(l => l.qty > 0);
    const onOrder = inbound.reduce((s, l) => s + l.qty, 0);
    const itemCards = cards.filter(c => c.ingredientId === i.id);
    const cardPulled = itemCards.some(c => c.status === "pulled" || c.status === "ordered");
    const needs = days.map(d => ({ date: d.date, need: unitsUsed(link, d.expected, icePacks) }));
    const common = {
      ingredientId: i.id, name: i.name, unit: unitWord(i.unit, 2), supplierName: sup?.name ?? null,
      box: link.box, iceRule: link.iceRule, onOrder, cardPulled,
      inbound, kanbanLevel: i.kanbanEnabled ? kanbanPullLevel(i) : null, leadTimeDays: sup?.leadTimeDays ?? 1,
    };

    const ledger = ledgers.get(i.id)?.ledger;
    const exp = ledger ? expectedAt(ledger, now.getTime()) : null;
    if (!exp) {
      return {
        ...common, status: "not_counted" as const, stock: null, basis: null,
        need: needs.reduce((s, d) => s + d.need, 0), inboundDue: 0, runsOutOn: null, shortBy: 0, orderBy: null, urgency: null, projection: [], suggestedOrder: null,
      };
    }
    const countedOn = londonDateString(new Date(exp.basedOn.at));
    const since = boxesSinceCount(orders, thresholdGrams, { at: exp.basedOn.at, day: countedOn }, today);
    const used = { units: unitsUsed(link, since.used, icePacks), orders: ordersUsing(link, since.used) };
    const stock = Math.max(0, exp.expected - used.units);
    // Today's need is what is still to pack: the boxes already packed today
    // are out of the stock figure above.
    const toPack = needs.map((d, n) => (n === 0 ? { date: d.date, need: unitsUsed(link, since.toPackToday, icePacks) } : d));
    const p = projectStock({
      today, days: toPack, stock, inbound,
      kanbanLevel: common.kanbanLevel,
      cardWaiting: i.kanbanEnabled && !cardPulled,
      supplier: {
        leadTimeDays: sup?.leadTimeDays ?? 1, cutoff: sup?.cutoffTime, nowMinute,
        orderWeekdays: supplierOrderWeekdays(sup?.orderFrequency, sup?.orderDays),
      },
    });

    let suggestedOrder: string | null = null;
    if (p.status === "order_early") {
      const amount = Number(i.kanbanOrderAmount) > 0 ? Number(i.kanbanOrderAmount) : 1;
      const perCard = kanbanOrderPacks(amount, i.kanbanUnit, i);
      const n = cardOrdersToCover(p.shortBy, perCard.packs * pack);
      if (i.kanbanUnit === "pallet" && perCard.warning == null) {
        const pallets = n * amount;
        suggestedOrder = `${formatCount(pallets)} ${pallets === 1 ? "pallet" : "pallets"}`;
      } else {
        const packs = n * perCard.packs;
        suggestedOrder = `${formatCount(packs)} ${packNoun("pack", packs, i.packName)}`;
      }
    }
    return {
      ...common, status: p.status, stock: Math.round(stock),
      basis: {
        countedQty: Math.round(exp.basedOn.qty), countedOn, countedAt: new Date(exp.basedOn.at).toISOString(),
        receipts: (ledger?.receipts ?? [])
          .filter(r => r.at > exp.basedOn.at && r.at <= now.getTime())
          .sort((x, y) => x.at - y.at)
          .map(r => ({ at: new Date(r.at).toISOString(), qty: Math.round(r.qty) })),
        receivedSince: Math.round(exp.receipts), usedSince: Math.round(used.units + exp.usage), ordersSince: used.orders,
      },
      need: Math.round(p.need), inboundDue: Math.round(p.inboundDue), runsOutOn: p.runsOutOn, shortBy: p.shortBy,
      orderBy: p.orderBy, urgency: p.urgency, projection: p.days.map(d => ({ ...d, need: Math.round(d.need), arriving: Math.round(d.arriving), left: Math.round(d.left) })), suggestedOrder,
    };
  });

  return {
    setUp: true, today, week: weekVolume(days),
    days: days.map(d => ({ date: d.date, booked: d.booked.small + d.booked.large, usual: Math.round(d.usual.small + d.usual.large) })),
    icePacks, ordersFresh, items: out,
  };
}

// ── Setting up which supplies are used per order ───────────────────────────

export interface PackagingSupply {
  ingredientId: number;
  name: string;
  unit: string;
  supplierName: string | null;
  box: BoxUse | null;
  perOrder: number;
  iceRule: boolean;
}

/** Every supply (a non-perishable item), linked ones first. */
export async function listPackagingSupplies(): Promise<PackagingSupply[]> {
  const rows = await db
    .select({
      id: ingredientsTable.id, name: ingredientsTable.name, unit: ingredientsTable.unit, supplierName: suppliersTable.name,
      box: ingredientsTable.despatchUseBox, perOrder: ingredientsTable.despatchUsePerOrder, iceRule: ingredientsTable.despatchUseIceRule,
    })
    .from(ingredientsTable)
    .leftJoin(suppliersTable, eq(ingredientsTable.supplierId, suppliersTable.id))
    .where(eq(ingredientsTable.perishable, false));
  return rows
    .map(r => ({
      ingredientId: r.id, name: r.name, unit: unitWord(r.unit, 2), supplierName: r.supplierName ?? null,
      box: isBoxUse(r.box) ? r.box : null, perOrder: Number(r.perOrder) > 0 ? Number(r.perOrder) : 1, iceRule: r.iceRule,
    }))
    .sort((a, b) => Number(b.box != null) - Number(a.box != null) || a.name.localeCompare(b.name));
}

/** Saves one supply's per-order use. Returns its name, or null if it's gone. */
export async function savePackagingLink(ingredientId: number, link: { box: BoxUse | null; perOrder: number; iceRule: boolean }): Promise<string | null> {
  const [row] = await db
    .update(ingredientsTable)
    .set({
      despatchUseBox: link.box,
      despatchUsePerOrder: link.box == null ? null : String(link.perOrder),
      despatchUseIceRule: link.box != null && link.iceRule,
    })
    .where(and(eq(ingredientsTable.id, ingredientId), eq(ingredientsTable.perishable, false)))
    .returning({ name: ingredientsTable.name });
  return row?.name ?? null;
}
