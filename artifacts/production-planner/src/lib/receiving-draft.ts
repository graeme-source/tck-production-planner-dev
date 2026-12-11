/**
 * What's been typed into a delivery being checked in, kept on the device as
 * it's typed (Graeme, 11 Dec 2026; Objective D). If the page is reloaded, the
 * iPad throws the tab away, or the PIN pad sends you to the dashboard, opening
 * the same delivery again puts it all back.
 *
 * Only what a person enters is kept — quantities, use-by dates, the
 * received/not-received decision, shelf-life and damage choices, temperatures,
 * checks and notes. Everything else comes fresh from the order, so a line that
 * has changed or gone since is never resurrected. Photos can't be kept (they
 * are files in memory) and have to be taken again.
 *
 * A draft belongs to one order and lasts a day.
 */
export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const KEY = (orderId: number) => `tck_receiving_draft_${orderId}`;

const LINE_FIELDS = ["quantityReceived", "useByDate", "useByIsAuto", "decision", "shelfLifeAccepted", "shelfLifeRejectedUseBy", "damage"] as const;
type LineField = (typeof LINE_FIELDS)[number];

export interface ReceivingDraft<L extends { lineId: number }, C> {
  savedAt: number;
  lines: Array<{ lineId: number } & Partial<Pick<L, Extract<LineField, keyof L>>>>;
  chilledTemp: string;
  frozenTemp: string;
  notes: string;
  checkResults: C[];
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function saveReceivingDraft<L extends { lineId: number }, C>(storage: StorageLike, orderId: number, draft: Omit<ReceivingDraft<L, C>, "savedAt" | "lines"> & { lines: readonly L[] }, now: number): void {
  const lines = draft.lines.map(l => {
    const kept: Record<string, unknown> = { lineId: l.lineId };
    for (const f of LINE_FIELDS) if (f in l) kept[f] = (l as Record<string, unknown>)[f];
    return kept;
  });
  try { storage.setItem(KEY(orderId), JSON.stringify({ ...draft, lines, savedAt: now })); } catch { /* storage full or private mode */ }
}

export function loadReceivingDraft<L extends { lineId: number }, C>(storage: StorageLike, orderId: number, now: number): ReceivingDraft<L, C> | null {
  try {
    const raw = storage.getItem(KEY(orderId));
    if (!raw) return null;
    const d = JSON.parse(raw) as ReceivingDraft<L, C>;
    if (!d || typeof d.savedAt !== "number" || !Array.isArray(d.lines) || now - d.savedAt > DRAFT_MAX_AGE_MS) {
      storage.removeItem(KEY(orderId));
      return null;
    }
    return d;
  } catch { return null; }
}

export function clearReceivingDraft(storage: StorageLike, orderId: number): void {
  try { storage.removeItem(KEY(orderId)); } catch { /* nothing to clear */ }
}

/** Fresh lines from the order, with the typed values put back on the lines
 *  that are still there. A line already reported (read-only) keeps the
 *  order's own values. */
export function applyDraftLines<L extends { lineId: number }>(fresh: readonly L[], draft: Pick<ReceivingDraft<L, unknown>, "lines">, isLocked: (line: L) => boolean = () => false): L[] {
  const byId = new Map(draft.lines.map(l => [l.lineId, l]));
  return fresh.map(line => {
    const typed = byId.get(line.lineId);
    return typed && !isLocked(line) ? { ...line, ...typed } : line;
  });
}

/** The same for the checks: only checks that still exist. */
export function applyDraftChecks<C extends { checkConfigId: number }>(fresh: readonly C[], draft: readonly C[]): C[] {
  const byId = new Map(draft.map(c => [c.checkConfigId, c]));
  return fresh.map(c => byId.get(c.checkConfigId) ?? c);
}
