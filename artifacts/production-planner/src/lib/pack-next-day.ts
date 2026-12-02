/**
 * The pack report's next-day page (Graeme, 2 Dec 2026: "click the right-hand
 * arrow and it will slide to tomorrow … foresee whether I'm going to run out
 * of something then"). Objective C. Pure.
 *
 * For each recipe, the same five columns as today's, a day on:
 *   have     what will be in the fridge when the next despatch day starts:
 *            fridge now + still to wrap today − left to dispatch today.
 *            Unclamped — a shortfall today is orders still to send, so it
 *            carries into tomorrow as a negative.
 *   need     the next despatch day's orders so far.
 *   surplus  have − need, coloured like today's (short / within 10 / fine).
 *   cover    have + the next day's planned packs − need: whether even the
 *            next day's make covers its pack (the production columns' colour).
 */
export type PackTone = "ok" | "warn" | "bad";

export interface NextDayInputs {
  /** Fridge now (or the Shopify on-hand for freezer lines). */
  stockNow: number;
  /** Packs wrapping still has to push in today. */
  stillToWrapToday: number;
  /** Today's orders still to go out. */
  leftToDispatchToday: number;
  /** The next despatch day's orders so far. */
  nextDispatch: number;
  /** The next day's plan, in 2-packs (0 when it isn't on the plan). */
  nextPlannedPacks: number;
}

export interface NextDayStock {
  have: number;
  need: number;
  surplus: number;
  tone: PackTone;
  cover: number;
  prodTone: PackTone;
}

export const toneFor = (n: number): PackTone => (n < 0 ? "bad" : n <= 10 ? "warn" : "ok");

export function nextDayStock(i: NextDayInputs): NextDayStock {
  const have = Math.round(i.stockNow + i.stillToWrapToday - i.leftToDispatchToday);
  const need = Math.round(i.nextDispatch);
  const surplus = have - need;
  const cover = surplus + Math.round(i.nextPlannedPacks);
  return { have, need, surplus, tone: toneFor(surplus), cover, prodTone: toneFor(cover) };
}

export interface DayProduction {
  /** 2-packs going into the fridge. */
  packs: number;
  /** Batches (calzones) or packs (mac), as the plan stores them. */
  target: number;
  bags: number;
  /** No plan for that day yet: what Create Plan would suggest (DPT split). */
  forecast: boolean;
}

/**
 * What a recipe's production is on a later day (Graeme, 2 Dec 2026: "we may
 * or may not have production numbers, but we can predict what we might make
 * — based on a production plan calculation and DPT settings"). The plan's
 * item when that day has a plan; when it has NO plan yet, the batches Create
 * Plan would suggest for it (the DPT split of the day's batches), marked
 * forecast. A day that has a plan without this recipe makes none of it.
 */
export function dayProduction(
  plan: { exists: boolean; item: { batchesTarget: number; eightPackBagCount?: number | null } | null; packsOf: (batches: number, bags: number) => number },
  suggestion: { suggestedBatches?: number | null; packsPerBatch: number } | null,
): DayProduction | null {
  if (plan.exists) {
    if (!plan.item) return null;
    const bags = plan.item.eightPackBagCount ?? 0;
    return { packs: plan.packsOf(plan.item.batchesTarget, bags), target: plan.item.batchesTarget, bags, forecast: false };
  }
  const sb = suggestion?.suggestedBatches ?? 0;
  if (!(sb > 0) || !suggestion) return null;
  return { packs: Math.round(sb * suggestion.packsPerBatch), target: sb, bags: 0, forecast: true };
}
