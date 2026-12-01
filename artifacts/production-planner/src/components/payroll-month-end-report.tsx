/**
 * The month-end report as a panel inside each pay period's payroll report
 * (Graeme, 1 Dec 2026: "as its own panel within the main report rather than
 * having these two top-level buttons"). 25 Oct – 24 Nov carries the November
 * month end; it's made and sent separately, about five days after the
 * payroll report, once the month has ended. Labour only (deferred income left
 * out, Graeme 1 Dec 2026): wages for the 25th to the month end, worked this
 * month and paid next pay period. A switch sends it on the 1st by itself.
 * API: /api/payroll/month-end. Objective I.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Download, Loader2, Mail } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { Switch } from "@/components/ui/switch";
import { PayrollMonthEnd, PayrollMonthEndHistory } from "@/components/payroll-month-end";
import { monthEndReady } from "@/lib/payroll-month-ends";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}/api/payroll/month-end${path}`, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${r.status}`);
  return body as T;
}

function londonToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export const monthName = (monthEnd: string) => new Date(`${monthEnd}T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

interface Auto { on: boolean; accountantEmail: string | null; canEdit: boolean }

export function PayrollMonthEndPanel({ monthEnd }: { monthEnd: string }) {
  const qc = useQueryClient();
  const ready = monthEndReady(monthEnd, londonToday());
  const auto = useQuery({ queryKey: ["payroll-month-end-auto"], queryFn: () => api<Auto>("/auto") });
  const setAuto = useMutation({
    mutationFn: (on: boolean) => api<Auto>("/auto", { method: "PUT", body: JSON.stringify({ on }) }),
    onSuccess: (r) => qc.setQueryData(["payroll-month-end-auto"], r),
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const [emails, setEmails] = useState<string | null>(null);
  const shownEmails = emails ?? auto.data?.accountantEmail ?? "";
  const emailList = shownEmails.split(/[,;\s]+/).filter(Boolean);
  const emailsOk = emailList.length > 0 && emailList.every(e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  const [note, setNote] = useState("");
  const send = useMutation({
    mutationFn: () => api<{ ok: true; attached: string[] }>("/email", { method: "POST", body: JSON.stringify({ monthEnd, emails: emailList, note: note.trim() || null, includeHistory: false }) }),
    onSuccess: () => { toast({ title: `Month-end report for ${monthName(monthEnd)} sent` }); void qc.invalidateQueries({ queryKey: ["payroll-sends"] }); },
    onError: (e: Error) => { toast({ title: "Didn't send", description: e.message, variant: "destructive" }); void qc.invalidateQueries({ queryKey: ["payroll-sends"] }); },
  });
  const a = auto.data;

  return (
    <div id="month-end-report" className="rounded-3xl border-2 border-border bg-card p-4 space-y-4 scroll-mt-4">
      <div>
        <h2 className="text-xl font-bold flex items-center gap-2"><CalendarClock className="w-5 h-5 text-primary" />Month-end report — {monthName(monthEnd)}</h2>
        <p className="text-sm text-muted-foreground">
          For {monthName(monthEnd)}'s accounts: wages for the 25th to {longDay(monthEnd)} — worked this month, paid in the next pay
          period. Sent separately from the payroll report, once the month has ended.
        </p>
      </div>

      {/* Automatic send on the 1st */}
      <div className="rounded-2xl bg-secondary/50 px-3 py-2 space-y-1">
        <div className="flex items-center gap-3 flex-wrap">
          <p className="font-semibold flex-1 min-w-[14rem]">Send it to the accountant on the 1st of each month</p>
          <Switch checked={!!a?.on} disabled={!a?.canEdit || setAuto.isPending} onCheckedChange={(on) => setAuto.mutate(on)} aria-label="Send the month-end report automatically" />
          <span className="text-sm font-semibold w-16">{setAuto.isPending ? "Saving…" : a?.on ? "On" : "Off"}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {a?.on
            ? a.accountantEmail
              ? <>At 8am on the 1st, last month's report goes to <b>{a.accountantEmail}</b>; if Planday or Shopify can't be read it tries every hour until the 3rd.</>
              : <span className="text-amber-700 dark:text-amber-300 font-semibold">On, but there's no accountant's email set above — add it and it will go.</span>
            : "Off — send it by hand below."}
          {a && !a.canEdit && " Only Graeme can switch this."}
        </p>
      </div>

      {!ready ? (
        <p className="rounded-2xl border-2 border-dashed border-border px-4 py-6 text-center text-muted-foreground">
          Ready after the month end — from {longDay(nextDay(monthEnd))}, once every shift up to {longDay(monthEnd)} is in.
        </p>
      ) : (
        <>
          <PayrollMonthEnd monthEnd={monthEnd} />
          <div className="space-y-2">
            <a href={`${BASE}/api/payroll/month-end/pdf?monthEnd=${monthEnd}`}
              className="h-11 px-4 rounded-xl border-2 border-border font-semibold inline-flex items-center gap-2 hover:bg-secondary">
              <Download className="w-4 h-4" /> Download month-end PDF
            </a>
            <label className="block space-y-1 text-sm">
              <span className="font-semibold">Email to</span>
              <input value={shownEmails} onChange={e => setEmails(e.target.value)} placeholder="accountant@example.com, …" className="w-full h-11 px-3 rounded-xl border-2 border-border bg-background" />
            </label>
            <label className="block space-y-1 text-sm">
              <span className="font-semibold">Note (optional)</span>
              <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={1000} className="w-full px-3 py-2 rounded-xl border-2 border-border bg-background" />
            </label>
            <button type="button" disabled={!emailsOk || send.isPending} onClick={() => send.mutate()}
              className="h-12 px-5 rounded-xl bg-primary text-primary-foreground font-bold inline-flex items-center gap-2 disabled:opacity-40">
              {send.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />} Send month-end report
            </button>
          </div>
        </>
      )}

      <PayrollMonthEndHistory />
    </div>
  );
}

function nextDay(d: string): string {
  return new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}
