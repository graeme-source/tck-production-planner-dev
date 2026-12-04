// The bonus calculator, one bonus per person (Graeme, 4 Dec 2026): "can we
// put everything that's in there into a bonus for a certain person? We can
// choose a profile that's on the people page … there's a selector at the top
// where I can change the person. It could be a completely different bonus
// structure." And: "it only goes back as far as October, and I want to do
// basically the whole year to date." Pure — where each person's figures are
// kept, and which months the page offers. Objective I.
//
// Everything that existed before this belongs to ONE person (the first bonus,
// set up before there was a selector). Graeme says once whose it is; that
// person keeps the original keys, so nothing already saved or locked moves.
// Anyone else gets keys of their own. A month's profit and any revenue
// override are the company's figures, so they stay shared — typed once.
import { addMonths } from "@workspace/revenue-targets";

/** founder_settings key holding the id of the person the first bonus is for. */
export const BONUS_FIRST_PERSON_KEY = "staff_bonus_first_person";
const SCHEME_KEY = "staff_bonus_scheme";
const MONTH_KEY_PREFIX = "staff_bonus_month:";

export type BonusPerson =
  /** The person the original bonus belongs to: the original keys. */
  | { kind: "first" }
  /** Anyone else, by their People id. */
  | { kind: "other"; id: number };

/**
 * Whose bonus a request is about. No person named = the first bonus (how the
 * page worked before the selector). Naming someone before Graeme has said
 * whose the first bonus is can't be answered — it might be theirs.
 */
export function resolveBonusPerson(
  asked: number | null,
  firstPersonId: number | null,
): { ok: true; person: BonusPerson } | { ok: false; error: string } {
  if (asked == null) return { ok: true, person: { kind: "first" } };
  if (firstPersonId == null) return { ok: false, error: "Say whose the existing bonus is first" };
  return { ok: true, person: asked === firstPersonId ? { kind: "first" } : { kind: "other", id: asked } };
}

export function schemeKey(person: BonusPerson): string {
  return person.kind === "first" ? SCHEME_KEY : `${SCHEME_KEY}:${person.id}`;
}

/** The month's shared figures (profit, revenue override) — and, for the
 *  first person, their lock, which has always lived in the same record. */
export function monthKey(month: string): string {
  return `${MONTH_KEY_PREFIX}${month}`;
}

/** Where another person's locked-in month is kept; null for the first
 *  person, whose lock is inside the month record. */
export function lockKey(person: BonusPerson, month: string): string | null {
  return person.kind === "first" ? null : `staff_bonus_lock:${person.id}:${month}`;
}

export function lockKeyPrefix(person: BonusPerson): string | null {
  return person.kind === "first" ? null : `staff_bonus_lock:${person.id}:`;
}

/**
 * The months the page offers: the whole year to date (from January), never
 * fewer than the two months before this one (so December's bonus is still
 * there in January), and three months ahead for planning.
 */
export function bonusMonths(thisMonth: string): string[] {
  const january = `${thisMonth.slice(0, 4)}-01`;
  const twoBack = addMonths(thisMonth, -2);
  const start = january < twoBack ? january : twoBack;
  const out: string[] = [];
  for (let m = start; m <= addMonths(thisMonth, 3); m = addMonths(m, 1)) out.push(m);
  return out;
}
