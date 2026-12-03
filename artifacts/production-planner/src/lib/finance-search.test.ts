import { describe, expect, it } from "vitest";
import { financeHitHref, groupFinanceSearch, parseFinanceFind, placeOfLine, searchReady, type SearchInvoice, type SearchLine } from "./finance-search";

const line = (o: Partial<SearchLine>): SearchLine => ({
  id: 1, status: "open", lineDate: "2026-09-12", descriptor: "NO-FLI LTD", merchant: null, amount: "108.00",
  cardLast4: "1234", cardholder: "Graeme", vendorId: null, statusNote: null, ...o,
});
const inv = (o: Partial<SearchInvoice>): SearchInvoice => ({
  id: 10, supplierName: "No-Fli Ltd.", invoiceNumber: "25217", invoiceDate: "2026-09-11", fileName: "nofli.pdf", notes: null, totalAmount: "108.00", ...o,
});

describe("one Finance search, grouped by place", () => {
  it("puts each transaction where it lives", () => {
    expect(placeOfLine("open")).toBe("outstanding");
    expect(placeOfLine("identified")).toBe("outstanding");
    expect(placeOfLine("matched")).toBe("inbox");
    expect(placeOfLine("done")).toBe("completed");
    expect(placeOfLine("not_needed")).toBe("completed");
  });

  it("answers 'is there a transaction for this invoice?' (No-Fli, 3 Dec 2026)", () => {
    const g = groupFinanceSearch({
      query: "fli", lines: [line({ id: 1, descriptor: "TESCO" }), line({ id: 2, status: "done", descriptor: "FLIGHT CENTRE" })],
      vendorNames: {}, inboxInvoices: [], libraryInvoices: [inv({})],
    });
    expect(g.outstanding).toEqual([]);
    expect(g.inbox).toEqual([]);
    expect(g.completed.map(h => h.id)).toEqual([2]);
    expect(g.library).toMatchObject([{ id: 10, title: "No-Fli Ltd.", status: "Not marked as posted" }]);
  });

  it("an Inbox invoice is listed under Inbox, not again under the library", () => {
    const g = groupFinanceSearch({ query: "fli", lines: [], vendorNames: {}, inboxInvoices: [inv({})], libraryInvoices: [inv({})] });
    expect(g.inbox).toHaveLength(1);
    expect(g.library).toHaveLength(0);
  });

  it("matches a transaction by its supplier's name and says its state", () => {
    const g = groupFinanceSearch({ query: "no-fli", lines: [line({ descriptor: "NF*8842", vendorId: 7, status: "matched" })], vendorNames: { 7: "No-Fli Ltd." }, inboxInvoices: [], libraryInvoices: [] });
    expect(g.inbox).toMatchObject([{ title: "No-Fli Ltd.", status: "Has its invoice — not posted yet" }]);
  });

  it("says posted, and by whom", () => {
    const g = groupFinanceSearch({ query: "fli", lines: [], vendorNames: {}, inboxInvoices: [], libraryInvoices: [inv({ postedAt: "2026-11-03T12:00:00Z", postedByName: "Sarah" })] });
    expect(g.library[0].status).toBe("Posted by Sarah");
  });

  it("doesn't search on a single letter", () => {
    expect(searchReady("f")).toBe(false);
    expect(groupFinanceSearch({ query: "f", lines: [line({})], vendorNames: {}, inboxInvoices: [], libraryInvoices: [] }).outstanding).toEqual([]);
  });

  it("a result opens the section it lives in", () => {
    const g = groupFinanceSearch({ query: "fli", lines: [line({ id: 5 })], vendorNames: {}, inboxInvoices: [inv({ id: 11 })], libraryInvoices: [inv({ id: 12 })] });
    expect(financeHitHref(g.outstanding[0], "fli")).toBe("/finance/invoices?find=fli&line=5");
    expect(financeHitHref(g.inbox[0], "fli")).toBe("/finance?find=fli");
    expect(financeHitHref(g.library[0], "fli")).toBe("/finance/invoices?find=fli&view=library&invoice=12");
    expect(parseFinanceFind("find=fli&view=library&invoice=12")).toEqual({ find: "fli", view: "library", line: null, invoice: 12 });
    expect(parseFinanceFind("")).toEqual({ find: "", view: null, line: null, invoice: null });
  });
});
