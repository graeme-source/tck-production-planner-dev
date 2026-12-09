/**
 * Bulk order changes — Dispatches → Bulk order changes (Graeme, 9 Dec 2026).
 * Find unsent orders with filters (postcode, product, tag, subscription,
 * delivery and order dates), tick the ones you want, then either change
 * their delivery date with an email, or email them only. Newest orders first,
 * like Numbers → Every order; can be sorted by delivery date instead, which
 * groups the list by delivery day. Managers and admins. Objective C.
 */
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowUpDown, CalendarDays, Loader2, Lock, Mail, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { WhatsThis } from "@/components/whats-this";
import { cn } from "@/lib/utils";
import { FIRST_DIR, NO_FILTERS, filterChips, shortDate, useBulkOrders, type BulkAction, type BulkOrderRow, type Filters, type Sort, type SortKey } from "@/components/bulk-orders/api";
import { FiltersPanel } from "@/components/bulk-orders/filters-panel";
import { ChangeDialog, type Draft } from "@/components/bulk-orders/change-dialog";
import { BulkHistory } from "@/components/bulk-orders/history";

/** A steady colour per delivery day, so the same day reads the same down the list. */
const DAY_COLOURS = [
  "bg-sky-100 text-sky-900 border-sky-300", "bg-amber-100 text-amber-900 border-amber-300", "bg-emerald-100 text-emerald-900 border-emerald-300",
  "bg-violet-100 text-violet-900 border-violet-300", "bg-rose-100 text-rose-900 border-rose-300", "bg-teal-100 text-teal-900 border-teal-300",
];

function DeliveryPill({ row, colour }: { row: BulkOrderRow; colour: string }) {
  if (!row.deliveryDate) return <span className="inline-block px-2 py-0.5 rounded-md border text-xs font-semibold bg-muted text-muted-foreground">No date</span>;
  return (
    <span className={cn("inline-block px-2 py-0.5 rounded-md border text-xs font-bold whitespace-nowrap", colour)} title={row.dateSource === "checkout" ? "Booked at checkout, not tagged yet" : undefined}>
      {shortDate(row.deliveryDate)}{row.dateSource === "checkout" ? " *" : ""}
    </span>
  );
}

/** The row's columns from tablet up — the headings use the same, so they line up. */
const ROW_GRID = "sm:grid-cols-[minmax(9rem,14rem)_minmax(11rem,14rem)_1fr]";

function SortHeading({ label, k, sort, onSort }: { label: string; k: SortKey; sort: Sort; onSort: (k: SortKey) => void }) {
  const on = sort.key === k;
  const Icon = !on ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button type="button" onClick={() => onSort(k)} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className={cn("inline-flex items-center gap-1 uppercase tracking-wide font-bold text-left hover:text-foreground", on && "text-primary")}>
      {label} <Icon className="w-3.5 h-3.5" />
    </button>
  );
}

const orderedLabel = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }).format(new Date(iso));

export default function BulkOrderChanges() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"orders" | "history">("orders");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState<Sort>({ key: "ordered", dir: "desc" });
  // Tap a heading to sort by it; tap it again to turn it round.
  const sortBy = (key: SortKey) => setSort(cur => (cur.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: FIRST_DIR[key] }));
  const [panel, setPanel] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [action, setAction] = useState<BulkAction | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<BulkAction, Draft>>>({});
  const { data, isLoading, isFetching, error, refetch } = useBulkOrders(filters, sort);

  const orders = data?.orders ?? [];
  const chips = filterChips(filters);
  const chosen = useMemo(() => orders.filter(o => picked.has(o.id)), [orders, picked]);
  const allPicked = orders.length > 0 && chosen.length === orders.length;
  const colourOf = useMemo(() => {
    const days = [...new Set(orders.map(o => o.deliveryDate).filter(Boolean) as string[])].sort();
    return (d: string | null) => (d ? DAY_COLOURS[days.indexOf(d) % DAY_COLOURS.length] : "");
  }, [orders]);

  const applyFilters = (f: Filters) => { setFilters(f); setPicked(new Set()); };
  const toggle = (id: number) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleMany = (ids: number[], on: boolean) => setPicked(p => { const n = new Set(p); for (const id of ids) { if (on) n.add(id); else n.delete(id); } return n; });

  const draftFor = (a: BulkAction): Draft => drafts[a] ?? (a === "email_only"
    ? { toDate: "", sendEmail: true, subject: data?.defaults.emailOnlySubject ?? "", body: data?.defaults.emailOnlyBody ?? "" }
    : { toDate: "", sendEmail: true, subject: data?.defaults.subject ?? "", body: data?.defaults.body ?? "" });

  // Sorted by delivery: one group per delivery day, each with its own "select the day".
  const groups = useMemo(() => {
    if (sort.key !== "delivery") return [{ key: "all", label: null as string | null, rows: orders }];
    const out: Array<{ key: string; label: string | null; rows: BulkOrderRow[] }> = [];
    for (const o of orders) {
      const key = o.deliveryDate ?? "none";
      const last = out[out.length - 1];
      if (last && last.key === key) last.rows.push(o);
      else out.push({ key, label: o.deliveryDate ? shortDate(o.deliveryDate) : "No delivery date", rows: [o] });
    }
    return out;
  }, [orders, sort]);

  return (
    <div className="p-4 md:p-6 space-y-4 w-full pb-28">
      <PageHeader title="Bulk order changes" description="Find orders, tick them, then change their delivery date or email the customers — all at once." />

      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex gap-2">
          {([["orders", "Orders"], ["history", "What's been done"]] as const).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={cn("h-11 px-4 rounded-xl border-2 text-sm font-bold", tab === k ? "bg-primary/5 border-primary text-primary" : "bg-card border-border")}>
              {label}
            </button>
          ))}
        </div>
        <WhatsThis explainer="bulk-order-changes" className="ml-auto" />
      </div>

      {tab === "history" ? <BulkHistory /> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" className="h-11" onClick={() => setPanel(true)}>
              <SlidersHorizontal className="w-4 h-4 mr-2" /> Filters{chips.length ? ` (${chips.length})` : ""}
            </Button>
            {chips.map(c => (
              <span key={c.key} className="inline-flex items-center gap-1 h-9 pl-3 pr-1 rounded-full border-2 border-primary/40 bg-primary/5 text-sm font-semibold">
                {c.label}
                <button type="button" aria-label={`Remove ${c.label}`} onClick={() => applyFilters({ ...filters, ...c.clear })} className="w-7 h-7 inline-flex items-center justify-center rounded-full hover:bg-primary/10">
                  <X className="w-4 h-4" />
                </button>
              </span>
            ))}
            {chips.length > 1 && <button type="button" className="text-sm underline text-muted-foreground" onClick={() => applyFilters(NO_FILTERS)}>Clear all</button>}
            <div className="ml-auto flex items-center gap-2">
              {/* On a phone the column headings are hidden, so sorting lives here. */}
              <label className="text-sm text-muted-foreground flex items-center gap-2 sm:hidden">
                Sort
                <select value={`${sort.key}:${sort.dir}`} onChange={e => { const [key, dir] = e.target.value.split(":") as [SortKey, "asc" | "desc"]; setSort({ key, dir }); }}
                  className="h-11 rounded-lg border-2 border-border bg-card px-2 text-sm font-semibold text-foreground">
                  <option value="ordered:desc">Newest orders first</option>
                  <option value="ordered:asc">Oldest orders first</option>
                  <option value="delivery:asc">Delivery date, soonest first</option>
                  <option value="delivery:desc">Delivery date, latest first</option>
                  <option value="postcode:asc">Postcode A–Z</option>
                </select>
              </label>
              <Button variant="outline" size="icon" className="h-11 w-11" aria-label="Read the orders from Shopify again" onClick={() => refetch()}>
                <RefreshCw className={cn("w-4 h-4", isFetching && "animate-spin")} />
              </Button>
            </div>
          </div>

          {isLoading && <div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Reading the orders from Shopify…</div>}
          {error && <div className="rounded-xl border-2 border-red-300 bg-red-50 text-red-900 p-3">{(error as Error).message}</div>}
          {data?.writesBlocked && <div className="rounded-xl border-2 border-amber-300 bg-amber-50 text-amber-900 p-3 text-sm">Test server: nothing is written to Shopify and no email is sent from here.</div>}

          {data && (
            <>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <label className="inline-flex items-center gap-2 font-semibold">
                  <input type="checkbox" className="w-5 h-5" checked={allPicked} disabled={orders.length === 0} onChange={e => toggleMany(orders.map(o => o.id), e.target.checked)} />
                  Select all {orders.length}
                </label>
                <span className="text-muted-foreground">
                  {data.total === 0 ? "No orders match." : `${data.total} unsent order${data.total === 1 ? "" : "s"}${chips.length ? " match" : ""}`}
                  {data.total > orders.length && ` — showing the first ${orders.length}; add a filter to narrow it`}
                  {` · placed in the last ${data.scanDays} days`}
                </span>
              </div>

              <div className="rounded-xl border-2 border-border bg-card overflow-hidden">
                <div className="hidden sm:flex items-center gap-3 px-3 py-2 border-b-2 border-border bg-muted/60 text-xs font-bold uppercase tracking-wide text-muted-foreground">
                  <span className="w-5 shrink-0" />
                  <div className={cn("min-w-0 flex-1 grid gap-x-4", ROW_GRID)}>
                    <SortHeading label="Order · placed" k="ordered" sort={sort} onSort={sortBy} />
                    <div className="flex flex-wrap gap-x-3">
                      <SortHeading label="Delivery date" k="delivery" sort={sort} onSort={sortBy} />
                      <SortHeading label="Postcode" k="postcode" sort={sort} onSort={sortBy} />
                    </div>
                    <span>Items</span>
                  </div>
                </div>
                {groups.map(g => {
                  const ids = g.rows.map(r => r.id);
                  const groupAll = ids.every(id => picked.has(id));
                  return (
                    <div key={g.key}>
                      {g.label && (
                        <div className="flex items-center gap-3 px-3 py-2 bg-muted border-b border-border sticky top-0">
                          <input type="checkbox" className="w-5 h-5" checked={groupAll} onChange={e => toggleMany(ids, e.target.checked)} aria-label={`Select ${g.label}`} />
                          <span className="font-bold">{g.label}</span>
                          <span className="text-sm text-muted-foreground">{g.rows.length} order{g.rows.length === 1 ? "" : "s"}</span>
                        </div>
                      )}
                      {g.rows.map(o => (
                        <label key={o.id} className={cn("flex items-start gap-3 px-3 py-2.5 border-b border-border last:border-b-0 cursor-pointer", picked.has(o.id) && "bg-primary/5")}>
                          <input type="checkbox" className="w-5 h-5 mt-0.5 shrink-0" checked={picked.has(o.id)} onChange={() => toggle(o.id)} />
                          <div className={cn("min-w-0 flex-1 grid gap-x-4 gap-y-1", ROW_GRID)}>
                            <div className="min-w-0">
                              <a href={o.adminUrl} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} className="font-bold underline">{o.name}</a>
                              <span className="text-sm"> {o.customerName}</span>
                              <div className="text-xs text-muted-foreground">Ordered {orderedLabel(o.orderedAt)}</div>
                            </div>
                            <div className="text-sm">
                              <DeliveryPill row={o} colour={colourOf(o.deliveryDate)} />
                              <div className="text-xs text-muted-foreground mt-0.5">{[o.postcode, o.town].filter(Boolean).join(" · ") || "No address"}</div>
                            </div>
                            <div className="text-sm min-w-0">
                              <div className="break-words">{o.lines.map(l => `${l.quantity} × ${l.title}`).join(", ") || "—"}</div>
                              <div className="flex flex-wrap gap-1 mt-0.5">
                                {o.subscription && <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 text-xs font-semibold">Subscription</span>}
                                {o.waiting && <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 text-xs font-semibold">waiting</span>}
                                {!o.hasEmail && <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-xs font-semibold">No email</span>}
                                {o.lockedReason && <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-900 text-xs font-semibold inline-flex items-center gap-1" title={o.lockedReason}><Lock className="w-3 h-3" /> Made to order — date won't be moved</span>}
                              </div>
                            </div>
                          </div>
                        </label>
                      ))}
                    </div>
                  );
                })}
                {orders.length === 0 && <div className="p-6 text-center text-muted-foreground">No unsent orders match these filters.</div>}
              </div>
            </>
          )}

          {chosen.length > 0 && (
            <div className="fixed bottom-0 inset-x-0 z-30 border-t-2 border-border bg-card/95 backdrop-blur p-3">
              <div className="flex flex-wrap items-center justify-end gap-2 max-w-full">
                <span className="font-bold mr-auto">{chosen.length} selected</span>
                <Button variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
                <Button variant="outline" className="h-11" onClick={() => setAction("email_only")}><Mail className="w-4 h-4 mr-2" /> Email only</Button>
                <Button className="h-11" onClick={() => setAction("reschedule")}><CalendarDays className="w-4 h-4 mr-2" /> Change delivery date</Button>
              </div>
            </div>
          )}
        </>
      )}

      <FiltersPanel open={panel} applied={filters} onApply={applyFilters} onClose={() => setPanel(false)} />
      {action && data && (
        <ChangeDialog
          action={action}
          orders={chosen}
          filters={filters}
          data={data}
          draft={draftFor(action)}
          onDraft={d => setDrafts(prev => ({ ...prev, [action]: d }))}
          onClose={() => setAction(null)}
          onDone={() => { void qc.invalidateQueries({ queryKey: ["bulk-order-changes"] }); }}
        />
      )}
    </div>
  );
}
