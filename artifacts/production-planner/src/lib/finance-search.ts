/**
 * Finance: ONE search, answered by where each thing lives (Graeme, 3 Dec
 * 2026: every section had its own search box and "I keep trying to search
 * for things and realising I'm in the wrong one… show me reliably where is
 * that invoice, or is it an outstanding transaction"). Objective I. Pure.
 *
 * Four places, always listed in the same order and always all four — an
 * empty one says so, which is what makes "it isn't there" trustworthy:
 *   outstanding  card transactions still waiting for their invoice
 *   inbox        to process: transactions that have their invoice, and
 *                invoices not posted yet
 *   completed    transactions marked done / no invoice needed
 *   library      every other invoice we hold (an Inbox invoice is listed
 *                under Inbox, not twice)
 */
export type FinancePlace = "outstanding" | "inbox" | "completed" | "library";
export const FINANCE_PLACES: readonly FinancePlace[] = ["outstanding", "inbox", "completed", "library"];

export interface SearchLine {
  id: number;
  status: string;
  lineDate: string;
  descriptor: string;
  merchant: string | null;
  amount: string;
  cardLast4: string | null;
  cardholder: string | null;
  vendorId: number | null;
  statusNote: string | null;
}

export interface SearchInvoice {
  id: number;
  supplierName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  fileName: string;
  notes: string | null;
  totalAmount: string | null;
  source?: "upload" | "transaction";
  lineId?: number | null;
  postedAt?: string | null;
  postedByName?: string | null;
}

export interface FinanceHit {
  key: string;
  place: FinancePlace;
  kind: "transaction" | "invoice";
  id: number;
  title: string;
  date: string | null;
  amount: string | null;
  /** Its state in plain words. */
  status: string;
}

/** Too short to search: one letter matches nearly everything. */
export const MIN_SEARCH_LENGTH = 2;
export const searchReady = (q: string) => q.trim().length >= MIN_SEARCH_LENGTH;

const has = (q: string) => (v: string | number | null | undefined) => v != null && String(v).toLowerCase().includes(q);

export function lineMatches(line: SearchLine, vendorName: string | null | undefined, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [line.descriptor, line.merchant, vendorName, line.cardholder, line.cardLast4, line.statusNote, line.amount, line.lineDate].some(has(q));
}

export function invoiceMatches(inv: SearchInvoice, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [inv.supplierName, inv.invoiceNumber, inv.fileName, inv.notes, inv.totalAmount].some(has(q));
}

/** Where a transaction lives, from its status. */
export function placeOfLine(status: string): Exclude<FinancePlace, "library"> {
  if (status === "matched") return "inbox";
  if (status === "done" || status === "not_needed") return "completed";
  return "outstanding";
}

function lineStatus(status: string): string {
  if (status === "matched") return "Has its invoice — not posted yet";
  if (status === "done") return "Done";
  if (status === "not_needed") return "No invoice needed";
  return "Waiting for its invoice";
}

function libraryStatus(inv: SearchInvoice): string {
  if (inv.source === "transaction") return "Filed with its card transaction";
  if (inv.postedAt) return `Posted${inv.postedByName ? ` by ${inv.postedByName}` : ""}`;
  if (inv.lineId) return "Attached to a card transaction — not marked as posted";
  return "Not marked as posted";
}

const invoiceTitle = (inv: SearchInvoice) => inv.supplierName ?? inv.fileName;

export function groupFinanceSearch(a: {
  query: string;
  lines: readonly SearchLine[];
  vendorNames: Readonly<Record<number, string | undefined>>;
  /** Invoices in the Inbox (not posted yet). */
  inboxInvoices: readonly SearchInvoice[];
  /** The library's own answer for this query (the server searches it). */
  libraryInvoices: readonly SearchInvoice[];
}): Record<FinancePlace, FinanceHit[]> {
  const out: Record<FinancePlace, FinanceHit[]> = { outstanding: [], inbox: [], completed: [], library: [] };
  if (!searchReady(a.query)) return out;

  const lines = a.lines
    .filter(l => lineMatches(l, l.vendorId != null ? a.vendorNames[l.vendorId] : null, a.query))
    .sort((x, y) => y.lineDate.localeCompare(x.lineDate) || y.id - x.id);
  for (const l of lines) {
    const place = placeOfLine(l.status);
    out[place].push({
      key: `line-${l.id}`, place, kind: "transaction", id: l.id,
      title: (l.vendorId != null ? a.vendorNames[l.vendorId] : null) ?? l.merchant ?? l.descriptor,
      date: l.lineDate, amount: l.amount, status: lineStatus(l.status),
    });
  }

  const inInbox = new Set<number>();
  for (const inv of a.inboxInvoices) {
    inInbox.add(inv.id);
    if (!invoiceMatches(inv, a.query)) continue;
    out.inbox.push({
      key: `inv-${inv.id}`, place: "inbox", kind: "invoice", id: inv.id,
      title: invoiceTitle(inv), date: inv.invoiceDate, amount: inv.totalAmount, status: "Invoice — not posted yet",
    });
  }

  for (const inv of a.libraryInvoices) {
    if (inInbox.has(inv.id)) continue;
    out.library.push({
      key: `inv-${inv.id}`, place: "library", kind: "invoice", id: inv.id,
      title: invoiceTitle(inv), date: inv.invoiceDate, amount: inv.totalAmount, status: libraryStatus(inv),
    });
  }
  return out;
}

/** Where a result opens: the section it lives in, showing just the matches. */
export function financeHitHref(hit: FinanceHit, query: string): string {
  const p = new URLSearchParams({ find: query.trim() });
  if (hit.place === "outstanding") { p.set("line", String(hit.id)); return `/finance/invoices?${p}`; }
  if (hit.place === "library") { p.set("view", "library"); p.set("invoice", String(hit.id)); return `/finance/invoices?${p}`; }
  if (hit.place === "completed") p.set("view", "completed");
  return `/finance?${p}`;
}

/** What a Finance section was asked to show, from its address. */
export function parseFinanceFind(search: string): { find: string; view: string | null; line: number | null; invoice: number | null } {
  const p = new URLSearchParams(search);
  const num = (k: string) => { const n = Number(p.get(k)); return p.get(k) && Number.isInteger(n) && n > 0 ? n : null; };
  return { find: (p.get("find") ?? "").trim(), view: p.get("view"), line: num("line"), invoice: num("invoice") };
}
