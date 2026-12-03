/**
 * Fried chicken: how many weeks of sales is in the freezer, and how many
 * there would be after a run (Graeme, 3 Dec 2026: "every Monday we do fried
 * chicken production plans… tell me what the current state of stock is, how
 * long it will last us on the shortest variant at normal sales, in weeks…
 * if we make fried chicken, how many weeks of sales do we have… so we can
 * see how far ahead we're getting of ourselves and make an informed
 * decision"). Objective C. Pure.
 *
 * Weeks = packs in the freezer ÷ packs sold in a normal week (the trailing
 * sales window, scaled to 7 days). The headline is the SHORTEST variant —
 * that's the one that runs out first. A variant that isn't selling has no
 * weeks figure and never sets the headline.
 */
export interface CoverVariantInput {
  recipeId: number;
  name: string;
  /** Packs physically in the freezer now. */
  stockPacks: number;
  /** Packs sold in the sales window. */
  soldInWindow: number;
  /** Packs a run of the given size would make. */
  runPacks: number;
}

export interface CoverVariant {
  recipeId: number;
  name: string;
  stockPacks: number;
  weeklySales: number;
  /** null = not selling, so it can't run out at normal sales. */
  weeksNow: number | null;
  runPacks: number;
  stockAfterRun: number;
  weeksAfterRun: number | null;
}

export type CoverVerdict =
  /** Even the shortest variant has enough to skip a week. */
  | "can_skip"
  /** The shortest variant would run low before the run after next. */
  | "make"
  /** Nothing is selling, so there's nothing to judge by. */
  | "no_sales";

export interface CoverReport {
  variants: CoverVariant[];
  shortestNow: { name: string; weeks: number } | null;
  shortestAfterRun: { name: string; weeks: number } | null;
  verdict: CoverVerdict;
  minWeeks: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function weeksOfCover(stockPacks: number, weeklySales: number): number | null {
  if (!(weeklySales > 0)) return null;
  return round1(Math.max(0, stockPacks) / weeklySales);
}

function shortest(rows: readonly CoverVariant[], pick: (v: CoverVariant) => number | null): { name: string; weeks: number } | null {
  let best: { name: string; weeks: number } | null = null;
  for (const v of rows) {
    const w = pick(v);
    if (w == null) continue;
    if (!best || w < best.weeks) best = { name: v.name, weeks: w };
  }
  return best;
}

/**
 * minWeeks: the least the shortest variant should hold for a week's run to
 * be skipped — a skipped week still leaves (minWeeks − 1) when the next
 * Monday comes round.
 */
export function coverReport(inputs: readonly CoverVariantInput[], windowDays: number, minWeeks: number): CoverReport {
  const days = windowDays > 0 ? windowDays : 30;
  const variants: CoverVariant[] = inputs.map(v => {
    const weeklySales = round1((Math.max(0, v.soldInWindow) / days) * 7);
    const stockAfterRun = v.stockPacks + Math.max(0, v.runPacks);
    return {
      recipeId: v.recipeId,
      name: v.name,
      stockPacks: v.stockPacks,
      weeklySales,
      weeksNow: weeksOfCover(v.stockPacks, weeklySales),
      runPacks: Math.max(0, v.runPacks),
      stockAfterRun,
      weeksAfterRun: weeksOfCover(stockAfterRun, weeklySales),
    };
  });
  const shortestNow = shortest(variants, v => v.weeksNow);
  return {
    variants,
    shortestNow,
    shortestAfterRun: shortest(variants, v => v.weeksAfterRun),
    verdict: !shortestNow ? "no_sales" : shortestNow.weeks >= minWeeks ? "can_skip" : "make",
    minWeeks,
  };
}
