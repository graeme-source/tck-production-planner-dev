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
import { useEffect, useMemo, useRef, useState, type ReactNode, createContext, useContext } from "react";
import { Redirect } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart2, Check, Loader2, Lock, LockOpen, PiggyBank, RotateCcw, Scale, SlidersHorizontal, TableProperties, UserRound } from "lucide-react";
import { monthForecast, monthLabel } from "@workspace/revenue-targets";
import { useDayPace } from "@/components/numbers-benchmarks/api";
import { dayForecast, londonHoursGone, shareOfDayDone } from "@/lib/numbers-benchmarks";
import { useFounderArea } from "@/hooks/use-founder-area";
import { useSensitivePinGate } from "@/hooks/use-sensitive-pin-gate";
import { useAutosave } from "@/hooks/use-autosave";
import { FounderNav } from "@/components/founder-nav";
import { PageHeader } from "@/components/page-header";
import { SaveChip } from "@/components/save-chip";
import { REVENUE_TARGETS_KEY, useRevenueTargets, useSaveTargetChanges, type RevenueTargetsPayload } from "@/components/revenue-targets/api";
import { cn } from "@/lib/utils";
import {
  DEFAULT_BONUS_SCHEME, DEFAULT_RECORD_BONUS, bestMonthInPlay, bonusFor, bonusLadder, bonusRevenue, lockFigures, lockedVsNow, monthsAwaitingProfit, recordExtra, stretchOrDefault, stretchPaysMost,
  type BonusLock, type BonusMonthEntry, type BonusScheme,
} from "@/lib/staff-bonus";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const gbp = (n: number) => `${n < 0 ? "−" : ""}£${Math.abs(Math.round(n)).toLocaleString("en-GB")}`;
const dayLabel = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London" });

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
  revenue: {
    total: number; orders: number; complete: boolean;
    /** A month still running: what the projection needs. */
    running?: { todaySoFar: number; dayCount: number; daysInMonth: number } | null;
  } | null;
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

// ── Whose bonus (Graeme, 4 Dec 2026) ────────────────────────────────────
// One bonus per person, picked at the top from People. Each has their own
// scheme and locked months; a month's profit is the company's, typed once.
// The person rides on every request (?person=) and every query key.

interface BonusPersonRow { id: number; name: string; jobTitle: string | null }
interface PeopleResponse { firstPersonId: number | null; people: BonusPersonRow[] }

const PersonCtx = createContext<number | null>(null);
/** The person whose bonus is open, and the query string that asks for it. */
function usePerson() {
  const id = useContext(PersonCtx);
  return { id, pq: id != null ? `?person=${id}` : "" };
}
const PEOPLE_KEY = ["staff-bonus-people"];

export default function FounderBonus() {
  const { ready, isFounder, home } = useFounderArea();
  useSensitivePinGate({ enabled: ready && isFounder, includeAdmins: true, entryKey: "bonus-calculator", scope: "people" });
  if (!ready) return null;
  if (!isFounder) return <Redirect to={home ?? "/"} />;
  return (
    <div className="space-y-6">
      <FounderNav />
      <PageHeader title="Bonus calculator" description="A monthly bonus for each person — pick who, try a month, see what it pays, and change their scheme. Only you can see this." />
      <BonusCalculator />
    </div>
  );
}

function BonusCalculator() {
  const qc = useQueryClient();
  const people = useQuery({
    queryKey: PEOPLE_KEY,
    queryFn: async (): Promise<PeopleResponse> => {
      const r = await fetch(`${BASE}/api/staff-bonus/people`, { credentials: "include" });
      if (!r.ok) throw new HttpError(r.status, ((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
      return r.json();
    },
    // 423 = waiting for the private PIN: keep trying quietly until it's in.
    retry: (n, err) => (err instanceof HttpError && err.status === 423 ? n < 150 : n < 2),
    retryDelay: 2000,
  });
  const [picked, setPicked] = useState<number | null>(null);
  const [claim, setClaim] = useState("");
  const sayWhose = useMutation({
    mutationFn: async (personId: number) => {
      const r = await fetch(`${BASE}/api/staff-bonus/people/first`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ personId }),
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: PEOPLE_KEY }),
  });

  if (people.isPending || (people.isError && people.error instanceof HttpError && people.error.status === 423)) {
    return (
      <div className="rounded-2xl border-2 border-border bg-card p-8 flex items-center justify-center gap-3 text-lg text-muted-foreground">
        <Lock className="w-6 h-6" /> Enter your private PIN to open the bonus calculator.
      </div>
    );
  }
  if (people.isError) return <p className="text-destructive text-lg">{people.error.message}</p>;

  const list = people.data.people;
  const label = (p: BonusPersonRow) => `${p.name}${p.jobTitle ? ` — ${p.jobTitle}` : ""}`;
  const first = people.data.firstPersonId;
  const personId = picked ?? first;
  const person = list.find(p => p.id === personId) ?? null;

  return (
    <div className="space-y-6">
      {first == null ? (
        // Said once: the bonus set up before there was a selector is someone's.
        <section className="rounded-2xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-950/30 p-5 space-y-3">
          <h2 className="text-xl font-bold flex items-center gap-2"><UserRound className="w-6 h-6" /> Whose bonus is this?</h2>
          <p className="text-base">
            The bonus below was set up before you could pick a person. Say whose it is — it's kept as theirs, with everything already saved and locked in — and then you can set up a bonus for anyone else.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <select value={claim} onChange={e => setClaim(e.target.value)} aria-label="Whose bonus is this"
              className="min-h-12 px-3 rounded-xl border-2 border-border bg-background text-lg font-semibold max-w-full">
              <option value="">Pick a person…</option>
              {list.map(p => <option key={p.id} value={p.id}>{label(p)}</option>)}
            </select>
            <button type="button" disabled={!claim || sayWhose.isPending} onClick={() => sayWhose.mutate(Number(claim))}
              className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground text-lg font-bold inline-flex items-center gap-2 disabled:opacity-50">
              {sayWhose.isPending && <Loader2 className="w-5 h-5 animate-spin" />} It's theirs
            </button>
          </div>
          {sayWhose.isError && <p className="text-destructive text-base">{sayWhose.error.message}</p>}
        </section>
      ) : (
        <section className="rounded-2xl border-2 border-border bg-card p-5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex flex-wrap items-center gap-3 text-lg font-bold">
            <UserRound className="w-6 h-6 text-primary" /> Bonus for
            <select value={personId ?? ""} onChange={e => setPicked(Number(e.target.value))}
              className="min-h-12 px-3 rounded-xl border-2 border-border bg-background text-lg font-semibold max-w-full">
              {list.map(p => <option key={p.id} value={p.id}>{label(p)}</option>)}
            </select>
          </label>
          {person && (
            <p className="text-base text-muted-foreground">
              {person.jobTitle ?? "No job title on People yet"} · their own scheme and locked months. A month's profit is shared — type it once.
            </p>
          )}
        </section>
      )}
      {/* Before it's said whose, the original bonus still opens as it always did. */}
      <PersonCtx.Provider value={first == null ? null : personId}>
        <PersonBonus key={first == null ? "first" : personId ?? "none"} />
      </PersonCtx.Provider>
    </div>
  );
}

function PersonBonus() {
  const { id, pq } = usePerson();
  const q = useQuery({
    queryKey: ["staff-bonus-scheme", id],
    queryFn: async (): Promise<SchemeResponse> => {
      const r = await fetch(`${BASE}/api/staff-bonus/scheme${pq}`, { credentials: "include" });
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
  const { pq } = usePerson();
  const [saved, setScheme] = useState<BonusScheme>({ ...DEFAULT_BONUS_SCHEME, ...(data.scheme ?? {}) });
  // Worked out with the stretch paying the most it pays (lib stretchPaysMost).
  const scheme = useMemo(() => stretchPaysMost(saved), [saved]);
  const monthTargets = (m: string) => data.months.find(x => x.month === m);
  const [month, setMonth] = useState(data.thisMonth);
  const [minimum, setMinimum] = useState(String(monthTargets(data.thisMonth)?.minimum ?? 110000));
  const firstTargets = monthTargets(data.thisMonth);
  const [stretch, setStretch] = useState(String(stretchOrDefault(firstTargets?.stretch, firstTargets?.minimum ?? 110000)));
  const awaiting = monthsAwaitingProfit(data.months.map(m => m.month), data.thisMonth, data.entries ?? {}, data.qboProfits ?? {});

  const pickMonth = (m: string) => {
    void minSave.flush(); void strSave.flush();
    setMonth(m);
    const t = monthTargets(m);
    // A month never given a stretch gets the default (lib stretchOrDefault).
    if (t) { setMinimum(String(t.minimum)); setStretch(String(stretchOrDefault(t.stretch, t.minimum))); }
  };

  // Typing a target here saves it as that month's target — the same record
  // Numbers → Edit targets keeps, so there's one figure everywhere (Graeme,
  // 4 Dec 2026). Saved once typing stops; half-typed figures are left alone.
  const qc = useQueryClient();
  useRevenueTargets();
  const saveTargets = useSaveTargetChanges();
  const saveTarget = async (c: { month: string; kind: "stretch" | "month_minimum"; value: number }) => {
    const now = qc.getQueryData<RevenueTargetsPayload>(REVENUE_TARGETS_KEY);
    if (!now) throw new Error("The targets haven't loaded yet. Try again in a moment");
    const from = c.kind === "stretch"
      ? now.rows.find(r => r.month === c.month)?.stretch ?? null
      : now.minimums.find(r => r.month === c.month)?.minimum ?? null;
    if (from !== c.value) await saveTargets.mutateAsync([{ kind: c.kind, month: c.month, from, to: c.value }]);
    await qc.invalidateQueries({ queryKey: ["staff-bonus-scheme"] });
  };
  const minSave = useAutosave(saveTarget, 1500);
  const strSave = useAutosave(saveTarget, 1500);
  const SMALLEST_TARGET = 1000;
  const onMinimum = (text: string) => {
    setMinimum(text);
    const v = Number(text);
    if (Number.isFinite(v) && v >= SMALLEST_TARGET) minSave.schedule({ month, kind: "month_minimum", value: v });
  };
  const onStretch = (text: string) => {
    setStretch(text);
    const v = Number(text);
    if (Number.isFinite(v) && v >= SMALLEST_TARGET && v > (Number(minimum) || 0)) strSave.schedule({ month, kind: "stretch", value: v });
  };

  const min = Number(minimum) || 0;
  const str = Number(stretch) || min;
  // The scale always runs minimum → stretch; reaching the best month so far
  // adds a fixed extra on top (Graeme, 4 Dec 2026 — lib/staff-bonus.ts
  // recordExtra). His on/off switch: off = no best-month extra.
  const recordMonth = data.bestMonths?.[month] ?? null;
  const best = bestMonthInPlay(scheme, recordMonth);
  const bestOn = scheme.useBestMonth !== false;
  const top = str;
  const bestTop: BestMonth | null = null;
  const recordPays = scheme.recordBonus ?? DEFAULT_RECORD_BONUS;
  const ladder = useMemo(() => (min > 0 ? bonusLadder(min, str, scheme, false, null, best?.revenue) : []), [min, str, scheme, best?.revenue]);

  // ── Autosave the scheme ──────────────────────────────────────────────
  const save = useMutation({
    mutationFn: async (s: BonusScheme) => {
      const r = await fetch(`${BASE}/api/staff-bonus/scheme${pq}`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(s),
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    },
  });
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const id = setTimeout(() => save.mutate(saved), 700);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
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
          str={str}
          best={best}
          top={top}
          bestTop={bestTop}
          scheme={scheme}
          targets={(
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <MoneyField label="Minimum target" value={minimum} onChange={onMinimum} onBlur={() => void minSave.flush()}
                  status={<SaveChip state={minSave.state} error={minSave.error} onRetry={() => void minSave.flush()} />} />
                <MoneyField label="Stretch target" value={stretch} onChange={onStretch} onBlur={() => void strSave.flush()} placeholder="Not set"
                  status={<SaveChip state={strSave.state} error={strSave.error} onRetry={() => void strSave.flush()} />} />
              </div>
              <p className="text-xs text-muted-foreground">Typing here saves {monthLabel(month)}'s targets, the same ones Numbers shows. A stretch also applies to later months that have none of their own.</p>
              {best && recordPays > 0 && (
                <p className="text-sm rounded-xl bg-primary/10 px-3 py-2">
                  <strong>Best month so far: {monthLabel(best.month)}, {gbp(best.revenue)}.</strong> Reach that and there's an extra {gbp(recordPays)} on top of the normal bonus. The climb from minimum to stretch is the same either way.
                </p>
              )}
            </>
          )}
        />
      </section>

      {/* ── What it pays ── */}
      <section className="rounded-2xl border-2 border-border bg-card p-5 space-y-3">
        <h2 className="text-xl font-bold flex items-center gap-2"><TableProperties className="w-6 h-6 text-primary" /> What it pays</h2>
        <p className="text-sm text-muted-foreground">For {gbp(min)} minimum and {gbp(str)} stretch{best && recordPays > 0 ? `, with ${gbp(recordPays)} extra from the best month so far (${gbp(best.revenue)})` : ""}. "Profit needed" is the profit for the bonus in full: the {scheme.profitFloorPct}% we keep plus the bonus.</p>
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
                <tr key={r.revenue} className={cn("border-b border-border/50", r.revenue === str && "font-bold bg-primary/5")}>
                  <td className="py-2 pr-3 tabular-nums">{gbp(r.revenue)}{r.revenue === min ? " (minimum)" : ""}{r.revenue === str ? " (stretch)" : ""}{best && r.revenue === Math.round(best.revenue) ? ` (best month, +${gbp(recordExtra(r.revenue, min, best.revenue, scheme))})` : ""}</td>
                  <td className="py-2 px-3 tabular-nums text-right">{gbp(r.bonus)}</td>
                  <td className="py-2 pl-3 tabular-nums text-right">{gbp(r.profitNeeded)}</td>
                </tr>
              ))}
              <tr><td className="py-2 pr-3 text-muted-foreground">Under {gbp(min)}</td><td className="py-2 px-3 text-right">£0</td><td /></tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Locked bonuses ── */}
      <section className="xl:col-span-2 rounded-2xl border-2 border-border bg-card p-5 space-y-3">
        <h2 className="text-xl font-bold flex items-center gap-2"><Scale className="w-6 h-6 text-primary" /> Locked bonuses: paid vs now</h2>
        <LockedMonths />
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
        </div>
        <div className="rounded-xl border-2 border-border p-3 flex items-center gap-3 flex-wrap">
          <div className="flex-1 min-w-[16rem]">
            <span id="best-month-switch" className="block text-base font-semibold">Extra for reaching our best month so far</span>
            <span className="block text-sm text-muted-foreground">
              {bestOn
                ? `On: a month that reaches our best month so far gets ${gbp(recordPays)} on top of the normal bonus.`
                : "Off: no extra. The best month is ignored."}
              {recordMonth ? ` Best month before ${monthLabel(month)}: ${monthLabel(recordMonth.month)}, ${gbp(recordMonth.revenue)}.` : ""}
            </span>
          </div>
          <div className="flex gap-2" role="group" aria-labelledby="best-month-switch">
            {[{ v: true, l: "On" }, { v: false, l: "Off" }].map(o => (
              <button key={o.l} type="button" aria-pressed={bestOn === o.v} onClick={() => setScheme(s => ({ ...s, useBestMonth: o.v }))}
                className={cn("min-h-11 min-w-16 px-4 rounded-xl border-2 text-sm font-semibold",
                  bestOn === o.v ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:bg-secondary/60")}>
                {o.l}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <SchemeField label="Bonus at the minimum" prefix="£" value={scheme.atMinimum} onChange={setNum("atMinimum")} />
          <SchemeField label="Bonus at stretch (the most it pays)" prefix="£" value={scheme.maxBonus} onChange={v => { setNum("maxBonus")(v); setNum("atStretch")(v); }} />
          <SchemeField label="Extra for reaching our best month" prefix="£" value={recordPays} onChange={setNum("recordBonus")} />
          <SchemeField label="Profit we always keep" suffix="% of revenue" value={scheme.profitFloorPct} onChange={setNum("profitFloorPct")} />
          <SchemeField label="Employer NI on top" suffix="%" value={scheme.employerNiPct} onChange={setNum("employerNiPct")} />
          <div className="space-y-1">
            <span className="block text-sm font-semibold">How it climbs to stretch</span>
            <div className="flex flex-wrap gap-2">
              {[{ v: 1, l: "Straight" }, { v: 1.5, l: "Gentle (agreed 29 Nov)" }, { v: 2, l: "Steep" }, { v: 3, l: "Very steep" }].map(o => (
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
          Revenue is that month's sales after refunds. Profit leaves out capital spending and one-offs you choose to leave out. Under the minimum there's no bonus; it climbs from the minimum bonus to the stretch bonus, which is the most it pays. Above the stretch it stays there. {bestOn ? "" : "(Switched off at the moment: "}A month that reaches our best month so far gets a fixed extra on top; the climb itself doesn't change.{bestOn ? "" : ")"} It's never paid from profit below the share we always keep.
        </p>
      </section>
    </div>
  );
}

// ── One month: revenue + profit (QuickBooks or typed) + the bonus ──────────

interface MonthProps {
  isFuture: boolean; min: number; str: number; best: BestMonth | null; top: number; bestTop: BestMonth | null; scheme: BonusScheme; targets: ReactNode;
}

function MonthFigures({ month, ...props }: MonthProps & { month: string }) {
  const { id: personId, pq } = usePerson();
  const q = useQuery({
    queryKey: ["staff-bonus-month", personId, month],
    queryFn: async (): Promise<MonthResponse> => {
      const r = await fetch(`${BASE}/api/staff-bonus/month/${month}${pq}`, { credentials: "include" });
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
        {props.targets}
      </>
    );
  }
  if (q.isError) {
    return (
      <>
        <p className="text-destructive text-base">Couldn't load {monthLabel(month)}: {q.error.message}</p>
        {props.targets}
      </>
    );
  }
  return <MonthLoaded data={q.data} {...props} />;
}

function MonthLoaded({ data, isFuture, min, str, best, top, bestTop, scheme, targets }: MonthProps & { data: MonthResponse }) {
  const qc = useQueryClient();
  const { id: personId, pq } = usePerson();
  const month = data.month;
  const [profit, setProfit] = useState(data.entry.profit != null ? String(data.entry.profit) : "");
  const [override, setOverride] = useState(data.entry.revenueOverride != null ? String(data.entry.revenueOverride) : "");
  const [showOverride, setShowOverride] = useState(data.entry.revenueOverride != null);
  // QuickBooks' profit is shown as a real figure, like revenue, with typing
  // only on request (Graeme, 4 Dec 2026: the grey figure in the box looked
  // like it wasn't being used).
  const [typeProfit, setTypeProfit] = useState(data.entry.profit != null);

  const saveEntry = async (patch: { profit?: number | null; revenueOverride?: number | null }) => {
    const r = await fetch(`${BASE}/api/staff-bonus/month/${month}${pq}`, {
      method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
    });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    const body = (await r.json()) as { entry: BonusMonthEntry };
    qc.setQueryData<MonthResponse>(["staff-bonus-month", personId, month], old => (old ? { ...old, entry: body.entry } : old));
    // The month's profit is shared: anyone else's copy of this month is now old.
    void qc.invalidateQueries({ predicate: q => q.queryKey[0] === "staff-bonus-month" && q.queryKey[2] === month && q.queryKey[1] !== personId });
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
  const switchToQuickBooks = () => {
    setProfit("");
    setTypeProfit(false);
    profitSave.schedule(null);
    void profitSave.flush();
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
  const result = rev != null && pro != null ? bonusFor({ revenue: rev, profit: pro, minimum: min, stretch: str, recordAt: best?.revenue }, scheme) : null;

  // ── Projected (a month still running) ──
  // The Numbers forecast: finished days plus today (at its hourly pace, or
  // so far + the average for the rest of the day), scaled to the month
  // (@workspace/revenue-targets monthForecast). Graeme, 29 Nov + 2 Dec 2026.
  const { data: dayPace } = useDayPace();
  const running = s?.running ?? null;
  const projectedRevenue = running && !usingOverride ? monthForecast({
    monthToDate: s!.total,
    todaySoFar: running.todaySoFar,
    dayCount: running.dayCount,
    daysInMonth: running.daysInMonth,
    todayEnd: dayForecast(running.todaySoFar, shareOfDayDone(dayPace?.sales, londonHoursGone(new Date()))),
  }).estimatedMonthlyRevenue : null;
  const projected = projectedRevenue != null
    ? bonusFor({ revenue: projectedRevenue, profit: pro ?? Number.POSITIVE_INFINITY, minimum: min, stretch: str, recordAt: best?.revenue }, scheme)
    : null;

  // ── Lock it in (finished months only) ──
  const lock = data.entry.lock ?? null;
  const finished = !isFuture && data.revenue?.complete === true;
  const [confirmLock, setConfirmLock] = useState(false);
  const onEntry = (entry: BonusMonthEntry) => {
    qc.setQueryData<MonthResponse>(["staff-bonus-month", personId, month], old => (old ? { ...old, entry } : old));
    void qc.invalidateQueries({ queryKey: ["staff-bonus-locked", personId] });
  };
  const lockIn = useMutation({
    mutationFn: async () => {
      if (rev == null || pro == null) throw new Error("Revenue and profit are needed first");
      const body = lockFigures({
        revenue: rev, profit: pro, profitSource: typedProfit != null ? "typed" : "quickbooks",
        minimum: min, stretch: str, bestMonth: best,
      }, scheme);
      const r = await fetch(`${BASE}/api/staff-bonus/month/${month}/lock${pq}`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
      return ((await r.json()) as { entry: BonusMonthEntry }).entry;
    },
    onSuccess: entry => { setConfirmLock(false); onEntry(entry); },
  });
  const unlock = useMutation({
    mutationFn: async () => {
      const r = await fetch(`${BASE}/api/staff-bonus/month/${month}/lock${pq}`, { method: "DELETE", credentials: "include" });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
      return ((await r.json()) as { entry: BonusMonthEntry }).entry;
    },
    onSuccess: onEntry,
  });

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
        {data.qboProfit != null && !typeProfit ? (
          <div className="space-y-1">
            <span className="block text-sm font-semibold">Net operating profit</span>
            <div className="h-14 rounded-xl border-2 border-border bg-secondary/40 px-3 flex items-center gap-2 text-2xl font-bold tabular-nums">
              <Scale className="w-5 h-5 text-primary shrink-0" />
              {gbp(data.qboProfit)}
            </div>
            <span className="block text-xs text-muted-foreground">From the QuickBooks P&L, used for this bonus. It can change until the month is signed off.</span>
            <button type="button" onClick={() => setTypeProfit(true)} className="min-h-11 text-sm font-semibold text-muted-foreground underline">
              Type a figure instead
            </button>
          </div>
        ) : (
        <MoneyField label="Net operating profit" value={profit} onChange={onProfit} onBlur={() => void profitSave.flush()}
          placeholder={data.qboProfit != null ? String(Math.round(data.qboProfit)) : "e.g. 7000"} big hint={profitHint}
          status={<SaveChip state={profitSave.state} error={profitSave.error} onRetry={() => void profitSave.flush()} />}
          after={typedProfit != null && data.qboProfit != null ? (
            <button type="button" onClick={switchToQuickBooks} className="min-h-11 text-sm font-semibold text-primary inline-flex items-center gap-1.5">
              <RotateCcw className="w-4 h-4" /> Use QuickBooks ({gbp(data.qboProfit)})
            </button>
          ) : data.qboProfit != null ? (
            <button type="button" onClick={() => setTypeProfit(false)} className="min-h-11 text-sm font-semibold text-primary inline-flex items-center gap-1.5">
              <RotateCcw className="w-4 h-4" /> Use QuickBooks ({gbp(data.qboProfit)})
            </button>
          ) : undefined} />
        )}
      </div>
      {targets}
      {projected && projectedRevenue != null && (
        <div className="rounded-2xl border-2 border-sky-400 bg-sky-50 dark:bg-sky-950/30 p-5 space-y-2">
          <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Projected for {monthLabel(month)}</p>
          <p className="text-5xl font-black tabular-nums">{gbp(projected.paid)}</p>
          <p className="text-base">
            If the month ends on the projected <strong>{gbp(projectedRevenue)}</strong>, revenue earns {gbp(projected.revenueBonus)}
            {pro == null
              ? " (before the profit check: enter the profit to see that)."
              : projected.reason === "full" ? `, paid in full with ${gbp(pro)} profit.`
                : projected.reason === "cut-by-profit" ? `, cut to ${gbp(projected.paid)} by the ${scheme.profitFloorPct}% we keep on ${gbp(pro)} profit.`
                  : projected.reason === "no-profit-room" ? `, but ${gbp(pro)} profit isn't above the ${scheme.profitFloorPct}% we keep, so nothing would be paid.`
                    : "."}
          </p>
          <p className="text-xs text-muted-foreground">The same forecast as Numbers: today at the daily average or its own pace if better, then the average for each day left.</p>
        </div>
      )}
      {lock ? (
        <LockedCard lock={lock} month={month} revenueNow={s?.total ?? null} profitNow={data.qboProfit}
          onUnlock={() => unlock.mutate()} unlocking={unlock.isPending} error={unlock.error?.message ?? null} />
      ) : result && rev != null ? (
        <>
          <BonusResultCard result={result} rev={rev} min={min} top={top} bestTop={bestTop} scheme={scheme} />
          {finished && (confirmLock ? (
            <div className="rounded-2xl border-2 border-primary bg-primary/5 p-4 space-y-3">
              <p className="text-base">
                <strong>Lock in {gbp(result.paid)} for {monthLabel(month)}?</strong> It keeps these figures ({gbp(rev)} revenue, {gbp(pro!)} profit{typedProfit != null ? ", your figure" : " from QuickBooks"}) and this scheme. Later changes are shown beside it but never change it.
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => lockIn.mutate()} disabled={lockIn.isPending}
                  className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground text-base font-bold inline-flex items-center gap-2 disabled:opacity-60">
                  {lockIn.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Lock className="w-5 h-5" />} Yes, lock it in
                </button>
                <button type="button" onClick={() => setConfirmLock(false)} className="min-h-12 px-5 rounded-xl border-2 border-border text-base font-semibold">Cancel</button>
              </div>
              {lockIn.error && <p className="text-sm font-semibold text-destructive">{lockIn.error.message}</p>}
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmLock(true)}
              className="w-full min-h-14 rounded-2xl border-2 border-primary text-primary text-lg font-bold inline-flex items-center justify-center gap-2 hover:bg-primary/5">
              <Lock className="w-5 h-5" /> Fix the bonus and lock it in
            </button>
          ))}
        </>
      ) : (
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

/** A locked month: what was paid, and what today's figures would pay. */
function LockedCard({ lock, month, revenueNow, profitNow, onUnlock, unlocking, error }: {
  lock: BonusLock; month: string; revenueNow: number | null; profitNow: number | null;
  onUnlock: () => void; unlocking: boolean; error: string | null;
}) {
  const [confirm, setConfirm] = useState(false);
  const v = lockedVsNow(lock, { revenue: revenueNow, profit: profitNow });
  return (
    <div className="rounded-2xl border-2 border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 p-5 space-y-3">
      <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
        <Lock className="w-4 h-4" /> Locked in {dayLabel(lock.lockedAt)}
      </p>
      <p className="text-5xl font-black tabular-nums">{gbp(lock.paid)}</p>
      <p className="text-base">
        Paid on {gbp(lock.revenue)} revenue and {gbp(lock.profit)} profit ({lock.profitSource === "typed" ? "your figure" : "QuickBooks"}),
        with {gbp(lock.minimum)} minimum and {gbp(lock.stretch)} stretch{lock.bestMonth ? (lock.pastRecord === "bonus" ? `, plus ${gbp(lock.scheme.recordBonus ?? 0)} for reaching ${monthLabel(lock.bestMonth.month)}'s ${gbp(lock.bestMonth.revenue)}` : `, topping out at ${monthLabel(lock.bestMonth.month)}'s ${gbp(lock.bestMonth.revenue)}`) : ""}.
        Cost with NI {gbp(lock.cost)}.
      </p>
      <NowVsPaid v={v} paid={lock.paid} profitKnown={profitNow != null} />
      {confirm ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">Unlock {monthLabel(month)}? The locked figures are thrown away.</span>
          <button type="button" onClick={onUnlock} disabled={unlocking} className="min-h-11 px-4 rounded-xl border-2 border-destructive text-destructive text-sm font-bold">
            {unlocking ? "Unlocking…" : "Yes, unlock"}
          </button>
          <button type="button" onClick={() => setConfirm(false)} className="min-h-11 px-4 rounded-xl border-2 border-border text-sm font-semibold">Keep it locked</button>
        </div>
      ) : (
        <button type="button" onClick={() => setConfirm(true)} className="min-h-11 text-sm font-semibold text-muted-foreground inline-flex items-center gap-1.5">
          <LockOpen className="w-4 h-4" /> Unlock
        </button>
      )}
      {error && <p className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

/** "Actual profit is this, but we paid this." */
function NowVsPaid({ v, paid, profitKnown }: { v: ReturnType<typeof lockedVsNow>; paid: number; profitKnown: boolean }) {
  const moved = v.revenueChange !== 0 || v.profitChange !== 0;
  return (
    <div className={cn("rounded-xl px-3 py-2 text-base",
      v.difference === 0 ? "bg-background/70 border border-border" : "bg-amber-50 dark:bg-amber-950/30 border-2 border-amber-400")}>
      {!moved ? (
        <>Figures unchanged since it was locked{profitKnown ? "" : " (QuickBooks couldn't be read just now)"}.</>
      ) : (
        <>
          <strong>Now:</strong> {gbp(v.revenueNow)} revenue ({signed(v.revenueChange)}), {gbp(v.profitNow)} profit ({signed(v.profitChange)}).{" "}
          {v.difference === 0
            ? <>The bonus would still be {gbp(paid)}.</>
            : <>That would pay <strong>{gbp(v.wouldPay)}</strong>, so we paid <strong>{gbp(Math.abs(v.difference))} too {v.difference < 0 ? "much" : "little"}</strong>.</>}
        </>
      )}
    </div>
  );
}

const signed = (n: number) => (n === 0 ? "no change" : `${n > 0 ? "+" : "−"}£${Math.abs(n).toLocaleString("en-GB")}`);

interface LockedMonth { month: string; lock: BonusLock; revenueNow: number | null; qboProfitNow: number | null; qboError: string | null }

/** Every locked month, paid vs today's figures — are we over- or underpaying? */
function LockedMonths() {
  const { id: personId, pq } = usePerson();
  const q = useQuery({
    queryKey: ["staff-bonus-locked", personId],
    queryFn: async (): Promise<{ months: LockedMonth[] }> => {
      const r = await fetch(`${BASE}/api/staff-bonus/locked${pq}`, { credentials: "include" });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
      return r.json();
    },
    staleTime: 5 * 60_000,
  });
  if (q.isPending) return <p className="text-base text-muted-foreground flex items-center gap-2"><Loader2 className="w-5 h-5 animate-spin" /> Loading locked bonuses…</p>;
  if (q.isError) return <p className="text-destructive text-base">{q.error.message}</p>;
  const rows = q.data.months.map(m => ({ ...m, v: lockedVsNow(m.lock, { revenue: m.revenueNow, profit: m.qboProfitNow }) }));
  if (rows.length === 0) return <p className="text-base text-muted-foreground">Nothing locked in yet. Pick a finished month above and tap "Fix the bonus and lock it in".</p>;
  const paid = rows.reduce((t, r) => t + r.lock.paid, 0);
  const net = rows.reduce((t, r) => t + r.v.difference, 0);
  return (
    <div className="space-y-3">
      <p className="text-base">
        {gbp(paid)} paid over {rows.length} month{rows.length === 1 ? "" : "s"}.{" "}
        {net === 0 ? "Today's figures agree with every one." : <>Today's figures would pay <strong>{gbp(paid + net)}</strong>: we've paid <strong>{gbp(Math.abs(net))} too {net < 0 ? "much" : "little"}</strong> overall.</>}
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3 gap-3">
        {rows.map(r => (
          <div key={r.month} className="rounded-2xl border-2 border-border bg-background p-4 space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-lg font-bold">{monthLabel(r.month)}</p>
              <p className="text-xs text-muted-foreground">locked {dayLabel(r.lock.lockedAt)}</p>
            </div>
            <p className="text-3xl font-black tabular-nums">{gbp(r.lock.paid)} <span className="text-base font-semibold text-muted-foreground">paid</span></p>
            <NowVsPaid v={r.v} paid={r.lock.paid} profitKnown={r.qboProfitNow != null} />
          </div>
        ))}
      </div>
    </div>
  );
}

function MoneyField({ label, value, onChange, onBlur, placeholder, big, hint, status, after }: {
  label: string; value: string; onChange: (v: string) => void; onBlur?: () => void; placeholder?: string; big?: boolean; hint?: string; status?: ReactNode; after?: ReactNode;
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
      {after}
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
