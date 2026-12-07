/**
 * Book APC consignments for a dispatch day, in whatever size batch the
 * operator chooses.
 *
 * The danger is not booking — it's a partial run nobody notices, leaving
 * some orders without a label and no way to tell which. So the flow is:
 *
 *   1. PREFLIGHT — nothing is booked. Shows what would be booked, what is
 *                  blocked, what needs a human look, what is already done.
 *                  Every ready order starts ticked (Graeme, 9 Nov 2026:
 *                  booking them all is the everyday case); untick or use a
 *                  quick pick for a smaller run.
 *   2. CONFIRM   — a second explicit step naming the exact count and the
 *                  service-code mix.
 *   3. REPORT    — the counts and every order's outcome, copyable. Any
 *                  failure is dealt with in the near-full-screen "Booking
 *                  issues today" report (components/apc-booking-issues),
 *                  which is saved server-side and can be reopened from the
 *                  packing screen all day without booking again.
 *
 * Nothing is booked without the operator seeing stages 1 and 2.
 */
import { useEffect, useRef, useState } from "react";
import { BOOKING_RUN_KEY, bookingRunLabel, useBookingRun } from "@/hooks/use-booking-run";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  Loader2, AlertTriangle, CheckCircle2, XCircle, PackageCheck,
  Truck, ClipboardCopy, ShieldAlert, ClipboardList,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { bookButtonLabel, defaultSelection } from "@/lib/apc-book-selection";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/hooks/use-toast";
import type { PostcodeServiceFacts, PostcodeCall } from "@/components/apc-postcode-service";
import { BOOKING_ISSUES_KEY } from "@/components/apc-booking-issues/api";
import { SendIssuesToManager } from "@/components/apc-booking-issues/send-to-manager";
import { useAuth } from "@/contexts/auth-context";

const BASE = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";

export interface PreflightOrder {
  orderId: number;
  orderName: string;
  customerName: string;
  serviceCode: string | null;
  boxCategory: "small box" | "large box" | "wholesale" | "other";
  weightKg: number;
  existingWaybill: string | null;
  problems: string[];
  reviews: string[];
  /** Shortened address lines spelled out (server lib/apc-address-loss.ts). */
  addressLosses?: AddressLoss[];
}

interface AddressLossPart { text: string; safeBecause: string | null }
interface AddressLoss {
  field: "Address line 2" | "Town";
  original: string;
  kept: string;
  lost: string;
  lostParts: AddressLossPart[];
  safe: boolean;
  suggestion: { line: string; dropped: AddressLossPart[] } | null;
  label: { address1: string; address2: string | null; city: string; county?: string | null; postcode: string | null };
}

/**
 * What a shortened address loses, at a glance (Graeme, 2026-10-26: "I
 * shouldn't have to read a whole paragraph ... put the Birmingham bit that's
 * been lost in big red writing"): the lost words big, whether that matters,
 * the label as it will print, and a better line when there is one. The fix
 * itself is made on the order in Shopify (the order number links there).
 */
function AddressLossView({ loss }: { loss: AddressLoss }) {
  const l = loss.label;
  return (
    <span className={cn("block mt-1.5 rounded-lg border-2 p-2.5 space-y-2",
      loss.safe ? "border-green-300 bg-green-50/70 dark:bg-green-950/20 dark:border-green-800" : "border-red-300 bg-red-50/70 dark:bg-red-950/20 dark:border-red-800")}>
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">{loss.field} loses</span>
        <span className="text-xl font-extrabold text-red-600 line-through decoration-2 break-words">{loss.lost || "—"}</span>
      </span>
      <span className={cn("block text-sm font-semibold", loss.safe ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400")}>
        {loss.safe
          ? `✓ Fine to book: ${loss.lostParts.map(p => p.safeBecause).join("; ")}.`
          : `✗ Could matter: ${loss.lostParts.filter(p => !p.safeBecause).map(p => `"${p.text}"`).join(", ")} won't be on the label. Fix the address in Shopify first.`}
      </span>
      <span className="block">
        <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">The label will say</span>
        <span className="block mt-0.5 rounded-md bg-card border border-border px-2 py-1 font-mono text-sm leading-snug">
          <span className="block">{l.address1}</span>
          {l.address2 && <span className="block">{l.address2}</span>}
          <span className="block">{l.city}</span>
          {l.county && <span className="block">{l.county}</span>}
          {l.postcode && <span className="block">{l.postcode}</span>}
        </span>
      </span>
      {loss.suggestion && (
        <span className="block">
          <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Better {loss.field.toLowerCase()}</span>
          <span className="block mt-0.5 text-sm">
            {loss.suggestion.line
              ? <span className="font-mono font-bold bg-card border border-primary/50 rounded px-1.5 py-0.5">{loss.suggestion.line}</span>
              : <span className="font-bold">leave it empty</span>}
            <span className="text-muted-foreground"> — drops {loss.suggestion.dropped.map(p => `"${p.text}"`).join(" and ")} ({loss.suggestion.dropped.map(p => p.safeBecause).join("; ")}), nothing else lost.</span>
          </span>
        </span>
      )}
    </span>
  );
}

interface Preflight {
  tag: string;
  codesConfigured: boolean;
  counts: { total: number; ready: number; needsReview: number; blocked: number; alreadyBooked: number; localDeliveries: number; collections?: number; notTagged?: number };
  ready: PreflightOrder[];
  needsReview: PreflightOrder[];
  blocked: PreflightOrder[];
  alreadyBooked: PreflightOrder[];
  localDeliveries: PreflightOrder[];
  collections?: PreflightOrder[];
  /** Unfulfilled orders on this day that have NOT been approved for
   *  dispatch. Never bookable — the server refuses them too. Listed so the
   *  operator can see what still needs tagging (Graeme, 2026-08-29). */
  notTagged?: PreflightOrder[];
}

interface BookResult {
  orderId: number;
  orderName: string;
  /** Deep link into the Shopify admin, built server-side. Lets a failure be
   *  opened and assessed without hunting for the order by hand. */
  adminUrl?: string;
  status: "booked" | "skipped" | "failed";
  waybill?: string;
  serviceCode?: string;
  reference?: string;
  reason?: string;
  recordError?: string;
  usedServiceCode?: string;
  /** Standard same-day code offered as a one-tap retry when the failure
   *  looks like a service-availability rejection (e.g. Lightweight refused
   *  for an Isle of Wight postcode while ND is accepted). */
  suggestedRetryCode?: string;
  /** Set when APC refused on coverage grounds and the order was marked in
   *  Shopify so it can be found there later. */
  taggedNoService?: boolean;
  /** The failure is something to correct on the order itself and try again,
   *  rather than a coverage refusal or a problem at our end. */
  dataFixable?: boolean;
  /** What APC's POSTINFO postcode sheet says this postcode can take — the
   *  spreadsheet check, done server-side, that drives the reschedule call. */
  postcodeCheck?: string;
  /** The same check as separate facts, for the two ticked lines. */
  postcodeService?: PostcodeServiceFacts;
  /** What to do about a coverage refusal: call APC (the table says the
   *  depot normally offers it), or reschedule (APC's answer is on record). */
  postcodeAdvice?: string;
  postcodeAdviceKind?: "call_depot" | "reschedule_confirmed" | "reschedule_temporary";
  postcodeAdviceService?: "saturday" | "weekday";
  /** Present with call_depot: who to call and the outward code/depot the
   *  recorded answer applies to. */
  postcodeCall?: PostcodeCall;
}

interface BookResponse {
  tag: string;
  /** False when the server couldn't save the failures to today's issues
   *  report — the list below is then the only record. */
  issuesSaved?: boolean;
  booked: number;
  skipped: number;
  failed: number;
  recordErrors: number;
  results: BookResult[];
}

type Tone = "ready" | "review" | "blocked" | "done";

function OrderLine({ o, tone, adminBase, selectable, checked, onToggle }: {
  o: PreflightOrder; tone: Tone; adminBase?: string; selectable?: boolean; checked?: boolean; onToggle?: () => void;
}) {
  const body = (
    <>
      {/* The order number is the way into Shopify, on this stage as much as
          on the report: the orders flagged here are the ones whose shipping
          address has to be opened and corrected BEFORE booking. It was a
          link only after booking, so a fix meant hunting the order by hand
          (Graeme, 2026-09-04). stopPropagation keeps the tap off the row's
          tick — the label would otherwise toggle the checkbox too. */}
      {adminBase ? (
        <a
          href={`${adminBase}${o.orderId}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={e => e.stopPropagation()}
          className="font-semibold w-[4.5rem] shrink-0 text-primary hover:underline"
          title={`Open ${o.orderName} in Shopify`}
        >
          {o.orderName}
        </a>
      ) : (
        <span className="font-semibold w-[4.5rem] shrink-0">{o.orderName}</span>
      )}
      <span className="flex-1 min-w-0">
        <span className="text-muted-foreground">{o.customerName}</span>
        {(o.problems.length > 0 || o.reviews.length > 0) && (
          <span className={cn("block text-xs mt-0.5", tone === "blocked" ? "text-destructive" : "text-amber-700 dark:text-amber-400")}>
            {[...o.problems, ...o.reviews].join(" · ")}
          </span>
        )}
        {o.addressLosses?.map((loss, i) => <AddressLossView key={i} loss={loss} />)}
        {o.existingWaybill && (
          <span className="block text-xs text-muted-foreground font-mono mt-0.5">{o.existingWaybill}</span>
        )}
      </span>
      <span className="text-xs text-muted-foreground shrink-0 text-right">
        {o.serviceCode && <span className="font-mono">{o.serviceCode}</span>}
        <span className="block">{o.weightKg} kg</span>
      </span>
    </>
  );

  if (!selectable) {
    return <div className="flex items-start gap-3 py-1.5 text-sm border-b border-border/50 last:border-0">{body}</div>;
  }

  return (
    <label className={cn(
      "flex items-start gap-3 py-1.5 text-sm border-b border-border/50 last:border-0 cursor-pointer -mx-1 px-1 rounded",
      checked && "bg-primary/5",
    )}>
      <input type="checkbox" checked={!!checked} onChange={onToggle} className="mt-1 shrink-0" />
      {body}
    </label>
  );
}

function Section({ title, count, tone, orders, adminBase, defaultOpen = false, selectable, selected, onToggle }: {
  title: string; count: number; tone: Tone; orders: PreflightOrder[]; adminBase?: string; defaultOpen?: boolean;
  selectable?: boolean; selected?: Set<number>; onToggle?: (id: number) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (count === 0) return null;
  const toneClass = {
    ready: "border-green-300 dark:border-green-800 bg-green-50/60 dark:bg-green-950/20",
    review: "border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/20",
    blocked: "border-red-300 dark:border-red-800 bg-red-50/60 dark:bg-red-950/20",
    done: "border-border bg-secondary/30",
  }[tone];
  const chosen = selectable && selected ? orders.filter(o => selected.has(o.orderId)).length : 0;
  return (
    <div className={cn("rounded-xl border overflow-hidden", toneClass)}>
      <button onClick={() => setOpen(v => !v)} className="w-full flex items-center gap-2 px-3 py-2 text-sm font-semibold text-left">
        {tone === "ready" && <CheckCircle2 className="w-4 h-4 text-green-600" />}
        {tone === "review" && <AlertTriangle className="w-4 h-4 text-amber-600" />}
        {tone === "blocked" && <XCircle className="w-4 h-4 text-red-600" />}
        {tone === "done" && <PackageCheck className="w-4 h-4 text-muted-foreground" />}
        {title}
        <span className="ml-auto tabular-nums text-muted-foreground">
          {selectable && chosen > 0 ? `${chosen} of ${count} ticked` : count}
        </span>
      </button>
      {open && (
        <div className="px-3 pb-2 max-h-60 overflow-y-auto">
          {orders.map(o => (
            <OrderLine
              key={o.orderId}
              o={o}
              tone={tone}
              adminBase={adminBase}
              selectable={selectable}
              checked={selected?.has(o.orderId)}
              onToggle={() => onToggle?.(o.orderId)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function ApcBatchBookingDialog({ tag, adminBase, onClose, onBooked, onOpenIssues }: {
  tag: string;
  /** Shopify admin `/admin/orders/` prefix, from the config status. Handed in
   *  rather than built here so the store domain stays server-side. */
  adminBase?: string;
  onClose: () => void;
  onBooked: () => void;
  /** Close this and open the big "Booking issues today" report. */
  onOpenIssues: () => void;
}) {
  const qc = useQueryClient();
  // Managers work failures in the report; everyone else just sends them on
  // and carries on packing (Graeme, 27 Nov 2026).
  const { state: authState } = useAuth();
  const role = authState.status === "authenticated" ? authState.user.role : null;
  const isManager = role === "manager" || role === "admin";
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"review" | "confirm" | "booking" | "report">("review");
  const [report, setReport] = useState<BookResponse | null>(null);
  // Every ready order is ticked once the preflight arrives (Graeme, 9 Nov
  // 2026); "Needs a look" orders still have to be ticked by hand.
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // Someone else's booking run (ours shows as the "booking" stage). While it
  // is going nothing can be booked from here; when it ends the list is read
  // again, because what was "ready" a minute ago is now booked.
  const run = useBookingRun();
  const otherRun = stage === "booking" || stage === "report" ? null : run;
  const [reload, setReload] = useState(0);
  const hadOtherRun = useRef(false);
  useEffect(() => {
    if (otherRun) { hadOtherRun.current = true; return; }
    if (hadOtherRun.current) {
      hadOtherRun.current = false;
      setStage(s => (s === "confirm" ? "review" : s));
      setReload(n => n + 1);
      onBooked();
    }
    // onBooked is the page's refetch; only the run ending should fire this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otherRun]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`${BASE}/api/fulfilment/batch-preflight?tag=${encodeURIComponent(tag)}`, { credentials: "include" })
      .then(async r => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? "Preflight failed");
        if (!cancelled) {
          setPreflight(d);
          setSelected(defaultSelection(d.ready ?? []));
        }
      })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : "Preflight failed"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tag, reload]);

  const selectable: PreflightOrder[] = preflight ? [...preflight.ready, ...preflight.needsReview] : [];
  const toBook = selectable.filter(o => selected.has(o.orderId));

  function toggle(id: number) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  /** Tick the first N bookable orders — the way to run a small trial batch
   *  without hunting through a list of 150. */
  function selectFirst(n: number) {
    setSelected(new Set(preflight!.ready.slice(0, n).map(o => o.orderId)));
  }

  /** Tick every ready order of a box size — so large boxes can be booked
   *  first as a trial run, then the smalls (Graeme, 2026-08-21). Wholesale
   *  counts as large: it books on the large service code. */
  function selectBySize(size: "small" | "large") {
    const match = (o: PreflightOrder) => size === "small"
      ? o.boxCategory === "small box"
      : o.boxCategory === "large box" || o.boxCategory === "wholesale";
    setSelected(new Set(preflight!.ready.filter(match).map(o => o.orderId)));
  }
  const readySmallCount = preflight ? preflight.ready.filter(o => o.boxCategory === "small box").length : 0;
  const readyLargeCount = preflight ? preflight.ready.filter(o => o.boxCategory === "large box" || o.boxCategory === "wholesale").length : 0;

  async function book() {
    if (toBook.length === 0 || otherRun) return;
    setStage("booking");
    try {
      const res = await fetch(`${BASE}/api/fulfilment/batch-book`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tag, orderIds: toBook.map(o => o.orderId) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Booking failed");
      setError(null);
      setReport(data as BookResponse);
      setStage("report");
      onBooked();
      void qc.invalidateQueries({ queryKey: BOOKING_ISSUES_KEY });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Booking failed");
      setStage("review");
      // Refused because someone else is booking, or it fell over part-way:
      // either way the list on screen is out of date.
      setReload(n => n + 1);
      void qc.invalidateQueries({ queryKey: BOOKING_RUN_KEY });
    }
  }

  function copyReport() {
    if (!report) return;
    const lines = report.results.map(r =>
      `${r.orderName}\t${r.status}\t${r.waybill ?? ""}\t${r.serviceCode ?? ""}\t${r.reason ?? ""}${r.recordError ? `\tNOT RECORDED: ${r.recordError}` : ""}`,
    );
    navigator.clipboard.writeText(`APC batch booking — ${report.tag}\n${lines.join("\n")}`)
      .then(() => toast({ title: "Report copied" }))
      .catch(() => toast({ title: "Could not copy", variant: "destructive" }));
  }

  const quickPick = (n: number) => (
    <button
      key={n}
      onClick={() => selectFirst(n)}
      disabled={!preflight || preflight.ready.length === 0}
      className="px-2.5 py-1 rounded-lg text-xs font-medium border border-border hover:bg-secondary/60 disabled:opacity-40"
    >
      First {n}
    </button>
  );

  return (
    <Dialog open onOpenChange={(v) => { if (!v && stage !== "booking") onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PackageCheck className="w-5 h-5 text-primary" /> Book APC consignments — {tag}
          </DialogTitle>
          <DialogDescription>
            {stage === "report"
              ? "Every order's outcome is listed below. Anything that failed still has no label — deal with it in the issues report."
              : "Tick the orders to book. Nothing is booked until you confirm on the next step."}
          </DialogDescription>
        </DialogHeader>

        {loading && <div className="flex items-center gap-2 text-sm text-muted-foreground py-6"><Loader2 className="w-4 h-4 animate-spin" /> Checking the day's orders…</div>}

        {error && (
          <div className="flex items-start gap-2 text-sm text-destructive bg-destructive/10 rounded-xl px-3 py-2.5">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" /> <span>{error}</span>
          </div>
        )}

        {otherRun && (
          <div className="flex items-start gap-2 text-sm font-semibold text-amber-900 dark:text-amber-100 bg-amber-100 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-xl px-3 py-2.5">
            <Loader2 className="w-4 h-4 flex-shrink-0 mt-0.5 animate-spin" />
            <span>{bookingRunLabel(otherRun)}. Nothing can be booked from here until that finishes; this list will update by itself.</span>
          </div>
        )}

        {/* ── Stage 1: review + pick ── */}
        {preflight && stage === "review" && (
          <div className="space-y-3">
            {!preflight.codesConfigured && (
              <div className="flex items-start gap-2 text-sm text-destructive bg-destructive/10 rounded-xl px-3 py-2.5">
                <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>APC service codes aren't configured in Settings — nothing can be booked.</span>
              </div>
            )}

            {preflight.ready.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap text-sm">
                <span className="text-muted-foreground">Quick pick:</span>
                {[5].map(quickPick)}
                <button
                  onClick={() => setSelected(new Set(preflight.ready.map(o => o.orderId)))}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border border-border hover:bg-secondary/60"
                >
                  All ready ({preflight.ready.length})
                </button>
                <button
                  onClick={() => selectBySize("small")}
                  disabled={readySmallCount === 0}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border border-border hover:bg-secondary/60 disabled:opacity-40"
                >
                  Small boxes ({readySmallCount})
                </button>
                <button
                  onClick={() => selectBySize("large")}
                  disabled={readyLargeCount === 0}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border border-border hover:bg-secondary/60 disabled:opacity-40"
                  title="Includes wholesale — they book on the large-box service code"
                >
                  Large boxes ({readyLargeCount})
                </button>
                <button
                  onClick={() => setSelected(new Set())}
                  disabled={selected.size === 0}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border border-border hover:bg-secondary/60 disabled:opacity-40"
                >
                  Clear
                </button>
              </div>
            )}

            {/* Tagging is step one: a label commits us to shipping, so it
                can't run ahead of the approval. These orders are shown, not
                offered — the API skips them too. */}
            {(preflight.counts.notTagged ?? 0) > 0 && (
              <div className="flex items-start gap-2 text-sm rounded-xl border-2 border-orange-400 dark:border-orange-700 bg-orange-50 dark:bg-orange-950/30 px-3 py-2.5">
                <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5 text-orange-600" />
                <span className="text-orange-900 dark:text-orange-200">
                  <strong>{preflight.counts.notTagged} order(s) aren't tagged for dispatch yet</strong> and
                  can't be booked. Tag them on the packing screen first, then reopen this.
                </span>
              </div>
            )}

            <Section title="Ready to book" count={preflight.counts.ready} tone="ready" orders={preflight.ready} adminBase={adminBase} defaultOpen
              selectable selected={selected} onToggle={toggle} />
            <Section title="Needs a look before booking" count={preflight.counts.needsReview} tone="review" orders={preflight.needsReview} adminBase={adminBase} defaultOpen
              selectable selected={selected} onToggle={toggle} />
            <Section title="Can't be booked — fix in Shopify first" count={preflight.counts.blocked} tone="blocked" orders={preflight.blocked} adminBase={adminBase} defaultOpen />
            <Section title="Not tagged for dispatch — tag before booking" count={preflight.counts.notTagged ?? 0} tone="blocked" orders={preflight.notTagged ?? []} adminBase={adminBase} />
            <Section title="Already booked" count={preflight.counts.alreadyBooked} tone="done" orders={preflight.alreadyBooked} adminBase={adminBase} />
            <Section title="Local delivery — no label needed" count={preflight.counts.localDeliveries} tone="done" orders={preflight.localDeliveries} adminBase={adminBase} />
            <Section title="Collection — brown paper bag, never APC" count={preflight.counts.collections ?? 0} tone="done" orders={preflight.collections ?? []} adminBase={adminBase} />

            {preflight.counts.needsReview > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Orders under "needs a look" can be ticked too — read their notes first. Their addresses
                were reshaped to fit the label.
              </p>
            )}

            <div className="flex items-center gap-3 pt-2 border-t border-border">
              <span className="text-sm text-muted-foreground">
                {toBook.length === 0 ? "Nothing ticked" : <><strong className="text-foreground">{toBook.length}</strong> order{toBook.length !== 1 ? "s" : ""} ticked</>}
              </span>
              <div className="flex-1" />
              <button onClick={onClose} className="px-4 py-2 border border-border rounded-xl text-sm font-medium hover:bg-secondary/50">Cancel</button>
              <button
                onClick={() => setStage("confirm")}
                disabled={toBook.length === 0 || !preflight.codesConfigured || !!otherRun}
                className="px-4 py-2 bg-primary text-primary-foreground rounded-xl text-sm font-semibold hover:bg-primary/90 disabled:opacity-40"
              >
                {bookButtonLabel(toBook.map(o => o.orderId), preflight.ready.map(o => o.orderId))}
              </button>
            </div>
          </div>
        )}

        {/* ── Stage 2: the second, explicit confirmation ── */}
        {preflight && stage === "confirm" && (
          <div className="space-y-4">
            <div className="rounded-xl border-2 border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-2">
              <p className="font-bold text-lg text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-5 h-5" /> Raise {toBook.length} real consignment{toBook.length !== 1 ? "s" : ""} with APC?
              </p>
              <p className="text-sm text-amber-900/90 dark:text-amber-200/90">
                These are chargeable and will appear in Hypaship immediately. Orders already holding a
                consignment are skipped automatically, so nothing is double-booked.
              </p>
              <div className="text-xs text-amber-900/80 dark:text-amber-200/80 font-mono pt-1">
                {Object.entries(toBook.reduce<Record<string, number>>((acc, o) => {
                  const k = o.serviceCode ?? "?"; acc[k] = (acc[k] ?? 0) + 1; return acc;
                }, {})).map(([code, n]) => `${code} × ${n}`).join("   ")}
              </div>
              <div className="text-xs text-amber-900/70 dark:text-amber-200/70 pt-1 max-h-24 overflow-y-auto">
                {toBook.map(o => o.orderName).join(", ")}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button onClick={() => setStage("review")} className="px-4 py-2 border border-border rounded-xl text-sm font-medium hover:bg-secondary/50">Back</button>
              <div className="flex-1" />
              <button onClick={book} disabled={!!otherRun} className="px-5 py-2.5 bg-red-600 text-white rounded-xl text-sm font-bold hover:bg-red-700 disabled:opacity-40">
                Yes — book {toBook.length} now
              </button>
            </div>
          </div>
        )}

        {stage === "booking" && (
          <div className="flex items-center gap-3 py-8 text-sm">
            <Loader2 className="w-5 h-5 animate-spin text-primary" />
            <span>Booking {toBook.length} consignment{toBook.length !== 1 ? "s" : ""} with APC — don't close this window…</span>
          </div>
        )}

        {/* ── Stage 3: the report ── */}
        {report && stage === "report" && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border border-green-300 dark:border-green-800 bg-green-50 dark:bg-green-950/30 py-2">
                <div className="text-2xl font-bold text-green-700 dark:text-green-300">{report.booked}</div>
                <div className="text-xs text-muted-foreground">booked</div>
              </div>
              <div className="rounded-xl border border-border bg-secondary/30 py-2">
                <div className="text-2xl font-bold">{report.skipped}</div>
                <div className="text-xs text-muted-foreground">skipped</div>
              </div>
              <div className={cn("rounded-xl border py-2", report.failed > 0 ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30" : "border-border bg-secondary/30")}>
                <div className={cn("text-2xl font-bold", report.failed > 0 && "text-red-700 dark:text-red-300")}>{report.failed}</div>
                <div className="text-xs text-muted-foreground">failed</div>
              </div>
            </div>

            {report.recordErrors > 0 && (
              <div className="flex items-start gap-2 text-sm rounded-xl border-2 border-red-400 bg-red-50 dark:bg-red-950/30 px-3 py-2.5">
                <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5 text-red-600" />
                <span className="text-red-900 dark:text-red-200">
                  <strong>{report.recordErrors} consignment(s) were booked with APC but could not be saved here.</strong> Note
                  their numbers from the list below before closing — the app cannot see them and could book them again.
                </span>
              </div>
            )}

            {/* Failures are worked in the big, saved report — not in this
                small dialog (Graeme, 2026-10-09). */}
            {report.failed > 0 && report.issuesSaved !== false && !isManager && (
              <SendIssuesToManager onDone={onClose} />
            )}
            {report.failed > 0 && report.issuesSaved !== false && isManager && (
              <button
                onClick={onOpenIssues}
                className="w-full min-h-16 rounded-2xl bg-red-600 hover:bg-red-700 text-white px-4 py-3 text-left flex items-center gap-3"
              >
                <ClipboardList className="w-7 h-7 shrink-0" />
                <span className="flex-1">
                  <span className="block text-lg font-bold">Deal with the {report.failed} order{report.failed !== 1 ? "s" : ""} that didn't book</span>
                  <span className="block text-sm text-white/90">Opens today's booking issues report — saved, so you can close it and carry on packing.</span>
                </span>
              </button>
            )}
            {report.issuesSaved === false && (
              <div className="flex items-start gap-2 text-sm rounded-xl border-2 border-red-400 bg-red-50 dark:bg-red-950/30 px-3 py-2.5">
                <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5 text-red-600" />
                <span className="text-red-900 dark:text-red-200">
                  <strong>These failures couldn't be saved to today's issues report.</strong> Press Copy report before closing — this list is the only record.
                </span>
              </div>
            )}

            {(isManager || report.issuesSaved === false || report.recordErrors > 0 || report.failed === 0) && (
            <div className="rounded-xl border border-border divide-y divide-border max-h-72 overflow-y-auto">
              {[...report.results].sort((a, b) => (a.status === "failed" ? -1 : b.status === "failed" ? 1 : 0)).map(r => (
                <div key={r.orderId} className="flex items-start gap-3 px-3 py-2 text-sm flex-wrap">
                  {r.status === "booked" && <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />}
                  {r.status === "skipped" && <Truck className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />}
                  {r.status === "failed" && <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />}
                  {/* The order number is the way into Shopify — a failure is
                      almost always assessed there, and hunting for the order
                      by hand is the slow part. Opens in a new tab so the
                      report stays put while several are checked. */}
                  {r.adminUrl ? (
                    <a
                      href={r.adminUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold w-[4.5rem] shrink-0 text-primary hover:underline"
                      title={`Open ${r.orderName} in Shopify`}
                    >
                      {r.orderName}
                    </a>
                  ) : (
                    <span className="font-semibold w-[4.5rem] shrink-0">{r.orderName}</span>
                  )}
                  <span className="flex-1 min-w-0">
                    {r.waybill && <span className="font-mono text-xs">{r.waybill}</span>}
                    {r.reference && r.reference !== r.orderName && (
                      <span className="text-xs text-muted-foreground"> · ref {r.reference}</span>
                    )}
                    {r.reason && <span className={cn("block text-xs", r.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{r.reason}</span>}
                    {r.recordError && <span className="block text-xs text-red-600 font-semibold">NOT SAVED LOCALLY — write this number down</span>}
                    {r.taggedNoService && (
                      <span className="block text-xs text-muted-foreground">Tagged <code className="font-mono">apc-no-service</code> in Shopify</span>
                    )}
                  </span>
                  {r.serviceCode && <span className="text-xs font-mono text-muted-foreground shrink-0">{r.serviceCode}</span>}

                </div>
              ))}
            </div>
            )}

            <div className="flex items-center gap-3 pt-1">
              <button onClick={copyReport} className="flex items-center gap-1.5 px-3 py-2 border border-border rounded-xl text-sm font-medium hover:bg-secondary/50">
                <ClipboardCopy className="w-3.5 h-3.5" /> Copy report
              </button>
              <div className="flex-1" />
              <button onClick={onClose} className="px-4 py-2 bg-primary text-primary-foreground rounded-xl text-sm font-semibold hover:bg-primary/90">Done</button>
            </div>
          </div>
        )}
      </DialogContent>

    </Dialog>
  );
}
