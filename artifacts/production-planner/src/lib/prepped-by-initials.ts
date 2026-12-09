/**
 * Who did a prep item, as initials badges ("GC") with the full name behind
 * them — the same badge Main Prep and Bases show beside a finished item
 * (their own copies predate this file; new screens use this one).
 * Objective G. Pure, tested alongside.
 */
export interface PreppedBy { initials: string; fullName: string }

/** "Graeme Carter" → "GC"; one name → its first letter; at most two letters. */
export function initialsOf(fullName: string): string {
  return fullName.trim().split(/\s+/).map(n => n[0] ?? "").join("").toUpperCase().slice(0, 2);
}

/** Each person once, in the order they first appear; unnamed ticks are left out. */
export function preppedBy(completions: ReadonlyArray<{ userName?: string | null }>): PreppedBy[] {
  const seen = new Set<string>();
  const out: PreppedBy[] = [];
  for (const c of completions) {
    const name = c.userName?.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ initials: initialsOf(name), fullName: name });
  }
  return out;
}
