import { describe, expect, it } from "vitest";
import { orderKind, orderKindRank } from "./order-kind";

describe("orderKind", () => {
  it("a normal order is blank", () => {
    expect(orderKind(null)).toBeNull();
    expect(orderKind("")).toBeNull();
    expect(orderKind("resend, DeliveryDate 2026-12-09")).toBeNull();
  });
  it("a new customer is 'new'", () => {
    expect(orderKind("DeliveryDate 2026-12-09, new-customer")).toBe("new");
  });
  it("a new subscription is 'subs'", () => {
    expect(orderKind("Subscription New Order")).toBe("subs");
  });
  it("a first-time customer starting a subscription is ONE combined pill", () => {
    expect(orderKind("new-customer, Subscription New Order, Subscription")).toBe("new-subs");
  });
  it("a recurring subscription order is only REC", () => {
    expect(orderKind("Subscription, Subscription Recurring Order")).toBe("rec");
    expect(orderKind("new-customer,subscription recurring order")).toBe("rec");
  });
  it("a tag that only contains the words doesn't count", () => {
    expect(orderKind("not-a-new-customer, Subscription New Order Paused")).toBeNull();
  });
  it("sorts new customers first, then new subscriptions, recurring, the rest", () => {
    expect(["", "Subscription Recurring Order", "Subscription New Order", "new-customer", "new-customer, Subscription New Order"].map(orderKindRank)).toEqual([4, 3, 2, 1, 0]);
  });
});
