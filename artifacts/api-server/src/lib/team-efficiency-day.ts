/**
 * Team efficiency — one production day, from raw components to the KPI
 * (Objective I; pure, no I/O).
 *
 * The nightly job stores each day's RAW components (packs and RRP value made
 * per line, despatched per line, labour cost, line-only labour). Everything a
 * founder setting can change — discount rates, despatch share, 8-pack
 * factor, the standard — is applied here, so a settings change restates
 * history without another trip to Planday.
 *
 * No product, recipe or category names in here: lines are recipe categories
 * as data, and the rates/positions per category come from settings.
 */
import { creditedValue } from "./team-efficiency";

// ── Settings ──────────────────────────────────────────────────────────────

export interface TeSettings {
  /** Value credited per £1 of labour that counts as 100%. Fixed, not rolling. */
  standardRatio: number;
  /** When the founder set the standard (YYYY-MM-DD), shown beside it. */
  standardSetOn: string | null;
  /** Share of credit given on despatch rather than production, e.g. 0.11. */
  despatchShare: number;
  /** Fixed discount per line (recipe category), e.g. { [category]: 0.22 }. */
  discountRates: Record<string, number>;
  /** Net £ of an 8-pack bag ÷ (its 2-packs × RRP), e.g. 0.72. */
  eightPackFactor: number;
  /** Planday position names that only ever work one line, by category —
   *  their pay comes off a day when that line didn't run in the planner. */
  linePositions: Record<string, string[]>;
  /** Holiday accrued on every hour worked (not inside the hourly rate). */
  holidayAccrual: number;
  /** Name of the Planday section whose positions count as production. */
  productionSection: string;
}

/** Fallbacks only — the real defaults (including per-line discount rates)
 *  are seeded by migration 0129 as data. */
export const FALLBACK_SETTINGS: TeSettings = {
  standardRatio: 4.78,
  standardSetOn: null,
  despatchShare: 0.11,
  discountRates: {},
  eightPackFactor: 0.72,
  linePositions: {},
  holidayAccrual: 0.1207,
  productionSection: "Production",
};

// ── Made ──────────────────────────────────────────────────────────────────

export interface PlanItemInput {
  category: string | null;
  /** Good 2-packs (or single packs) into the fridge. */
  fridgeQty: number;
  /** 8-pack bags (fridge + freezer). */
  eightPackBags: number;
  /** Packs wrapped into the freezer (production_plan_items.freezer_qty).
   *  For a fridge-stored product these are wonkies and never count; for a
   *  freezer-stored product they ARE its good packs (see freezerStored). */
  freezerQty?: number;
  /** recipes.default_storage = 'freezer': the product's good packs go to
   *  the freezer at wrapping, so freezerQty counts as packs made. */
  freezerStored?: boolean;
  /** recipes.exclude_from_kpis — left out of the calzone KPIs (defects,
   *  building pace). Team efficiency still counts it: its labour is in the
   *  day, so its output must be too. Callers that honour the flag filter. */
  excludeFromKpis?: boolean;
  batchesTarget: number;
  batchesComplete: number;
  portionsPerBatch: number;
  packSize: number;
  /** RRP of one pack (recipes.rrp). */
  rrp: number;
}

export interface LineMade {
  /** Good packs made (not counting 8-pack bags). */
  packs: number;
  /** packs × RRP. */
  gross: number;
  bags: number;
  /** bags × (8 ÷ pack size) — the bags in the recipe's own packs. */
  bagPacks?: number;
  /** bags × (8 ÷ pack size) × RRP. */
  bagGross: number;
  plannedBatches: number;
  /** Packs the plan asked for (batches × portions ÷ pack size, bags as packs). */
  plannedPacks?: number;
  /** True when this line's output came from completed batches because it
   *  has no fridge count (lines counted at their own station). */
  fromBatches: boolean;
}

/** Packs in an 8-pack bag expressed in the recipe's own pack size. */
export function bagPacks(packSize: number): number {
  return packSize > 0 ? 8 / packSize : 0;
}

/** Good packs an item counted at wrapping: fridge 2-packs, plus — for a
 *  freezer-stored product only — its freezer packs. A fridge-stored
 *  product's freezer_qty is wonkies and never counts. */
export function countedGoodPacks(i: PlanItemInput): number {
  return i.fridgeQty + (i.freezerStored ? Math.max(0, i.freezerQty ?? 0) : 0);
}

/**
 * What each line made. A line counted at wrapping (any good-pack or 8-pack
 * count that day — see countedGoodPacks) uses those counts only. A line with
 * NO count at all is counted at its own station, so its completed batches
 * become packs (batches × portions ÷ pack size).
 *
 * Freezer-stored products (recipes.default_storage = 'freezer') are wrapped
 * straight into the freezer, so their freezer_qty is their output; for every
 * other product freezer_qty is mostly wonkies and never counts.
 */
export function madeByLine(items: PlanItemInput[]): Record<string, LineMade> {
  const byCat = new Map<string, PlanItemInput[]>();
  for (const it of items) {
    if (!it.category) continue;
    const list = byCat.get(it.category) ?? [];
    list.push(it);
    byCat.set(it.category, list);
  }
  const out: Record<string, LineMade> = {};
  for (const [cat, list] of byCat) {
    const counted = list.some(i => countedGoodPacks(i) > 0 || i.eightPackBags > 0);
    const line: LineMade = { packs: 0, gross: 0, bags: 0, bagPacks: 0, bagGross: 0, plannedBatches: 0, plannedPacks: 0, fromBatches: !counted };
    for (const i of list) {
      line.plannedBatches += i.batchesTarget;
      if (i.packSize > 0) line.plannedPacks! += (i.batchesTarget * i.portionsPerBatch) / i.packSize;
      if (counted) {
        const good = countedGoodPacks(i);
        line.packs += good;
        line.gross += good * i.rrp;
        line.bags += i.eightPackBags;
        line.bagPacks! += i.eightPackBags * bagPacks(i.packSize);
        line.bagGross += i.eightPackBags * bagPacks(i.packSize) * i.rrp;
      } else if (i.packSize > 0) {
        const packs = (i.batchesComplete * i.portionsPerBatch) / i.packSize;
        line.packs += packs;
        line.gross += packs * i.rrp;
      }
    }
    if (!counted && line.packs === 0) line.fromBatches = false;
    out[cat] = line;
  }
  return out;
}

// ── A day's stored components ─────────────────────────────────────────────

export interface LineDespatched {
  packs: number;
  gross: number;
  /** 8-pack bags despatched, in the recipe's own packs (bags × 8 ÷ pack size). */
  bagPacks: number;
  bagGross: number;
}

export interface DayComponents {
  date: string;
  made: Record<string, LineMade>;
  despatched: Record<string, LineDespatched>;
  ordersDespatched: number;
  /** Productive pay × on-cost multiplier, before any line removal. */
  labourCostTotal: number;
  /** Part of labourCostTotal paid to line-only positions, by category. */
  lineLabour: Record<string, number>;
  paidHours: number;
  headcount: number;
  /** Productive shifts on this day not yet approved in Planday. */
  pendingShifts: number;
  /** Old shifts that were never approved, left out of the day. */
  ignoredUnapproved: number;
  /** £ of waste recorded as happening this day (defects.lost_value) — taken
   *  off the credited value. Re-read from the defects table every time the
   *  day is derived, never stored as a raw component. */
  wasteValue?: number;
}

/** A line counted below this share of its plan, by more than
 *  PARTLY_COUNTED_MIN_SHORT packs, was only partly recorded (a count sheet
 *  left half done), not a bad day — leave it out rather than show a false low. */
export const PARTLY_COUNTED_SHARE = 0.5;
export const PARTLY_COUNTED_MIN_SHORT = 100;

/**
 * Packs made per line — THE "packs made" figure (Team efficiency's packs,
 * and the denominator of the Defects KPI). Good packs only (8-pack bags are
 * reported separately), rounded per line. One definition, so the two pages
 * can never disagree.
 */
export function packsByLineOf(made: Record<string, LineMade>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [cat, m] of Object.entries(made)) out[cat] = Math.round(m.packs);
  return out;
}

/** Total packs made on a day across every line (see packsByLineOf). */
export function totalPacksMade(made: Record<string, LineMade>): number {
  return Object.values(packsByLineOf(made)).reduce((a, b) => a + b, 0);
}

/** Packs counted for a line, 8-pack bags as their packs. */
function countedPacks(m: LineMade): number {
  return m.packs + (m.bagPacks ?? 0);
}

export type DayStatus = "ok" | "pending" | "excluded" | "no_labour";

export interface DayFlag {
  code: "uncounted_output" | "partly_counted" | "line_pay_removed" | "pending_approval" | "unapproved_ignored" | "no_labour";
  /** The line concerned, where there is one. */
  line?: string;
  /** Plain-English, safe for every viewer (never carries £). */
  message: string;
}

export interface DerivedDay {
  status: DayStatus;
  /** Left out of the standard, the rolling figure and every average. */
  excluded: boolean;
  flags: DayFlag[];
  packsByLine: Record<string, number>;
  eightPackBags: number;
  packsDespatched: number;
  valueMadeNet: number;
  valueDespatchedNet: number;
  /** Credited value AFTER waste — what the ratio uses. */
  valueCredited: number;
  /** Waste taken off (valueCredited + wasteValue = credited before waste). */
  wasteValue: number;
  labourCost: number;
  ratio: number | null;
  efficiencyPct: number | null;
}

function discount(s: TeSettings, cat: string): number {
  const r = s.discountRates[cat];
  return Number.isFinite(r) ? r : 0;
}

/**
 * Net value of a line's packs: RRP less the line's discount for packs,
 * the 8-pack factor for bags. THE valuation of a pack — the day's made and
 * despatched value, and a wasted pack's lost value (lib/waste-cost.ts),
 * all come through here.
 */
export function lineNetValue(s: TeSettings, cat: string | null, gross: number, bagGross: number): number {
  return gross * (1 - (cat ? discount(s, cat) : 0)) + bagGross * s.eightPackFactor;
}

export function deriveDay(c: DayComponents, s: TeSettings): DerivedDay {
  const flags: DayFlag[] = [];
  let excluded = false;

  // A line that was planned but has nothing counted: its output is missing,
  // not zero. Showing the day would be a false low, so flag and leave it out.
  for (const [cat, m] of Object.entries(c.made)) {
    if (m.plannedBatches > 0 && m.packs === 0 && m.bags === 0) {
      flags.push({ code: "uncounted_output", line: cat, message: `Uncounted output: ${cat} was planned but nothing was counted` });
      excluded = true;
      continue;
    }
    const planned = m.plannedPacks ?? 0;
    const counted = countedPacks(m);
    if (planned > 0 && counted < planned * PARTLY_COUNTED_SHARE && planned - counted > PARTLY_COUNTED_MIN_SHORT) {
      flags.push({
        code: "partly_counted", line: cat,
        message: `Partly counted: ${cat} recorded ${Math.round(counted)} of ${Math.round(planned)} planned packs`,
      });
      excluded = true;
    }
  }

  // Line-only staff paid on a day that line isn't in the planner at all
  // (a run nobody planned or counted): take their pay off rather than
  // charge the rest of the team for output we can't see.
  let removed = 0;
  for (const cat of Object.keys(s.linePositions)) {
    const m = c.made[cat];
    const ran = m && (m.plannedBatches > 0 || m.packs > 0 || m.bags > 0);
    const pay = c.lineLabour[cat] ?? 0;
    if (!ran && pay > 0) {
      removed += pay;
      flags.push({ code: "line_pay_removed", line: cat, message: `${cat} staff were rostered but the line wasn't in the planner — their hours left out` });
    }
  }

  if (c.ignoredUnapproved > 0) {
    flags.push({ code: "unapproved_ignored", message: `${c.ignoredUnapproved} shift${c.ignoredUnapproved === 1 ? " was" : "s were"} never approved in Planday — left out` });
  }

  const labourCost = Math.max(0, c.labourCostTotal - removed);

  let valueMadeNet = 0;
  const packsByLine = packsByLineOf(c.made);
  let eightPackBags = 0;
  for (const [cat, m] of Object.entries(c.made)) {
    valueMadeNet += lineNetValue(s, cat, m.gross, m.bagGross);
    eightPackBags += m.bags;
  }
  let valueDespatchedNet = 0;
  let packsDespatched = 0;
  for (const [cat, d] of Object.entries(c.despatched)) {
    valueDespatchedNet += lineNetValue(s, cat, d.gross, d.bagGross);
    packsDespatched += d.packs + d.bagPacks;
  }
  // Waste recorded for the day comes off what the day is credited with —
  // never below zero. Remake TIME is not in wasteValue: those wages are
  // already in labourCost and produce nothing new (no double count).
  const wasteValue = Math.max(0, c.wasteValue ?? 0);
  const valueCredited = Math.max(0, creditedValue(valueMadeNet, valueDespatchedNet, s.despatchShare) - wasteValue);

  let status: DayStatus = "ok";
  const ratio: number | null = labourCost > 0 ? valueCredited / labourCost : null;
  // A day with shifts not yet approved is an ESTIMATE (Graeme, 1 Dec 2026):
  // the job counts them at their punch-clock times (else the rota's), so the
  // ratio stands; it stays 'pending', out of the standard, and is re-read
  // until approved, when Planday's approved times replace it.
  if (c.pendingShifts > 0) {
    status = "pending";
    flags.unshift({ code: "pending_approval", message: `Estimate: ${c.pendingShifts} shift${c.pendingShifts === 1 ? " isn't" : "s aren't"} approved in Planday yet, so ${c.pendingShifts === 1 ? "it's" : "they're"} counted at punch-clock times — updates once approved` });
  } else if (labourCost <= 0) {
    status = "no_labour";
    flags.push({ code: "no_labour", message: "No approved production hours on this day" });
  } else if (excluded) {
    status = "excluded";
  }

  const estimable = status === "ok" || (status === "pending" && !excluded && labourCost > 0);
  const efficiencyPct = estimable && ratio != null && s.standardRatio > 0
    ? (ratio / s.standardRatio) * 100
    : null;

  return {
    status,
    excluded: status !== "ok",
    flags,
    packsByLine,
    eightPackBags,
    packsDespatched: Math.round(packsDespatched),
    valueMadeNet,
    valueDespatchedNet,
    valueCredited,
    wasteValue,
    labourCost,
    ratio,
    efficiencyPct,
  };
}
