/**
 * Spreading a cost (Graeme, 1 Dec 2026): a prepayment over 12 months or
 * capital over 3 or 5 years, from a first month. The same options as the
 * server's lib/finance/cost-spread.ts. Objective I.
 */
export type SpreadKind = "prepayment" | "capital";
export interface Spread { kind: SpreadKind; months: number; /** "YYYY-MM" */ from: string }

export const SPREAD_OPTIONS: ReadonlyArray<{ value: string; kind: SpreadKind; months: number; label: string }> = [
  { value: "prepayment-12", kind: "prepayment", months: 12, label: "Prepayment — over 12 months" },
  { value: "capital-36", kind: "capital", months: 36, label: "Capital — over 3 years" },
  { value: "capital-60", kind: "capital", months: 60, label: "Capital — over 5 years" },
];

/** A row's stored spread ({ spreadKind, spreadMonths, spreadFrom "YYYY-MM-DD" }) or null. */
export function spreadOf(r: { spreadKind?: string | null; spreadMonths?: number | null; spreadFrom?: string | null }): Spread | null {
  if (!r.spreadKind || !r.spreadMonths || !r.spreadFrom) return null;
  if (!SPREAD_OPTIONS.some(o => o.kind === r.spreadKind && o.months === r.spreadMonths)) return null;
  return { kind: r.spreadKind as SpreadKind, months: r.spreadMonths, from: r.spreadFrom.slice(0, 7) };
}

const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

/** "Prepayment · 12 months from Nov 2026" / "Capital · 3 years from Dec 2026". */
export function spreadSummary(s: Spread): string {
  const span = s.months % 12 === 0 && s.months > 12 ? `${s.months / 12} years` : `${s.months} months`;
  return `${s.kind === "prepayment" ? "Prepayment" : "Capital"} · ${span} from ${monthLabel(s.from)}`;
}

export function optionValue(s: Spread | null): string {
  return s ? `${s.kind}-${s.months}` : "";
}
