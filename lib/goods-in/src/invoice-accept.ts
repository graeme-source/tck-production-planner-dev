/**
 * "Accept the invoice's numbers" at goods-in (Graeme, 2 Dec 2026): "click a
 * button … it marks everything received as was on the invoice … if something
 * was missing from the invoice … mark it as not received". Pure, tested.
 *
 * The invoice check (api-server lib/goods-in-invoice.ts) gives each order
 * line a suggestion in the line's own unit: the invoiced amount, 0 for a line
 * that isn't on the invoice, or nothing for a line it couldn't read. Applying
 * it sets each line's decision and quantity; use-by dates, temperatures and
 * everything else are left for the team, as before.
 */
import type { LineDecision } from "./index";

export interface InvoiceSuggestion {
  lineId: number;
  name: string;
  /** What to mark received; 0 = not on the invoice; null = leave it. */
  suggestReceived: number | null;
  /** The invoice matches the order to within rounding: keep what was ordered
   *  (Brakes' 13 × 2.271 kg is 29.52 kg against 29.51 kg ordered). */
  matches?: boolean;
  ordered?: number;
}

export interface AcceptOutcome<T> {
  lines: T[];
  received: string[];
  missing: string[];
  /** Lines the invoice couldn't settle (unreadable, or not matched) — still to decide. */
  leftToDecide: string[];
}

export function acceptInvoiceNumbers<T extends { lineId: number; decision: LineDecision; quantityReceived: number }>(
  lines: readonly T[],
  suggestions: readonly InvoiceSuggestion[],
): AcceptOutcome<T> {
  const byLine = new Map(suggestions.map((s) => [s.lineId, s]));
  const received: string[] = [];
  const missing: string[] = [];
  const leftToDecide: string[] = [];
  const out = lines.map((l) => {
    const s = byLine.get(l.lineId);
    if (!s || s.suggestReceived == null || !Number.isFinite(s.suggestReceived)) {
      if (s) leftToDecide.push(s.name);
      return l;
    }
    if (s.suggestReceived <= 0) {
      missing.push(s.name);
      return { ...l, decision: "not_received" as LineDecision, quantityReceived: 0 };
    }
    received.push(s.name);
    const quantity = s.matches && s.ordered != null && s.ordered > 0 ? s.ordered : s.suggestReceived;
    return { ...l, decision: "received" as LineDecision, quantityReceived: quantity };
  });
  return { lines: out, received, missing, leftToDecide };
}
