/**
 * The Business → Investor report (Graeme, 2 Dec 2026): "every 3 months for
 * the previous 3 months … as automatic as possible without compromising the
 * quality of the report". Start a report and the numbers are read and the
 * pages laid out from the last one; then edit with a live PDF preview
 * (components/investor-report/editor.tsx). Founder only — the server checks
 * too (routes/investor-reports.ts). Objective I.
 */
import { useState } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarRange, ChevronRight, FileText, Loader2, Plus, Trash2 } from "lucide-react";
import { addMonths, monthName, periodLabel } from "@workspace/investor-report";
import { useFounderArea } from "@/hooks/use-founder-area";
import { FounderNav } from "@/components/founder-nav";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { call, useReportList, type Report, type ReportList } from "@/components/investor-report/api";
import { ReportEditor } from "@/components/investor-report/editor";

export default function FounderInvestorReport() {
  const { ready, isFounder, home } = useFounderArea();
  const search = useSearch();
  const [, navigate] = useLocation();
  if (!ready) return null;
  if (!isFounder) return <Redirect to={home ?? "/"} />;
  const id = Number(new URLSearchParams(search).get("id")) || null;
  const go = (next: number | null) => navigate(next ? `/founder/investor-report?id=${next}` : "/founder/investor-report");
  return (
    <div className="space-y-6">
      <FounderNav />
      <PageHeader title="Investor report" description="The quarterly report to investors: numbers from QuickBooks and Shopify, your words, a PDF in the usual design, sent from Klaviyo." />
      {id ? <ReportEditor key={id} id={id} onBack={() => go(null)} /> : <ReportList onOpen={go} />}
    </div>
  );
}

const STATUS_LABEL: Record<Report["status"], string> = { draft: "Draft", final: "Final PDF made", sent: "Sent" };

function ReportList({ onOpen }: { onOpen: (id: number) => void }) {
  const list = useReportList();
  if (list.isLoading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (list.isError) return <Card><CardContent className="p-6 text-destructive">{(list.error as Error).message}</CardContent></Card>;
  const data = list.data!;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <StartCard next={data.next} hasReports={data.reports.length > 0} onOpen={onOpen} />
      <div className="space-y-3">
        <h3 className="text-lg font-bold">Reports</h3>
        {data.reports.length === 0 ? (
          <Card className="rounded-2xl"><CardContent className="p-4 text-sm text-muted-foreground">None made here yet. The last one (July 2026, January–May) was made in InDesign.</CardContent></Card>
        ) : data.reports.map(r => <ReportRow key={r.id} r={r} onOpen={onOpen} />)}
      </div>
    </div>
  );
}

function ReportRow({ r, onOpen }: { r: ReportList["reports"][number]; onOpen: (id: number) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const del = async () => {
    if (!window.confirm(`Delete the ${r.label} draft? This can't be undone.`)) return;
    try {
      await call(`/${r.id}`, { method: "DELETE" });
      void qc.invalidateQueries({ queryKey: ["investor-reports"] });
    } catch (e) {
      toast({ title: "Not deleted", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    }
  };
  return (
    <Card className="rounded-2xl">
      <div className="flex items-center gap-3 p-4">
        <button type="button" onClick={() => onOpen(r.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><FileText className="h-5 w-5" /></span>
          <span className="min-w-0">
            <span className="block font-bold">{r.label}</span>
            <span className="block text-xs text-muted-foreground">{STATUS_LABEL[r.status]}{r.sentAt ? ` · sent ${new Date(r.sentAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}</span>
          </span>
          <ChevronRight className="ml-auto h-5 w-5 shrink-0" />
        </button>
        {r.status === "draft" ? <Button variant="ghost" size="icon" aria-label="Delete draft" onClick={() => void del()}><Trash2 className="h-4 w-4" /></Button> : null}
      </div>
    </Card>
  );
}

function monthOptions(): string[] {
  const now = new Date().toISOString().slice(0, 7);
  return Array.from({ length: 30 }, (_, i) => addMonths(now, -(i + 1)));
}

/** "Create the next report" first and chosen (Graeme, 2 Dec 2026: "default
 *  from the month after the last month reported and for 3 full calendar
 *  months"); "Pick the months" for anything else. */
function StartCard({ next, hasReports, onOpen }: { next: ReportList["next"]; hasReports: boolean; onOpen: (id: number) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [pick, setPick] = useState<"next" | "custom">("next");
  const [from, setFrom] = useState(next.from);
  const [to, setTo] = useState(next.to);
  const [busy, setBusy] = useState(false);
  const chosen = pick === "custom" ? { from, to } : next;
  const start = async () => {
    setBusy(true);
    try {
      const r = await call<Report>("", { method: "POST", json: { from: chosen.from, to: chosen.to } });
      if (r.warning) toast({ title: "Report started — numbers not read", description: r.warning, variant: "destructive" });
      void qc.invalidateQueries({ queryKey: ["investor-reports"] });
      onOpen(r.id);
    } catch (e) {
      toast({ title: "Couldn't start the report", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  const months = monthOptions();
  const lastLabel = `${monthName(next.lastReported.to)} ${next.lastReported.to.slice(0, 4)}`;
  const readyFrom = `1 ${monthName(addMonths(next.to, 1))} ${addMonths(next.to, 1).slice(0, 4)}`;
  const openDraft = pick === "next" && next.draftId != null;
  const thisMonth = new Date().toISOString().slice(0, 7);
  const cantMake = chosen.from > chosen.to || chosen.to >= thisMonth;
  const option = (key: "next" | "custom", label: string, sub: string, period: string) => (
    <button key={key} type="button" onClick={() => setPick(key)}
      className={cn("flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left", pick === key ? "border-primary ring-2 ring-primary" : "hover:bg-secondary")}>
      <span className="min-w-0">
        <span className="block font-semibold">{label}</span>
        <span className="block text-xs text-muted-foreground">{sub}</span>
      </span>
      <span className="shrink-0 text-sm text-muted-foreground">{period}</span>
    </button>
  );
  return (
    <Card className="rounded-2xl">
      <CardContent className="space-y-4 p-5">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-primary-foreground"><CalendarRange className="h-5 w-5" /></span>
          <div>
            <h3 className="text-lg font-bold">Create the next report</h3>
            <p className="text-sm text-muted-foreground">Last reported up to {lastLabel}, in {next.lastReported.label}.</p>
          </div>
        </div>
        <div className="space-y-2">
          {option("next", "The next report", next.finished ? "The three months after the last report" : `Ready from ${readyFrom}`, next.label)}
          {option("custom", "Pick the months", "Any finished months, up to 12", periodLabel(from, to))}
        </div>
        {pick === "custom" ? (
          <div className="grid grid-cols-2 gap-3">
            {([["From", from, setFrom], ["To", to, setTo]] as const).map(([label, v, set]) => (
              <label key={label} className="space-y-1 text-sm font-semibold">
                {label}
                <select value={v} onChange={e => set(e.target.value)} className="h-11 w-full rounded-md border bg-background px-3 text-base">
                  {months.map(m => <option key={m} value={m}>{monthName(m)} {m.slice(0, 4)}</option>)}
                </select>
              </label>
            ))}
          </div>
        ) : null}
        {openDraft ? (
          <Button size="lg" className="w-full" onClick={() => onOpen(next.draftId!)}>
            <ChevronRight className="mr-2 h-4 w-4" /> Open the {next.label} draft
          </Button>
        ) : (
          <Button size="lg" className="w-full" onClick={() => void start()} disabled={busy || cantMake}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            {busy ? "Reading the numbers…" : pick === "next" ? `Create the next report: ${next.label}` : `Create ${periodLabel(chosen.from, chosen.to)}`}
          </Button>
        )}
        {pick === "next" && !next.finished ? <p className="text-sm text-muted-foreground">{next.label} isn't over yet, so it can be made from {readyFrom}. Pick the months to make a different one now.</p> : null}
        <p className="text-xs text-muted-foreground">
          {hasReports ? "Pages and colours carry over from the last report; the letter, notes and cover photo start fresh." : "Laid out like the July 2026 report: cover, letter, P&L, what's changed, summary & what next, final note."}
        </p>
      </CardContent>
    </Card>
  );
}
