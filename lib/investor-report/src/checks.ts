/**
 * What stops a report going out with a mistake in it (Graeme, 2 Dec 2026:
 * "as automatic as possible without compromising the quality"). The July
 * 2026 InDesign report went out with a box cut off mid-sentence and a P&L
 * chart left over from the report before; these checks catch both kinds.
 * Pure.
 */
import { booksMayBeOpen, periodLabel, type Period } from "./period";
import type { ReportNumbers, Totals, MonthFacts } from "./facts";
import { sectionText, sectionTitle, WRITTEN, type Section } from "./sections";

// ── Figures in the words ────────────────────────────────────────────────────

export interface FigureCheck {
  /** As written, e.g. "£14.0K" or "33.8 percent" */
  text: string;
  sectionId: string;
}

const MONEY = /-?£\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|bn|thousand|million)?\b/gi;
const PERCENT = /(-?\d+(?:\.\d+)?)\s?(%|percent\b|per cent\b)/gi;

function decimalsOf(s: string): number {
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
}

/** Every figure the report's numbers can honestly be quoted as. */
export function knownFigures(n: ReportNumbers): { money: number[]; percent: number[] } {
  const money: number[] = [];
  const percent: number[] = [];
  const addTotals = (t: Totals) => {
    money.push(t.revenue, t.grossProfit, t.operatingProfit, t.netProfit, t.adSpend, t.labour);
    if (t.aov != null) money.push(t.aov);
    for (const p of [t.grossMargin, t.operatingMargin, t.netMargin]) if (p != null) percent.push(p);
  };
  const addMonth = (m: MonthFacts) => {
    money.push(m.revenue, m.grossProfit, m.operatingProfit, m.netProfit, m.adSpend);
    if (m.revenue) percent.push((m.grossProfit / m.revenue) * 100, (m.operatingProfit / m.revenue) * 100, (m.netProfit / m.revenue) * 100);
    if (m.salesRevenue != null && m.paidOrders) money.push(m.salesRevenue / m.paidOrders);
  };
  for (const t of [n.period, n.previous, n.lastYear, n.ytd]) addTotals(t);
  for (const m of [...n.periodMonths, ...n.ytdMonths]) addMonth(m);
  // Changes: growth % and margin points, period on previous and on last year.
  for (const b of [n.previous, n.lastYear]) {
    const grow = (a: number | null, c: number | null) => { if (a != null && c) percent.push(((a - c) / Math.abs(c)) * 100); };
    grow(n.period.revenue, b.revenue);
    grow(n.period.aov, b.aov);
    grow(n.period.paidOrders, b.paidOrders);
    grow(n.period.newCustomers, b.newCustomers);
    grow(n.period.adSpend, b.adSpend);
    for (const k of ["grossMargin", "operatingMargin", "netMargin"] as const) {
      const a = n.period[k]; const c = b[k];
      if (a != null && c != null) percent.push(a - c);
    }
    money.push(n.period.revenue - b.revenue, n.period.operatingProfit - b.operatingProfit, n.period.grossProfit - b.grossProfit);
  }
  return { money: money.filter(Number.isFinite), percent: percent.filter(Number.isFinite) };
}

const near = (value: number, known: number[], tolerance: number) =>
  known.some(k => Math.abs(Math.abs(k) - Math.abs(value)) <= tolerance);

/** Money and percentages in the words that aren't any of the report's
 *  numbers (to the precision written). Not always wrong — a figure from an
 *  older year is fine — so they're for checking, not blocking. */
export function unmatchedFigures(sections: readonly Section[], n: ReportNumbers): FigureCheck[] {
  const known = knownFigures(n);
  const out: FigureCheck[] = [];
  for (const s of sections) {
    if (!s.include) continue;
    const text = sectionText(s);
    for (const m of text.matchAll(MONEY)) {
      const digits = m[1]!.replace(/,/g, "");
      const unit = (m[2] ?? "").toLowerCase();
      const scale = unit === "k" || unit === "thousand" ? 1e3 : unit === "m" || unit === "million" ? 1e6 : unit === "bn" ? 1e9 : 1;
      const value = Number(digits) * scale;
      // Half of the last digit written, plus a hair for rounding the other way.
      const tolerance = Math.max(0.5 * 10 ** -decimalsOf(digits) * scale * 1.02, 0.01);
      if (!near(value, known.money, tolerance)) out.push({ text: m[0].trim(), sectionId: s.id });
    }
    for (const m of text.matchAll(PERCENT)) {
      const digits = m[1]!;
      const value = Number(digits);
      const tolerance = 0.5 * 10 ** -decimalsOf(digits) + 0.051;
      if (!near(value, known.percent, tolerance)) out.push({ text: m[0].trim(), sectionId: s.id });
    }
  }
  return out;
}

// ── Problems ────────────────────────────────────────────────────────────────

export interface Problem {
  /** "block": the final PDF can't be made until it's fixed. "check": worth a look. */
  level: "block" | "check";
  sectionId: string | null;
  text: string;
}

export interface ProblemInput {
  sections: readonly Section[];
  period: Period;
  today: string;
  numbers: ReportNumbers | null;
  /** Pages that ran onto an extra page, from the PDF render */
  overflow: ReadonlyArray<{ sectionId: string; pages: number }>;
}

const PLACEHOLDER = /\[[^\]]*\]|\bTODO\b|\bXXX\b|lorem ipsum/i;

export function reportProblems(input: ProblemInput): Problem[] {
  const out: Problem[] = [];
  const included = input.sections.filter(s => s.include);
  if (included.length === 0) out.push({ level: "block", sectionId: null, text: "Every page is switched off." });

  for (const o of input.overflow) {
    const s = input.sections.find(x => x.id === o.sectionId);
    out.push({ level: "block", sectionId: o.sectionId, text: `"${s ? sectionTitle(s) : "A page"}" is too long for its page (it runs onto ${o.pages - 1} more). Shorten it, or split it over two text pages.` });
  }
  for (const s of included) {
    const words = sectionText(s);
    if (WRITTEN.has(s.kind) && words.trim() === "" && !(s.kind === "stats" && s.tiles.length > 0)) {
      out.push({ level: "block", sectionId: s.id, text: `"${sectionTitle(s)}" has no words yet. Write it, use a draft, or switch the page off.` });
    }
    if (s.kind === "text" && s.panels.some(p => p.heading.trim() === "")) {
      out.push({ level: "check", sectionId: s.id, text: `A box on "${sectionTitle(s)}" has no heading.` });
    }
    const ph = words.match(PLACEHOLDER);
    if (ph) out.push({ level: "block", sectionId: s.id, text: `"${sectionTitle(s)}" still has "${ph[0]}" in it.` });
    if (s.kind === "cover" && s.photoId == null) {
      out.push({ level: "check", sectionId: s.id, text: "The cover still has the usual photo. Add this quarter's under Cover photo for this report, near the top." });
    }
    if (s.carriedOver) out.push({ level: "check", sectionId: s.id, text: `"${sectionTitle(s)}" is word for word from the last report. Read it through, then tick it as checked.` });
  }

  const n = input.numbers;
  if (!n) {
    out.push({ level: "block", sectionId: null, text: "The numbers haven't been read yet. Press Refresh numbers." });
  } else {
    if (!n.period.complete) out.push({ level: "block", sectionId: null, text: `QuickBooks has no figures for part of ${periodLabel(input.period.from, input.period.to)}.` });
    for (const f of unmatchedFigures(input.sections, n)) {
      const s = input.sections.find(x => x.id === f.sectionId);
      out.push({ level: "check", sectionId: f.sectionId, text: `${f.text} in "${s ? sectionTitle(s) : "the report"}" isn't one of this report's figures. Check it's right.` });
    }
  }
  if (booksMayBeOpen(input.period, input.today)) {
    out.push({ level: "check", sectionId: null, text: `The books for ${periodLabel(input.period.to, input.period.to)} may not be finished yet. Check with the bookkeeper, then press Refresh numbers before making the final PDF.` });
  }
  return out;
}
