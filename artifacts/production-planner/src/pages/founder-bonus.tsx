/**
 * The Business → Bonus calculator (Graeme, 29 Oct 2026): Tommy's monthly
 * bonus with every number tweakable. The founder's alone — not opened by the
 * founder.sales grant Tommy has — and behind the private PIN, which the
 * server enforces too (routes/staff-bonus.ts). Maths: lib/staff-bonus.ts.
 *
 * Top: try a month and see what's paid and why. Revenue is the month's sales
 * (6 Nov 2026; the same as Month to Date on Numbers), and net operating profit
 * comes from the QuickBooks Profit and Loss report for finished months. A typed
 * figure replaces either, autosaved per month, and finished months without a
 * profit are flagged.
 * Middle: what each revenue level pays and the profit it needs.
 * Bottom: the scheme's own numbers, saved as you type (visible save state).
 * Objective I.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Redirect } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart2, Check, Loader2, Lock, PiggyBank, RotateCcw, SlidersHorizontal, TableProperties } from "lucide-react";
import { monthLabel } from "@workspace/revenue-targets";
import { useFounderArea } from "@/hooks/use-founder-area";
import { useSensitivePinGate } from "@/hooks/use-sensitive-pin-gate";
import { useAutosave } from "@/hooks/use-autosave";
import { FounderNav } from "@/components/founder-nav";
import { PageHeader } from "@/components/page-header";
import { SaveChip } from "@/components/save-chip";
import { cn } from "@/lib/utils";
import {
  DEFAULT_BONUS_SCHEME, bonusFor, curveTop, bonusLadder, bonusRevenue, monthsAwaitingProfit,
  type BonusMonthEntry, type BonusScheme,
} from "@/lib/staff-bonus";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const gbp = (n: number) => `£${Math.round(n).toLocaleString("en-GB")}`;

interface SchemeResponse {
  scheme: Partial<BonusScheme> | null;
  savedAt: string | null;
  thisMonth: string;
  months: Array<{ month: string; minimum: number; stretch: number | null }>;
  entries?: Record<string, BonusMonthEntry>;
  qboProfits?: Record<string, number | null>;
  /** Best finished month before each month — the curve tops out there when it's below the stretch. */
  bestMonths?: Record<string, BestMonth | null>;
}

interface BestMonth { month: string; revenue: number }

/** GET /api/staff-bonus/month/:month. */
interface MonthResponse {
  month: string;
  revenue: { total: number; orders: number; complete: boolean } | null;
  revenueError: string | null;
  /** Net operating profit from QuickBooks, for a finished month. */
  qboProfit: number | null;
  qboError: string | null;
  entry: BonusMonthEntry;
}

/** "" → null (cleared); a number → it; anything half-typed ("-") → undefined. */
function parseMoney(text: string): number | null | undefined {
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

class HttpError extends Error { constructor(readonly status: number, msg: string) { super(msg); } }

export default function FounderBonus() {
  const { ready, isFounder, home } = useFounderArea();
  useSensitivePinGate({ enabled: ready && isFounder, includeAdmins: true, entryKey: "bonus-calculator", scope: "people" });
  if (!ready) return null;
  if (!isFounder) return <Redirect to={home ?? "/"} />;
  return (
    <div className="space-y-6">
      <FounderNav />
      <PageHeader title="Bonus calculator" description="Tommy's monthly bonus — try a month, see what it pays, and change the scheme. Only you can see this." />
      <BonusCalculator />
    </div>
  );
}

function BonusCalculator() {
  const q = useQuery({
    queryKey: ["staff-bonus-scheme"],
    queryFn: async (): Promise<SchemeResponse> => {
      const r = await fetch(`${BASE}/api/staff-bonus/scheme`, { credentials: "include" });
      if (!r.ok) throw new HttpError(r.status, ((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
      return r.json();
    },
    // 423 = waiting for the private PIN: keep trying quietly until it's in.
    retry: (n, err) => (err instanceof HttpError && err.status === 423 ? n < 150 : n < 2),
    retryDelay: 2000,
  });

  if (q.isPending || (q.isError && q.error instanceof HttpError && q.error.status === 423)) {
    return (
      <div className="rounded-2xl border-2 border-border bg-card p-8 flex items-center justify-center gap-3 text-lg text-muted-foreground">
        <Lock className="w-6 h-6" /> Enter your private PIN to open the bonus calculator.
      </div>
    );
  }
  if (q.isError) return <p className="text-destructive text-lg">{q.error.message}</p>;
  return <Loaded data={q.data} />;
}

function Loaded({ data }: { data: SchemeResponse }) {
  const [scheme, setScheme] = useState<BonusScheme>({ ...DEFAULT_BONUS_SCHEME, ...(data.scheme ?? {}) });
  const monthTargets = (m: string) => data.months.find(x => x.month === m);
  const [month, setMonth] = useState(data.thisMonth);
  const [minimum, setMinimum] = useState(String(monthTargets(data.thisMonth)?.minimum ?? 110000));
  const [stretch, setStretch] = useState(String(monthTargets(data.thisMonth)?.stretch ?? ""));
  const awaiting = monthsAwaitingProfit(data.months.map(m => m.month), data.thisMonth, data.entries ?? {}, data.qboProfits ?? {});

  const pickMonth = (m: string) => {
    setMonth(m);
    const t = monthTargets(m);
    if (t) { setMinimum(String(t.minimum)); setStretch(t.stretch != null ? String(t.stretch) : ""); }
  };
  const t = monthTargets(month);
  const targetsChanged = !!t && (Number(minimum) !== t.minimum || (t.stretch != null && Number(stretch) !== t.stretch));

  const min = Number(minimum) || 0;
  const str = Number(stretch) || min;
  // The curve tops out at the best-ever month when that's below the stretch
  // (Graeme, 29 Nov 2026) — lib/staff-bonus.ts curveTop.
  const best = data.bestMonths?.[month] ?? null;
  const top = curveTop(min, str, best?.revenue);
  const bestTop = best != null && top !== str ? best : null;
  const ladder = useMemo(() => (min > 0 ? bonusLadder(min, top, scheme) : []), [min, top, scheme]);

  // ── Autosave the scheme ──────────────────────────────────────────────
  const save = useMutation({
    mutationFn: async (s: BonusScheme) => {
      const r = await fetch(`${BASE}/api/staff-bonus/scheme`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(s),
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    },
  });
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const id = setTimeout(() => save.mutate(scheme), 700);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheme]);
  const setNum = (k: keyof BonusScheme) => (v: string) => {
    const n = Number(v);
    if (v.trim() !== "" && Number.isFinite(n) && n >= 0) setScheme(s => ({ ...s, [k]: n }));
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      {/* ── Try a month ── */}
      <section className="rounded-2xl border-2 border-border bg-card p-5 space-y-4">
        <h2 className="text-xl font-bold flex items-center gap-2"><PiggyBank className="w-6 h-6 text-primary" /> Try a month</h2>
        <div className="flex flex-wrap gap-2">
          {data.months.map(m => (
            <button key={m.month} type="button" onClick={() => pickMonth(m.month)}
              className={cn("min-h-11 px-4 rounded-full border-2 text-base font-semibold",
                month === m.month ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:bg-secondary/60")}>
              {monthLabel(m.month, { short: true })}
              {awaiting.includes(m.month) && <span className="ml-1.5 inline-block w-2.5 h-2.5 rounded-full bg-amber-500 align-middle" aria-label="profit to enter" />}
            </button>
          ))}
        </div>
        {awaiting.length > 0 && (
          <p className="text-sm font-semibold text-amber-700 dark:text-amber-400">
            Profit to enter: {awaiting.map(m => monthLabel(m, { short: true })).join(", ")}
          </p>
        )}
        <MonthFigures
          key={month}
          month={month}
          isFuture={month > data.thisMonth}
          min={min}
          top={top}
          bestTop={bestTop}
          scheme={scheme}
          targets={(
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <MoneyField label="Minimum target" value={minimum} onChange={setMinimum} />
                <MoneyField label="Stretch target" value={stretch} onChange={setStretch} placeholder="Not set" />
              </div>
              {bestTop && (
                <p className="text-sm rounded-xl bg-primary/10 px-3 py-2">
                  <strong>Best month so far: {monthLabel(bestTop.month)}, {gbp(bestTop.revenue)}.</strong> That's under the stretch, so the bonus reaches {gbp(scheme.atStretch)} there, then adds {gbp(scheme.perStep)} for every {gbp(scheme.step)} above it, up to {gbp(Math.max(scheme.maxBonus, scheme.atStretch))}.
                </p>
              )}
              {targetsChanged && (
                <button type="button" onClick={() => pickMonth(month)} className="text-sm font-semibold text-primary inline-flex items-center gap-1.5">
                  <RotateCcw className="w-4 h-4" /> Back to {monthLabel(month)}'s targets
                </button>
              )}
            </>
          )}
        />
      </section>

      {/* ── What it pays ── */}
      <section className="rounded-2xl border-2 border-border bg-card p-5 space-y-3">
        <h2 className="text-xl font-bold flex items-center gap-2"><TableProperties className="w-6 h-6 text-primary" /> What it pays</h2>
        <p className="text-sm text-muted-foreground">For {gbp(min)} minimum and {gbp(str)} stretch{bestTop ? `, topping out at the best month so far (${gbp(bestTop.revenue)})` : ""}. "Profit needed" is the profit for the bonus in full: the {scheme.profitFloorPct}% we keep plus the bonus.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-base">
            <thead>
              <tr className="text-left text-sm text-muted-foreground border-b border-border">
                <th className="py-2 pr-3 font-semibold">Revenue</th>
                <th className="py-2 px-3 font-semibold text-right">Bonus</th>
                <th className="py-2 pl-3 font-semibold text-right">Profit needed</th>
              </tr>
            </thead>
            <tbody>
              {ladder.map(r => (
                <tr key={r.revenue} className={cn("border-b border-border/50", r.revenue === top && "font-bold bg-primary/5")}>
                  <td className="py-2 pr-3 tabular-nums">{gbp(r.revenue)}{r.revenue === min ? " (minimum)" : r.revenue === top ? (bestTop ? " (best month)" : " (stretch)") : r.revenue === str ? " (stretch)" : ""}</td>
                  <td className="py-2 px-3 tabular-nums text-right">{gbp(r.bonus)}</td>
                  <td className="py-2 pl-3 tabular-nums text-right">{gbp(r.profitNeeded)}</td>
                </tr>
              ))}
              <tr><td className="py-2 pr-3 text-muted-foreground">Under {gbp(min)}</td><td className="py-2 px-3 text-right">£0</td><td /></tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* ── The scheme ── */}
      <section className="xl:col-span-2 rounded-2xl border-2 border-border bg-card p-5 space-y-4">
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="text-xl font-bold flex items-center gap-2 flex-1"><SlidersHorizontal className="w-6 h-6 text-primary" /> The scheme</h2>
          <span className="text-sm font-semibold inline-flex items-center gap-1.5" role="status">
            {save.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</>
              : save.isError ? <span className="text-destructive">Not saved — {save.error.message}</span>
              : save.isSuccess ? <><Check className="w-4 h-4 text-emerald-600" /> Saved</>
              : <span className="text-muted-foreground">Changes save as you type</span>}
          </span>
          <button type="button" onClick={() => setScheme(DEFAULT_BONUS_SCHEME)} className="min-h-11 px-4 rounded-xl border-2 border-border text-sm font-semibold hover:bg-secondary/60 inline-flex items-center gap-1.5">
            <RotateCcw className="w-4 h-4" /> Back to the agreed scheme
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <SchemeField label="Bonus at the minimum" prefix="£" value={scheme.atMinimum} onChange={setNum("atMinimum")} />
          <SchemeField label="Bonus at stretch" prefix="£" value={scheme.atStretch} onChange={setNum("atStretch")} />
          <SchemeField label="Extra above stretch" prefix="£" value={scheme.perStep} onChange={setNum("perStep")} />
          <SchemeField label="…for every" prefix="£" value={scheme.step} onChange={setNum("step")} />
          <SchemeField label="Most it ever pays" prefix="£" value={scheme.maxBonus} onChange={setNum("maxBonus")} />
          <SchemeField label="Profit we always keep" suffix="% of revenue" value={scheme.profitFloorPct} onChange={setNum("profitFloorPct")} />
          <SchemeField label="Employer NI on top" suffix="%" value={scheme.employerNiPct} onChange={setNum("employerNiPct")} />
          <div className="space-y-1">
            <span className="block text-sm font-semibold">How it climbs to stretch</span>
            <div className="flex flex-wrap gap-2">
              {[{ v: 1, l: "Straight" }, { v: 1.5, l: "Gentle" }, { v: 2, l: "Steep (agreed)" }, { v: 3, l: "Very steep" }].map(o => (
                <button key={o.v} type="button" onClick={() => setScheme(s => ({ ...s, curve: o.v }))}
                  className={cn("min-h-11 px-3 rounded-xl border-2 text-sm font-semibold",
                    scheme.curve === o.v ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:bg-secondary/60")}>
                  {o.l}
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          Revenue is that month's sales after refunds. Profit leaves out capital spending and one-offs you choose to leave out. Under the minimum there's no bonus; it climbs from the minimum bonus to the stretch bonus, then adds the extra for every step above stretch up to the most it pays. When the stretch is above our best month so far, the climb tops out at the best month instead, and the extra builds from there. It's never paid from profit below the share we always keep.
        </p>
      </section>
    </div>
  );
}

// ── One month: revenue + profit (QuickBooks or typed) + the bonus ──────────

function MonthFigures({ month, isFuture, min, top, bestTop, scheme, targets }: {
  month: string; isFuture: boolean; min: number; top: number; bestTop: BestMonth | null; scheme: BonusScheme; targets: ReactNode;
}) {
  const q = useQuery({
    queryKey: ["staff-bonus-month", month],
    queryFn: async (): Promise<MonthResponse> => {
      const r = await fetch(`${BASE}/api/staff-bonus/month/${month}`, { credentials: "include" });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
      return r.json();
    },
    staleTime: 5 * 60_000,
  });
  if (q.isPending) {
    return (
      <>
        <div className="rounded-xl border-2 border-dashed border-border px-4 py-5 flex items-center gap-2 text-base text-muted-foreground">
          <Loader2 className="w-5 h-5 animate-spin" /> Adding up {monthLabel(month)}…
        </div>
        {targets}
      </>
    );
  }
  if (q.isError) {
    return (
      <>
        <p className="text-destructive text-base">Couldn't load {monthLabel(month)}: {q.error.message}</p>
        {targets}
      </>
    );
  }
  return <MonthLoaded data={q.data} isFuture={isFuture} min={min} top={top} bestTop={bestTop} scheme={scheme} targets={targets} />;
}

function MonthLoaded({ data, isFuture, min, top, bestTop, scheme, targets }: {
  data: MonthResponse; isFuture: boolean; min: number; top: number; bestTop: BestMonth | null; scheme: BonusScheme; targets: ReactNode;
}) {
  const qc = useQueryClient();
  const month = data.month;
  const [profit, setProfit] = useState(data.entry.profit != null ? String(data.entry.profit) : "");
  const [override, setOverride] = useState(data.entry.revenueOverride != null ? String(data.entry.revenueOverride) : "");
  const [showOverride, setShowOverride] = useState(data.entry.revenueOverride != null);

  const saveEntry = async (patch: { profit?: number | null; revenueOverride?: number | null }) => {
    const r = await fetch(`${BASE}/api/staff-bonus/month/${month}`, {
      method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
    });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    const body = (await r.json()) as { entry: BonusMonthEntry };
    qc.setQueryData<MonthResponse>(["staff-bonus-month", month], old => (old ? { ...old, entry: body.entry } : old));
    // The "profit to enter" months come with the scheme.
    void qc.invalidateQueries({ queryKey: ["staff-bonus-scheme"] });
  };
  const profitSave = useAutosave((v: number | null) => saveEntry({ profit: v }));
  const overrideSave = useAutosave((v: number | null) => saveEntry({ revenueOverride: v }));

  const onProfit = (text: string) => {
    setProfit(text);
    const v = parseMoney(text);
    if (v !== undefined) profitSave.schedule(v);
  };
  const onOverride = (text: string) => {
    setOverride(text);
    const v = parseMoney(text);
    if (v !== undefined) overrideSave.schedule(v);
  };
  const backToActual = () => {
    setOverride("");
    setShowOverride(false);
    overrideSave.schedule(null);
    void overrideSave.flush();
  };

  const s = data.revenue;
  const typed = parseMoney(override);
  const usingOverride = typed != null;
  const rev = bonusRevenue(s?.total, typed ?? null);
  const typedProfit = parseMoney(profit);
  const pro = bonusRevenue(data.qboProfit, typedProfit ?? null);
  const profitHint = typedProfit != null
    ? (data.qboProfit != null ? `Using your figure. QuickBooks says ${gbp(data.qboProfit)}.` : "Using your figure.")
    : data.qboProfit != null ? "From the QuickBooks P&L. It can change until the month is signed off. Type a figure to use yours instead."
      : data.qboError ? `${data.qboError}. Type the figure instead.`
        : data.revenue?.complete ? "QuickBooks has no figure yet. Type it instead."
          : "QuickBooks fills this once the month has finished, or type a figure.";
  const result = rev != null && pro != null ? bonusFor({ revenue: rev, profit: pro, minimum: min, stretch: top }, scheme) : null;

  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <span className="block text-sm font-semibold">{s && !s.complete ? "Revenue so far this month" : "Revenue this month"}</span>
          <div className={cn("h-14 rounded-xl border-2 border-border bg-secondary/40 px-3 flex items-center gap-2 text-2xl font-bold tabular-nums",
            usingOverride && "opacity-50 line-through")}>
            <BarChart2 className="w-5 h-5 text-primary shrink-0" />
            {s ? gbp(s.total) : isFuture ? <span className="text-base font-semibold text-muted-foreground">Not started</span> : "—"}
          </div>
          {s && <span className="block text-xs text-muted-foreground">from {s.orders.toLocaleString("en-GB")} order{s.orders === 1 ? "" : "s"}{s.complete ? "" : " so far"}</span>}
          {data.revenueError && <span className="block text-xs font-semibold text-destructive">{data.revenueError}.</span>}
          {showOverride ? (
            <div className="pt-1 space-y-1">
              <MoneyField label="Your figure (used instead)" value={override} onChange={onOverride} onBlur={() => void overrideSave.flush()}
                status={<SaveChip state={overrideSave.state} error={overrideSave.error} onRetry={() => void overrideSave.flush()} />} />
              <button type="button" onClick={backToActual} className="min-h-11 text-sm font-semibold text-primary inline-flex items-center gap-1.5">
                <RotateCcw className="w-4 h-4" /> Use the actual figure
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setShowOverride(true)} className="min-h-11 text-sm font-semibold text-muted-foreground underline">
              Type a figure instead
            </button>
          )}
        </div>
        <MoneyField label="Net operating profit" value={profit} onChange={onProfit} onBlur={() => void profitSave.flush()}
          placeholder={data.qboProfit != null ? String(Math.round(data.qboProfit)) : "e.g. 7000"} big hint={profitHint}
          status={<SaveChip state={profitSave.state} error={profitSave.error} onRetry={() => void profitSave.flush()} />} />
      </div>
      {targets}
      {result && rev != null ? <BonusResultCard result={result} rev={rev} min={min} top={top} bestTop={bestTop} scheme={scheme} /> : (
        <p className="text-base text-muted-foreground rounded-xl border-2 border-dashed border-border px-4 py-5">
          {rev == null ? "Type a revenue figure to try this month." : "Enter the month's net operating profit to see the bonus."}
        </p>
      )}
    </>
  );
}

function BonusResultCard({ result, rev, min, top, bestTop, scheme }: {
  result: ReturnType<typeof bonusFor>; rev: number; min: number; top: number; bestTop: BestMonth | null; scheme: BonusScheme;
}) {
  return (
    <div className={cn("rounded-2xl border-2 p-5 space-y-3",
      result.paid > 0 ? "border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30" : "border-border bg-secondary/40")}>
      <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Bonus paid</p>
      <p className="text-5xl font-black tabular-nums">{gbp(result.paid)}</p>
      <p className="text-base">
        {result.reason === "below-minimum" && <>Revenue is under the {gbp(min)} minimum, so there's no bonus.</>}
        {result.reason === "full" && <>Revenue earns {gbp(result.revenueBonus)}, and there's {gbp(result.room)} of profit above the {scheme.profitFloorPct}% we keep, so it's paid in full.</>}
        {result.reason === "cut-by-profit" && <>Revenue earns {gbp(result.revenueBonus)}, but only {gbp(result.room)} of profit is above the {scheme.profitFloorPct}% we keep, so it's cut to that.</>}
        {result.reason === "no-profit-room" && <>Revenue earns {gbp(result.revenueBonus)}, but profit isn't above the {scheme.profitFloorPct}% we keep ({gbp(result.profitFloor)}), so nothing is paid.</>}
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Stat label="Revenue earns" value={gbp(result.revenueBonus)} />
        <Stat label={`${scheme.profitFloorPct}% we keep`} value={gbp(result.profitFloor)} />
        <Stat label="Room above it" value={gbp(result.room)} />
        <Stat label={`Cost with ${scheme.employerNiPct}% NI`} value={gbp(result.cost)} />
      </div>
      {rev >= min && top > min && (
        <div>
          <div className="h-3 rounded-full bg-secondary overflow-hidden">
            <div className="h-full bg-primary" style={{ width: `${Math.round(result.progress * 100)}%` }} />
          </div>
          <p className="text-xs text-muted-foreground mt-1">{Math.round(result.progress * 100)}% of the way from minimum to {bestTop ? `the best month so far (${monthLabel(bestTop.month, { short: true })})` : "stretch"}</p>
        </div>
      )}
    </div>
  );
}

function MoneyField({ label, value, onChange, onBlur, placeholder, big, hint, status }: {
  label: string; value: string; onChange: (v: string) => void; onBlur?: () => void; placeholder?: string; big?: boolean; hint?: string; status?: ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-sm font-semibold">{label}</span>
        {status}
      </span>
      <span className="relative block">
        <span className={cn("absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground", big ? "text-xl" : "text-base")}>£</span>
        <input
          inputMode="decimal"
          value={value}
          onChange={e => onChange(e.target.value.replace(/[^\d.-]/g, ""))}
          onBlur={onBlur}
          placeholder={placeholder}
          className={cn("w-full rounded-xl border-2 border-border bg-background pl-8 pr-3 tabular-nums outline-none focus:border-primary",
            big ? "h-14 text-2xl font-bold" : "h-12 text-lg font-semibold")}
        />
      </span>
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function SchemeField({ label, value, onChange, prefix, suffix }: {
  label: string; value: number; onChange: (v: string) => void; prefix?: string; suffix?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => { if (Number(text) !== value) setText(String(value)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [value]);
  return (
    <label className="block space-y-1">
      <span className="block text-sm font-semibold">{label}</span>
      <span className="flex items-center gap-2">
        {prefix && <span className="text-lg text-muted-foreground">{prefix}</span>}
        <input
          inputMode="decimal"
          value={text}
          onChange={e => { const v = e.target.value.replace(/[^\d.]/g, ""); setText(v); onChange(v); }}
          className="w-full h-12 rounded-xl border-2 border-border bg-background px-3 text-lg font-semibold tabular-nums outline-none focus:border-primary"
        />
        {suffix && <span className="text-sm text-muted-foreground whitespace-nowrap">{suffix}</span>}
      </span>
    </label>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-background/70 border border-border px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-bold tabular-nums">{value}</p>
    </div>
  );
}
