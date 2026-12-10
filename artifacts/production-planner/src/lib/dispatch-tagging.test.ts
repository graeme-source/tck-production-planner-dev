import { describe, it, expect } from "vitest";
import { boxCategoryOf, isCourierOrder, isDispatchTagged, isLocalDelivery, isLocalDeliveryTag, largeBoxThresholdFrom, localDeliveriesLast, ordersForTagging, passesLabelFilter } from "./dispatch-tagging";

const order = (id: number, tags: string) => ({ id, tags });

// The day as the packer actually sees it: a big pile of small boxes, one
// large, a couple of wholesale, and a handful already approved earlier.
const day = [
  order(1, "small box"),
  order(2, "small box"),
  order(3, "large box"),
  order(4, "wholesale"),
  order(5, "small box, dispatch"),
  order(6, "local-delivery"),
  order(7, ""),
];

describe("ordersForTagging", () => {
  // Regression: the tag button used to take its list from the pick filters
  // below it. A packer who had narrowed the list to Large tagged one order,
  // saw "1 order awaiting approval", and left the rest of the day untagged —
  // and untagged orders never get an APC label.
  it("defaults to every untagged order, whatever the pick list is showing", () => {
    expect(ordersForTagging(day, "all").map(o => o.id)).toEqual([1, 2, 3, 4, 6, 7]);
  });

  it("never re-tags an order that is already approved", () => {
    expect(ordersForTagging(day, "all").some(o => o.id === 5)).toBe(false);
    expect(ordersForTagging(day, "small box").map(o => o.id)).toEqual([1, 2]);
  });

  it("narrows to one box size when the scope is set", () => {
    expect(ordersForTagging(day, "large box").map(o => o.id)).toEqual([3]);
    expect(ordersForTagging(day, "wholesale").map(o => o.id)).toEqual([4]);
    expect(ordersForTagging(day, "local delivery").map(o => o.id)).toEqual([6]);
    expect(ordersForTagging(day, "other").map(o => o.id)).toEqual([7]);
  });

  it("returns nothing when the whole day is already tagged", () => {
    expect(ordersForTagging([order(8, "small box, dispatch")], "all")).toEqual([]);
  });
});

describe("boxCategoryOf", () => {
  it("puts local delivery ahead of box size — it goes on the van either way", () => {
    expect(boxCategoryOf(order(9, "large box, local-delivery"))).toBe("local delivery");
  });

  it("reads tags case- and space-insensitively, as Shopify returns them", () => {
    expect(boxCategoryOf(order(10, " Small Box , Dispatch "))).toBe("small box");
    expect(isDispatchTagged(order(10, " Small Box , Dispatch "))).toBe(true);
  });

  it("falls back to 'other' for an untagged order", () => {
    expect(boxCategoryOf(order(11, ""))).toBe("other");
  });
});

describe("passesLabelFilter — the packing bench's Labels row", () => {
  const local = { tags: "local-delivery, large box, dispatch" };
  const collection = { tags: "collection" };
  const wholesale = { tags: "wholesale, dispatch" };
  const small = { tags: "small box, dispatch" };

  it("No label / Booked only ever show courier orders", () => {
    expect(passesLabelFilter(small, "unbooked", false)).toBe(true);
    expect(passesLabelFilter(small, "booked", true)).toBe(true);
    expect(passesLabelFilter(wholesale, "unbooked", false)).toBe(true);
    // A local delivery never gets a label, so it is neither "No label" nor "Booked".
    expect(passesLabelFilter(local, "unbooked", false)).toBe(false);
    expect(passesLabelFilter(local, "booked", true)).toBe(false);
    expect(passesLabelFilter(collection, "unbooked", false)).toBe(false);
  });

  it("Local delivery, Collection and Wholesale narrow to that kind of order", () => {
    expect(passesLabelFilter(local, "local", false)).toBe(true);
    expect(passesLabelFilter(small, "local", true)).toBe(false);
    expect(passesLabelFilter(collection, "collection", false)).toBe(true);
    expect(passesLabelFilter(local, "collection", false)).toBe(false);
    expect(passesLabelFilter(wholesale, "wholesale", true)).toBe(true);
    expect(passesLabelFilter(small, "wholesale", true)).toBe(false);
  });
});

describe("local delivery, however the tag was typed (#138553, 2 Nov 2026)", () => {
  // A wholesale draft order typed by hand: "Local Delivery" with a space.
  const handTyped = { id: 138553, tags: "2026-11-03, Large Box, Local Delivery, production, wholesale, wholesale-vip" };
  it("is a local delivery: on the van, not a courier order, no APC label gate", () => {
    expect(isLocalDelivery(handTyped)).toBe(true);
    expect(isCourierOrder(handTyped)).toBe(false);
    expect(boxCategoryOf(handTyped)).toBe("local delivery");
    expect(passesLabelFilter(handTyped, "local", false)).toBe(true);
    expect(passesLabelFilter(handTyped, "unbooked", false)).toBe(false);
  });
  it("accepts every way of typing it, in any case, with any spacing or punctuation", () => {
    for (const t of ["local-delivery", "Local Delivery", "Local-Delivery", "local_delivery", "LOCALDELIVERY", "local  delivery", "Local. Delivery", "local delivery today", "Local Delivery – Wed"]) expect(isLocalDeliveryTag(t)).toBe(true);
    for (const t of ["local", "delivery", "Large Box", "wholesale", "dispatch"]) expect(isLocalDeliveryTag(t)).toBe(false);
  });
});

// Regression: issue #424 (Grant Macleod, 2 Dec 2026). #141135 kept its Small
// Box tag after an upsell took it to 9 "kg": the label was booked large
// (ND16) but Order Packing Live filed it under Small boxes.
describe("boxCategoryOf — weight overrules a stale Small Box tag", () => {
  const LIMIT = 7001;
  const weighed = (tags: string, total_weight: number | null) => ({ tags, total_weight });
  it("files a small-tagged 9 kg order under large boxes", () => {
    expect(boxCategoryOf(weighed("2026-12-03, dispatch, Small Box, AfterSell Upsell", 9000), LIMIT)).toBe("large box");
    expect(boxCategoryOf(weighed("Small Box", 7001), LIMIT)).toBe("large box");
  });
  it("leaves a genuinely small order under small boxes", () => {
    expect(boxCategoryOf(weighed("Small Box", 7000), LIMIT)).toBe("small box");
    expect(boxCategoryOf(weighed("Small Box", null), LIMIT)).toBe("small box");
  });
  it("goes by the tag alone until the limit has loaded", () => {
    expect(boxCategoryOf(weighed("Small Box", 9000))).toBe("small box");
    expect(boxCategoryOf(weighed("Small Box", 9000), null)).toBe("small box");
  });
  it("never moves local deliveries, collections, wholesale or untagged orders", () => {
    expect(boxCategoryOf(weighed("small box, local-delivery", 9000), LIMIT)).toBe("local delivery");
    expect(boxCategoryOf(weighed("small box, collection", 9000), LIMIT)).toBe("collection");
    expect(boxCategoryOf(weighed("small box, wholesale", 9000), LIMIT)).toBe("wholesale");
    expect(boxCategoryOf(weighed("dispatch", 9000), LIMIT)).toBe("other");
  });
  it("tags a heavy small-tagged order with the large boxes", () => {
    const orders = [{ id: 1, ...weighed("small box", 9000) }, { id: 2, ...weighed("small box", 3000) }];
    expect(ordersForTagging(orders, "large box", LIMIT).map(o => o.id)).toEqual([1]);
    expect(ordersForTagging(orders, "small box", LIMIT).map(o => o.id)).toEqual([2]);
  });
  it("reads the limit setting with label booking's fallback", () => {
    expect(largeBoxThresholdFrom("7001")).toBe(7001);
    expect(largeBoxThresholdFrom(null)).toBe(1000);
  });
});

// Graeme, 10 Dec 2026: local deliveries are always the last thing packed,
// after wholesale, large and small boxes.
describe("localDeliveriesLast", () => {
  const ids = (orders: { id: number }[]) => orders.map(o => o.id);
  const list = [
    order(1, "dispatch, small box"),
    order(2, "dispatch, large box, local-delivery"),
    order(3, "dispatch, wholesale"),
    order(4, "dispatch, Local Delivery"),
    order(5, "dispatch, large box"),
    order(6, "dispatch"),
  ];
  it("moves local deliveries to the end and leaves the rest in place", () => {
    expect(ids(localDeliveriesLast(list))).toEqual([1, 3, 5, 6, 2, 4]);
  });
  it("keeps them last when the list is flipped to newest first", () => {
    expect(ids(localDeliveriesLast([...list].reverse()))).toEqual([6, 5, 3, 1, 4, 2]);
  });
  it("changes nothing on a day with no local deliveries, or only local deliveries", () => {
    const boxes = list.filter(o => !isLocalDelivery(o));
    const vans = list.filter(isLocalDelivery);
    expect(ids(localDeliveriesLast(boxes))).toEqual(ids(boxes));
    expect(ids(localDeliveriesLast(vans))).toEqual(ids(vans));
    expect(localDeliveriesLast([])).toEqual([]);
  });
  it("does not reorder the list it was given", () => {
    const before = ids(list);
    localDeliveriesLast(list);
    expect(ids(list)).toEqual(before);
  });
});
