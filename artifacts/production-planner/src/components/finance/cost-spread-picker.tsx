/**
 * "Spread the cost" on a transaction or an Inbox invoice (Graeme, 1 Dec
 * 2026): Not spread (as before), a 12-month prepayment, or capital over 3 or
 * 5 years, from a first month. Saves the moment it's chosen, with a visible
 * state; the badge tells the finance team how to post it. The P&L's
 * Estimated view spreads unposted amounts the same way. Objective I.
 */
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarRange, Check, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { SPREAD_OPTIONS, optionValue, spreadSummary, type Spread } from "@/lib/cost-spread";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/** The amber badge on a row that's marked to spread. */
export function SpreadBadge({ spread, className }: { spread: Spread | null; className?: string }) {
  if (!spread) return null;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100 px-2.5 py-0.5 text-xs font-semibold", className)}>
      <CalendarRange className="h-3.5 w-3.5" /> {spreadSummary(spread)}
    </span>
  );
}

export function CostSpreadPicker({ target, spread, defaultFrom, compact }: {
  target: { lineId: number } | { invoiceId: number };
  spread: Spread | null;
  /** "YYYY-MM" — the transaction's or invoice's own month. */
  defaultFrom: string;
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const [value, setValue] = useState(optionValue(spread));
  const [from, setFrom] = useState(spread?.from ?? defaultFrom);
  useEffect(() => { setValue(optionValue(spread)); setFrom(spread?.from ?? defaultFrom); }, [spread?.kind, spread?.months, spread?.from, defaultFrom]);
  const save = useMutation({
    mutationFn: async (next: { value: string; from: string }) => {
      const opt = SPREAD_OPTIONS.find(o => o.value === next.value);
      const url = "lineId" in target
        ? `${BASE}/api/finance/lines/${target.lineId}/spread`
        : `${BASE}/api/finance/invoices/${target.invoiceId}/spread`;
      const r = await fetch(url, {
        method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ spread: opt ? { kind: opt.kind, months: opt.months, from: next.from } : null }),
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't save");
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["/api/finance/lines"] });
      void qc.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
      void qc.invalidateQueries({ queryKey: ["pnl-qbo-unposted"] });
    },
  });
  const choose = (v: string) => { setValue(v); save.mutate({ value: v, from }); };
  const pickFrom = (m: string) => { if (!/^\d{4}-\d{2}$/.test(m)) return; setFrom(m); if (value) save.mutate({ value, from: m }); };
  const state = save.isPending ? "Saving…" : save.isError ? `Not saved — ${(save.error as Error).message}` : save.isSuccess ? "Saved" : "";

  return (
    <div className={cn("flex flex-wrap items-center gap-2", compact ? "text-sm" : "")}>
      <span className="text-sm font-semibold">Spread the cost</span>
      <select value={value} onChange={(e) => choose(e.target.value)} disabled={save.isPending}
        className="h-10 rounded-lg border-2 border-border bg-background px-2 text-sm font-medium" aria-label="Spread the cost">
        <option value="">Not spread</option>
        {SPREAD_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {value && (
        <label className="inline-flex items-center gap-1.5 text-sm">
          from
          <input type="month" value={from} onChange={(e) => pickFrom(e.target.value)} disabled={save.isPending}
            className="h-10 rounded-lg border-2 border-border bg-background px-2" aria-label="First month" />
        </label>
      )}
      {state && (
        <span className={cn("text-xs inline-flex items-center gap-1", save.isError ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
          {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : save.isSuccess ? <Check className="h-3.5 w-3.5" /> : null}{state}
        </span>
      )}
    </div>
  );
}
