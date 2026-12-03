/**
 * Big-week packaging check (Graeme, 2 Dec 2026: "we're sending an abnormal
 * amount of orders… our normal kanban safety stock obviously has an upper
 * limit… now we're potentially going to run out of insulation. I wanted to
 * build in a feature that can foresee this").
 *
 * A kanban card holds enough to last an ORDINARY wait for the supplier. In a
 * week with far more orders than usual, the stock behind the card is gone
 * before the delivery it triggers arrives. This looks at the orders already
 * booked to go out over the next 7 days, works out how many boxes, insulation
 * liners and ice packs they use, walks the stock forward day by day (adding
 * what is already on order when it's due), and says when an item runs out
 * before the kanban could get more in — so it can be ordered early.
 *
 * Which supplies are used per order is a flag on the supply itself
 * (ingredients.despatch_use_*), never a name. Pure, tested. Objective C
 * (never run out), on Objective B's demand signal (booked despatch).
 */
import { isCollectionOrder } from "./dispatch-tag";
import { boxSizeFor } from "./finance/profit-tracker";
import { canOrderOnDay, deliveredOn, orderByDate, type OrderUrgency } from "./kanban-stock-left";
import { despatchDay } from "./team-efficiency-despatch";
import { addDaysIso } from "./team-efficiency-labour";

/** How many days ahead it looks, today included. */
export const WINDOW_DAYS = 7;
/** The same weekday over this many earlier weeks is "usual". */
export const USUAL_WEEKS = 8;
/** This much above usual and the week is "higher than normal" — the only
 *  time the Orders page warns (Graeme, 3 Dec 2026: "We don't need to know if
 *  it's just slightly larger, because our normal Kanban accounts for that …
 *  any increase of more than, I don't know, 15%"). */
export const BUSY_RATIO = 1.15;

/** Which outgoing orders use a supply. */
export type BoxUse = "small" | "large" | "every";
export const BOX_USES: readonly BoxUse[] = ["small", "large", "every"];

export interface BoxCount { small: number; large: number }

export interface PackagingLink {
  box: BoxUse;
  /** How many of the supply (in its own unit) one order uses. */
  perOrder: number;
  /** Ice packs: the count follows the weather rule instead of perOrder. */
  iceRule: boolean;
}

/** Today's ice pack rule: packs in a small box and in a large one. */
export interface IcePacks { small: number; large: number }

export interface CachedOrder {
  tags: string | null;
  cancelledAt: string | null;
  totalWeightGrams: number;
  /** When it was packed: its first Shopify fulfilment, epoch ms. Null or
   *  absent = not packed yet (or packed before the mirror kept the time). */
  packedAt?: number | null;
}

/**
 * The day an order is boxed and which box it goes in — or null when it uses
 * no box at all: cancelled, no delivery date yet, a collection (brown paper
 * bag, handed over at the unit), or nothing to ship (gift cards).
 */
export function boxedOrder(o: CachedOrder, thresholdGrams: number): { day: string; box: "small" | "large" } | null {
  if (o.cancelledAt) return null;
  if (isCollectionOrder(o.tags)) return null;
  const day = despatchDay(o.tags);
  if (!day) return null;
  const box = boxSizeFor(o.tags, o.totalWeightGrams, thresholdGrams);
  return box === "none" ? null : { day, box };
}

/** Boxes going out, by despatch day. */
export function boxesByDay(orders: readonly CachedOrder[], thresholdGrams: number): Map<string, BoxCount> {
  const out = new Map<string, BoxCount>();
  for (const o of orders) {
    const b = boxedOrder(o, thresholdGrams);
    if (!b) continue;
    const d = out.get(b.day) ?? { small: 0, large: 0 };
    d[b.box] += 1;
    out.set(b.day, d);
  }
  return out;
}

/** What that weekday usually sends: the average of the same weekday over the
 *  earlier weeks (every one of them before the window, so a big week ahead
 *  never raises its own "usual"). */
export function usualFor(date: string, byDay: ReadonlyMap<string, BoxCount>, weeks = USUAL_WEEKS): BoxCount {
  let small = 0;
  let large = 0;
  for (let k = 1; k <= weeks; k++) {
    const d = byDay.get(addDaysIso(date, -7 * k));
    small += d?.small ?? 0;
    large += d?.large ?? 0;
  }
  return { small: small / weeks, large: large / weeks };
}

export interface WindowDay {
  date: string;
  /** Orders booked for the day so far. */
  booked: BoxCount;
  usual: BoxCount;
  /** What to plan for: the bookings, or the usual number where bookings are
   *  still coming in and haven't reached it yet. */
  expected: BoxCount;
}

export function windowDays(today: string, byDay: ReadonlyMap<string, BoxCount>, days = WINDOW_DAYS): WindowDay[] {
  const out: WindowDay[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDaysIso(today, i);
    const booked = byDay.get(date) ?? { small: 0, large: 0 };
    const usual = usualFor(date, byDay);
    out.push({
      date, booked, usual,
      expected: { small: Math.max(booked.small, usual.small), large: Math.max(booked.large, usual.large) },
    });
  }
  return out;
}

const total = (b: BoxCount) => b.small + b.large;

export interface WeekVolume {
  /** Orders booked to go out in the window. */
  booked: number;
  /** What the same seven weekdays usually send. */
  usual: number;
  /** The week is well above usual: what's booked — or the usual number on
   *  days whose bookings are still coming in — is BUSY_RATIO over the usual
   *  week. (Bookings alone would hide a surge early in the week, while the
   *  later days' orders haven't been placed yet.) */
  busy: boolean;
}

export function weekVolume(days: readonly WindowDay[]): WeekVolume {
  const booked = days.reduce((s, d) => s + total(d.booked), 0);
  const usual = days.reduce((s, d) => s + total(d.usual), 0);
  const expected = days.reduce((s, d) => s + total(d.expected), 0);
  return { booked, usual: Math.round(usual), busy: usual > 0 && expected >= usual * BUSY_RATIO - 1e-9 };
}

/** How many of a supply that many boxes use. */
export function unitsUsed(link: PackagingLink, boxes: BoxCount, ice: IcePacks | null): number {
  const small = link.box === "large" ? 0 : boxes.small;
  const large = link.box === "small" ? 0 : boxes.large;
  if (link.iceRule && ice) return small * ice.small + large * ice.large;
  return (small + large) * link.perOrder;
}

/**
 * What has left the shelf since the count, and what today still has to pack.
 *
 * A box leaves the shelf when its order is packed, so an order with a packing
 * time is "used since the count" exactly when it was packed after the count —
 * whatever day that was. A count made this afternoon, after today's packing,
 * already has today's boxes out of it; only the orders still to pack are
 * today's need. (Graeme, 3 Dec 2026: "540 boxes in stock as of now, after
 * today's despatch" — the old rule went by whole days and took all of today's
 * orders off a second time.)
 *
 * An order with no packing time: today's is still to pack; an earlier day's
 * is taken as boxed on its despatch day, so it counts when that day is after
 * the count's day.
 */
export function boxesSinceCount(
  orders: readonly CachedOrder[],
  thresholdGrams: number,
  count: { at: number; day: string },
  today: string,
): { used: BoxCount; toPackToday: BoxCount } {
  const used: BoxCount = { small: 0, large: 0 };
  const toPackToday: BoxCount = { small: 0, large: 0 };
  for (const o of orders) {
    const b = boxedOrder(o, thresholdGrams);
    if (!b || b.day > today) continue;
    if (o.packedAt != null) {
      if (o.packedAt > count.at) used[b.box] += 1;
    } else if (b.day === today) {
      toPackToday[b.box] += 1;
    } else if (b.day > count.day) {
      used[b.box] += 1;
    }
  }
  return { used, toPackToday };
}

/** How many orders in that many boxes use the supply. */
export function ordersUsing(link: PackagingLink, boxes: BoxCount): number {
  return (link.box === "large" ? 0 : boxes.small) + (link.box === "small" ? 0 : boxes.large);
}

export interface SupplierRules {
  leadTimeDays: number;
  /** ISO weekdays the supplier takes orders; null = every working day. */
  orderWeekdays: ReadonlySet<number> | null;
  cutoff: string | null | undefined;
  /** London minutes past midnight now. */
  nowMinute: number;
}

export type ProjectionStatus =
  /** Enough for the window. */
  | "ok"
  /** It runs low, but the kanban card gets more in before it's gone. */
  | "kanban_covers"
  /** It runs short for a time, but what is ALREADY on order puts it right
   *  no later than a new order placed now could arrive — so there is nothing
   *  more to order (Graeme, 3 Dec 2026: "If we have indeed ordered an extra
   *  pallet … it should know that, actually, you've already done that. It
   *  doesn't warn us about something we've already solved"). */
  | "on_order_covers"
  /** It runs out before the kanban could get more in: order early. */
  | "order_early";

export interface Projection {
  status: ProjectionStatus;
  /** Needed across the window. */
  need: number;
  /** On order and due inside the window. */
  inboundDue: number;
  /** The first day there isn't enough (null = never, in the window). */
  runsOutOn: string | null;
  /** The most it is short by on any day in the window. */
  shortBy: number;
  /** Last order day that still arrives in time (null = none does). */
  orderBy: string | null;
  urgency: OrderUrgency | null;
  days: Array<{ date: string; need: number; arriving: number; left: number }>;
}

/**
 * Walks the stock forward a day at a time. Deliveries on order count from
 * the day they're due (an overdue or undated one: from the earliest a
 * delivery could come). When the stock goes negative, it asks whether the
 * kanban would have saved it: the card is pulled the day stock reaches its
 * level, ordered on the supplier's next order day, and arrives a lead time
 * later. Then it asks whether what is already on order has solved it: stock
 * is back above zero by the time a new order placed now could arrive, and
 * stays there. Only when neither is true — the card is too late, and what is
 * on order isn't enough or comes later than a new order would — is it
 * "order_early".
 */
export function projectStock(a: {
  today: string;
  days: ReadonlyArray<{ date: string; need: number }>;
  stock: number;
  inbound: ReadonlyArray<{ date: string | null; qty: number }>;
  /** The card's safety stock in the item's unit (null = no usable card). */
  kanbanLevel: number | null;
  /** The card is still on the shelf, so pulling it is still to come. */
  cardWaiting: boolean;
  supplier: SupplierRules;
}): Projection {
  const rules = { today: a.today, nowMinute: a.supplier.nowMinute, cutoff: a.supplier.cutoff, orderWeekdays: a.supplier.orderWeekdays };
  const earliest = deliveredOn(a.today, a.supplier.leadTimeDays);
  const arriving = new Map<string, number>();
  for (const i of a.inbound) {
    if (!(i.qty > 0)) continue;
    const date = i.date == null ? earliest : i.date < a.today ? a.today : i.date;
    arriving.set(date, (arriving.get(date) ?? 0) + i.qty);
  }

  let left = a.stock;
  let need = 0;
  let inboundDue = 0;
  let runOut: number | null = null;
  let lowest = a.stock;
  let pulledOn: number | null = a.kanbanLevel != null && a.stock <= a.kanbanLevel ? 0 : null;
  const days = a.days.map((d, i) => {
    const arr = arriving.get(d.date) ?? 0;
    left += arr - d.need;
    need += d.need;
    inboundDue += arr;
    if (left < 0 && runOut == null) runOut = i;
    if (pulledOn == null && a.kanbanLevel != null && left <= a.kanbanLevel) pulledOn = i;
    lowest = Math.min(lowest, left);
    return { date: d.date, need: d.need, arriving: arr, left };
  });

  const base = { need, inboundDue, days };
  if (runOut == null) return { ...base, status: "ok", runsOutOn: null, shortBy: 0, orderBy: null, urgency: null };

  const runsOutOn = a.days[runOut].date;
  let kanbanCovers = false;
  if (a.cardWaiting && pulledOn != null) {
    // The card's order goes in on the first order day from the pull.
    let orderDay = a.days[pulledOn].date;
    for (let i = 0; i < 21 && !canOrderOnDay(rules, orderDay); i++) orderDay = addDaysIso(orderDay, 1);
    kanbanCovers = deliveredOn(orderDay, a.supplier.leadTimeDays) <= runsOutOn;
  }
  // Already on order: the last day it is short, and the delivery that ends it.
  let onOrderCovers = false;
  const lastShort = days.reduce((last, d, i) => (d.left < 0 ? i : last), -1);
  if (lastShort < days.length - 1) {
    const restoredOn = days[lastShort + 1].date;
    let orderDay = a.today;
    for (let i = 0; i < 21 && !canOrderOnDay(rules, orderDay); i++) orderDay = addDaysIso(orderDay, 1);
    onOrderCovers = restoredOn <= deliveredOn(orderDay, a.supplier.leadTimeDays);
  }
  const by = orderByDate({ ...rules, leadTimeDays: a.supplier.leadTimeDays, daysLeft: runOut });
  return {
    ...base,
    status: kanbanCovers ? "kanban_covers" : onOrderCovers ? "on_order_covers" : "order_early",
    runsOutOn,
    shortBy: Math.ceil(-lowest - 1e-9),
    orderBy: by.orderBy,
    urgency: by.urgency,
  };
}

/** Whole kanban orders needed to cover the shortfall (at least one). */
export function cardOrdersToCover(shortBy: number, unitsPerCardOrder: number): number {
  if (!(unitsPerCardOrder > 0)) return 1;
  return Math.max(1, Math.ceil(shortBy / unitsPerCardOrder - 1e-9));
}
