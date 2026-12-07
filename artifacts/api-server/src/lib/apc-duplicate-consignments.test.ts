import { describe, expect, it } from "vitest";
import { SPARE_CANCELLED_REASON, spareCancelledReason, spareConsignments, stillSpare, type LiveConsignment } from "./apc-duplicate-consignments";

// Graeme, 7 Dec 2026: 89 orders were booked twice. Only the spare may be
// cancelled — never the label that goes on the box.
const row = (waybill: string, orderId: number, createdAt: string, over: Partial<LiveConsignment> = {}): LiveConsignment => ({
  waybill, orderId, orderName: `#${orderId}`, createdAt, labelPrinted: false, sentToShopify: false, ...over,
});

describe("spareConsignments", () => {
  it("keeps the newest (the one packing prints) and calls the older one the spare", () => {
    const { orders, leftAlone } = spareConsignments([
      row("A-old", 1, "2026-12-07T08:01:10Z"), row("A-new", 1, "2026-12-07T08:02:40Z"),
      row("B-only", 2, "2026-12-07T08:01:20Z"),
    ]);
    expect(orders).toEqual([{ orderId: 1, orderName: "#1", keep: "A-new", spares: ["A-old"] }]);
    expect(leftAlone).toEqual([]);
  });

  it("keeps the one already printed or sent, even when it is the older", () => {
    const printed = spareConsignments([row("old", 1, "2026-12-07T08:01:10Z", { labelPrinted: true }), row("new", 1, "2026-12-07T08:02:40Z")]);
    expect(printed.orders[0]).toMatchObject({ keep: "old", spares: ["new"] });
    const sent = spareConsignments([row("old", 1, "2026-12-07T08:01:10Z", { sentToShopify: true }), row("new", 1, "2026-12-07T08:02:40Z")]);
    expect(sent.orders[0]).toMatchObject({ keep: "old", spares: ["new"] });
  });

  it("leaves an order alone when more than one label has been used", () => {
    const { orders, leftAlone } = spareConsignments([
      row("a", 1, "2026-12-07T08:01:10Z", { labelPrinted: true }), row("b", 1, "2026-12-07T08:02:40Z", { labelPrinted: true }),
    ]);
    expect(orders).toEqual([]);
    expect(leftAlone).toHaveLength(1);
  });

  it("handles three on one order, and a tie on the time", () => {
    const three = spareConsignments([row("a", 1, "2026-12-07T08:01:00Z"), row("b", 1, "2026-12-07T08:02:00Z"), row("c", 1, "2026-12-07T08:03:00Z")]);
    expect(three.orders[0]).toMatchObject({ keep: "c", spares: ["b", "a"] });
    const tie = spareConsignments([row("x1", 1, "2026-12-07T08:01:00Z"), row("x2", 1, "2026-12-07T08:01:00Z")]);
    expect(tie.orders[0]).toMatchObject({ keep: "x2", spares: ["x1"] });
  });
});

describe("stillSpare", () => {
  it("never cancels the kept label, or anything that isn't a spare any more", () => {
    const { orders } = spareConsignments([row("old", 1, "2026-12-07T08:01:10Z"), row("new", 1, "2026-12-07T08:02:40Z")]);
    expect(stillSpare(["old", "new", "something-else", "old"], orders)).toEqual(["old"]);
  });
});

describe("spareCancelledReason", () => {
  it("always starts with the words the day's count looks for", () => {
    // The rows cancelled on 7 Dec 2026 say exactly this.
    expect(spareCancelledReason("Graeme Carter")).toBe("booked twice — spare cancelled by Graeme Carter");
    expect(spareCancelledReason(null)).toBe(SPARE_CANCELLED_REASON);
  });
});
