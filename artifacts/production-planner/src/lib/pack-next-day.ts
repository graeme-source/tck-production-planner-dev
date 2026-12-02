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
