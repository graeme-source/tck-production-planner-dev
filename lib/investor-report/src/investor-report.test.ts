import { describe, expect, it } from "vitest";
import {
  addMonths, booksMayBeOpen, nextReportPeriod, periodFinished, factMonths, lastFinishedMonths, monthsBetween, periodLabel, previousPeriod, shortPeriodLabel, yearToDate,
  kMoney, pounds2,
  reportNumbers, highlights, statTiles, suggestedTiles, type MonthFacts, type ReportFacts,
  parseBody, unmatchedFigures, reportProblems,
  firstReportSections, nextReportSections, type Section,
} from "./index";

// Graeme, 2 Dec 2026: a quarterly investor report built from the Planner's
// numbers, in the design of his InDesign reports (March and July 2026).

// QuickBooks, Jan–May 2026, as the Planner reads it (2 Dec 2026). Operating
// profit = net profit + depreciation/interest/other.
const m = (month: string, revenue: number, grossProfit: number, net: number, below: number, ads = 10_000, extra: Partial<MonthFacts> = {}): MonthFacts => ({
  month, revenue, grossProfit, operatingProfit: net + below, netProfit: net, adSpend: ads, labour: 20_000,
  salesRevenue: revenue * 1.2, paidOrders: Math.round(revenue / 40), newCustomers: 500, subscriptionOrders: 100, ...extra,
});
const facts: ReportFacts = {
  readAt: "2026-12-02T10:00:00Z",
  months: [
    m("2025-01", 100_000, 30_000, 1000, 500), m("2025-02", 100_000, 30_000, 1000, 500), m("2025-03", 100_000, 30_000, 1000, 500),
    m("2025-04", 100_000, 30_000, 1000, 500), m("2025-05", 100_000, 30_000, 1000, 500),
    m("2025-10", 124_733.75, 19_772.97, -20_659.67, 1509.36), m("2025-11", 131_555.45, 34_096.34, 5457.01, -315.55), m("2025-12", 105_441.6, -790.26, -33_314.41, 1416.32),
    m("2026-01", 119_484.91, 37_016.19, 4173.07, 972.63), m("2026-02", 106_456.02, 35_187.71, 5460.25, 2256.26),
    m("2026-03", 113_835.13, 40_358.84, 8393.14, 1082.57), m("2026-04", 94_879.52, 22_219.69, -7879.81, 1146.97),
    m("2026-05", 121_303.51, 52_298.32, 12_638.42, 2355.01),
  ],
};

describe("periods", () => {
  it("defaults to the last three finished months", () => {
    expect(lastFinishedMonths("2026-12-02")).toEqual({ from: "2026-09", to: "2026-11" });
    expect(lastFinishedMonths("2027-01-05")).toEqual({ from: "2026-10", to: "2026-12" });
  });
  it("the next report starts the month after the last one reported, three full months", () => {
    // The July 2026 InDesign report covered January–May 2026.
    expect(nextReportPeriod(null)).toEqual({ from: "2026-06", to: "2026-08" });
    expect(nextReportPeriod("2026-08")).toEqual({ from: "2026-09", to: "2026-11" });
    expect(nextReportPeriod("2026-11")).toEqual({ from: "2026-12", to: "2027-02" });
    expect(periodFinished({ from: "2026-09", to: "2026-11" }, "2026-12-02")).toBe(true);
    expect(periodFinished({ from: "2026-12", to: "2027-02" }, "2026-12-02")).toBe(false);
  });
  it("labels like the report covers", () => {
    expect(periodLabel("2026-09", "2026-11")).toBe("September–November 2026");
    expect(periodLabel("2026-12", "2027-02")).toBe("December 2026–February 2027");
    expect(shortPeriodLabel("2026-06", "2026-08")).toBe("Jun–Aug 2026");
  });
  it("previous period, year to date and every month needed", () => {
    expect(previousPeriod({ from: "2026-01", to: "2026-03" })).toEqual({ from: "2025-10", to: "2025-12" });
    expect(yearToDate({ from: "2026-03", to: "2026-05" })).toEqual({ from: "2026-01", to: "2026-05" });
    expect(factMonths({ from: "2026-03", to: "2026-05" })).toEqual({ from: "2025-03", to: "2026-05" });
    expect(monthsBetween("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(addMonths("2026-01", -1)).toBe("2025-12");
  });
  it("warns while the last month's books may still be open", () => {
    const p = { from: "2026-09", to: "2026-11" };
    expect(booksMayBeOpen(p, "2026-12-02")).toBe(true);
    expect(booksMayBeOpen(p, "2026-12-15")).toBe(false);
  });
});

describe("money as the reports print it", () => {
  it("matches the July 2026 P&L chart", () => {
    const n = reportNumbers(facts, { from: "2026-01", to: "2026-05" });
    expect(n.periodMonths.map(x => kMoney(x.revenue))).toEqual(["£119.5K", "£106.5K", "£113.8K", "£94.9K", "£121.3K"]);
    expect(kMoney(n.period.revenue)).toBe("£556.0K");
    // Jan–Mar match the printed £5.1K, £7.7K, £9.5K (Apr/May were re-posted since).
    expect(n.periodMonths.slice(0, 3).map(x => kMoney(x.operatingProfit))).toEqual(["£5.1K", "£7.7K", "£9.5K"]);
    expect(kMoney(-7700)).toBe("-£7.7K");
    expect(kMoney(1_234_000)).toBe("£1.23M");
    expect(pounds2(36.5)).toBe("£36.50");
  });
});

describe("numbers and what's worth saying", () => {
  const p = { from: "2026-03", to: "2026-05" };
  const n = reportNumbers(facts, p);
  it("adds up the period and works margins from the sums", () => {
    expect(n.period.months).toBe(3);
    expect(n.period.revenue).toBeCloseTo(330_018.16, 2);
    expect(n.period.grossMargin).toBeCloseTo((114_877.85 / 330_018.16) * 100, 1);
    expect(n.previous.complete).toBe(true);
  });
  it("calls out April's loss and the gross margin move", () => {
    const h = highlights(n, p);
    expect(h.some(x => x.id === "loss-2026-04" && x.advice === "include")).toBe(true);
    expect(h.find(x => x.id === "gross-margin")?.tone).toBe("good");
  });
  it("stat tiles compare with the period before", () => {
    const [gm] = statTiles(n, p, ["gross_margin"], "previous");
    expect(gm).toMatchObject({ label: "Gross profit", direction: "up" });
    expect(gm!.change).toMatch(/pts vs Dec 2025–Feb 2026$/);
    expect(suggestedTiles(n, p)).toHaveLength(3);
  });
});

describe("words", () => {
  it("## lines are subheadings; blank lines split paragraphs", () => {
    expect(parseBody("## Short term\nOne\ntwo\n\nThree")).toEqual([
      { type: "subheading", text: "SHORT TERM" },
      { type: "paragraph", text: "One two" },
      { type: "paragraph", text: "Three" },
    ]);
  });
  it("flags figures that aren't the report's own", () => {
    const n = reportNumbers(facts, { from: "2026-01", to: "2026-05" });
    const letter: Section = { id: "l", kind: "letter", include: true, heading: "", greeting: "", body: "Revenue was £556.0K and £119K in January, May made £14.0K. Margin hit 33 percent, once 47 percent. We made £999K.", signOff: "", name: "", role: "", signature: false };
    const flagged = unmatchedFigures([letter], n).map(f => f.text);
    expect(flagged).toContain("£999K");
    expect(flagged).toContain("47 percent");
    // July printed £14.0K for May; QuickBooks now says £15.0K (re-posted).
    expect(flagged).toContain("£14.0K");
    expect(flagged).not.toContain("£556.0K");
    expect(flagged).not.toContain("£119K");
    expect(flagged).not.toContain("33 percent");
  });
});

describe("problems that stop the final PDF", () => {
  const p = { from: "2026-03", to: "2026-05" };
  it("an empty letter, an overflowing page and words carried over", () => {
    const sections = firstReportSections();
    const probs = reportProblems({ sections, period: p, today: "2026-06-05", numbers: reportNumbers(facts, p), overflow: [{ sectionId: "summary", pages: 2 }] });
    expect(probs.filter(x => x.level === "block").map(x => x.sectionId)).toEqual(expect.arrayContaining(["summary", "letter", "final"]));
    expect(probs.some(x => x.sectionId === "summary" && /word for word/.test(x.text))).toBe(true);
    expect(probs.some(x => /may not be finished/.test(x.text))).toBe(true);
  });
  it("no numbers yet blocks", () => {
    expect(reportProblems({ sections: [], period: p, today: "2026-07-20", numbers: null, overflow: [] }).some(x => /Refresh numbers/.test(x.text))).toBe(true);
  });
  it("the next report keeps the pages, empties the period's words", () => {
    const last = firstReportSections().map(s => (s.kind === "letter" ? { ...s, body: "Dear all" } : s));
    const next = nextReportSections(last);
    expect(next.map(s => s.id)).toEqual(last.map(s => s.id));
    expect(next.find(s => s.kind === "letter")).toMatchObject({ body: "" });
    expect(next.find(s => s.id === "summary")).toMatchObject({ carriedOver: true });
  });
  it("a new report's cover goes back to the usual photo, and that's flagged", () => {
    const last = firstReportSections().map(s => (s.kind === "cover" ? { ...s, photoId: 7 } : s));
    const next = nextReportSections(last);
    expect(next.find(s => s.kind === "cover")).toMatchObject({ photoId: null });
    const flagged = (secs: Section[]) => reportProblems({ sections: secs, period: p, today: "2026-07-20", numbers: null, overflow: [] })
      .some(x => x.sectionId === "cover" && x.level === "check");
    expect(flagged(next)).toBe(true);
    expect(flagged(last)).toBe(false);
  });
});
