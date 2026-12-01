import { describe, expect, it } from "vitest";
import { invoiceSourceText } from "./invoice-source";

const base = { source: "upload", uploaderName: "Gillian", via: null, uploadId: null, uploadFileName: null };

describe("invoiceSourceText", () => {
  it("names who dropped it on the Finance page, with the London time", () => {
    // Invoice 12017, live: uploaded 9 Nov 2026 13:18 UTC (GMT, so 13:18 in London).
    expect(invoiceSourceText({ ...base, via: "outstanding_find_transaction", createdAt: "2026-11-09T13:18:50Z" }))
      .toBe("Uploaded by Gillian on the Finance page · 9 Nov, 13:18");
  });

  it("says it was sent from Quick actions (Add receipt or invoice)", () => {
    expect(invoiceSourceText({ ...base, uploaderName: "Graeme Carter", via: "quick_action", createdAt: "2026-11-17T16:40:00Z" }))
      .toBe("Sent by Graeme Carter from Quick actions · 17 Nov, 16:40");
  });

  it("says an invoice was photographed at the front door (goods-in)", () => {
    expect(invoiceSourceText({ ...base, uploaderName: "Sam Baker", via: "goods_in_photo", createdAt: "2026-12-01T09:15:00Z" }))
      .toBe("Photographed at the front door by Sam Baker · 1 Dec, 09:15");
  });

  it("says which zip a library upload came in", () => {
    expect(invoiceSourceText({ ...base, uploaderName: "Graeme Carter", uploadId: 2, uploadFileName: "TCK 2026 Supplier Invoices.zip", createdAt: "2026-11-03T12:04:46Z" }))
      .toBe("Uploaded by Graeme Carter to the Invoices library (TCK 2026 Supplier Invoices.zip) · 3 Nov, 12:04");
  });

  it("shows summer times in BST", () => {
    expect(invoiceSourceText({ ...base, uploadId: 5, uploadFileName: "one.pdf", createdAt: "2026-07-01T09:30:00Z" }))
      .toBe("Uploaded by Gillian to the Invoices library · 1 Jul, 10:30");
  });

  it("covers files that came from a transaction, and unknown uploaders", () => {
    expect(invoiceSourceText({ ...base, source: "transaction", uploaderName: null, createdAt: "2026-11-01T08:00:00Z" }))
      .toBe("Added by someone the app didn't record to a card transaction · 1 Nov, 08:00");
  });
});
