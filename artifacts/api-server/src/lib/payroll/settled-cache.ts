// Keep Planday reads for settled dates (Graeme, 1 Dec 2026: "cache information
// that is very unlikely to change, like anything outside of the current or the
// last pay period ... punch clock hours don't change after they're approved").
//
// A date range ending before the last finished pay period began is SETTLED:
// its shifts are approved and nobody goes back to change them, so it's kept
// for 12 hours. Anything newer is kept for 3 minutes — long enough to make a
// reload or a period switch instant, short enough that an approval made in
// Planday shows almost straight away. In memory, per server: a deploy starts
// it empty, which is fine. In-flight reads are shared, so two loads at once
// make one set of Planday calls. Objective I.
import { londonDateString } from "../london-time";
import { previousPayPeriods, payPeriodFor } from "./period";

export const SETTLED_TTL_MS = 12 * 60 * 60_000;
export const RECENT_TTL_MS = 3 * 60_000;
const MAX_ENTRIES = 400;

/** The first day that isn't settled: the start of the last finished pay
 *  period. "2026-12-01" → "2026-10-25" (25 Oct – 24 Nov is the last one). */
export function settledBefore(today: string): string {
  return previousPayPeriods(today, 1)[0]?.from ?? payPeriodFor(today).from;
}

export function ttlFor(rangeTo: string, today: string): number {
  return rangeTo < settledBefore(today) ? SETTLED_TTL_MS : RECENT_TTL_MS;
}

const store = new Map<string, { at: number; ttl: number; value: Promise<unknown> }>();

/** `fetch()` once per `key` while fresh; a failed read is never kept. */
export function cachedRange<T>(key: string, rangeTo: string, fetch: () => Promise<T>, now = Date.now(), today = londonDateString()): Promise<T> {
  const hit = store.get(key);
  if (hit && now - hit.at < hit.ttl) return hit.value as Promise<T>;
  const value = fetch();
  store.set(key, { at: now, ttl: ttlFor(rangeTo, today), value });
  value.catch(() => { if (store.get(key)?.value === value) store.delete(key); });
  if (store.size > MAX_ENTRIES) {
    for (const [k, v] of store) if (now - v.at >= v.ttl) store.delete(k);
    while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value as string);
  }
  return value;
}

/** For tests. */
export function clearSettledCache(): void {
  store.clear();
}
