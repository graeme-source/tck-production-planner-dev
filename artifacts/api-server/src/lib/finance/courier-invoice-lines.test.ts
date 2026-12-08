import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { courierReadChecks, parseCourierInvoice } from "./courier-invoice-lines";
import { contentStreamWords, pdfString, pdfTextRows, wordsToRows } from "./pdf-plain-text";

// Made-up consignments in the invoice's own layout (no real addresses).
const ROWS = [
  "Number Date Sent Consignee Destination Del Post F H Q O Spc KG Srv Surch Price",
  "0000001 30/11/2026 Home Delivery Sampletown ZZ8 2AB 1 0 0 0 0 5 LW £4.72",
  "Your Ref: #100001 0000001 Collection by 030 - Service:Unknown Service",
  "0000002 30/11/2026 Home Delivery Farplace, Upper Glen ZY16 9XY 1 0 0 0 0 2 LW £13.72",
  "Your Ref: #100002 0000002 Collection by 030 - Service:Unknown Service",
  "0000003 27/11/2026 Home Delivery Bigbox ZX1 1AA 1 0 0 0 0 10 WD £5.55",
  "Your Ref: #100003 0000003 Collection by 030 - Service:Next Day",
  "0000004 27/11/2026 Home Delivery Freebie Z1 3CD 1 0 0 0 0 4 LW F.O.C.",
  "Your Ref: #100004 0000004 Collection by 030 - Service:Unknown Service",
  "0000005 27/11/2026 Home Delivery Long Name Town, Shire ZW19 6EA 1 0 0 0 0 4 LW £1,004.72",
  "13% Fuel Surcharge £133.83",
  "GOODS: £1,163.26",
];

describe("parseCourierInvoice", () => {
  const inv = parseCourierInvoice(ROWS);
  it("reads every consignment, keeping only the postcode district", () => {
    expect(inv.lines.map(l => [l.consignment, l.sentDate, l.outwardCode, l.kg, l.service, l.price, l.orderRef])).toEqual([
      ["0000001", "2026-11-30", "ZZ8", 5, "LW", 4.72, "#100001"],
      ["0000002", "2026-11-30", "ZY16", 2, "LW", 13.72, "#100002"],
      ["0000003", "2026-11-27", "ZX1", 10, "WD", 5.55, "#100003"],
      ["0000004", "2026-11-27", "Z1", 4, "LW", 0, "#100004"],
      ["0000005", "2026-11-27", "ZW19", 4, "LW", 1004.72, null],
    ]);
    expect(JSON.stringify(inv.lines)).not.toMatch(/2AB|9XY|6EA/);
  });
  it("reads the fuel surcharge and goods total, and checks the read adds up", () => {
    expect(inv.fuelPct).toBe(13);
    expect(inv.goods).toBe(1163.26);
    expect(courierReadChecks(inv)).toEqual({ linesTotal: 1028.71, expected: 1162.44, ok: true });
  });
  it("says so when lines are missing", () => {
    expect(courierReadChecks({ ...inv, lines: inv.lines.slice(0, 2) }).ok).toBe(false);
    expect(courierReadChecks({ ...inv, goods: null }).ok).toBeNull();
  });
  it("gives nothing for a page that isn't a consignment list", () => {
    expect(parseCourierInvoice(["Credit Note No. 17518", "Total £12.78"]).lines).toEqual([]);
  });
});

describe("pdf text rows", () => {
  const stream = [
    "BT", "1 0 0 1 100 -50 Tm", "/9 7 Tf", "(0000001) Tj", "300 0 Td", "(\\2434.72) Tj",
    "-250 0 Td", "(30/) Tj", "[(1)77(1/2026)] TJ", "80 0 Td", "[(W)35(atton \\(East\\))] TJ",
    "-130 -12 Td", "[(Y)91(our Ref: #100001)] TJ", "ET",
  ].join("\n");
  it("undoes string escapes", () => {
    expect(pdfString("\\2434.72 \\(a\\)")).toBe("£4.72 (a)");
  });
  it("puts the words of a line in reading order", () => {
    expect(wordsToRows(contentStreamWords(stream))).toEqual(["0000001 30/11/2026 Watton (East) £4.72", "Your Ref: #100001"]);
  });
  it("reads deflated page streams out of a PDF and skips the rest", () => {
    const page = deflateSync(Buffer.from(stream, "latin1"));
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.7\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\r\n", "latin1"), page,
      Buffer.from("\nendstream\nendobj\n2 0 obj\n<< >>\nstream\nnot deflated\nendstream\nendobj\n", "latin1"),
    ]);
    expect(pdfTextRows(pdf)).toEqual(["0000001 30/11/2026 Watton (East) £4.72", "Your Ref: #100001"]);
    expect(pdfTextRows(Buffer.from("not a pdf"))).toEqual([]);
  });
});
