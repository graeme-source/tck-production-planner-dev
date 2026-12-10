/**
 * Weekly leftover-filling report — the sums (Graeme, 10 Dec 2026; Objective C,
 * less waste, and F, recipes that come out right).
 *
 * "Include extra batches of calzones … add that to the leftover filling to get
 * the total leftover filling. Also, if we are short of filling, you know that
 * because we don't make all of the calzones … multiply 6 by the amount of
 * filling that goes in that portion, and mark that as how short we were."
 *
 * So for one recipe on one day:
 *   built portions   = (building batches × packs per batch + extra packs) × pack size
 *                      (extra packs is already negative for a short last batch)
 *   extra filling    = portions built over the plan × filling per portion
 *   short filling    = portions under the plan     × filling per portion
 *   total            = leftover weighed + extra filling − short filling
 * The total is how much MORE filling was made than the plan needed (minus =
 * not enough). The goal is 100 g left of every recipe every day.
 *
 * The recommendation works from the last few weeks' totals: it moves the
 * amount made so that the RELIABLE LOW day (the quarter-way point, so one bad
 * day in four can't drive it) lands on the target. Mix +g — the per-day extra
 * the recipe already carries — is the number to change first, because it
 * changes what is made without changing what goes in a calzone. Anything
 * beyond Mix +g is prep making more than the recipe expects: cutting recipe
 * weights would only make the calzones lighter, so it is reported, not
 * turned into a recipe number.
 *
 * Pure: no database. services/filling-report.ts reads the rows.
 */

export const FILLING_TARGET_G = 100;
/** Days with a usable figure needed before a recipe change is suggested. */
export const MIN_DAYS_FOR_ADVICE = 5;
/** Changes smaller than this aren't worth making. */
export const MIN_CHANGE_G = 50;

export interface FillingDayInput {
  batchesTarget: number;
  portionsPerBatch: number;
  packSize: number;
  /** Batches recorded at the building tables (both lines). */
  buildingBatches: number;
  /** production_plan_items.extra_packs_built — negative for a short batch. */
  extraPacksBuilt: number;
  /** Leftover weighed in at the end; null = nobody recorded it. */
  leftoverGrams: number | null;
  fillingGramsPerPortion: number;
}

export interface FillingDay {
  plannedPortions: number;
  builtPortions: number;
  extraPortions: number;
  shortPortions: number;
  extraFillingG: number;
  shortFillingG: number;
  leftoverG: number | null;
  /** leftover + extra − short. Null when nothing was recorded and the plan
   *  was made exactly — there is no way to know. */
  totalG: number | null;
  /** Leftover wasn't recorded, so the total is only the extra/short part. */
  leftoverMissing: boolean;
}

export function packsPerBatch(portionsPerBatch: number, packSize: number): number {
  return Math.max(1, Math.floor((Number(portionsPerBatch) || 1) / (Number(packSize) || 1)));
}

/** One recipe on one day. Null when it was never built (nothing to measure). */
export function fillingDay(input: FillingDayInput): FillingDay | null {
  if (!(input.buildingBatches > 0) && !(input.extraPacksBuilt > 0)) return null;
  const size = Number(input.packSize) || 1;
  const ppb = packsPerBatch(input.portionsPerBatch, size);
  const plannedPortions = Math.max(0, input.batchesTarget) * ppb * size;
  const builtPortions = Math.max(0, input.buildingBatches * ppb + input.extraPacksBuilt) * size;
  const extraPortions = Math.max(0, builtPortions - plannedPortions);
  const shortPortions = Math.max(0, plannedPortions - builtPortions);
  const perPortion = Math.max(0, input.fillingGramsPerPortion);
  const extraFillingG = Math.round(extraPortions * perPortion);
  const shortFillingG = Math.round(shortPortions * perPortion);
  const leftoverMissing = input.leftoverGrams == null;
  const totalG = leftoverMissing && extraPortions === 0 && shortPortions === 0
    ? null
    : (input.leftoverGrams ?? 0) + extraFillingG - shortFillingG;
  return { plannedPortions, builtPortions, extraPortions, shortPortions, extraFillingG, shortFillingG, leftoverG: input.leftoverGrams, totalG, leftoverMissing };
}

/** Value a given fraction of the way up a list (0.25 = quarter-way, 0.5 = middle). */
export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

const roundTo = (n: number, step: number) => Math.round(n / step) * step;

export type FillingAdviceKind = "not-enough-days" | "about-right" | "make-less" | "make-more" | "inconsistent";
/** Short on the low days AND this far over on the high days = the recipe
 *  isn't the problem; the day-to-day swing is. */
export const INCONSISTENT_OVER_G = 300;

export interface FillingAdvice {
  kind: FillingAdviceKind;
  days: number;
  /** The middle day and the reliable-low day, in grams. */
  typicalG: number | null;
  reliableLowG: number | null;
  /** The three-quarter-way day — with the low, it shows the swing. */
  highG: number | null;
  /** Grams a day to take off (make-less) or add (make-more); 0 otherwise. */
  changeG: number;
  /** Of a make-less change: how much comes off Mix +g … */
  fromMixExtraG: number;
  /** … and how much is left over after Mix +g is at zero (prep over-making). */
  beyondMixExtraG: number;
  /** That remainder per batch, on an average day. */
  beyondPerBatchG: number;
}

export function fillingAdvice(input: {
  /** Usable daily totals (grams) over the look-back, any order. */
  totals: readonly number[];
  /** The recipe's Mix +g today, all lines added up, grams a day. */
  mixExtraG: number;
  averageBatches: number;
  targetG?: number;
}): FillingAdvice {
  const target = input.targetG ?? FILLING_TARGET_G;
  const days = input.totals.length;
  const typical = quantile(input.totals, 0.5);
  const low = quantile(input.totals, 0.25);
  const high = quantile(input.totals, 0.75);
  const base = {
    days,
    typicalG: typical == null ? null : Math.round(typical),
    reliableLowG: low == null ? null : Math.round(low),
    highG: high == null ? null : Math.round(high),
    changeG: 0, fromMixExtraG: 0, beyondMixExtraG: 0, beyondPerBatchG: 0,
  };
  if (days < MIN_DAYS_FOR_ADVICE || low == null) return { kind: "not-enough-days", ...base };
  const change = roundTo(low - target, 25);
  if (Math.abs(change) < MIN_CHANGE_G) return { kind: "about-right", ...base };
  if (change < 0) {
    // Not enough on the low days but plenty on the high ones: making more
    // would just add to the waste on the good days.
    if ((high ?? 0) - target >= INCONSISTENT_OVER_G) return { kind: "inconsistent", ...base };
    return { kind: "make-more", ...base, changeG: -change };
  }
  const fromMix = Math.min(change, roundTo(Math.max(0, input.mixExtraG), 5));
  const beyond = change - fromMix;
  return {
    kind: "make-less", ...base, changeG: change, fromMixExtraG: fromMix, beyondMixExtraG: beyond,
    beyondPerBatchG: input.averageBatches > 0 ? Math.round(beyond / input.averageBatches) : 0,
  };
}

export interface MixExtraLine {
  name: string; currentG: number; recipeGramsPerPortion: number;
  /** Which recipe line this is ("ingredient:123"), so a change can be applied to it. */
  key?: string;
}
export interface MixExtraChange { name: string; currentG: number; suggestedG: number; key?: string }

/**
 * The new Mix +g for each line, to the nearest 5 g.
 *  - Making less: every line with a Mix +g comes down in the same proportion.
 *  - Making more: lines that already carry a Mix +g go up in proportion; if
 *    none does, the extra is shared across the filling lines by recipe weight,
 *    so the mix keeps its balance.
 * Lines that don't change are left out.
 */
export function mixExtraChanges(lines: readonly MixExtraLine[], deltaG: number): MixExtraChange[] {
  if (deltaG === 0 || lines.length === 0) return [];
  const withExtra = lines.filter(l => l.currentG > 0);
  const basis = deltaG < 0 || withExtra.length > 0 ? withExtra : lines.filter(l => l.recipeGramsPerPortion > 0);
  const weight = (l: MixExtraLine) => (withExtra.length > 0 ? l.currentG : l.recipeGramsPerPortion);
  const total = basis.reduce((s, l) => s + weight(l), 0);
  if (!(total > 0)) return [];
  return basis
    .map(l => ({ ...(l.key ? { key: l.key } : {}), name: l.name, currentG: Math.round(l.currentG), suggestedG: Math.max(0, roundTo(l.currentG + deltaG * (weight(l) / total), 5)) }))
    .filter(c => c.suggestedG !== c.currentG);
}

/** When the Monday to-do goes out: any time from 07:00 on Monday, for the
 *  week before (so a restart later in the week still sends it once). */
export function reportWeekDue(args: { today: string; weekdayMon0: number; hour: number; mondayOfToday: string; addDays: (d: string, n: number) => string }): string | null {
  if (args.weekdayMon0 === 0 && args.hour < 7) return null;
  return args.addDays(args.mondayOfToday, -7);
}

/** Only days made AFTER the recipe's Mix +g was last changed from the report
 *  count: earlier days were made with the old figure. */
export function daysSinceChange<T extends { date: string }>(days: readonly T[], changedOn: string | null): T[] {
  return changedOn ? days.filter(d => d.date > changedOn) : [...days];
}
