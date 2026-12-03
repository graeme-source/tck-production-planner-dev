import { describe, expect, it } from "vitest";
import {
  boxedOrder, boxesByDay, boxesSinceCount, cardOrdersToCover, ordersUsing, projectStock, unitsUsed, usualFor, weekVolume, windowDays,
  type BoxCount, type CachedOrder, type PackagingLink, type SupplierRules,
} from "./despatch-packaging-rules";

const THRESHOLD = 7001;
const TODAY = "2026-12-02"; // a Wednesday
const order = (over: Partial<CachedOrder> = {}): CachedOrder => ({ tags: "2026-12-04", cancelledAt: null, totalWeightGrams: 4000, ...over });
/** Orders every working day, delivered two working days later, before the 5pm cutoff. */
const supplier = (over: Partial<SupplierRules> = {}): SupplierRules => ({ leadTimeDays: 2, orderWeekdays: null, cutoff: "17:00", nowMinute: 9 * 60, ...over });
const smallBox: PackagingLink = { box: "small", perOrder: 1, iceRule: false };
const week = (needs: number[]) => needs.map((need, i) => ({ date: `2026-12-0${2 + i}`, need }));

describe("the 800-order week (2 Dec 2026)", () => {
  // The small-box card is pulled at 300 left — plenty for an ordinary 60 a
  // day while the supplier takes two days. At 160 a day, 300 lasts under two.
  const busy = week([160, 160, 160, 0, 0, 160, 160]);

  it("says to order early when the stock behind the card runs out before the card's delivery could arrive", () => {
    const p = projectStock({ today: TODAY, days: busy, stock: 420, inbound: [], kanbanLevel: 300, cardWaiting: true, supplier: supplier() });
    // 420 → 260 on Wed (card pulled, ordered Wed, here Fri) → 100 Thu → −60 Fri.
    // Friday's delivery lands the day it runs out, so the card just covers it.
    expect(p.status).toBe("kanban_covers");
    const tighter = projectStock({ today: TODAY, days: busy, stock: 300, inbound: [], kanbanLevel: 150, cardWaiting: true, supplier: supplier() });
    // 300 → 140 Wed (pulled) → −20 Thu: gone a day before Friday's delivery.
    expect(tighter.status).toBe("order_early");
    expect(tighter.runsOutOn).toBe("2026-12-03");
    expect(tighter.urgency).toBe("now");
    // Lowest point: 300 − 800 across the week.
    expect(tighter.shortBy).toBe(500);
    expect(tighter.need).toBe(800);
  });

  it("stays quiet in an ordinary week with the same card", () => {
    const ordinary = week([60, 60, 60, 0, 0, 60, 60]);
    const p = projectStock({ today: TODAY, days: ordinary, stock: 300, inbound: [], kanbanLevel: 150, cardWaiting: true, supplier: supplier() });
    expect(p.status).toBe("ok");
    expect(p.shortBy).toBe(0);
  });

  it("recognises a pallet already on order", () => {
    const p = projectStock({
      today: TODAY, days: busy, stock: 300, inbound: [{ date: "2026-12-03", qty: 1000 }], kanbanLevel: 150, cardWaiting: false, supplier: supplier(),
    });
    expect(p.status).toBe("ok");
    expect(p.inboundDue).toBe(1000);
  });

  it("stops warning once enough is on order, even if it arrives the day after stock runs out — nothing more to order", () => {
    // Regression (3 Dec 2026): pallets added to an open order must clear the
    // warning. 300 → 140 Wed → −20 Thu → Friday's 1,000 puts it right, and a
    // new order placed today couldn't arrive before Friday either.
    const p = projectStock({
      today: TODAY, days: busy, stock: 300, inbound: [{ date: "2026-12-04", qty: 1000 }], kanbanLevel: 150, cardWaiting: false, supplier: supplier(),
    });
    expect(p.status).toBe("on_order_covers");
    expect(p.runsOutOn).toBe("2026-12-03");
  });

  it("still warns when what's on order isn't enough to last the week", () => {
    // Friday's 200 lifts it to 20, then Monday's 160 takes it under again.
    const p = projectStock({
      today: TODAY, days: busy, stock: 300, inbound: [{ date: "2026-12-04", qty: 200 }], kanbanLevel: 150, cardWaiting: false, supplier: supplier(),
    });
    expect(p.status).toBe("order_early");
  });

  it("still warns when what's on order arrives too late", () => {
    const p = projectStock({
      today: TODAY, days: busy, stock: 300, inbound: [{ date: "2026-12-07", qty: 1000 }], kanbanLevel: 150, cardWaiting: false, supplier: supplier(),
    });
    expect(p.status).toBe("order_early");
    expect(p.runsOutOn).toBe("2026-12-03");
    // Worst on Friday night: 300 − 480.
    expect(p.shortBy).toBe(180);
  });

  it("counts an overdue delivery as arriving today, and an undated one from the earliest a delivery could come", () => {
    const overdue = projectStock({ today: TODAY, days: busy, stock: 0, inbound: [{ date: "2026-12-01", qty: 2000 }], kanbanLevel: null, cardWaiting: false, supplier: supplier() });
    expect(overdue.status).toBe("ok");
    const undated = projectStock({ today: TODAY, days: busy, stock: 200, inbound: [{ date: null, qty: 2000 }], kanbanLevel: null, cardWaiting: false, supplier: supplier() });
    expect(undated.days[2].arriving).toBe(2000); // Friday, two working days on
    // Thursday goes short, but Friday's delivery is as soon as a new order
    // could arrive: already solved, nothing more to order (3 Dec 2026).
    expect(undated.status).toBe("on_order_covers");
  });

  it("gives the last order day that still arrives in time", () => {
    const p = projectStock({ today: TODAY, days: week([50, 50, 50, 0, 0, 400, 400]), stock: 300, inbound: [], kanbanLevel: null, cardWaiting: false, supplier: supplier() });
    // Short on Monday the 7th; two working days back from Monday is Thursday.
    expect(p.runsOutOn).toBe("2026-12-07");
    expect(p.orderBy).toBe("2026-12-03");
    expect(p.urgency).toBe("last_chance");
  });

  it("a weekly supplier's card can't save it if the next order day is too late", () => {
    // Orders only on Mondays: pulled Wednesday, ordered Monday, here Wednesday.
    const p = projectStock({
      today: TODAY, days: week([60, 60, 60, 0, 0, 60, 60]), stock: 200, inbound: [], kanbanLevel: 150, cardWaiting: true,
      supplier: supplier({ orderWeekdays: new Set([1]) }),
    });
    expect(p.status).toBe("order_early");
    expect(p.runsOutOn).toBe("2026-12-07");
  });
});

describe("boxedOrder", () => {
  it("is boxed the day before its delivery date, small by weight", () => {
    expect(boxedOrder(order(), THRESHOLD)).toEqual({ day: "2026-12-03", box: "small" });
  });
  it("is a large box over 7 packs or when tagged", () => {
    expect(boxedOrder(order({ totalWeightGrams: 8000 }), THRESHOLD)?.box).toBe("large");
    expect(boxedOrder(order({ tags: "Large Box, 2026-12-04" }), THRESHOLD)?.box).toBe("large");
  });
  it("uses no box when cancelled, collected, undated or nothing ships", () => {
    expect(boxedOrder(order({ cancelledAt: "2026-12-01T10:00:00Z" }), THRESHOLD)).toBeNull();
    expect(boxedOrder(order({ tags: "2026-12-04, Collections" }), THRESHOLD)).toBeNull();
    expect(boxedOrder(order({ tags: "vip" }), THRESHOLD)).toBeNull();
    expect(boxedOrder(order({ totalWeightGrams: 0 }), THRESHOLD)).toBeNull();
  });
});

describe("usual and expected orders", () => {
  const byDay = new Map<string, BoxCount>();
  // Eight earlier Thursdays of 40 small + 8 large.
  for (let k = 1; k <= 8; k++) {
    const d = new Date("2026-12-03T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - 7 * k);
    byDay.set(d.toISOString().slice(0, 10), { small: 40, large: 8 });
  }
  byDay.set("2026-12-03", { small: 150, large: 10 });

  it("averages the same weekday over the earlier weeks, never the day itself", () => {
    expect(usualFor("2026-12-03", byDay)).toEqual({ small: 40, large: 8 });
  });
  it("plans for the bookings, or the usual number where bookings haven't reached it", () => {
    const days = windowDays(TODAY, byDay);
    expect(days).toHaveLength(7);
    expect(days[1].expected).toEqual({ small: 150, large: 10 });
    byDay.set("2026-12-03", { small: 5, large: 0 });
    expect(windowDays(TODAY, byDay)[1].expected).toEqual({ small: 40, large: 8 });
  });
  it("calls the week higher than normal at 15% over usual — not for slightly more", () => {
    byDay.set("2026-12-03", { small: 150, large: 10 });
    expect(weekVolume(windowDays(TODAY, byDay))).toEqual({ booked: 160, usual: 48, busy: true });
    // 53 against 48 is 10% up: the kanban's own margin covers that.
    byDay.set("2026-12-03", { small: 45, large: 8 });
    expect(weekVolume(windowDays(TODAY, byDay)).busy).toBe(false);
    // 56 against 48 is 17% up.
    byDay.set("2026-12-03", { small: 48, large: 8 });
    expect(weekVolume(windowDays(TODAY, byDay)).busy).toBe(true);
  });
  it("judges the week on what to plan for, so quiet days still to be booked don't hide a surge", () => {
    // Eight earlier Fridays of 48 too; this Friday has no bookings yet.
    for (let k = 1; k <= 8; k++) {
      const d = new Date("2026-12-04T00:00:00Z");
      d.setUTCDate(d.getUTCDate() - 7 * k);
      byDay.set(d.toISOString().slice(0, 10), { small: 40, large: 8 });
    }
    byDay.set("2026-12-03", { small: 60, large: 8 });
    // Booked 68 against a usual 96 looks quiet; planned for, it is 68 + 48 = 116: 21% up.
    expect(weekVolume(windowDays(TODAY, byDay))).toEqual({ booked: 68, usual: 96, busy: true });
  });
  it("counts boxes by despatch day", () => {
    const m = boxesByDay([order(), order(), order({ totalWeightGrams: 9000 }), order({ cancelledAt: "x" })], THRESHOLD);
    expect(m.get("2026-12-03")).toEqual({ small: 2, large: 1 });
  });
});

describe("unitsUsed", () => {
  const boxes = { small: 100, large: 20 };
  it("counts only the boxes the supply goes in", () => {
    expect(unitsUsed(smallBox, boxes, null)).toBe(100);
    expect(unitsUsed({ box: "large", perOrder: 2, iceRule: false }, boxes, null)).toBe(40);
    expect(unitsUsed({ box: "every", perOrder: 1, iceRule: false }, boxes, null)).toBe(120);
  });
  it("ice packs follow the weather rule, with the typed number as the fallback", () => {
    const ice: PackagingLink = { box: "every", perOrder: 2, iceRule: true };
    expect(unitsUsed(ice, boxes, { small: 1, large: 2 })).toBe(140);
    expect(unitsUsed(ice, boxes, null)).toBe(240);
  });
});

describe("boxesSinceCount", () => {
  const at = (iso: string) => new Date(iso).getTime();
  const many = (n: number, o: Partial<CachedOrder>) => Array.from({ length: n }, () => order(o));
  // Despatch is the day before the delivery date on the tag.
  const forDespatch = { fri27: "2026-11-28", mon30: "2026-12-01", tue1: "2026-12-02", today: "2026-12-03" };

  it("with no packing times, takes off every despatch day after the count's, and leaves today to pack", () => {
    const orders = [
      ...many(99, { tags: forDespatch.fri27 }), // the count's own day: not taken off
      ...many(50, { tags: forDespatch.mon30 }), ...many(5, { tags: forDespatch.mon30, totalWeightGrams: 9000 }),
      ...many(70, { tags: forDespatch.tue1 }),
      ...many(80, { tags: forDespatch.today }),
    ];
    const r = boxesSinceCount(orders, THRESHOLD, { at: at("2026-11-27T16:00:00Z"), day: "2026-11-27" }, TODAY);
    expect(r).toEqual({ used: { small: 120, large: 5 }, toPackToday: { small: 80, large: 0 } });
    expect(ordersUsing(smallBox, r.used)).toBe(120);
    expect(ordersUsing({ box: "every", perOrder: 1, iceRule: false }, r.used)).toBe(125);
  });

  // Graeme, 3 Dec 2026: "We have 540 boxes in stock as of now, after today's
  // despatch." A count made after today's packing already has today's boxes
  // out of it — they must not come off again as today's need.
  it("a count made after today's packing leaves nothing of today's to take off", () => {
    const orders = many(186, { tags: forDespatch.today, packedAt: at("2026-12-02T11:00:00Z") });
    const r = boxesSinceCount(orders, THRESHOLD, { at: at("2026-12-02T15:30:00Z"), day: TODAY }, TODAY);
    expect(r).toEqual({ used: { small: 0, large: 0 }, toPackToday: { small: 0, large: 0 } });
  });

  it("a count made part-way through today's packing: the rest is still to pack, and what was packed after it has been used", () => {
    const orders = [
      ...many(100, { tags: forDespatch.today, packedAt: at("2026-12-02T09:00:00Z") }), // before the count
      ...many(40, { tags: forDespatch.today, packedAt: at("2026-12-02T13:00:00Z") }),  // after it
      ...many(46, { tags: forDespatch.today }),                                        // not packed yet
    ];
    const r = boxesSinceCount(orders, THRESHOLD, { at: at("2026-12-02T12:00:00Z"), day: TODAY }, TODAY);
    expect(r).toEqual({ used: { small: 40, large: 0 }, toPackToday: { small: 46, large: 0 } });
  });

  it("goes by when each order was packed, not its despatch day: a morning count doesn't miss that day's packing", () => {
    const orders = [
      ...many(60, { tags: forDespatch.tue1, packedAt: at("2026-12-01T10:00:00Z") }),  // packed after the 8am count that day
      ...many(30, { tags: forDespatch.mon30, packedAt: at("2026-11-30T10:00:00Z") }), // packed before the count
      ...many(20, { tags: "2026-12-05" }),                                            // a later day: in the window, not here
    ];
    const r = boxesSinceCount(orders, THRESHOLD, { at: at("2026-12-01T08:00:00Z"), day: "2026-12-01" }, TODAY);
    expect(r).toEqual({ used: { small: 60, large: 0 }, toPackToday: { small: 0, large: 0 } });
  });
});

describe("cardOrdersToCover", () => {
  it("rounds up to whole kanban orders, at least one", () => {
    expect(cardOrdersToCover(500, 1800)).toBe(1);
    expect(cardOrdersToCover(1801, 1800)).toBe(2);
    expect(cardOrdersToCover(0, 1800)).toBe(1);
    expect(cardOrdersToCover(500, 0)).toBe(1);
  });
});
