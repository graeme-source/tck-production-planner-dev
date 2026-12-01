/**
 * The day's calzone batch ceiling — ONE rule for Create Plan's
 * schedule-capacity and Case Orders' schedule suggestion, so the two can't
 * drift (#305, Jane Miles; approved by Graeme 2026-10-22).
 *
 *  - The ceiling IS the DPT "Total Daily Batches" figure
 *    (app_settings.total_daily_batches), whoever is on tomorrow's rota.
 *    Dough mixing is no longer the limit: the mixer has gone and the dough
 *    sheeter does the mixing, so a day without a Dough Prep person is no
 *    longer capped at 80 (Graeme, 1 Dec 2026). The old
 *    capacity_batches_without_dough_prep setting is no longer read.
 *  - DPT not set (0 / blank): falls back to the old full-team setting
 *    (capacity_batches_with_dough_prep, default 110) so nothing collapses
 *    to zero.
 *
 * `withoutDoughPrep` stays in the shape so the callers and the screens that
 * still say who's on dough prep keep working; it now equals the DPT figure.
 */
export interface BatchCeilingSettings {
  /** app_settings.total_daily_batches — 0 when not set. */
  dptDailyBatches: number;
  /** capacity_batches_with_dough_prep — only used when DPT isn't set. */
  legacyWithDoughPrep: number;
}

export interface BatchCeilings {
  withDoughPrep: number;
  withoutDoughPrep: number;
}

const positive = (n: number): number | null => (Number.isFinite(n) && n > 0 ? Math.round(n) : null);

export function batchCeilings(s: BatchCeilingSettings): BatchCeilings {
  const dpt = positive(s.dptDailyBatches) ?? positive(s.legacyWithDoughPrep) ?? 110;
  return { withDoughPrep: dpt, withoutDoughPrep: dpt };
}

/** The ceiling for one day — the same with or without a Dough Prep person. */
export function batchCeilingFor(_hasDoughPrep: boolean, s: BatchCeilingSettings): number {
  return batchCeilings(s).withDoughPrep;
}
