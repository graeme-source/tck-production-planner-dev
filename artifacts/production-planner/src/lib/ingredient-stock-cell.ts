/**
 * Wording for the "In stock" cell on the Ingredients and Supplies tables
 * (Graeme, 3 Dec 2026). Pure. Objective C.
 */
const LONDON_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });
const SHORT_DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short" });

/** 540 → "540", 12.5 → "12.5", 1234.567 → "1,234.57". */
export function formatStock(n: number): string {
  return n.toLocaleString("en-GB", { maximumFractionDigits: 2 });
}

/** "counted today" / "counted 2 Dec"; null when never counted. */
export function countedLabel(countedAt: string | null, now: Date = new Date()): string | null {
  if (!countedAt) return null;
  const at = new Date(countedAt);
  if (Number.isNaN(at.getTime())) return null;
  return LONDON_DAY.format(at) === LONDON_DAY.format(now) ? "counted today" : `counted ${SHORT_DAY.format(at)}`;
}

/** What was typed → the count to save; null when it isn't a count. */
export function parseCount(text: string): number | null {
  const t = text.trim().replace(/,/g, "");
  if (t === "" || !/^\d*\.?\d+$|^\d+\.$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? Math.round(n * 100) / 100 : null;
}
