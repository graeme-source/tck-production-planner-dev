/**
 * "Same transaction?" on Outstanding transactions (Graeme, 1 Dec 2026): a
 * transaction added by hand and its card-statement copy, side by side for a
 * person to decide — merge them into the card one, or keep both. Nothing is
 * merged without someone saying so. Pairs: GET /api/finance/lines/duplicates
 * (api lib/finance/line-duplicates.ts). Objective I.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface DupReviewLine {
  id: number; source: string; lineDate: string; descriptor: string; merchant: string | null;
  amount: string; cardLast4: string | null; cardholder: string | null; vendorId: number | null; status: string;
}
interface Pair { handId: number; cardId: number; days: number; why: string }

const SOURCE: Record<string, string> = { manual: "Added by hand", qbo: "From QuickBooks", capital_on_tap: "Card statement", allica: "Bank statement" };
const ukDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

async function post(path: string, body: object) {
  const r = await fetch(`${BASE}/api/finance/lines/duplicates/${path}`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? "Couldn't save that");
}

export function DuplicateReview({ lines, vendorName }: { lines: readonly DupReviewLine[]; vendorName: (id: number | null) => string | null }) {
  const q = useQuery<{ pairs: Pair[] }>({
    queryKey: ["/api/finance/lines/duplicates"],
    queryFn: async () => {
      const r = await fetch(`${BASE}/api/finance/lines/duplicates`, { credentials: "include" });
      if (!r.ok) throw new Error("Couldn't check for duplicates");
      return r.json();
    },
    staleTime: 60_000,
  });
  const byId = new Map(lines.map((l) => [l.id, l]));
  const pairs = (q.data?.pairs ?? []).filter((p) => byId.has(p.handId) && byId.has(p.cardId));
  if (pairs.length === 0) return null;
  return (
    <section className="rounded-2xl border-2 border-amber-300 bg-amber-50/60 dark:bg-amber-950/20 p-3 sm:p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Copy className="h-5 w-5 text-amber-700 dark:text-amber-300" />
        <h2 className="font-bold text-lg">Same transaction? · {pairs.length} to check</h2>
      </div>
      {pairs.map((p) => (
        <PairCard key={`${p.handId}:${p.cardId}`} pair={p} hand={byId.get(p.handId)!} card={byId.get(p.cardId)!} vendorName={vendorName} />
      ))}
    </section>
  );
}

function LineSummary({ l, vendorName }: { l: DupReviewLine; vendorName: (id: number | null) => string | null }) {
  const name = vendorName(l.vendorId) ?? l.merchant ?? l.descriptor;
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-xl bg-background border px-3 py-2">
      <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground w-32 shrink-0">{SOURCE[l.source] ?? l.source}</span>
      <span className="font-semibold">{name}</span>
      <span className="text-sm text-muted-foreground">
        {ukDay(l.lineDate)}{l.cardholder ? ` · ${l.cardholder}` : ""}{l.cardLast4 ? ` · card ${l.cardLast4}` : ""}
        {name !== l.descriptor ? ` · ${l.descriptor}` : ""}
      </span>
      <span className="ml-auto font-bold tabular-nums">£{Number(l.amount).toFixed(2)}</span>
    </div>
  );
}

function PairCard({ pair, hand, card, vendorName }: { pair: Pair; hand: DupReviewLine; card: DupReviewLine; vendorName: (id: number | null) => string | null }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["/api/finance/lines/duplicates"] });
    void qc.invalidateQueries({ queryKey: ["/api/finance/lines"] });
  };
  const merge = useMutation({
    mutationFn: () => post("merge", { handId: hand.id, cardId: card.id }),
    onSuccess: () => { toast({ title: "Merged into the card transaction", description: "Its files, note and category came across." }); refresh(); },
    onError: (e: Error) => toast({ title: "Couldn't merge them", description: e.message, variant: "destructive" }),
  });
  const keep = useMutation({
    mutationFn: () => post("keep-both", { handId: hand.id, cardId: card.id }),
    onSuccess: () => { toast({ title: "Kept as two transactions", description: "They won't be asked about again." }); refresh(); },
    onError: (e: Error) => toast({ title: "Couldn't save that", description: e.message, variant: "destructive" }),
  });
  const busy = merge.isPending || keep.isPending;
  return (
    <div className="rounded-xl border bg-card p-3 space-y-2">
      <p className="text-sm font-semibold">{pair.why}</p>
      <div className="space-y-1.5">
        <LineSummary l={hand} vendorName={vendorName} />
        <LineSummary l={card} vendorName={vendorName} />
      </div>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2">
          <span className="text-sm flex-1 min-w-[14rem]">
            Merge into the card transaction? Files, notes, category and posted move across, and the {SOURCE[hand.source]?.toLowerCase() ?? "other"} copy goes.
          </span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
          <Button size="sm" disabled={busy} onClick={() => merge.mutate()}>
            {merge.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Yes, merge them
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => setConfirming(true)}>Same transaction — merge</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => keep.mutate()}>
            {keep.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Different — keep both
          </Button>
        </div>
      )}
    </div>
  );
}
