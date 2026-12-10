/**
 * "Booked twice at APC" (Graeme, 7 Dec 2026) — on the packing screen. Two
 * computers booked the day's labels at once and 89 orders got two live
 * consignments. Packing prints the newest one for each order; the other is a
 * spare. This card says how many spares there are and cancels them at APC
 * on a confirm — only ever the spare, never the label that goes on the box
 * (the rule is on the server: api lib/apc-duplicate-consignments.ts).
 * A warning only when it's needed (Graeme, 7 Dec 2026): nothing shows on a
 * day with no order booked twice; on a day spares were cancelled it says
 * "Duplicates cancelled" for the rest of that day. Objective C.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { ShopifyOrderNumber } from "@/components/shopify-order-link";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface Duplicates {
  date: string;
  orders: Array<{ orderId: number; orderName: string | null; keep: string; spares: string[] }>;
  leftAlone: Array<{ orderId: number; orderName: string | null; why: string }>;
  spareCount: number;
  /** Spares already cancelled at APC today. */
  cancelledToday?: number;
}
interface CancelResult { asked: number; cancelled: number; failed: Array<{ waybill: string; error: string }>; skipped: number }

const KEY = ["apc-duplicate-consignments"] as const;

export function ApcDuplicateConsignmentsCard({ onChanged }: { onChanged?: () => void }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<CancelResult | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const q = useQuery<Duplicates>({
    queryKey: KEY,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const res = await fetch(`${BASE}/api/fulfilment/duplicate-consignments`, { credentials: "include", signal });
      // No "Book APC labels" permission: nothing to show.
      if (res.status === 403) return { date: "", orders: [], leftAlone: [], spareCount: 0, cancelledToday: 0 };
      if (!res.ok) throw new Error("Couldn't check for orders booked twice");
      return res.json();
    },
  });

  const cancel = useMutation({
    mutationFn: async (waybills: string[]) => {
      const res = await fetch(`${BASE}/api/fulfilment/duplicate-consignments/cancel-spares`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ waybills }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Couldn't cancel the spares");
      return data as CancelResult;
    },
    onSuccess: (data) => {
      setResult(data);
      toast({ title: `${data.cancelled} spare ${data.cancelled === 1 ? "consignment" : "consignments"} cancelled at APC` });
    },
    onError: (err) => toast({ title: "Nothing more was cancelled", description: err instanceof Error ? err.message : String(err), variant: "destructive" }),
    onSettled: () => { setConfirming(false); void qc.invalidateQueries({ queryKey: KEY }); onChanged?.(); },
  });

  const d = q.data;
  const spares = d?.orders.flatMap(o => o.spares) ?? [];
  const nothingLeft = spares.length === 0 && (d?.leftAlone.length ?? 0) === 0;
  // The server's count survives a refresh and shows on every screen; the
  // result just back from a cancel covers the moment before it is re-read.
  const cancelledToday = Math.max(d?.cancelledToday ?? 0, result?.cancelled ?? 0);
  if (!d || (nothingLeft && (cancelledToday === 0 || dismissed))) return null;

  if (nothingLeft) {
    return (
      <div className="rounded-2xl border-2 border-emerald-400 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/30 p-4 flex items-center gap-3">
        <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0" />
        <p className="flex-1 text-base font-semibold text-emerald-900 dark:text-emerald-100">
          Duplicates cancelled: {cancelledToday} spare {cancelledToday === 1 ? "consignment" : "consignments"} cancelled at APC today. Every order has one label.
        </p>
        <button onClick={() => setDismissed(true)} aria-label="Dismiss" className="p-2 rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-900/40"><X className="w-5 h-5" /></button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border-2 border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-3">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-lg font-bold text-amber-900 dark:text-amber-100">
            {d.orders.length} {d.orders.length === 1 ? "order was" : "orders were"} booked twice at APC today
          </p>
          <p className="text-sm text-amber-900/80 dark:text-amber-100/80">
            Packing prints the newer label for each. The {spares.length === 1 ? "other one is a spare" : `other ${spares.length} are spares`} that will never be printed.
          </p>
        </div>
      </div>

      {result && result.failed.length > 0 && (
        <p className="text-sm font-medium text-red-700 dark:text-red-300">
          {result.failed.length} couldn't be cancelled ({result.failed[0]!.error}). They are still listed — try again.
        </p>
      )}
      {d.leftAlone.length > 0 && (
        <p className="text-sm text-amber-900 dark:text-amber-100">
          Check by hand:{" "}
          {d.leftAlone.map((o, i) => (
            <span key={o.orderId}>{i > 0 ? ", " : ""}<ShopifyOrderNumber orderId={o.orderId} name={o.orderName ?? String(o.orderId)} className="font-semibold" /></span>
          ))}
          {" "}— more than one label already printed or sent.
        </p>
      )}

      {spares.length > 0 && (confirming ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button onClick={() => cancel.mutate(spares)} disabled={cancel.isPending}
            className="min-h-14 rounded-xl bg-red-600 hover:bg-red-700 text-white text-base font-bold flex items-center justify-center gap-2 disabled:opacity-60">
            {cancel.isPending ? <><Loader2 className="w-5 h-5 animate-spin" /> Cancelling at APC… keep this open</> : `Yes, cancel ${spares.length} at APC`}
          </button>
          <button onClick={() => setConfirming(false)} disabled={cancel.isPending}
            className="min-h-14 rounded-xl border border-border bg-background text-base font-medium disabled:opacity-60">
            Not now
          </button>
        </div>
      ) : (
        <button onClick={() => setConfirming(true)}
          className="w-full min-h-14 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-base font-bold">
          Cancel the {spares.length} spare {spares.length === 1 ? "consignment" : "consignments"} at APC
        </button>
      ))}
    </div>
  );
}
