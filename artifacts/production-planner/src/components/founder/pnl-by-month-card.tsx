// QuickBooks "Profit and Loss by Month" on the founder P&L page (Graeme,
// 18 Nov 2026; Objective I, finance & reporting). Read only: the figures come
// straight from QuickBooks (accrual basis), laid out like his report there —
// months across, groups that open to their accounts.
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, RefreshCw, AlertTriangle } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { applyUnpostedEstimate, type PnlLine, type UnpostedSpend } from "@/lib/pnl-estimate";
import { monthlyAverage, monthsForAverage } from "@/lib/pnl-average";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface PnlByMonth {
  fromMonth: string;
  toMonth: string;
  months: Array<{ key: string; label: string }>;
  lines: PnlLine[];
  basis: string | null;
  fetchedAt: string;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthOptions(): Array<{ key: string; label: string }> {
  const now = new Date();
  const out: Array<{ key: string; label: string }> = [];
  for (let y = now.getFullYear(); y >= 2020; y--) {
    for (let m = 12; m >= 1; m--) {
      if (y === now.getFullYear() && m > now.getMonth() + 1) continue;
      out.push({ key: `${y}-${String(m).padStart(2, "0")}`, label: `${MONTH_NAMES[m - 1]} ${y}` });
    }
  }
  return out;
}

async function fetchPnlByMonth(fromMonth: string | null, toMonth: string | null, fresh: boolean): Promise<PnlByMonth> {
  const q = new URLSearchParams();
  if (fromMonth) q.set("fromMonth", fromMonth);
  if (toMonth) q.set("toMonth", toMonth);
  if (fresh) q.set("fresh", "1");
  const res = await fetch(`${BASE}/api/pnl-qbo/by-month?${q}`, { credentials: "include" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? "Couldn't load the QuickBooks P&L");
  return body as PnlByMonth;
}

const gbp0 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 });
const num2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function cell(n: number): string {
  return n === 0 ? "" : num2.format(n);
}

// The lines that tell the story are bold, and their losses strong red; the
// rest — Cost of Sales, Expenses, Other Income/Expenses, Net Other Income and
// every account — are plain, with losses in a light red (Graeme, 24 Nov 2026).
const KEY_LINES = new Set(["Income", "GrossProfit", "NetOperatingIncome", "NetIncome"]);
const isKeyLine = (l: PnlLine) => l.depth === 0 && l.group != null && KEY_LINES.has(l.group);
const lossClass = (n: number, key: boolean) =>
  n >= 0 ? "" : key ? "text-red-600 dark:text-red-400" : "text-red-400 dark:text-red-300/70";

function findGroup(lines: PnlLine[], group: string): PnlLine | undefined {
  return lines.find(l => l.group === group && l.depth === 0);
}

export function PnlByMonthCard() {
  const queryClient = useQueryClient();
  const [range, setRange] = useState<{ fromMonth: string; toMonth: string } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const options = useMemo(monthOptions, []);

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ["pnl-qbo-by-month", range?.fromMonth ?? null, range?.toMonth ?? null],
    queryFn: () => fetchPnlByMonth(range?.fromMonth ?? null, range?.toMonth ?? null, false),
    staleTime: 10 * 60 * 1000,
  });

  const fromMonth = range?.fromMonth ?? data?.fromMonth ?? "";
  const toMonth = range?.toMonth ?? data?.toMonth ?? "";

  // "Estimated": card transactions not yet posted in QuickBooks, added into
  // the lines they'll be posted to (Graeme, 1 Dec 2026; lib/pnl-estimate.ts).
  const [estimated, setEstimated] = useState(false);
  const unposted = useQuery({
    queryKey: ["pnl-qbo-unposted", fromMonth, toMonth],
    enabled: estimated && !!fromMonth && !!toMonth,
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/pnl-qbo/unposted?${new URLSearchParams({ fromMonth, toMonth })}`, { credentials: "include" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((body as { error?: string }).error ?? "Couldn't add up the unposted transactions");
      return body as { spend: UnpostedSpend[]; dla: number };
    },
    staleTime: 60_000,
  });
  const est = useMemo(
    () => (estimated && data && unposted.data ? applyUnpostedEstimate(data.months, data.lines, unposted.data.spend) : null),
    [estimated, data, unposted.data],
  );
  const lines: PnlLine[] = est?.lines ?? data?.lines ?? [];

  // Refresh skips the server's half-hour hold and asks QuickBooks again.
  const queryKey = ["pnl-qbo-by-month", range?.fromMonth ?? null, range?.toMonth ?? null];
  const refresh = useMutation({
    mutationFn: () => fetchPnlByMonth(fromMonth || null, toMonth || null, true),
    onSuccess: fresh => queryClient.setQueryData(queryKey, fresh),
  });

  function pick(which: "fromMonth" | "toMonth", value: string) {
    const next = { fromMonth, toMonth, [which]: value };
    if (next.fromMonth > next.toMonth) {
      if (which === "fromMonth") next.toMonth = value; else next.fromMonth = value;
    }
    setRange(next);
  }

  function toggle(key: string) {
    setOpen(prev => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key); else n.add(key);
      return n;
    });
  }

  const allSectionKeys = useMemo(() => {
    const keys: string[] = [];
    const walk = (ls: PnlLine[]) => { for (const l of ls) { if (l.children.length) { keys.push(l.key); walk(l.children); } } };
    walk(lines);
    return keys;
  }, [lines]);
  const allOpen = allSectionKeys.length > 0 && allSectionKeys.every(k => open.has(k));

  const income = data ? findGroup(lines, "Income") : undefined;
  const gross = data ? findGroup(lines, "GrossProfit") : undefined;
  const expenses = data ? findGroup(lines, "Expenses") : undefined;
  const net = data ? findGroup(lines, "NetIncome") : undefined;
  // Monthly averages under each total (Graeme, 1 Dec 2026): finished months
  // with income only (lib/pnl-average).
  const nowMonth = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; })();
  const avgMonths = data ? monthsForAverage(data.months.map(m => m.key), income?.amounts, nowMonth) : { indexes: [] };
  const avgOf = (l?: PnlLine) => monthlyAverage(l?.amounts, avgMonths);
  const pct = (n?: number) => (income && income.total ? `${((n ?? 0) / income.total * 100).toFixed(1)}% of income` : undefined);

  const rows: PnlLine[] = [];
  const walk = (ls: PnlLine[]) => {
    for (const l of ls) {
      rows.push(l);
      if (l.children.length && open.has(l.key)) walk(l.children);
    }
  };
  walk(lines);

  const fetchedAt = data?.fetchedAt
    ? new Date(data.fetchedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" })
    : null;

  return (
    <section className="glass-panel rounded-2xl overflow-hidden">
      <div className="p-5 flex flex-wrap items-end justify-between gap-4 border-b border-border">
        <div>
          <h2 className="text-lg font-display font-bold">Profit and Loss by Month</h2>
          <p className="text-sm text-muted-foreground">
            From QuickBooks · {data?.basis ?? "Accrual"} basis{fetchedAt ? ` · read at ${fetchedAt}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block text-xs text-muted-foreground mb-1">From</span>
            <select
              value={fromMonth}
              onChange={e => pick("fromMonth", e.target.value)}
              className="h-11 rounded-lg border border-border bg-background px-3"
            >
              {options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-xs text-muted-foreground mb-1">To</span>
            <select
              value={toMonth}
              onChange={e => pick("toMonth", e.target.value)}
              className="h-11 rounded-lg border border-border bg-background px-3"
            >
              {options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </label>
          <label className="h-11 inline-flex items-center gap-2 px-3 rounded-lg border border-border bg-background text-sm font-medium cursor-pointer">
            <Switch checked={estimated} onCheckedChange={setEstimated} aria-label="Estimate unposted transactions" />
            Estimated
          </label>
          <button
            onClick={() => refresh.mutate()}
            disabled={isFetching || refresh.isPending}
            className="h-11 inline-flex items-center gap-2 px-4 rounded-lg border border-border bg-background text-sm font-medium hover:bg-secondary disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${isFetching || refresh.isPending ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {estimated && (
        <p className="mx-5 mt-4 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 text-sm text-amber-900 dark:text-amber-200">
          {unposted.isLoading ? "Adding up the card transactions not yet posted…"
            : unposted.error ? (unposted.error as Error).message
            : est ? <>
                Estimate: includes <b>{gbp0.format(est.added)}</b> of card transactions not yet posted in QuickBooks, added to the lines they'll
                be posted to — shown in amber. Amounts as charged; VAT comes off only where an invoice gives it.
                {(unposted.data?.dla ?? 0) > 0 && <> Director's Loan Account ({gbp0.format(unposted.data!.dla)}) left out.</>}
                {est.unmatched.length > 0 && <> No account found for: {est.unmatched.join(", ")} — under Expenses as "Not posted yet".</>}
              </>
            : null}
        </p>
      )}

      {(error || refresh.error) && (
        <p className="m-5 p-4 rounded-xl bg-destructive/5 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {(error ?? refresh.error) instanceof Error ? (error ?? refresh.error)!.message : "Couldn't load the QuickBooks P&L"}
        </p>
      )}

      {/* Headline cards for the range */}
      <div className="p-5 grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { title: "Income", line: income, sub: undefined },
          { title: "Gross profit", line: gross, sub: pct(gross?.total) },
          { title: "Expenses", line: expenses, sub: pct(expenses?.total) },
          { title: "Net income", line: net, sub: pct(net?.total) },
        ].map(k => (
          <div key={k.title} className="rounded-2xl bg-secondary/40 p-5">
            <p className="text-sm font-medium text-muted-foreground">{k.title}</p>
            {isLoading ? <Skeleton className="h-8 w-28 mt-2" /> : (
              <p className={`text-2xl font-display font-bold mt-1 ${(k.line?.total ?? 0) < 0 ? "text-red-600" : ""}`}>
                {k.line ? gbp0.format(k.line.total) : "—"}
              </p>
            )}
            {k.sub && <p className="text-xs text-muted-foreground mt-1">{k.sub}</p>}
            {!isLoading && avgOf(k.line) != null && (
              <p className="text-sm mt-2 pt-2 border-t border-border/60">
                <span className={`font-semibold tabular-nums ${avgOf(k.line)! < 0 ? "text-red-600" : ""}`}>{gbp0.format(avgOf(k.line)!)}</span>
                <span className="text-muted-foreground"> a month</span>
                <span className="block text-xs text-muted-foreground">average of {avgMonths.indexes.length} full month{avgMonths.indexes.length === 1 ? "" : "s"}</span>
              </p>
            )}
          </div>
        ))}
      </div>

      {/* The report itself */}
      {isLoading ? (
        <div className="px-5 pb-5 space-y-2">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-7 w-full" />)}</div>
      ) : data && data.lines.length > 0 ? (
        <div className="px-5 pb-5">
          <div className="flex justify-end mb-2">
            <button
              onClick={() => setOpen(allOpen ? new Set() : new Set(allSectionKeys))}
              className="text-sm font-medium text-primary hover:underline"
            >
              {allOpen ? "Collapse all" : "Expand all"}
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm tabular-nums">
              <thead className="bg-secondary/50">
                <tr>
                  <th className="sticky left-0 z-10 bg-secondary text-left font-semibold px-3 py-2 min-w-[14rem]" />
                  {data.months.map(m => <th key={m.key} className="text-right font-semibold px-3 py-2 whitespace-nowrap">{m.label}</th>)}
                  <th className="text-right font-semibold px-3 py-2">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(l => {
                  const bold = isKeyLine(l);
                  const isTotal = l.kind === "total";
                  return (
                    <tr key={l.key} className={`border-t border-border ${isTotal ? "bg-secondary/30" : ""}`}>
                      <td className={`sticky left-0 z-10 px-3 py-2 ${isTotal ? "bg-secondary" : "bg-background"} ${bold ? "font-bold" : ""}`}>
                        <div className="flex items-center gap-1" style={{ paddingLeft: `${l.depth * 1.1}rem` }}>
                          {l.children.length > 0 ? (
                            <button onClick={() => toggle(l.key)} className="flex items-center gap-1 text-left hover:text-primary">
                              {open.has(l.key) ? <ChevronDown className="w-4 h-4 shrink-0" /> : <ChevronRight className="w-4 h-4 shrink-0" />}
                              <span>{l.name}</span>
                            </button>
                          ) : (
                            <span className={l.depth > 0 ? "pl-5" : ""}>{l.name}</span>
                          )}
                        </div>
                      </td>
                      {l.amounts.map((a, i) => {
                        const e = l.estimate?.[i] ?? 0;
                        return (
                          <td key={i} title={e ? `Includes ${num2.format(Math.abs(e))} not yet posted (estimate)` : undefined}
                            className={`text-right px-3 py-2 whitespace-nowrap ${bold ? "font-bold" : ""} ${e ? "text-amber-700 dark:text-amber-300 italic" : lossClass(a, bold)}`}>{cell(a)}</td>
                        );
                      })}
                      <td className={`text-right px-3 py-2 whitespace-nowrap ${bold ? "font-bold" : ""} ${lossClass(l.total, bold)}`}>
                        {l.total === 0 ? "" : gbp0.format(l.total)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : data ? (
        <p className="px-5 pb-5 text-sm text-muted-foreground">QuickBooks has nothing for these months.</p>
      ) : null}
    </section>
  );
}
