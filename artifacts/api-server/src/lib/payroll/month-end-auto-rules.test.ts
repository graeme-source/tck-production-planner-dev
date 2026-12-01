import { describe, expect, it } from "vitest";
import { monthEndDueNow, previousMonthEndOf } from "./month-end-auto-rules";
import { buildMonthEndEmail, monthEndPdfFilename } from "./email";

describe("previousMonthEndOf", () => {
  it("is the last day of the month before", () => {
    expect(previousMonthEndOf("2026-12-01")).toBe("2026-11-30");
    expect(previousMonthEndOf("2027-03-01")).toBe("2027-02-28");
    expect(previousMonthEndOf("2026-01-02")).toBe("2025-12-31");
  });
});

describe("monthEndDueNow", () => {
  const never = () => false;
  it("sends November's on the 3rd of December from 8am, not before", () => {
    expect(monthEndDueNow("2026-12-01", 9, never)).toBeNull();
    expect(monthEndDueNow("2026-12-03", 7, never)).toBeNull();
    expect(monthEndDueNow("2026-12-03", 8, never)).toBe("2026-11-30");
  });
  it("keeps trying to the 5th if it hasn't gone, then stops", () => {
    expect(monthEndDueNow("2026-12-05", 2, never)).toBe("2026-11-30");
    expect(monthEndDueNow("2026-12-06", 9, never)).toBeNull();
  });
  it("never twice", () => {
    expect(monthEndDueNow("2026-12-03", 9, (me) => me === "2026-11-30")).toBeNull();
  });
});

describe("buildMonthEndEmail", () => {
  it("goes to the accountant with the PDF", () => {
    const e = buildMonthEndEmail({ to: ["acc@example.com"], label: "November 2026", pdf: Buffer.from("x"), summaryLines: ["Month-end adjustments for November 2026: …"], sentByName: "Automatic" });
    expect(e.to).toBe("acc@example.com");
    expect(e.subject).toBe("TCK month-end report — November 2026");
    expect(e.attachments?.[0]?.filename).toBe(monthEndPdfFilename("November 2026"));
    expect(e.text).toContain("Month-end adjustments for November 2026");
  });
});
