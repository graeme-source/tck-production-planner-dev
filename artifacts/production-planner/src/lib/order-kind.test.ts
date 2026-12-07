import { describe, expect, it } from "vitest";
import { orderKindRank, orderKinds } from "./order-kind";

describe("orderKinds", () => {
  it("a normal order is blank", () => {
    expect(orderKinds(null)).toEqual([]);
    expect(orderKinds("")).toEqual([]);
    expect(orderKinds("resend, DeliveryDate 2026-12-09")).toEqual([]);
  });
  it("a new customer is 'new'", () => {
    expect(orderKinds("DeliveryDate 2026-12-09, new-customer")).toEqual(["new"]);
  });
  it("a new subscription is 'subs', and 'new' too for a first-time customer", () => {
    expect(orderKinds("Subscription New Order")).toEqual(["subs"]);
    expect(orderKinds("new-customer, Subscription New Order, Subscription")).toEqual(["new", "subs"]);
  });
  it("a recurring subscription order is only REC", () => {
    expect(orderKinds("Subscription, Subscription Recurring Order")).toEqual(["rec"]);
    expect(orderKinds("new-customer,subscription recurring order")).toEqual(["rec"]);
  });
  it("a tag that only contains the words doesn't count", () => {
    expect(orderKinds("not-a-new-customer, Subscription New Order Paused")).toEqual([]);
  });
  it("sorts new, subs, recurring, then the rest", () => {
    expect(["", "Subscription Recurring Order", "Subscription New Order", "new-customer"].map(orderKindRank)).toEqual([3, 2, 1, 0]);
  });
});
