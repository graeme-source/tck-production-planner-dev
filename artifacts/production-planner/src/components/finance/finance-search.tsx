/**
 * The one Finance search bar and its answer (Graeme, 3 Dec 2026): type once,
 * and every place is listed under its own heading — including the ones with
 * nothing in, so "it isn't there" can be trusted. Tapping a result opens the
 * section it lives in, showing just the matches. The grouping rule is
 * lib/finance-search.ts. Objective I.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowRight, Loader2, Search as SearchIcon, XCircle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useInvoiceQueue } from "@/pages/finance-invoice-queue";
import { inboxEntries } from "@/lib/finance-inbox";
import {
  FINANCE_PLACES, financeHitHref, groupFinanceSearch, parseFinanceFind, searchReady,
  type FinanceHit, type FinancePlace, type SearchInvoice, type SearchLine,
} from "@/lib/finance-search";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const SHOWN_PER_PLACE = 25;

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { credentials: "include" });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json() as Promise<T>;
}

const PLACES: Record<FinancePlace, { title: string; what: string; none: string; opens: string; href: string }> = {
  outstanding: {
    title: "Outstanding transactions", what: "Card payments still waiting for their invoice",
    none: "No outstanding transaction matches.", opens: "Invoices → Outstanding transactions", href: "/finance/invoices",
  },
  inbox: {
    title: "Inbox", what: "To process: not posted yet",
    none: "Nothing in the Inbox matches.", opens: "Inbox", href: "/finance",
  },
  completed: {
    title: "Completed transactions", what: "Card payments marked done or needing no invoice",
    none: "No completed transaction matches.", opens: "Inbox → Completed", href: "/finance?view=completed",
  },
  library: {
    title: "Invoice library", what: "Every other invoice we hold, all years",
    none: "No invoice in the library matches.", opens: "Invoices → All invoices", href: "/finance/invoices?view=library",
  },
};

const fmtDate = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "No date");
const fmtMoney = (v: string | null) => (v == null || v === "" || !Number.isFinite(Number(v)) ? "" : `£${Number(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export function FinanceSearchBar({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="relative">
      <SearchIcon className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground pointer-events-none" />
      <Input value={value} onChange={e => onChange(e.target.value)}
        placeholder="Search all of Finance — supplier, amount, invoice number, card…"
        aria-label="Search all of Finance"
        className="pl-12 pr-10 h-14 text-base bg-white dark:bg-card border-2 border-primary/40 shadow-sm focus-visible:border-primary" />
      {value && (
        <button onClick={() => onChange("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label="Clear search">
          <XCircle className="h-5 w-5" />
        </button>
      )}
    </div>
  );
}

/** The grouped answer. `onOpen` runs as a result is tapped (clears the bar). */
export function FinanceSearchResults({ query, onOpen }: { query: string; onOpen: () => void }) {
  const q = useDebouncedValue(query.trim(), 250);
  const ready = searchReady(q);
  const lines = useQuery<{ lines: SearchLine[]; vendors: Record<number, { name: string }> }>({
    queryKey: ["/api/finance/lines"], queryFn: () => getJson("/api/finance/lines"),
  });
  const inbox = useInvoiceQueue();
  const libraryQs = new URLSearchParams({ q }).toString();
  const library = useQuery<{ invoices: SearchInvoice[] }>({
    queryKey: ["/api/finance/invoices", libraryQs],
    queryFn: () => getJson(`/api/finance/invoices?${libraryQs}`),
    enabled: ready,
  });

  if (!searchReady(query)) {
    return <p className="text-sm text-muted-foreground px-1">Type at least two letters or numbers to search every part of Finance.</p>;
  }
  const loading = lines.isLoading || inbox.isLoading || library.isLoading || q !== query.trim();
  const failed = lines.isError || inbox.isError || library.isError;
  const vendorNames = Object.fromEntries(Object.entries(lines.data?.vendors ?? {}).map(([id, v]) => [id, v?.name])) as Record<number, string | undefined>;
  const groups = groupFinanceSearch({
    query: q,
    lines: lines.data?.lines ?? [],
    vendorNames,
    inboxInvoices: inboxEntries(inbox.data).map(e => e.invoice as unknown as SearchInvoice),
    libraryInvoices: library.data?.invoices ?? [],
  });
  const total = FINANCE_PLACES.reduce((s, p) => s + groups[p].length, 0);

  return (
    <div className="space-y-4" aria-live="polite">
      <p className="text-sm px-1">
        {loading
          ? <span className="inline-flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Searching every part of Finance…</span>
          : <><span className="font-semibold">{total === 0 ? "Nothing found" : `${total} found`}</span> for "{q}" — looked in all four places below. Tap one to go to where it lives.</>}
      </p>
      {failed && <p className="text-sm text-red-600 px-1">Part of the search couldn't be loaded, so a place below may be incomplete. Try again in a moment.</p>}
      {FINANCE_PLACES.map(place => {
        const info = PLACES[place];
        const hits = groups[place];
        return (
          <section key={place} className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
            <header className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 bg-secondary/40">
              <h3 className="text-base font-bold">{info.title}</h3>
              <span className="rounded-full bg-background px-2 py-0.5 text-xs font-semibold tabular-nums">{loading ? "…" : hits.length}</span>
              <span className="text-xs text-muted-foreground">{info.what}</span>
            </header>
            {!loading && hits.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">{info.none}</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {hits.slice(0, SHOWN_PER_PLACE).map(hit => <ResultRow key={hit.key} hit={hit} query={q} opens={info.opens} onOpen={onOpen} />)}
                {hits.length > SHOWN_PER_PLACE && (
                  <li className="px-4 py-3 text-sm text-muted-foreground">
                    and {hits.length - SHOWN_PER_PLACE} more —{" "}
                    <Link href={`${info.href}${info.href.includes("?") ? "&" : "?"}find=${encodeURIComponent(q)}`} onClick={onOpen} className="font-semibold text-primary underline">see them all in {info.opens}</Link>
                  </li>
                )}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function ResultRow({ hit, query, opens, onOpen }: { hit: FinanceHit; query: string; opens: string; onOpen: () => void }) {
  return (
    <li>
      <Link href={financeHitHref(hit, query)} onClick={onOpen}
        className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-secondary/40 transition-colors">
        <div className="flex-1 min-w-[200px]">
          <p className="font-semibold">{hit.title}</p>
          <p className="text-xs text-muted-foreground">
            {hit.kind === "invoice" ? "Invoice" : "Card transaction"} · {fmtDate(hit.date)} · <span className="text-foreground">{hit.status}</span>
          </p>
        </div>
        <span className="font-semibold tabular-nums">{fmtMoney(hit.amount)}</span>
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary whitespace-nowrap">Open in {opens} <ArrowRight className="h-3.5 w-3.5" /></span>
      </Link>
    </li>
  );
}

/** What a Finance section was asked to show (its address), and a way to drop it. */
export function useFinanceFind() {
  const [location, navigate] = useLocation();
  const asked = parseFinanceFind(useSearch());
  return { ...asked, clear: () => navigate(location, { replace: true }) };
}

/** Shown in a section in place of its old search box: what it's narrowed to. */
export function FindChip({ find, onClear }: { find: string; onClear: () => void }) {
  if (!find) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border-2 border-primary/40 bg-primary/5 px-4 py-2.5 text-sm">
      <SearchIcon className="h-4 w-4 text-primary shrink-0" />
      <span>Showing only what matches <span className="font-semibold">"{find}"</span> here.</span>
      <button onClick={onClear} className="ml-auto font-semibold text-primary underline">Show everything</button>
    </div>
  );
}
