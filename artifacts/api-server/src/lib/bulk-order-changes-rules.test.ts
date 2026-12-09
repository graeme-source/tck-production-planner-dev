import { describe, it, expect } from "vitest";
import {
  EMAIL_ONLY_BODY, EMAIL_ONLY_SUBJECT,
  DEFAULT_BODY, DEFAULT_SUBJECT, NO_LINK_LINE, emailProblems, isEmptySearch, orderDeliveryDate, outwardCode, postcodeMatches,
  postcodeTerms, renderEmail, searchOrders, searchSummary, skipReason, unknownPlaceholders, type BulkOrderRow,
} from "./bulk-order-changes-rules";

const row = (over: Partial<BulkOrderRow>): BulkOrderRow => ({
  orderedAt: "2026-12-01T10:00:00Z", orderedDay: "2026-12-01", tags: [], subscription: false,
  id: 1, name: "#1001", customerName: "A Customer", hasEmail: true, postcode: "SS1 2AB", town: "Southend",
  deliveryDate: "2026-12-11", dateSource: "tag", lines: [{ title: "Margherita - 2 Pack", quantity: 1 }],
  waiting: false, lockedReason: null, adminUrl: "x", ...over,
});

describe("bulk order changes — postcode matching", () => {
  it("an area matches only that area", () => {
    expect(postcodeMatches("SS1 2AB", "SS")).toBe(true);
    expect(postcodeMatches("ss14 3xy", "ss")).toBe(true);
    expect(postcodeMatches("S1 2AB", "SS")).toBe(false);
    expect(postcodeMatches("SS1 2AB", "S")).toBe(false);
    expect(postcodeMatches("S10 2AB", "S")).toBe(true);
    expect(postcodeMatches("SA1 1AA", "S")).toBe(false);
  });
  it("a district matches that district, not a longer number", () => {
    expect(postcodeMatches("LU7 1AB", "LU7")).toBe(true);
    expect(postcodeMatches("LU71AB", "lu7")).toBe(true);
    expect(postcodeMatches("LU70 1AB", "LU7")).toBe(false);
    expect(postcodeMatches("SW1A 1AA", "SW1")).toBe(true);
    expect(postcodeMatches("SW11 1AA", "SW1")).toBe(false);
  });
  it("a sector or full postcode matches from the start", () => {
    expect(postcodeMatches("LU7 1AB", "LU7 1")).toBe(true);
    expect(postcodeMatches("LU7 2AB", "LU7 1")).toBe(false);
    expect(postcodeMatches("LU7 1AB", "LU71AB")).toBe(true);
  });
  it("no postcode never matches; nothing typed matches all", () => {
    expect(postcodeMatches(null, "SS")).toBe(false);
    expect(postcodeMatches("SS1 2AB", " ")).toBe(true);
  });
  it("splits several areas and reads the outward code", () => {
    expect(postcodeTerms("lu7, SS ; ss")).toEqual(["LU7", "SS"]);
    expect(outwardCode("ss1 2ab")).toBe("SS1");
    expect(outwardCode("SS1")).toBe("SS1");
  });
});

describe("bulk order changes — search", () => {
  const rows = [
    row({ id: 1, name: "#1003", deliveryDate: "2026-12-12", orderedAt: "2026-12-03T10:00:00Z", orderedDay: "2026-12-03" }),
    row({ id: 2, name: "#1001", deliveryDate: "2026-12-11", orderedAt: "2026-12-01T10:00:00Z", orderedDay: "2026-12-01", tags: ["Subscription Recurring Order", "waiting"], subscription: true }),
    row({ id: 3, name: "#1002", deliveryDate: "2026-12-11", orderedAt: "2026-12-02T10:00:00Z", orderedDay: "2026-12-02", postcode: "LU7 1AA", lines: [{ title: "The Christmas Dinner - 2 Pack", quantity: 2 }], tags: ["Subscription New Order"], subscription: true }),
    row({ id: 5, name: "#1004", deliveryDate: null, dateSource: null, orderedAt: "2026-12-04T10:00:00Z", orderedDay: "2026-12-04" }),
  ];
  const ids = (s: Parameters<typeof searchOrders>[1]) => searchOrders(rows, s).map(r => r.id);
  it("with no filters: the recent orders, newest first", () => {
    expect(isEmptySearch({ sort: "delivery" })).toBe(true);
    expect(ids({})).toEqual([5, 1, 3, 2]);
  });
  it("can be sorted by delivery date, undated last", () => {
    expect(ids({ sort: "delivery" })).toEqual([3, 2, 1, 5]);
  });
  it("sorts either way by any column, with undated orders always last", () => {
    expect(ids({ sort: "delivery", dir: "desc" })).toEqual([1, 3, 2, 5]);
    expect(ids({ sort: "ordered", dir: "asc" })).toEqual([2, 3, 1, 5]);
    expect(ids({ sort: "postcode" })).toEqual([3, 5, 1, 2]);
    expect(ids({ sort: "postcode", dir: "desc" })).toEqual([5, 1, 2, 3]);
  });
  it("by postcode, several areas, product, delivery day", () => {
    expect(ids({ postcode: "SS" })).toEqual([5, 1, 2]);
    expect(ids({ postcode: "SS, LU7", sort: "delivery" })).toEqual([3, 2, 1, 5]);
    expect(ids({ product: "christmas dinner" })).toEqual([3]);
    expect(ids({ from: "2026-12-12", to: "2026-12-12" })).toEqual([1]);
  });
  it("filters combine: subscription orders with a product, a tag, an order-date range", () => {
    expect(ids({ subscription: "only" })).toEqual([3, 2]);
    expect(ids({ subscription: "only", product: "christmas" })).toEqual([3]);
    expect(ids({ subscription: "exclude" })).toEqual([5, 1]);
    expect(ids({ tag: "WAITING" })).toEqual([2]);
    expect(ids({ tag: "waiting, subscription new order" })).toEqual([]);
    expect(ids({ from: "2026-12-11", to: "2026-12-11", product: "margherita" })).toEqual([2]);
    expect(ids({ orderedFrom: "2026-12-02", orderedTo: "2026-12-03" })).toEqual([1, 3]);
  });
  it("describes the search for the record", () => {
    expect(searchSummary({ postcode: "ss, lu7", product: "pie", from: "2026-12-10", to: "2026-12-12", subscription: "only", tag: "waiting" }))
      .toBe('postcode SS, LU7 · product "pie" · tag waiting · subscription orders · delivery 2026-12-10 to 2026-12-12');
    expect(searchSummary({})).toBe("all recent orders");
  });
});

describe("bulk order changes — the order's delivery date", () => {
  it("the date tag wins; the checkout date stands in when untagged", () => {
    expect(orderDeliveryDate("dispatch, 2026-12-11, Friday", [{ name: "Delivery-Date", value: "2026/12/12" }])).toEqual({ date: "2026-12-11", source: "tag" });
    expect(orderDeliveryDate("waiting", [{ name: "Delivery-Date", value: "2026/12/12" }])).toEqual({ date: "2026-12-12", source: "checkout" });
    expect(orderDeliveryDate("", [])).toEqual({ date: null, source: null });
  });
});

describe("bulk order changes — the email", () => {
  const v = { firstName: "Sam", orderName: "#1001", oldDate: "2026-12-11", newDate: "2026-12-15", senderName: "Graeme", link: "https://x.test/r?a=1&b=2" };
  it("fills in the names, dates and link, and makes the link a button", () => {
    const e = renderEmail(DEFAULT_SUBJECT, DEFAULT_BODY, v);
    expect(e.subject).toBe("Your Calzone Kitchen order #1001 — new delivery date");
    expect(e.body).toContain("Hi Sam");
    expect(e.body).toContain("It was due on Friday 11 December and is now booked for Tuesday 15 December.");
    expect(e.body).toContain("\n\nhttps://x.test/r?a=1&b=2\n\n");
    expect(e.body).not.toMatch(/\{\w+\}/);
    expect(e.html).toContain("Choose a delivery day</a>");
    expect(e.html).toContain('href="https://x.test/r?a=1&amp;b=2"');
    expect(e.withLink).toBe(true);
  });
  it("adds the link when the words were edited to leave it out", () => {
    const e = renderEmail("Hello", "Hi {first_name}\n\nYour order moved to {new_date}.", v);
    expect(e.body.endsWith("You can choose a different delivery day here:\n\nhttps://x.test/r?a=1&b=2")).toBe(true);
  });
  it("with no link, asks for a reply instead and leaves no gap or braces", () => {
    const e = renderEmail(DEFAULT_SUBJECT, DEFAULT_BODY, { ...v, link: null });
    expect(e.body).toContain(NO_LINK_LINE);
    expect(e.body).not.toContain("{link}");
    expect(e.withLink).toBe(false);
    expect(renderEmail("s", "Pick a day at {link} today, thanks so much.", { ...v, link: null }).body).toBe("Pick a day at  today, thanks so much.");
  });
  it("catches typos and empty words before anything is sent", () => {
    expect(unknownPlaceholders("Hi {firstname} {new_date}")).toEqual(["{firstname}"]);
    expect(emailProblems(DEFAULT_SUBJECT, DEFAULT_BODY)).toEqual([]);
    expect(emailProblems("", "short")).toHaveLength(2);
    expect(emailProblems("See {link}", DEFAULT_BODY)).toHaveLength(1);
  });
});

describe("bulk order changes — which orders are left alone", () => {
  const ok = { shownDate: "2026-12-11", currentDate: "2026-12-11", toDate: "2026-12-15", lockedReason: null, fulfilled: false, cancelled: false };
  it("moves an order that is as the screen showed it", () => {
    expect(skipReason(ok)).toBeNull();
  });
  it("leaves alone anything sent, cancelled, locked, changed or already there", () => {
    expect(skipReason({ ...ok, fulfilled: true })).toMatch(/sent/);
    expect(skipReason({ ...ok, cancelled: true })).toMatch(/Cancelled/);
    expect(skipReason({ ...ok, lockedReason: "8-pack bags are made to order" })).toMatch(/8-pack/);
    expect(skipReason({ ...ok, currentDate: "2026-12-12" })).toMatch(/changed/);
    expect(skipReason({ ...ok, currentDate: "2026-12-15" })).toMatch(/Already booked/);
    expect(skipReason({ ...ok, currentDate: null })).toMatch(/no delivery date/);
  });
});

describe("bulk order changes — email only", () => {
  const v = { firstName: "Sam", orderName: "#1001", oldDate: "2026-12-11", newDate: null, senderName: "Graeme", link: null, addLinkIfMissing: false };
  it("won't send the starting words until the message is written", () => {
    expect(emailProblems(EMAIL_ONLY_SUBJECT, EMAIL_ONLY_BODY, "email_only")).toEqual(["Replace [Write your message here] with your message."]);
    expect(emailProblems("Hello", "Hi {first_name}\n\nYour order is now due {new_date}.", "email_only")[0]).toMatch(/new_date/);
  });
  it("sends the words as written, with no link unless asked for", () => {
    const body = EMAIL_ONLY_BODY.replace("[Write your message here]", "We have cancelled the subscription on this order.");
    expect(emailProblems(EMAIL_ONLY_SUBJECT, body, "email_only")).toEqual([]);
    const e = renderEmail(EMAIL_ONLY_SUBJECT, body, { ...v, link: "https://x.test/r" });
    expect(e.body).toContain("due for delivery on Friday 11 December.");
    expect(e.body).not.toContain("https://x.test/r");
    expect(e.withLink).toBe(false);
    expect(renderEmail("s", "Choose a day here:\n\n{link}", { ...v, link: "https://x.test/r" }).withLink).toBe(true);
  });
  it("only leaves out orders that can't be emailed or have gone", () => {
    const i = { shownDate: "2026-12-11", currentDate: "2026-12-12", toDate: null, lockedReason: "8-pack bags are made to order", fulfilled: false, cancelled: false, action: "email_only" as const };
    expect(skipReason({ ...i, hasEmail: true })).toBeNull();
    expect(skipReason({ ...i, hasEmail: false })).toMatch(/No email/);
    expect(skipReason({ ...i, hasEmail: true, fulfilled: true })).toMatch(/sent/);
  });
});
