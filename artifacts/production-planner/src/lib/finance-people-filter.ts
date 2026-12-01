/**
 * Filter Outstanding transactions by the person whose card it was (Graeme,
 * 1 Dec 2026: "only show me things that have Graeme Carter on there or Lorna
 * Brown"). Nobody ticked = everyone.
 *
 * A card goes by its most recent cardholder name: older statement exports
 * said "Graeme", newer ones "Graeme Carter", on the same cards — so a person
 * is listed once, under their current name. A line with no card keeps its own
 * name. Objective I.
 */

export interface PersonLine { cardholder: string | null; cardLast4?: string | null; lineDate: string }

/** card → the name on its most recent transaction. */
export function latestNameByCard(lines: readonly PersonLine[]): Map<string, string> {
  const best = new Map<string, { name: string; date: string }>();
  for (const l of lines) {
    const card = l.cardLast4?.trim();
    const name = l.cardholder?.trim();
    if (!card || !name) continue;
    const cur = best.get(card);
    if (!cur || l.lineDate > cur.date) best.set(card, { name, date: l.lineDate });
  }
  return new Map([...best].map(([card, v]) => [card, v.name]));
}

/** The person a transaction belongs to, as the filter lists them. */
export function personOf(line: PersonLine, byCard: Map<string, string>): string | null {
  const card = line.cardLast4?.trim();
  return (card ? byCard.get(card) : undefined) ?? line.cardholder?.trim() ?? null;
}

/** The people on these transactions, A–Z, with how many each. */
export function cardholderOptions(lines: readonly PersonLine[], byCard: Map<string, string> = latestNameByCard(lines)): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const name = personOf(l, byCard);
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}

export function matchesPeople(person: string | null, people: readonly string[]): boolean {
  if (people.length === 0) return true;
  return person != null && people.includes(person);
}

/** Who the filter starts on: the signed-in person's own card (Graeme, 1 Dec
 *  2026: "default to looking at the user who's logged in"). Their planner
 *  name matches a card's name in full ("Lorna Brown"), or a one-word card
 *  name is their first name ("Lauren" ↔ Lauren Carter). Sharing a first name
 *  alone isn't a match ("Graeme Accounts" ≠ Graeme Carter). No match, or more
 *  than one = everyone. */
export function defaultPeopleFor(userName: string | null | undefined, options: ReadonlyArray<{ name: string }>): string[] {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const me = norm(userName ?? "");
  if (!me) return [];
  const full = options.filter((o) => norm(o.name) === me);
  if (full.length === 1) return [full[0].name];
  const first = me.split(" ")[0];
  const byFirst = options.filter((o) => !norm(o.name).includes(" ") && norm(o.name) === first);
  return byFirst.length === 1 ? [byFirst[0].name] : [];
}
