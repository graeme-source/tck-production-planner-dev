import { describe, expect, it } from "vitest";
import { latestScan, scansGoToFinance } from "./goods-in-invoice-hold";

describe("scansGoToFinance", () => {
  it("holds delivery scans back from Finance unless the switch says on", () => {
    // Regression (3 Dec 2026): a test scan on a delivery landed in the invoice
    // library while the accountant still adds invoices from the paper copies.
    expect(scansGoToFinance(null)).toBe(false);
    expect(scansGoToFinance(undefined)).toBe(false);
    expect(scansGoToFinance("")).toBe(false);
    expect(scansGoToFinance("off")).toBe(false);
    expect(scansGoToFinance("true")).toBe(false);
    expect(scansGoToFinance("1")).toBe(false);
  });
  it("sends them to Finance once switched on", () => {
    expect(scansGoToFinance("on")).toBe(true);
    expect(scansGoToFinance(" ON ")).toBe(true);
  });
});

describe("latestScan", () => {
  const at = (id: number, iso: string, held: boolean) => ({ id, createdAt: new Date(iso), held });
  it("shows whichever scan is newest, held or in Finance", () => {
    const held = at(3, "2026-12-03T09:00:00Z", true);
    const fin = at(8, "2026-12-02T15:00:00Z", false);
    expect(latestScan(held, fin)).toBe(held);
    expect(latestScan(at(3, "2026-12-01T09:00:00Z", true), fin)).toBe(fin);
  });
  it("shows the only one there is, or nothing", () => {
    const held = at(3, "2026-12-03T09:00:00Z", true);
    expect(latestScan(held, null)).toBe(held);
    expect(latestScan(null, null)).toBeNull();
  });
});
