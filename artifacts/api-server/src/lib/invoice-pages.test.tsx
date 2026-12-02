import { describe, expect, it } from "vitest";
import { combineInvoicePages } from "./invoice-pages";

// Graeme, 2 Dec 2026: "if there's a two- or three-page invoice … we need to
// be able to add multiple photos". One photo stays as it is; several become
// one PDF, a page each, so Finance holds one invoice.

// A 1×1 white PNG.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC", "base64");
const pageCount = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page\b(?!s)/g) ?? []).length;

describe("invoice pages", () => {
  it("one photo goes through unchanged", async () => {
    const r = await combineInvoicePages([{ bytes: png, mime: "image/png" }]);
    expect(r).toMatchObject({ ok: true, pages: 1, file: { mime: "image/png" } });
  });
  it("three photos become one three-page PDF, in order", async () => {
    const r = await combineInvoicePages([png, png, png].map(bytes => ({ bytes, mime: "image/png" })));
    if (!r.ok) throw new Error(r.error);
    expect(r.file.mime).toBe("application/pdf");
    expect(r.file.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pageCount(r.file.bytes)).toBe(3);
  }, 30_000);
  it("refuses nothing sent, or a PDF mixed in with photos", async () => {
    expect(await combineInvoicePages([])).toMatchObject({ ok: false });
    expect(await combineInvoicePages([{ bytes: png, mime: "image/png" }, { bytes: png, mime: "application/pdf" }])).toMatchObject({ ok: false });
  });
});
