/**
 * The invoice photographed at goods-in (Graeme, 1 Dec 2026; switched on
 * 2 Dec 2026). Objectives D and I.
 *
 * On every delivery: photo the invoice — one page or several ("a two- or
 * three-page invoice … add one and then immediately take another") — and it
 * goes into Finance as one invoice ("Photographed at the front door by …"),
 * linked to this order. Its lines are read straight away and checked against
 * what was ordered and what goods-in recorded: different amounts, not on the
 * invoice (probably not sent), couldn't read, not ordered. The invoice says
 * what the supplier sent; the team still checks the goods themselves.
 *
 * Accept (2 Dec 2026): "click a button … it marks everything received as
 * was on the invoice … if something was missing from the invoice … mark it
 * as not received". On the receive screen, one button applies the check to
 * the lines (lib/goods-in acceptInvoiceNumbers); use-by dates stay manual.
 * Lines stay editable afterwards; the physical check is asked for when
 * goods-in is saved ("Check what's going into stock", fromInvoice).
 * Few words (Graeme, 2 Dec 2026: "just make it intuitive based on the
 * options that are available").
 *
 * Until 2 Dec this was "Test invoice capture", which read and compared but
 * saved nothing — three invoices photographed that morning were lost to it.
 *
 * Held back from Finance (Graeme, 3 Dec 2026: "I'm not ready to transfer
 * that across yet, and the accountant's still expecting to have to put it on
 * themselves"): the scan is saved with the delivery and checked as before,
 * but stays out of the Finance invoice library until Graeme switches that on
 * (founder-only control at the foot of the card; api-server
 * lib/goods-in-invoice-hold.ts). The card says which: "Saved with this
 * delivery" or "In Finance".
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, CheckCheck, CheckCircle2, ChevronDown, ChevronRight, ExternalLink, FileText, Loader2, Plus, Receipt, ScanText, X } from "lucide-react";
import { compressPhoto } from "@/components/deliveries/issue-photos";
import { useIsFounder } from "@/components/improvement-credit-weight";
import { cn } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/** Up to this many pages per invoice — matches the server. */
const MAX_PAGES = 6;

type CheckStatus = "matches" | "differs" | "not_invoiced" | "unclear" | "not_checked";
export interface CheckRow {
  lineId: number; name: string; unit: string | null; ordered: number; received: number | null;
  invoiced: number | null; status: CheckStatus; suggestReceived: number | null; invoiceText: string | null;
}
interface InvoiceCheck { rows: CheckRow[]; extras: Array<{ description: string; quantity: number | null; unit: string | null }> }
interface InvoiceView {
  invoice: { id: number; supplierName: string | null; invoiceNumber: string | null; linesStatus: string | null; createdAt: string; held?: boolean } | null;
  check: InvoiceCheck | null;
  /** Whether a new scan goes to the Finance invoice library, or stays with the delivery. */
  toFinance?: boolean;
}

/** Founder only: where delivery scans are kept (Graeme, 3 Dec 2026 — held
 *  with the delivery until he's ready for them to go to Finance). */
function ScanDestination({ toFinance, onChanged }: { toFinance: boolean; onChanged: () => void }) {
  const set = useMutation({
    mutationFn: async (value: "on" | "off") => {
      const r = await fetch(`${BASE}/api/app-settings/goods_in_invoice_to_finance`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value }),
      });
      if (!r.ok) throw new Error("Couldn't change it — try again.");
    },
    onSuccess: onChanged,
  });
  return (
    <p className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border pt-2">
      <span>
        Only you see this. {toFinance
          ? "New scans go into the Finance invoice library."
          : "Scans are kept with their delivery and stay out of the Finance invoice library."}
      </span>
      <button type="button" disabled={set.isPending} onClick={() => set.mutate(toFinance ? "off" : "on")} className="underline font-semibold text-foreground inline-flex items-center gap-1 disabled:opacity-60">
        {set.isPending && <Loader2 className="w-3 h-3 animate-spin" />}
        {toFinance ? "Hold new scans back" : "Send new scans to Finance"}
      </button>
      {set.isSuccess && !set.isPending && <span className="text-green-700 dark:text-green-400 font-semibold">Saved</span>}
      {set.isError && <span className="text-destructive">{(set.error as Error).message}</span>}
    </p>
  );
}

const num = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 });
const qty = (n: number | null, unit: string | null) => (n == null ? "—" : `${num(n)}${unit ? ` ${unit}` : ""}`);
const time = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

const STATUS: Record<CheckStatus, { label: string; cls: string }> = {
  matches: { label: "Matches", cls: "text-green-700 dark:text-green-400" },
  differs: { label: "Different", cls: "text-amber-700 dark:text-amber-300 font-semibold" },
  not_invoiced: { label: "Not on invoice", cls: "text-red-700 dark:text-red-300 font-semibold" },
  unclear: { label: "Couldn't read", cls: "text-muted-foreground font-semibold" },
  not_checked: { label: "Not checked", cls: "text-muted-foreground" },
};

// ── Taking the pages ────────────────────────────────────────────────────────

interface TakenPage { blob: Blob; name: string; url: string | null }

export function usePages() {
  const [pages, setPages] = useState<TakenPage[]>([]);
  const [adding, setAdding] = useState(false);
  const ref = useRef(pages);
  ref.current = pages;
  useEffect(() => () => { for (const p of ref.current) if (p.url) URL.revokeObjectURL(p.url); }, []);
  const add = async (file: File) => {
    setAdding(true);
    try {
      const pdf = file.type === "application/pdf";
      const blob = pdf ? file : await compressPhoto(file);
      setPages(ps => [...ps, { blob, name: pdf ? file.name : `page-${ps.length + 1}.jpg`, url: pdf ? null : URL.createObjectURL(blob) }]);
    } finally {
      setAdding(false);
    }
  };
  const remove = (i: number) => setPages(ps => {
    if (ps[i]?.url) URL.revokeObjectURL(ps[i]!.url!);
    return ps.filter((_, j) => j !== i);
  });
  const clear = () => {
    for (const p of ref.current) if (p.url) URL.revokeObjectURL(p.url);
    setPages([]);
  };
  const form = () => {
    const f = new FormData();
    for (const p of pages) f.append("files", p.blob, p.name);
    return f;
  };
  return { pages, adding, add, remove, clear, form, hasPdf: pages.some(p => p.url == null) };
}

/** Page thumbnails, "Add page N" and the go button. */
export function PageTaker({ taker, busy, goLabel, onGo }: { taker: ReturnType<typeof usePages>; busy: boolean; goLabel: (n: number) => string; onGo: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const { pages, adding } = taker;
  const pick = () => fileRef.current?.click();
  return (
    <div className="space-y-3">
      <input
        ref={fileRef} type="file" accept="image/*,application/pdf" capture="environment" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void taker.add(f); }}
      />
      {pages.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {pages.map((p, i) => (
            <div key={i} className="relative w-24 h-32 rounded-lg border border-border bg-card overflow-hidden">
              {p.url
                ? <img src={p.url} alt={`Page ${i + 1}`} className="w-full h-full object-cover" />
                : <span className="w-full h-full flex flex-col items-center justify-center gap-1 text-xs text-muted-foreground"><FileText className="w-6 h-6" /> PDF</span>}
              <span className="absolute left-1 bottom-1 rounded bg-black/70 text-white text-xs font-semibold px-1.5 py-0.5">Page {i + 1}</span>
              {!busy && (
                <button type="button" onClick={() => taker.remove(i)} aria-label={`Remove page ${i + 1}`} className="absolute right-1 top-1 rounded-full bg-black/70 text-white p-1"><X className="w-3.5 h-3.5" /></button>
              )}
            </div>
          ))}
        </div>
      )}
      {busy ? (
        <p className="flex items-center gap-2 text-base font-semibold"><Loader2 className="w-5 h-5 animate-spin text-primary" /> Scanning…</p>
      ) : pages.length === 0 ? (
        <button type="button" onClick={pick} disabled={adding} className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground font-semibold inline-flex items-center gap-2">
          {adding ? <Loader2 className="w-5 h-5 animate-spin" /> : <Camera className="w-5 h-5" />} Photo the invoice
        </button>
      ) : (
        <div className="flex flex-wrap gap-2">
          {!taker.hasPdf && pages.length < MAX_PAGES && (
            <button type="button" onClick={pick} disabled={adding} className="min-h-12 px-5 rounded-xl border-2 border-primary text-primary font-semibold inline-flex items-center gap-2">
              {adding ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />} Add page {pages.length + 1}
            </button>
          )}
          <button type="button" onClick={onGo} disabled={adding} className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground font-semibold inline-flex items-center gap-2">
            <ScanText className="w-5 h-5" /> {goLabel(pages.length)}
          </button>
        </div>
      )}
    </div>
  );
}

// ── The check ───────────────────────────────────────────────────────────────

function CheckTable({ check }: { check: InvoiceCheck }) {
  const rows = check.rows;
  const anyReceived = rows.some((r) => r.received != null);
  const count = (s: CheckStatus) => rows.filter((r) => r.status === s).length;
  return (
    <div className="space-y-2">
      <p className="text-sm">
        <span className="font-semibold">{count("matches")} match</span>
        {count("differs") > 0 && <> · <span className="font-semibold text-amber-700 dark:text-amber-300">{count("differs")} different</span></>}
        {count("not_invoiced") > 0 && <> · <span className="font-semibold text-red-700 dark:text-red-300">{count("not_invoiced")} not on the invoice</span></>}
        {count("unclear") > 0 && <> · <span className="font-semibold">{count("unclear")} couldn't read</span></>}
        {check.extras.length > 0 && <> · <span className="font-semibold">{check.extras.length} on the invoice but not ordered</span></>}
      </p>
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-muted-foreground border-b border-border">
              <th className="text-left font-semibold px-3 py-2">Item</th>
              <th className="text-right font-semibold px-3 py-2">Ordered</th>
              {anyReceived && <th className="text-right font-semibold px-3 py-2">Recorded</th>}
              <th className="text-right font-semibold px-3 py-2">Invoice says</th>
              <th className="text-left font-semibold px-3 py-2">Result</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.lineId} className="border-b border-border/50 align-top">
                <td className="px-3 py-2 font-medium">{r.name}{r.invoiceText && <span className="block text-xs text-muted-foreground font-normal">"{r.invoiceText}"</span>}</td>
                <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{qty(r.ordered, r.unit)}</td>
                {anyReceived && <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{qty(r.received, r.unit)}</td>}
                <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap font-semibold">{qty(r.invoiced, r.unit)}</td>
                <td className={cn("px-3 py-2 whitespace-nowrap", STATUS[r.status].cls)}>{STATUS[r.status].label}</td>
              </tr>
            ))}
            {check.extras.map((x, i) => (
              <tr key={`x${i}`} className="border-b border-border/50 align-top">
                <td className="px-3 py-2 font-medium" colSpan={anyReceived ? 3 : 2}>{x.description}</td>
                <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{qty(x.quantity, x.unit)}</td>
                <td className="px-3 py-2 whitespace-nowrap text-muted-foreground font-semibold">Not ordered</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── On each delivery ────────────────────────────────────────────────────────

/** What accepting changed, to say back to the team. */
export interface AcceptSummary { received: string[]; missing: string[]; leftToDecide: string[] }

/** The invoice section of a delivery: what's been photographed, and a way to
 *  photograph it. `onAccept` (the receive screen) puts the invoice's numbers
 *  into the lines. */
export function InvoiceCapture({ orderId, onAccept }: { orderId: number; onAccept?: (rows: CheckRow[]) => AcceptSummary }) {
  const qc = useQueryClient();
  const key = ["goods-in-invoice", orderId];
  const view = useQuery<InvoiceView>({
    queryKey: key,
    queryFn: async () => {
      const r = await fetch(`${BASE}/api/deliveries/${orderId}/invoice-check`, { credentials: "include" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
    // Lines are read straight after saving; poll briefly if they're still being read.
    refetchInterval: (q) => ((q.state.data as InvoiceView | undefined)?.invoice?.linesStatus === "pending" ? 5000 : false),
  });
  const isFounder = useIsFounder();
  const [taking, setTaking] = useState(false);
  // Open when there's something to look at: anything not matching.
  const [showCheck, setShowCheck] = useState<boolean | null>(null);
  const [accepted, setAccepted] = useState<AcceptSummary | null>(null);
  const taker = usePages();
  const save = useMutation({
    mutationFn: async (): Promise<InvoiceView> => {
      const r = await fetch(`${BASE}/api/deliveries/${orderId}/invoice-photo`, { method: "POST", credentials: "include", body: taker.form() });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((body as { error?: string }).error ?? "The invoice didn't save — try again.");
      return body as InvoiceView;
    },
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      taker.clear();
      setTaking(false);
      setShowCheck(true);
      setAccepted(null);
    },
  });

  const inv = view.data?.invoice ?? null;
  const check = view.data?.check ?? null;
  const differences = check ? check.rows.filter((r) => r.status !== "matches").length + check.extras.length : 0;
  const checkOpen = showCheck ?? differences > 0;
  const accept = () => { if (check && onAccept) setAccepted(onAccept(check.rows)); };

  if (!taking && !inv) {
    return (
      <button type="button" onClick={() => setTaking(true)} className="min-h-12 px-4 rounded-xl border-2 border-border bg-card font-semibold inline-flex items-center gap-2 hover:bg-secondary">
        <Receipt className="w-5 h-5 text-primary" /> Photo the invoice
      </button>
    );
  }

  return (
    <div className="rounded-2xl border-2 border-border bg-card p-4 space-y-3">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-base font-semibold flex items-center gap-2"><Receipt className="w-5 h-5 text-primary" /> Invoice</p>
          {inv ? (
            <p className="text-sm text-muted-foreground flex flex-wrap items-center gap-x-2">
              <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400 font-semibold"><CheckCircle2 className="w-4 h-4" /> {inv.held ? "Saved with this delivery" : "In Finance"}</span>
              <span>{[inv.supplierName, inv.invoiceNumber ? `no. ${inv.invoiceNumber}` : null, `photographed ${time(inv.createdAt)}`].filter(Boolean).join(" · ")}</span>
              <a href={`${BASE}/api/deliveries/${orderId}/invoice-photo/${inv.id}${inv.held ? "?held=1" : ""}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">Open <ExternalLink className="w-3 h-3" /></a>
            </p>
          ) : null}
        </div>
        {taking && !save.isPending && (
          <button type="button" onClick={() => { taker.clear(); setTaking(false); save.reset(); }} aria-label="Cancel the photo" className="p-2 -m-1 text-muted-foreground hover:text-foreground"><X className="w-5 h-5" /></button>
        )}
      </div>

      {inv && !taking && (
        <>
          {inv.linesStatus === "pending" && <p className="flex items-center gap-2 text-sm font-semibold"><Loader2 className="w-4 h-4 animate-spin text-primary" /> Scanning…</p>}
          {inv.linesStatus === "failed" && <p className="text-sm text-amber-700 dark:text-amber-300">Couldn't read it — check against the paper invoice.</p>}
          {check && (
            <>
              <button type="button" onClick={() => setShowCheck(!checkOpen)} className="text-sm font-semibold inline-flex items-center gap-1">
                {checkOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                {differences === 0 ? "Matches the order" : `${differences} difference${differences === 1 ? "" : "s"} from the order`}
              </button>
              {checkOpen && <CheckTable check={check} />}
              {onAccept && (
                accepted ? (
                  <p className="text-sm font-semibold flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="inline-flex items-center gap-1.5 text-green-800 dark:text-green-300"><CheckCheck className="w-4 h-4" /> Accepted</span>
                    {accepted.received.length > 0 && <span>{accepted.received.length} received</span>}
                    {accepted.missing.length > 0 && <span className="text-red-700 dark:text-red-300">Missing: {accepted.missing.join(", ")}</span>}
                    {accepted.leftToDecide.length > 0 && <span className="text-amber-700 dark:text-amber-300">To check: {accepted.leftToDecide.join(", ")}</span>}
                  </p>
                ) : (
                  <button type="button" onClick={accept} className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground font-semibold inline-flex items-center gap-2">
                    <CheckCheck className="w-5 h-5" /> Accept changes
                  </button>
                )
              )}
            </>
          )}
          <button type="button" onClick={() => setTaking(true)} className="min-h-10 px-3 rounded-lg border border-border text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-secondary">
            <Plus className="w-4 h-4" /> Another invoice
          </button>
        </>
      )}

      {taking && (
        <PageTaker taker={taker} busy={save.isPending} goLabel={(n) => (n > 1 ? `Scan ${n} pages` : "Scan invoice")} onGo={() => save.mutate()} />
      )}
      {save.isError && <p className="text-sm text-destructive">{(save.error as Error).message}</p>}
      {isFounder && view.data && (
        <ScanDestination toFinance={view.data.toFinance === true} onChanged={() => void qc.invalidateQueries({ queryKey: key })} />
      )}
    </div>
  );
}
