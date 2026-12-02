/**
 * Live KPI colour for the dashboard's Core Production tiles (Graeme,
 * 2026-10-09): each tile's header shows how its station is doing against
 * its own standard, so a glance from across the room says what's going
 * well and what's slow (Objective G).
 *
 * ONE banding rule for every station, relative to that station's standard:
 *   platinum  ≥ 110%  — way ahead ("you're doing amazing")
 *   green     ≥ 100%  — on standard
 *   amber     ≥  90%  — just under (shown YELLOW)
 *   red       <  90%  — going too slow
 *   neutral           — no KPI agreed yet, or not enough data to judge
 * For the 20 batches/hr run rate that is ≥22 / ≥20 / 18–<20 / <18.
 *
 * Mixing, Sheeting, Building and Ovens are one production line — they all
 * come off building — so they all take the building run rate's colour.
 * Wrapping and Packing have their own KPIs; Prepping For takes the prep
 * team's score today (prepTileStatus, 2 Dec 2026); Dough Prep has none yet.
 */
import { BUILDING_TARGET_BATCHES_PER_HOUR } from "@workspace/production-schedule";

export type KpiBand = "platinum" | "green" | "amber" | "red" | "neutral";

/** Ratio of rate ÷ standard at or above which each band starts. */
export const BAND_RATIOS = { platinum: 1.1, green: 1.0, amber: 0.9 } as const;

/** Too early to judge: a station needs this many ACTIVE minutes (breaks
 *  and idle gaps already excluded by the server) before it's coloured.
 *  30 minutes = ~10 batches at the run-rate standard; any less and one
 *  slow first batch would paint the line red at 7am. */
export const MIN_ACTIVE_MINUTES = 30;

/** Wrapping standard when nothing is stored: 115 packs/hr, timed first wrap
 *  → last wrap less breaks (13 Nov 2026; median 115 over 15 Oct–12 Nov).
 *  The real figure is set on Analytics → Production KPIs. */
export const WRAPPING_STANDARD_PACKS_PER_HOUR = 115;

/** Packing standard: 50 orders/hr for the whole packing team (fulfilled
 *  orders ÷ active packing time) — Graeme, 2026-10-09: "50 is the minimum
 *  target, comparable to 20 on the builders' tables". */
export const PACKING_STANDARD_ORDERS_PER_HOUR: number | null = 50;

export const RUN_RATE_STANDARD = BUILDING_TARGET_BATCHES_PER_HOUR;

export interface KpiReading {
  /** Live rate (units/hr); null/0 when nothing measurable yet. */
  rate: number | null | undefined;
  /** Active minutes behind the rate; null when unknown. */
  activeMinutes: number | null | undefined;
}

/** The one banding function. Neutral when there's no standard, no rate, or
 *  fewer than `minActiveMinutes` of work behind it — never red for "early". */
export function kpiBand(
  reading: KpiReading | null | undefined,
  standard: number | null | undefined,
  minActiveMinutes: number = MIN_ACTIVE_MINUTES,
  /** A stored stretch (Production KPIs page) is the platinum line; without
   *  one, platinum is 10% over standard. */
  stretch?: number | null,
): KpiBand {
  if (!standard || standard <= 0 || !reading) return "neutral";
  const { rate, activeMinutes } = reading;
  if (rate == null || !Number.isFinite(rate) || rate <= 0) return "neutral";
  if (activeMinutes == null || activeMinutes < minActiveMinutes) return "neutral";
  // Ratio, not standard × factor: 20 × 1.1 is 22.000000000000004 in floating
  // point, which would make exactly 22/hr miss platinum.
  const ratio = rate / standard;
  const EPS = 1e-9;
  if (stretch != null && stretch > 0 ? rate + EPS >= stretch : ratio + EPS >= BAND_RATIOS.platinum) return "platinum";
  if (ratio + EPS >= BAND_RATIOS.green) return "green";
  if (ratio + EPS >= BAND_RATIOS.amber) return "amber";
  return "red";
}

// ── Core Production tiles ────────────────────────────────────────────────

export type CoreTileKey =
  | "dough_prep" | "prep" | "packing" | "wrapping"
  | "mixing" | "dough_sheeting" | "building" | "ovens";

/** Top row: the stations with their own (or no) KPI — Packing and Wrapping
 *  together. Bottom row: the production line in flow order, all coloured by
 *  the building run rate. Four per row on iPad. */
export const CORE_TILE_ORDER: readonly CoreTileKey[] = [
  "dough_prep", "prep", "packing", "wrapping",
  "mixing", "dough_sheeting", "building", "ovens",
];

export type KpiSource = "run_rate" | "wrapping" | "packing";

/** Which KPI colours each tile. null = no KPI yet. */
export const TILE_KPI_SOURCE: Record<CoreTileKey, KpiSource | null> = {
  dough_prep: null,
  prep: null,
  packing: "packing",
  wrapping: "wrapping",
  mixing: "run_rate",
  dough_sheeting: "run_rate",
  building: "run_rate",
  ovens: "run_rate",
};

const SOURCE_STANDARD: Record<KpiSource, number | null> = {
  run_rate: RUN_RATE_STANDARD,
  wrapping: WRAPPING_STANDARD_PACKS_PER_HOUR,
  packing: PACKING_STANDARD_ORDERS_PER_HOUR,
};

const SOURCE_UNIT: Record<KpiSource, { unit: string; decimals: number; name: string }> = {
  run_rate: { unit: "/hr", decimals: 1, name: "Line run rate" },
  wrapping: { unit: " packs/hr", decimals: 0, name: "Wrapping pace" },
  packing: { unit: " orders/hr", decimals: 1, name: "Packing pace" },
};

export const BAND_WORDS: Record<KpiBand, string> = {
  platinum: "Way ahead",
  green: "On standard",
  amber: "Just under standard",
  red: "Going too slow",
  neutral: "No KPI yet",
};

export interface TileKpiStatus {
  band: KpiBand;
  /** Accessible label / tooltip, e.g. "On standard — 20.4/hr vs 20/hr". */
  label: string;
}

/** Round to what the tile shows, so "22.0/hr" is never amber-ish green. */
function shown(rate: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(rate * f) / f;
}

/** Status for every Core Production tile from the three live readings. */
export function coreTileStatuses(
  readings: Partial<Record<KpiSource, KpiReading | null>>,
  /** The stored figures from Analytics → Production KPIs (13 Nov 2026);
   *  missing → the built-in standard above. */
  kpis?: Partial<Record<KpiSource, { standard: number; stretch: number | null }>>,
): Record<CoreTileKey, TileKpiStatus> {
  const bySource = {} as Record<KpiSource, TileKpiStatus>;
  for (const source of Object.keys(SOURCE_STANDARD) as KpiSource[]) {
    const standard = kpis?.[source]?.standard ?? SOURCE_STANDARD[source];
    const stretch = kpis?.[source]?.stretch ?? null;
    const { unit, decimals, name } = SOURCE_UNIT[source];
    const r = readings[source];
    if (standard == null) {
      bySource[source] = { band: "neutral", label: `${name}: no standard agreed yet` };
      continue;
    }
    const rate = r?.rate != null && r.rate > 0 ? shown(r.rate, decimals) : null;
    const band = kpiBand(r ? { rate, activeMinutes: r.activeMinutes } : null, standard, MIN_ACTIVE_MINUTES, stretch);
    const vs = `${rate != null ? rate.toFixed(decimals) : "—"}${unit} vs ${standard}${unit}`;
    bySource[source] = band === "neutral"
      ? { band, label: `${name}: not enough data yet (needs ${MIN_ACTIVE_MINUTES} active minutes) — ${vs}` }
      : { band, label: `${BAND_WORDS[band]} — ${vs}` };
  }
  const out = {} as Record<CoreTileKey, TileKpiStatus>;
  for (const key of CORE_TILE_ORDER) {
    const source = TILE_KPI_SOURCE[key];
    out[key] = source ? bySource[source] : { band: "neutral", label: "No KPI yet for this station" };
  }
  return out;
}

/** Header classes per band (revised with Graeme, 2026-10-09: "I don't love
 *  these dark colours"): green is the brand Fresh Basil #7cb342 again, the
 *  "no KPI yet" colour is a calm light stone grey (not purple, and nothing
 *  like Today's Admin's slate-blue), yellow and stone carry dark text. */
export const BAND_HEADER_CLASS: Record<KpiBand, string> = {
  platinum: "bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]",
  green: "bg-[#7cb342]",
  // Yellow, not amber/orange: amber looked too like the Mac Cheese / Fried
  // Chicken headers.
  amber: "bg-yellow-400",
  red: "bg-rose-600",
  neutral: "bg-stone-300",
};

/** Progress bar per band — the SAME colour as the header, so a tile reads as
 *  one colour (Graeme: "all the bars are different colours… confusing"). */
export const BAND_BAR_CLASS: Record<KpiBand, string> = {
  platinum: "bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500",
  green: "bg-[#7cb342]",
  amber: "bg-yellow-400",
  red: "bg-rose-600",
  neutral: "bg-stone-400",
};

/** Icon chip per band, a light tint of the same colour. */
export const BAND_ICON_CLASS: Record<KpiBand, string> = {
  platinum: "bg-teal-50 text-teal-600",
  green: "bg-[#7cb342]/15 text-[#558b2f]",
  amber: "bg-yellow-100 text-yellow-700",
  red: "bg-rose-100 text-rose-600",
  neutral: "bg-stone-100 text-stone-500",
};

/** Header text colour per band — white, except dark on the light yellow and
 *  stone headers where white would be unreadable. */
export const BAND_TEXT_CLASS: Record<KpiBand, string> = {
  platinum: "text-white",
  green: "text-white",
  amber: "text-stone-900",
  red: "text-white",
  neutral: "text-stone-800",
};

/** Legend order and wording (dashboard). */
export const BAND_LEGEND: { band: KpiBand; label: string; hint: string }[] = [
  { band: "platinum", label: "Platinum", hint: "at stretch, or 10%+ ahead" },
  { band: "green", label: "Green", hint: "on standard" },
  { band: "amber", label: "Yellow", hint: "up to 10% under" },
  { band: "red", label: "Red", hint: "over 10% under" },
  { band: "neutral", label: "No KPI yet", hint: "or too early to tell" },
];

/** Today's prep score (GET /api/prep-kpi/today) — already banded 110 / 100 /
 *  90 like the run rate — as the Prepping For tile's colour (Graeme, 2 Dec
 *  2026: "if we now have the prep KPI in action, can we colour-code the prep
 *  panel based on that"). Neutral until there's a score. */
export interface PrepScoreReading {
  score: number | null;
  band: KpiBand;
  pending?: boolean;
  noScoreReason?: "mostly_help" | "no_shift" | null;
}

export function prepTileStatus(today: PrepScoreReading | null | undefined): TileKpiStatus {
  if (!today) return { band: "neutral", label: "Prep score: nobody on a prep shift yet today" };
  if (today.score == null) {
    const why = today.noScoreReason === "mostly_help" ? "most of the prep was done by other stations"
      : today.noScoreReason === "no_shift" ? "nobody on a prep shift" : "not enough prep yet";
    return { band: "neutral", label: `Prep score: not scored — ${why}` };
  }
  return { band: today.band, label: `${BAND_WORDS[today.band]} — prep ${today.score}% of a typical day${today.pending ? " (estimate)" : ""}` };
}
