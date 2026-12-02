/**
 * The investor report editor (Graeme, 2 Dec 2026): the pages on the left,
 * the PDF exactly as investors will get it on the right, redrawn after every
 * save. Numbers and what stands out at the top; the AI's suggestions and
 * drafts to pick from; the checks that must pass before the final PDF; then
 * the Klaviyo email. Every edit autosaves (visible save state).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowDown, ArrowUp, CalendarRange, Check, CheckCircle2, ChevronDown, ChevronRight, Copy, Download, ExternalLink, FileText,
  Loader2, Lock, Mail, Plus, RefreshCw, RotateCcw, Sparkles, Trash2, X,
} from "lucide-react";
import {
  SECTION_KIND_LABELS, STAT_KEYS, blankSection, monthName, periodLabel, sectionTitle, shortPeriodLabel, previousPeriod, statTiles,
  type Section, type SectionKind,
} from "@workspace/investor-report";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SaveChip } from "@/components/save-chip";
import { useAutosave } from "@/hooks/use-autosave";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { ApiError, API, call, finishedMonths, useReport, type Report, type Suggestions } from "./api";
import { PhotoPick, SectionForm } from "./section-form";
import { PdfPager } from "./pdf-pager";

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

const STATUS: Record<Report["status"], { label: string; cls: string }> = {
  draft: { label: "Draft", cls: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200" },
  final: { label: "Final PDF made", cls: "bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-200" },
  sent: { label: "Sent", cls: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200" },
};

interface Saved { sections: Section[]; notes: string; dismissed: string[] }

export function ReportEditor({ id, onBack }: { id: number; onBack: () => void }) {
  const q = useReport(id);
  const qc = useQueryClient();
  const { toast } = useToast();
  const [server, setServer] = useState<Report | null>(null);
  const [sections, setSections] = useState<Section[]>([]);
  const [notes, setNotes] = useState("");
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const version = useRef(0);
  const loadedFor = useRef<number | null>(null);

  const adopt = useCallback((r: Report, opts: { local?: boolean } = {}) => {
    setServer(r);
    version.current = r.version;
    if (opts.local !== false) {
      setSections(r.sections);
      setNotes(r.notes);
      setDismissed(r.dismissed);
    }
    qc.setQueryData(["investor-report", r.id], r);
  }, [qc]);

  useEffect(() => {
    if (q.data && loadedFor.current !== q.data.id) {
      loadedFor.current = q.data.id;
      adopt(q.data);
      setOpen(q.data.sections.find(s => s.kind === "letter")?.id ?? null);
    }
  }, [q.data, adopt]);

  // ── Preview ────────────────────────────────────────────────────────────
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [starts, setStarts] = useState<Array<{ sectionId: string; page: number }>>([]);
  const [page, setPage] = useState(1);
  const [previewing, setPreviewing] = useState(false);
  const [previewProblems, setPreviewProblems] = useState<Report["problems"] | null>(null);
  const previewSeq = useRef(0);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runPreview = useCallback(async () => {
    const seq = ++previewSeq.current;
    setPreviewing(true);
    try {
      const out = await call<{ pdf: string; starts?: Array<{ sectionId: string; page: number }>; report: Report }>(`/${id}/preview`, { method: "POST" });
      if (seq !== previewSeq.current) return;
      const bytes = Uint8Array.from(atob(out.pdf), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      setPdfUrl(old => { if (old) URL.revokeObjectURL(old); return url; });
      setPdfBytes(bytes);
      setStarts(out.starts ?? []);
      setPreviewProblems(out.report.problems);
    } catch (e) {
      if (seq === previewSeq.current) toast({ title: "Preview didn't update", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      if (seq === previewSeq.current) setPreviewing(false);
    }
  }, [id, toast]);
  const queuePreview = useCallback((ms = 500) => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => void runPreview(), ms);
  }, [runPreview]);
  useEffect(() => { if (server) queuePreview(0); }, [server?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Saving ─────────────────────────────────────────────────────────────
  const save = useAutosave<Saved>(async v => {
    try {
      const r = await call<Report>(`/${id}`, { method: "PATCH", json: { version: version.current, ...v } });
      adopt(r, { local: false });
      queuePreview();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const latest = (e.body as { report?: Report }).report;
        if (latest) adopt(latest);
        toast({ title: "Changed somewhere else", description: e.message });
        return;
      }
      throw e;
    }
  }, 900);
  const change = (next: Partial<Saved>) => {
    const v: Saved = { sections: next.sections ?? sections, notes: next.notes ?? notes, dismissed: next.dismissed ?? dismissed };
    if (next.sections) setSections(next.sections);
    if (next.notes !== undefined) setNotes(next.notes);
    if (next.dismissed) setDismissed(next.dismissed);
    save.schedule(v);
  };

  // ── Actions ────────────────────────────────────────────────────────────
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (name: string, path: string, opts: { json?: unknown; then?: (r: Report) => void } = {}) => {
    if (!(await save.flush())) return;
    setBusy(name);
    try {
      const r = await call<Report>(`/${id}${path}`, { method: "POST", json: opts.json ?? {} });
      adopt(r);
      opts.then?.(r);
      queuePreview(0);
      void qc.invalidateQueries({ queryKey: ["investor-reports"] });
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { report?: Report }) : null;
      if (body?.report) { setServer(body.report); setPreviewProblems(body.report.problems); }
      toast({ title: "That didn't work", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  // The preview follows the page being edited: opening a page on the left
  // turns the preview to it (Back / Next still flick through freely).
  const pageLabels = useMemo(
    () => starts.flatMap(st => { const sec = sections.find(x => x.id === st.sectionId); return sec ? [{ page: st.page, label: sectionTitle(sec) }] : []; }),
    [starts, sections],
  );
  const startsRef = useRef(starts);
  startsRef.current = starts;
  useEffect(() => {
    const at = open ? startsRef.current.find(x => x.sectionId === open)?.page : undefined;
    if (at) setPage(at);
  }, [open]);
  const firstStarts = useRef(true);
  useEffect(() => {
    // When the first preview arrives, show the page that's open.
    if (!firstStarts.current || !starts.length) return;
    firstStarts.current = false;
    const at = open ? starts.find(x => x.sectionId === open)?.page : undefined;
    if (at) setPage(at);
  }, [starts]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Changing the months (Graeme, 2 Dec 2026: "update the date range of
  // any given report, rather than deleting and redoing it") ─────────────────
  const [monthsOpen, setMonthsOpen] = useState(false);
  const [mFrom, setMFrom] = useState("");
  const [mTo, setMTo] = useState("");
  const openMonths = () => { if (!server) return; setMFrom(server.period.from); setMTo(server.period.to); setMonthsOpen(true); };
  const applyMonths = async () => {
    if (!(await save.flush())) return;
    setBusy("months");
    try {
      const r = await call<Report>(`/${id}`, { method: "PATCH", json: { version: version.current, from: mFrom, to: mTo } });
      adopt(r);
      setMonthsOpen(false);
      queuePreview(0);
      void qc.invalidateQueries({ queryKey: ["investor-reports"] });
      if (r.warning) toast({ title: "Months changed — numbers not read", description: r.warning, variant: "destructive" });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const latest = (e.body as { report?: Report }).report;
        if (latest) adopt(latest);
      }
      toast({ title: "Months not changed", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  if (q.isError) return <Card><CardContent className="p-6 text-destructive">{(q.error as Error).message}</CardContent></Card>;
  if (!server) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  const locked = server.status !== "draft";
  const problems = previewProblems ?? server.problems;
  const blocking = problems.filter(p => p.level === "block");
  const checks = problems.filter(p => p.level === "check");
  const draftsFor = (sid: string) => server.suggestions?.drafts.filter(d => d.section_id === sid) ?? [];

  const applyDraft = (d: Suggestions["drafts"][number]) => {
    change({
      sections: sections.map(s => {
        if (s.id !== d.section_id) return s;
        switch (s.kind) {
          case "letter": return { ...s, body: d.body, carriedOver: false };
          case "final_note": return { ...s, body: d.body, carriedOver: false };
          case "stats": return { ...s, body: d.body, heading: d.heading ?? s.heading, carriedOver: false };
          case "pnl": return { ...s, sideBody: d.body, sideHeading: d.heading ?? s.sideHeading, carriedOver: false };
          case "text": {
            const i = Math.min(d.panel ?? 0, s.panels.length - 1);
            return { ...s, carriedOver: false, panels: s.panels.map((p, j) => (j === i ? { heading: d.heading ?? p.heading, body: d.body } : p)) };
          }
          default: return s;
        }
      }),
    });
  };
  const applyAllToEmpty = () => {
    let next = sections;
    for (const d of server.suggestions?.drafts ?? []) {
      next = next.map(s => {
        if (s.id !== d.section_id) return s;
        if (s.kind === "letter" || s.kind === "final_note") return s.body.trim() ? s : { ...s, body: d.body };
        if (s.kind === "stats") return s.body.trim() ? s : { ...s, body: d.body, heading: d.heading ?? s.heading };
        if (s.kind === "text") {
          const i = Math.min(d.panel ?? 0, s.panels.length - 1);
          return s.panels[i]!.body.trim() ? s : { ...s, panels: s.panels.map((p, j) => (j === i ? { heading: d.heading ?? p.heading, body: d.body } : p)) };
        }
        return s;
      });
    }
    change({ sections: next });
  };

  /** Open a page and bring it into view (from the checks list). */
  const openPage = (sid: string) => {
    setOpen(sid);
    requestAnimationFrame(() => document.getElementById(`ir-page-${sid}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const move = (i: number, by: number) => {
    const next = [...sections];
    const [s] = next.splice(i, 1);
    next.splice(i + by, 0, s!);
    change({ sections: next });
  };
  const addPage = (kind: SectionKind) => {
    const s = blankSection(kind);
    const contactAt = sections.findIndex(x => x.kind === "contact");
    const next = [...sections];
    next.splice(contactAt >= 0 ? contactAt : next.length, 0, s);
    change({ sections: next });
    setOpen(s.id);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <Card className="rounded-2xl">
        <CardContent className="flex flex-wrap items-center gap-3 p-4">
          <Button variant="ghost" size="sm" onClick={async () => { await save.flush(); onBack(); }}>‹ All reports</Button>
          <div className="min-w-0">
            <div className="text-xl font-bold">{server.label}</div>
            <div className="text-xs text-muted-foreground">
              {server.numbersReadAt ? `Numbers read ${when(server.numbersReadAt)}` : "Numbers not read yet"}
            </div>
          </div>
          {!locked && !monthsOpen ? (
            <Button variant="outline" size="sm" onClick={openMonths} disabled={busy != null}>
              <CalendarRange className="mr-2 h-4 w-4" /> Change months
            </Button>
          ) : null}
          <span className={cn("rounded-full px-3 py-1 text-xs font-bold", STATUS[server.status].cls)}>{STATUS[server.status].label}</span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {!locked ? <SaveChip state={save.state} error={save.error} onRetry={() => void save.flush()} /> : <span className="flex items-center gap-1 text-sm text-muted-foreground"><Lock className="h-4 w-4" /> Locked</span>}
            {/* Below the two-column width the preview is at the foot of the page. */}
            <Button variant="outline" className="xl:hidden" onClick={() => document.getElementById("ir-preview")?.scrollIntoView({ behavior: "smooth" })}>
              <FileText className="mr-2 h-4 w-4" /> Preview
            </Button>
            {!locked ? (
              <Button variant="outline" onClick={() => void act("refresh", "/refresh")} disabled={busy != null}>
                {busy === "refresh" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />} Refresh numbers
              </Button>
            ) : null}
          </div>
          {monthsOpen ? (
            <div className="w-full space-y-3 rounded-xl border bg-muted/40 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {([["From", mFrom, setMFrom], ["To", mTo, setMTo]] as const).map(([label, v, set]) => (
                  <label key={label} className="space-y-1 text-sm font-semibold">
                    {label}
                    <select value={v} onChange={e => set(e.target.value)} className="h-11 w-full rounded-md border bg-background px-3 text-base">
                      {[...new Set([v, ...finishedMonths()])].sort().reverse().map(m => <option key={m} value={m}>{monthName(m)} {m.slice(0, 4)}</option>)}
                    </select>
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">The pages and words stay as they are; the numbers are read again for the new months. Check any figures you've written still hold.</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void applyMonths()} disabled={busy != null || mFrom > mTo || (mFrom === server.period.from && mTo === server.period.to)}>
                  {busy === "months" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
                  {mFrom > mTo ? "First month first" : `Use ${periodLabel(mFrom, mTo)}`}
                </Button>
                <Button variant="ghost" onClick={() => setMonthsOpen(false)} disabled={busy === "months"}>Cancel</Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        {/* Left: everything to work on */}
        <div className="min-w-0 space-y-4">
          <NumbersCard report={server} />
          {(() => {
            // The cover photo is new every report (Graeme, 2 Dec 2026: "I just
            // upload one every time"), so it sits up here, not inside the cover page.
            const cover = sections.find(x => x.kind === "cover" && x.include);
            if (!cover || cover.kind !== "cover") return null;
            return (
              <Card className="rounded-2xl">
                <CardContent className="space-y-2 p-4">
                  <PhotoPick label="Cover photo for this report" value={cover.photoId} disabled={locked}
                    onChange={photoId => { change({ sections: sections.map(x => (x.id === cover.id ? { ...x, photoId } as Section : x)) }); setPage(1); }} />
                  <p className="text-xs text-muted-foreground">Add photo to upload a new one. It fills the lower part of the front cover, under the title, so a wide landscape photo works best.</p>
                </CardContent>
              </Card>
            );
          })()}
          <StoryCard report={server} notes={notes} locked={locked} busy={busy}
            dismissed={dismissed}
            onDismiss={hid => change({ dismissed: dismissed.includes(hid) ? dismissed.filter(x => x !== hid) : [...dismissed, hid] })}
            onNotes={v => change({ notes: v })}
            onSuggest={() => void act("suggest", "/suggest", { json: { notes } })}
            onUseAll={applyAllToEmpty}
            sections={sections} />

          <ChecksCard blocking={blocking} checks={checks} sections={sections} onOpen={openPage} />

          {/* Pages */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">Pages</h3>
              {!locked ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="outline"><Plus className="mr-1 h-4 w-4" /> Add a page</Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {(["text", "stats", "pnl", "letter", "final_note", "cover", "contact"] as SectionKind[]).map(k => (
                      <DropdownMenuItem key={k} className="py-2" onSelect={() => addPage(k)}>{SECTION_KIND_LABELS[k]}</DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
            {sections.map((s, i) => {
              const isOpen = open === s.id;
              const pageNo = sections.slice(0, i + 1).filter(x => x.include).length;
              const own = problems.filter(p => p.sectionId === s.id);
              return (
                <Card key={s.id} id={`ir-page-${s.id}`} className={cn("scroll-mt-4 rounded-2xl transition-opacity", !s.include && "opacity-60")}>
                  <div className="flex items-center gap-3 p-3">
                    <button type="button" onClick={() => setOpen(isOpen ? null : s.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                      <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold", s.include ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                        {s.include ? pageNo : "–"}
                      </span>
                      <span className="min-w-0">
                        <span className="block font-semibold">{sectionTitle(s)}</span>
                        <span className="block text-xs text-muted-foreground">{SECTION_KIND_LABELS[s.kind]}{s.include ? "" : " · left out"}</span>
                      </span>
                      {own.some(p => p.level === "block") ? <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" /> : own.length ? <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" /> : null}
                      {isOpen ? <ChevronDown className="ml-auto h-5 w-5 shrink-0" /> : <ChevronRight className="ml-auto h-5 w-5 shrink-0" />}
                    </button>
                    {!locked ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button variant="ghost" size="icon" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="icon" aria-label="Move down" disabled={i === sections.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-4 w-4" /></Button>
                        <Switch aria-label="In the report" checked={s.include} onCheckedChange={v => change({ sections: sections.map(x => (x.id === s.id ? { ...x, include: v } : x)) })} />
                      </div>
                    ) : null}
                  </div>
                  {isOpen ? (
                    <CardContent className="space-y-4 border-t p-4">
                      {s.carriedOver ? (
                        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">
                          <span className="flex-1">These words are from the last report. Read them through — edit, or say they still hold.</span>
                          {!locked ? <Button size="sm" variant="outline" onClick={() => change({ sections: sections.map(x => (x.id === s.id ? { ...x, carriedOver: false } : x)) })}><Check className="mr-1 h-4 w-4" /> Still right</Button> : null}
                        </div>
                      ) : null}
                      {!locked && draftsFor(s.id).map((d, k) => (
                        <div key={k} className="space-y-2 rounded-xl border border-violet-300 bg-violet-50 p-3 dark:border-violet-800 dark:bg-violet-950/40">
                          <div className="flex items-center gap-2 text-sm font-bold text-violet-900 dark:text-violet-200">
                            <Sparkles className="h-4 w-4" /> AI draft{d.panel != null && s.kind === "text" && s.panels.length > 1 ? ` for box ${d.panel + 1}` : ""}{d.heading ? `: ${d.heading}` : ""}
                          </div>
                          <p className="whitespace-pre-line text-sm leading-relaxed">{d.body}</p>
                          <Button size="sm" onClick={() => applyDraft(d)}><Check className="mr-1 h-4 w-4" /> Use this draft</Button>
                        </div>
                      ))}
                      <SectionForm section={s} disabled={locked} suggestedTiles={server.suggestedTiles}
                        onChange={next => change({ sections: sections.map(x => (x.id === s.id ? next : x)) })} />
                      {!locked && s.kind !== "cover" && s.kind !== "contact" ? (
                        <div className="flex justify-end">
                          <Button variant="ghost" size="sm" className="text-destructive"
                            onClick={() => { if (window.confirm(`Delete the "${sectionTitle(s)}" page from this report? Switching it off keeps it for later.`)) change({ sections: sections.filter(x => x.id !== s.id) }); }}>
                            <Trash2 className="mr-1 h-4 w-4" /> Delete page
                          </Button>
                        </div>
                      ) : null}
                    </CardContent>
                  ) : null}
                </Card>
              );
            })}
          </div>

          <SendCard report={server} blocking={blocking.length} busy={busy}
            onFinal={() => void act("final", "/finalise")}
            onReopen={() => void act("reopen", "/reopen")}
            onKlaviyo={() => void act("klaviyo", "/klaviyo")}
            onCheck={() => void act("check", "/klaviyo/check")} />
        </div>

        {/* Right: the PDF as it will go out */}
        <div className="min-w-0">
          <Card id="ir-preview" className="scroll-mt-4 rounded-2xl xl:sticky xl:top-4">
            <CardContent className="space-y-2 p-3">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4" />
                <span className="font-semibold">Preview</span>
                {pdfUrl ? <a href={pdfUrl} target="_blank" rel="noreferrer" className="ml-auto flex items-center gap-1 text-sm font-semibold underline">Open full size <ExternalLink className="h-3 w-3" /></a> : null}
              </div>
              <PdfPager bytes={pdfBytes} page={page} onPage={setPage} labels={pageLabels} updating={previewing} />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

// ── Numbers ─────────────────────────────────────────────────────────────────

function NumbersCard({ report }: { report: Report }) {
  const n = report.numbers;
  if (!n) {
    return <Card className="rounded-2xl"><CardContent className="p-4 text-sm text-muted-foreground">No numbers yet — press Refresh numbers.</CardContent></Card>;
  }
  const tiles = statTiles(n, report.period, STAT_KEYS.filter(k => k !== "net_profit" && k !== "operating_margin"), "previous");
  const prev = previousPeriod(report.period);
  return (
    <Card className="rounded-2xl">
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-lg font-bold">The numbers</h3>
          <span className="text-xs text-muted-foreground">QuickBooks (money) and Shopify (orders) · compared with {shortPeriodLabel(prev.from, prev.to)}</span>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {tiles.map(t => (
            <div key={t.key} className="rounded-xl bg-secondary/60 p-3">
              <div className="text-xs font-semibold uppercase text-muted-foreground">{t.label}</div>
              <div className="text-2xl font-bold tabular-nums">{t.value}</div>
              {t.change ? (
                <div className={cn("text-xs font-semibold", t.direction === "up" ? "text-emerald-700 dark:text-emerald-400" : t.direction === "down" ? "text-rose-700 dark:text-rose-400" : "text-muted-foreground")}>
                  {t.direction === "up" ? "▲" : t.direction === "down" ? "▼" : ""} {t.change}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// ── Story: what stands out + AI ────────────────────────────────────────────

const ADVICE = {
  include: { label: "Put in", cls: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200" },
  consider: { label: "Your call", cls: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200" },
  exclude: { label: "Leave out", cls: "bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200" },
} as const;

function StoryCard({ report, notes, locked, busy, dismissed, onDismiss, onNotes, onSuggest, onUseAll, sections }: {
  report: Report; notes: string; locked: boolean; busy: string | null; dismissed: string[];
  onDismiss: (id: string) => void; onNotes: (v: string) => void; onSuggest: () => void; onUseAll: () => void; sections: Section[];
}) {
  const [showHidden, setShowHidden] = useState(false);
  const s = report.suggestions;
  const visible = report.highlights.filter(h => showHidden || !dismissed.includes(h.id));
  const hidden = report.highlights.length - report.highlights.filter(h => !dismissed.includes(h.id)).length;
  const emptyWithDraft = useMemo(() => (s?.drafts ?? []).filter(d => {
    const sec = sections.find(x => x.id === d.section_id);
    if (!sec) return false;
    if (sec.kind === "text") return !(sec.panels[Math.min(d.panel ?? 0, sec.panels.length - 1)]?.body.trim());
    return sec.kind === "letter" || sec.kind === "final_note" || sec.kind === "stats" ? !sec.body.trim() : false;
  }).length, [s, sections]);
  return (
    <Card className="rounded-2xl">
      <CardContent className="space-y-4 p-4">
        <h3 className="text-lg font-bold">The story</h3>
        {visible.length ? (
          <ul className="space-y-2">
            {visible.map(h => (
              <li key={h.id} className={cn("flex items-start gap-3 rounded-xl border p-3", dismissed.includes(h.id) && "opacity-50")}>
                <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-bold", ADVICE[h.advice].cls)}>{ADVICE[h.advice].label}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{h.text}</span>
                  <span className="block text-xs text-muted-foreground">{h.why}</span>
                </span>
                {!locked ? (
                  <button type="button" onClick={() => onDismiss(h.id)} className="shrink-0 text-xs font-semibold text-muted-foreground underline">
                    {dismissed.includes(h.id) ? "Bring back" : "Not this time"}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">Nothing stands out yet — the numbers may not be read.</p>}
        {hidden > 0 ? <button type="button" className="text-xs font-semibold underline" onClick={() => setShowHidden(v => !v)}>{showHidden ? "Hide" : "Show"} {hidden} set aside</button> : null}

        {!locked ? (
          <div className="space-y-2 rounded-xl bg-violet-50 p-3 dark:bg-violet-950/40">
            <label className="block text-sm font-semibold" htmlFor="ir-notes">What happened this period? (for the AI — a few bullet points)</label>
            <Textarea id="ir-notes" value={notes} onChange={e => onNotes(e.target.value)} rows={4} className="bg-background text-base"
              placeholder={"e.g.\n- Launched the Winter Warmers range in October\n- New wholesale partner signed\n- October loss: one-off oven repair and Black Friday stock build"} />
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={onSuggest} disabled={busy != null || !report.aiAvailable || !report.numbers}>
                {busy === "suggest" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
                {busy === "suggest" ? "Drafting… (about a minute)" : s ? "Suggest and draft again" : "Suggest and draft"}
              </Button>
              {s && emptyWithDraft > 0 ? <Button variant="outline" onClick={onUseAll}><Check className="mr-1 h-4 w-4" /> Put drafts in the {emptyWithDraft} empty page{emptyWithDraft === 1 ? "" : "s"}</Button> : null}
              {!report.aiAvailable ? <span className="text-xs text-muted-foreground">The AI isn't set up on this server.</span> : null}
            </div>
          </div>
        ) : null}

        {s ? (
          <div className="space-y-3">
            <p className="rounded-xl border-l-4 border-violet-400 bg-violet-50/60 p-3 text-sm font-semibold dark:bg-violet-950/30">{s.storyline}</p>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <div className="mb-1 text-xs font-bold uppercase text-emerald-700 dark:text-emerald-400">Worth putting in</div>
                <ul className="space-y-1.5">{s.include.map((x, i) => <li key={i} className="text-sm"><span className="font-semibold">{x.text}</span> <span className="text-muted-foreground">— {x.why}</span></li>)}</ul>
              </div>
              <div>
                <div className="mb-1 text-xs font-bold uppercase text-muted-foreground">Better left out</div>
                {s.leave_out.length ? <ul className="space-y-1.5">{s.leave_out.map((x, i) => <li key={i} className="text-sm"><span className="font-semibold">{x.text}</span> <span className="text-muted-foreground">— {x.why}</span></li>)}</ul> : <p className="text-sm text-muted-foreground">Nothing.</p>}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Drafts are on each page below — open a page to use one. Drafted {when(s.madeAt)}.</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ── Checks ──────────────────────────────────────────────────────────────────

function ChecksCard({ blocking, checks, sections, onOpen }: { blocking: Report["problems"]; checks: Report["problems"]; sections: Section[]; onOpen: (id: string) => void }) {
  if (!blocking.length && !checks.length) {
    return <Card className="rounded-2xl"><CardContent className="flex items-center gap-2 p-4 font-semibold text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-5 w-5" /> Every check passes.</CardContent></Card>;
  }
  const row = (p: Report["problems"][number], i: number, tone: "block" | "check") => (
    <li key={i}>
      <button type="button" disabled={!p.sectionId || !sections.some(s => s.id === p.sectionId)} onClick={() => p.sectionId && onOpen(p.sectionId)}
        className={cn("flex w-full items-start gap-2 rounded-lg p-2 text-left text-sm enabled:hover:bg-secondary", tone === "block" ? "text-destructive" : "text-amber-800 dark:text-amber-300")}>
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> <span>{p.text}</span>
      </button>
    </li>
  );
  return (
    <Card className="rounded-2xl">
      <CardContent className="space-y-2 p-4">
        <h3 className="text-lg font-bold">Checks</h3>
        {blocking.length ? <><div className="text-xs font-bold uppercase text-destructive">Must fix before the final PDF</div><ul>{blocking.map((p, i) => row(p, i, "block"))}</ul></> : null}
        {checks.length ? <><div className="text-xs font-bold uppercase text-amber-700 dark:text-amber-400">Worth a look</div><ul>{checks.map((p, i) => row(p, i, "check"))}</ul></> : null}
      </CardContent>
    </Card>
  );
}

// ── Sending ─────────────────────────────────────────────────────────────────

function Step({ n, done, title, children }: { n: number; done: boolean; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold", done ? "bg-emerald-600 text-white" : "bg-muted")}>{done ? <Check className="h-4 w-4" /> : n}</span>
      <div className="min-w-0 flex-1 space-y-2"><div className="font-semibold">{title}</div>{children}</div>
    </div>
  );
}

function SendCard({ report, blocking, busy, onFinal, onReopen, onKlaviyo, onCheck }: {
  report: Report; blocking: number; busy: string | null;
  onFinal: () => void; onReopen: () => void; onKlaviyo: () => void; onCheck: () => void;
}) {
  const { toast } = useToast();
  const final = report.status !== "draft";
  return (
    <Card className="rounded-2xl">
      <CardContent className="space-y-4 p-4">
        <h3 className="text-lg font-bold">Send to investors</h3>
        <Step n={1} done={final} title="Make the final PDF">
          {!final ? (
            <>
              <Button onClick={onFinal} disabled={busy != null || blocking > 0}>
                {busy === "final" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Lock className="mr-2 h-4 w-4" />} Make final PDF
              </Button>
              <p className="text-xs text-muted-foreground">{blocking > 0 ? `${blocking} check${blocking === 1 ? "" : "s"} to fix first.` : "Locks the words and numbers. You can reopen it until it's sent."}</p>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" asChild><a href={`${API}/${report.id}/pdf`}><Download className="mr-2 h-4 w-4" /> {report.fileName}</a></Button>
              {report.publicUrl ? (
                <Button variant="outline" onClick={() => { void navigator.clipboard.writeText(report.publicUrl!); toast({ title: "Investor link copied" }); }}>
                  <Copy className="mr-2 h-4 w-4" /> Copy investor link
                </Button>
              ) : null}
              {report.status === "final" ? <Button variant="ghost" onClick={onReopen} disabled={busy != null}><RotateCcw className="mr-2 h-4 w-4" /> Reopen to edit</Button> : null}
            </div>
          )}
        </Step>
        <Step n={2} done={!!report.klaviyo} title="Email it from Klaviyo">
          {!report.klaviyo ? (
            <>
              <Button onClick={onKlaviyo} disabled={busy != null || report.status !== "final"}>
                {busy === "klaviyo" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />} Make the Klaviyo email
              </Button>
              <p className="text-xs text-muted-foreground">A draft campaign like "Investor Report July 26": same investors list, subject and words, with this report's link. Nothing is sent until you press Send in Klaviyo.</p>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild><a href={report.klaviyo.url} target="_blank" rel="noreferrer"><ExternalLink className="mr-2 h-4 w-4" /> Open in Klaviyo to send</a></Button>
              <span className="text-sm text-muted-foreground">Klaviyo: {report.klaviyo.status ?? "Draft"}</span>
            </div>
          )}
        </Step>
        <Step n={3} done={report.status === "sent"} title="Sent">
          {report.status === "sent" ? (
            <p className="text-sm">Sent {report.sentAt ? when(report.sentAt) : ""}.</p>
          ) : report.klaviyo ? (
            <Button variant="outline" onClick={onCheck} disabled={busy != null}>
              {busy === "check" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />} Has it gone?
            </Button>
          ) : <p className="text-xs text-muted-foreground">Once sent, the report locks for good.</p>}
        </Step>
      </CardContent>
    </Card>
  );
}

