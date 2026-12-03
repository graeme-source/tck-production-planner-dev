// ── Big-week packaging check: "why is this still listed?" ──────────────────
//
// The warning is a sentence and a list of names (Graeme, 3 Dec 2026). The
// same day: "The warning for small courier boxes is still coming up, but
// we've just received a … order, and we've also got another one coming
// tomorrow. Should that still be warning us? Do we still not have enough?"
// — so each name can be opened to show the sums it was listed on, in two or
// three short lines, hidden until asked for. The figures are the server's
// (GET /api/despatch-packaging/forecast); this only words them. Pure.
// Objective C.

export interface PackagingWhyItem {
  /** Worked-out stock on the shelf now. */
  stock: number | null;
  /** Needed by the next 7 days' orders. */
  need: number;
  /** On order and due inside the 7 days. */
  inboundDue: number;
  /** Everything on order, whenever it's due. */
  onOrder: number;
  basis: { countedOn: string } | null;
}

const n = (v: number) => Math.round(v).toLocaleString("en-GB");

/** The sums behind a listed item, a line each. `day` words a date ("Tue 24 Nov"). */
export function packagingWhy(i: PackagingWhyItem, day: (iso: string) => string): string[] {
  const stock = Math.max(0, i.stock ?? 0);
  const arriving = Math.max(0, i.inboundDue);
  const have = stock + arriving;
  const lines = [
    `About ${n(stock)} on the shelf${arriving > 0 ? ` + ${n(arriving)} arriving in the next 7 days = ${n(have)}` : ""}. The next 7 days' orders need about ${n(i.need)}.`,
  ];
  if (have >= i.need) lines.push("That is enough in total, but it runs out before the delivery arrives.");
  const later = Math.max(0, i.onOrder - arriving);
  if (later > 0) lines.push(`${n(later)} more is on order, due after the 7 days.`);
  if (i.basis) lines.push(`The shelf figure is worked out from the count on ${day(i.basis.countedOn)}, not counted since. If it looks wrong, count it and this updates.`);
  return lines;
}
