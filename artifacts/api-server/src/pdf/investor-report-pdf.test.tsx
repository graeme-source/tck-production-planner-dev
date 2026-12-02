import { describe, expect, it } from "vitest";
import { firstReportSections, reportNumbers, type MonthFacts, type ReportFacts, type Section } from "@workspace/investor-report";
import { readFileSync } from "node:fs";
import path from "node:path";
import { profitStrip, renderInvestorReport, reportFileName } from "./investor-report-pdf";
import { investorEmailHtml, INVESTOR_EMAIL } from "../lib/investor-report-email";

// Graeme, 2 Dec 2026: the investor report PDF, in the InDesign design. The
// July 2026 report went out with a box cut off mid-sentence; a page whose
// words don't fit must be reported, never clipped.

const month = (m: string, revenue: number, op: number): MonthFacts => ({
  month: m, revenue, grossProfit: revenue * 0.38, operatingProfit: op, netProfit: op - 1500, adSpend: 15_000, labour: 25_000,
  salesRevenue: revenue, paidOrders: Math.round(revenue / 57), newCustomers: 700, subscriptionOrders: 550,
});
const facts: ReportFacts = {
  readAt: "2026-12-02T10:00:00Z",
  months: ["2025-09", "2025-10", "2025-11", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]
    .map((m, i) => month(m, 100_000 + i * 3000, i % 4 === 1 ? -8000 : 9000)),
};
const period = { from: "2026-09", to: "2026-11" };
const numbers = reportNumbers(facts, period);
const written = (long: boolean): Section[] => firstReportSections().map((s): Section => {
  const para = "Gross profit has improved significantly and the business is operating with a much better understanding of its cost base.";
  if (s.kind === "letter") return { ...s, body: Array(long ? 40 : 4).fill(para).join("\n\n") };
  if (s.kind === "stats" || s.kind === "final_note") return { ...s, body: para };
  return s;
});

describe("investor report PDF", () => {
  it("one page per page when the words fit", async () => {
    const r = await renderInvestorReport({ period, sections: written(false), numbers, photos: new Map(), draft: true });
    expect(r.overflow).toEqual([]);
    expect(r.pages).toBe(written(false).length);
    // Each page starts where the one before ended, in report order.
    expect(r.starts.map(x => x.page)).toEqual(r.starts.map((_, i) => i + 1));
    expect(r.pdf.subarray(0, 5).toString()).toBe("%PDF-");
  }, 30_000);

  it("a letter that's too long is reported, not cut off", async () => {
    const r = await renderInvestorReport({ period, sections: written(true), numbers, photos: new Map(), draft: false });
    expect(r.overflow).toEqual([expect.objectContaining({ sectionId: "letter" })]);
    expect(r.overflow[0]!.pages).toBeGreaterThan(1);
  }, 30_000);

  it("draws without numbers yet, and switched-off pages are left out", async () => {
    const sections = written(false).map(s => (s.kind === "final_note" ? { ...s, include: false } : s));
    const r = await renderInvestorReport({ period, sections, numbers: null, photos: new Map(), draft: true });
    expect(r.pages).toBe(sections.length - 1);
  }, 30_000);

  it("a key-number or text page can have a photo behind it", async () => {
    const jpg = readFileSync(path.resolve(import.meta.dirname, "../../assets/investor-report/cover.jpg"));
    const sections = written(false).map(s => (s.kind === "stats" || s.kind === "text" ? { ...s, bgPhotoId: 9 } : s));
    const r = await renderInvestorReport({ period, sections, numbers, photos: new Map([[9, { data: jpg, format: "jpg" as const }]]), draft: true });
    expect(r.overflow).toEqual([]);
    expect(r.pages).toBe(sections.length);
    // The photo makes the file bigger than the same report without it.
    const plain = await renderInvestorReport({ period, sections: written(false), numbers, photos: new Map(), draft: true });
    expect(r.pdf.length).toBeGreaterThan(plain.pdf.length);
  }, 30_000);

  it("names the file like the old reports", () => {
    expect(reportFileName(period)).toBe("Investor Report November 26.pdf");
  });
});

describe("P&L chart: profit to the same scale as revenue (Graeme, 2 Dec 2026)", () => {
  const scale = 190 / 150_000; // the biggest month's revenue fills 190pt
  it("a profit three times bigger is three times taller", () => {
    expect(profitStrip(15_000, scale, 10.5).height / profitStrip(5_000, scale, 10.5).height).toBeCloseTo(3, 5);
  });
  it("a loss is as deep as a profit of that size is tall", () => {
    expect(profitStrip(-12_900, scale, 10.5).height).toBeCloseTo(profitStrip(12_900, scale, 10.5).height, 5);
  });
  it("the figure goes outside a strip too thin to hold it", () => {
    expect(profitStrip(5_000, scale, 10.5).labelInside).toBe(false);
    expect(profitStrip(36_000, scale, 10.5).labelInside).toBe(true);
    expect(profitStrip(0, scale, 10.5).height).toBe(0);
    expect(profitStrip(50, scale, 10.5).height).toBe(1.5);
  });
});

describe("the investor email (evergreen, as July 2026)", () => {
  it("same list, sender and words; only the link changes", () => {
    const html = investorEmailHtml("https://example.test/api/public/investor-report/abc/Investor-Report.pdf?a=1&b=2");
    expect(html).toContain("Hi {{ person.first_name|default:'Investor' }}");
    expect(html).toContain("Please find your investor report at the following link:");
    expect(html).toContain('href="https://example.test/api/public/investor-report/abc/Investor-Report.pdf?a=1&amp;b=2"');
    expect(html).toContain("Chief Calzone Consumer");
    expect(INVESTOR_EMAIL).toMatchObject({ listId: "Xz2eV7", subject: "Investor Report Inside 🧾", fromEmail: "founder@thecalzonekitchen.co.uk" });
  });
});
