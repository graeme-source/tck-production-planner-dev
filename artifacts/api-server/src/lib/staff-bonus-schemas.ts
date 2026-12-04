// The bonus calculator's request shapes (routes/staff-bonus.ts), kept apart
// from the route so they can be tested without a database. Objective I.
import { z } from "zod";
import { isMonthKey } from "@workspace/revenue-targets";

export const SchemeBody = z.object({
  atMinimum: z.number().min(0).max(100_000),
  atStretch: z.number().min(0).max(100_000),
  curve: z.number().min(0.1).max(5),
  step: z.number().min(0).max(10_000_000),
  perStep: z.number().min(0).max(100_000),
  maxBonus: z.number().min(0).max(100_000),
  profitFloorPct: z.number().min(0).max(100),
  employerNiPct: z.number().min(0).max(100),
  /** Top the curve out at the best month so far (absent = on). */
  useBestMonth: z.boolean().optional(),
  /** Fixed extra for reaching the best month so far (absent = £200). */
  recordBonus: z.number().min(0).max(100_000).optional(),
}).strict();

/**
 * "Fix the bonus and lock it in" (Graeme, 29 Nov 2026): what was decided for
 * a finished month — the figures, targets and scheme as they stood and what
 * it paid. It never changes after that, even when QuickBooks or refunds move
 * the month's figures; the page shows the latest beside it ("actual profit
 * is this, but we paid this").
 */
export const LockBody = z.object({
  revenue: z.number().finite(),
  profit: z.number().finite(),
  /** Where the profit came from when it was locked. */
  profitSource: z.enum(["quickbooks", "typed"]),
  minimum: z.number().finite().min(0),
  stretch: z.number().finite().min(0),
  curveTop: z.number().finite().min(0),
  bestMonth: z.object({ month: z.string().refine(isMonthKey), revenue: z.number().finite() }).nullable(),
  /** The curve carries on past a record that topped it: "curve" up to the
   *  most it pays (2 Dec 2026), "curve-to-stretch" on to the stretch target
   *  (4 Dec 2026). Absent on earlier locks, which keep the extra per step. */
  pastRecord: z.enum(["curve", "curve-to-stretch", "bonus"]).optional(),
  scheme: SchemeBody,
  revenueBonus: z.number().finite().min(0),
  paid: z.number().finite().min(0),
  cost: z.number().finite().min(0),
}).strict();
export type BonusLock = z.infer<typeof LockBody> & { lockedAt: string };
