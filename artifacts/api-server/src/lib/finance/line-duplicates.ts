// Possible duplicate transactions for a person to review (Graeme, 1 Dec 2026:
// "a manual upload of £200 for Best Pubs, then the Capital on Tap CSV brought
// in the same transaction and didn't recognise it ... it puts them together
// and asks us to confirm or split them out"). Pure, tested. Objective I.
//
// Only a pair from DIFFERENT sources is suggested: one added by hand (or
// brought in from QuickBooks) and one from a card statement. Two statement
// lines are never the same transaction — a statement can't bring a line in
// twice (re-uploads are de-duplicated), so a repeat like a second Facebook
// Ads charge three days later is a real second charge.
//
// Then: the same amount and currency, within 7 days, and the same supplier —
// the same supplier record, or the names match loosely or on their
// distinctive word ("Best Pubs" ↔ "Best Pubs - Soulbury"; never Best Pubs ↔
// Cakehead, though both were £200 that week). An exact odd amount (£755.10)
// within 3 days also counts without the name, as a hand-typed name can be
// misspelt ("Klayvio"). Nothing is merged without a person saying so.
import { distinctiveNameWord, merchantsLooselyMatch } from "./merchant-normalise";

/** Lines a person keyed in, or that came from QuickBooks rather than a statement. */
export const HAND_SOURCES = new Set(["manual", "qbo"]);

export interface DupLine {
  id: number;
  source: string;
  lineDate: string;
  authDate?: string | null;
  amount: string | number;
  currency: string;
  descriptor: string;
  merchant?: string | null;
  vendorId?: number | null;
  vendorName?: string | null;
  status: string;
}

export interface DupPair { handId: number; cardId: number; days: number; why: string }

const MAX_DAYS = 7;
const ODD_AMOUNT_DAYS = 3;

function dayGap(a: DupLine, b: DupLine): number {
  const ds = (l: DupLine) => [l.lineDate, l.authDate].filter((d): d is string => !!d).map((d) => Date.parse(`${d}T12:00:00Z`));
  let best = Infinity;
  for (const x of ds(a)) for (const y of ds(b)) best = Math.min(best, Math.abs(x - y) / 86_400_000);
  return Math.round(best);
}

function names(l: DupLine): string[] {
  return [l.vendorName, l.merchant, l.descriptor].filter((n): n is string => !!n && n.trim() !== "");
}

function sameSupplier(a: DupLine, b: DupLine): boolean {
  if (a.vendorId != null && a.vendorId === b.vendorId) return true;
  for (const x of names(a)) for (const y of names(b)) {
    if (merchantsLooselyMatch(x, y)) return true;
    const w = distinctiveNameWord(x);
    if (w && w === distinctiveNameWord(y)) return true;
  }
  return false;
}

const pence = (v: string | number) => Math.round(Number(v) * 100);

/** Pairs to ask about, best first; each line in at most one pair.
 *  `dismissed` holds "handId:cardId" pairs a person said are different. */
export function findDuplicatePairs(lines: readonly DupLine[], dismissed: ReadonlySet<string> = new Set()): DupPair[] {
  const live = lines.filter((l) => l.status !== "not_needed");
  const hand = live.filter((l) => HAND_SOURCES.has(l.source));
  const card = live.filter((l) => !HAND_SOURCES.has(l.source));
  const options: Array<DupPair & { score: number }> = [];
  for (const h of hand) {
    for (const c of card) {
      if (pence(h.amount) !== pence(c.amount) || h.currency !== c.currency) continue;
      if (dismissed.has(`${h.id}:${c.id}`)) continue;
      const days = dayGap(h, c);
      if (days > MAX_DAYS) continue;
      const supplier = sameSupplier(h, c);
      const odd = pence(h.amount) % 100 !== 0;
      if (!supplier && !(odd && days <= ODD_AMOUNT_DAYS)) continue;
      // Worded on the dates the rows show (the matching also uses the card's
      // authorisation date, which can be a day before it clears).
      const shown = dayGap({ ...h, authDate: null }, { ...c, authDate: null });
      const when = shown === 0 ? "the same day" : `${shown} day${shown === 1 ? "" : "s"} apart`;
      const why = supplier ? `Same supplier and amount, ${when}` : `Same exact amount, ${when} — check the supplier`;
      options.push({ handId: h.id, cardId: c.id, days, why, score: (supplier ? 100 : 0) - days });
    }
  }
  options.sort((a, b) => b.score - a.score || a.handId - b.handId);
  const used = new Set<number>();
  const out: DupPair[] = [];
  for (const o of options) {
    if (used.has(o.handId) || used.has(o.cardId)) continue;
    used.add(o.handId); used.add(o.cardId);
    out.push({ handId: o.handId, cardId: o.cardId, days: o.days, why: o.why });
  }
  return out;
}

const RANK: Record<string, number> = { open: 0, identified: 1, matched: 2, done: 3 };

/** The status a merged line takes: the further along of the two. */
export function mergedStatus(a: string, b: string): string {
  return (RANK[a] ?? 0) >= (RANK[b] ?? 0) ? a : b;
}
