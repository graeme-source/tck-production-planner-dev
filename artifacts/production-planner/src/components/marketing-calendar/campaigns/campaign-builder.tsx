/**
 * Campaign builder (Graeme, 11 Dec 2026). Objective I.
 *
 * Opened from a phase or a product drop. Left: the brief — what the
 * campaign is, its dates, code, landing page and products. Right: the
 * emails the Planner has written from it, each one editable, checked and
 * previewable. Nothing leaves the Planner until "Create drafts in Klaviyo"
 * is pressed and confirmed — and then only as drafts: this screen cannot
 * schedule or send.
 *
 * Modal rule: explicit X, capped at 92dvh with internal scrolling, full
 * width on a phone and on an iPad on its side.
 */
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { format, parseISO } from "date-fns";
import { AlertTriangle, Check, History, Loader2, RefreshCw, Send, Settings2, Sparkles, Trash2, Undo2, X } from "lucide-react";
import {
  CAMPAIGN_TYPES, campaignLink, formatRange, planCampaignEmails,
  type CampaignBrief, type CampaignSettings, type CampaignType,
} from "@workspace/marketing-calendar";
import { useAutosave } from "@/hooks/use-autosave";
import { SaveChip } from "@/components/save-chip";
import { cn } from "@/lib/utils";
import { useEscapeToClose } from "../use-escape";
import { firstName } from "../constants";
import { BTN, BTN_PRIMARY, Field, INPUT, pill } from "./bits";
import { EmailCard } from "./email-card";
import { ProductPicker } from "./product-picker";
import { CampaignSettingsModal } from "./campaign-settings";
import {
  generate, pushToKlaviyo, removeFromKlaviyo, restoreVersion, saveBrief, ukWhen, useCampaignAction, useCampaignChecks, useCampaignSet,
  useCampaignSettings, useRefreshCampaign, type CampaignEmail, type ChecksResponse, type KlaviyoResult,
} from "./api";

const RESULT_WORDS: Record<string, string> = {
  created: "Draft created", updated: "Draft brought up to date", removed: "Draft removed", already_gone: "Was already gone from Klaviyo",
  left_alone: "Left alone", failed: "Didn't work",
};

export function CampaignBuilder({ eventId, onClose }: { eventId: number; onClose: () => void }) {
  useEscapeToClose(onClose);
  const setQ = useCampaignSet(eventId);
  const settingsQ = useCampaignSettings();
  const settings = settingsQ.data?.settings;
  const data = setQ.data;
  const refresh = useRefreshCampaign(eventId);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // ── The brief ──
  const [brief, setBrief] = useState<CampaignBrief | null>(null);
  useEffect(() => { if (data && brief == null) setBrief(data.brief); }, [data, brief]);
  const auto = useAutosave<CampaignBrief>(b => saveBrief(eventId, b));
  const change = (patch: Partial<CampaignBrief>, now = false) => {
    if (!brief) return;
    const next = { ...brief, ...patch };
    setBrief(next);
    auto.schedule(next);
    if (now) void auto.flush();
  };

  const live = useMemo(() => (data?.emails ?? []).filter(e => !e.removed), [data]);
  const checksQ = useCampaignChecks(eventId, live.length > 0);
  const checkFor = (id: number) => checksQ.data?.emails.find(c => c.id === id);

  const gen = useCampaignAction(eventId, generate(eventId));
  const [confirmRewrite, setConfirmRewrite] = useState(false);
  const restore = useCampaignAction(eventId, restoreVersion(eventId));
  const planned = useMemo(() => (brief && settings ? planCampaignEmails(settings, brief) : []), [brief, settings]);

  const write = async () => {
    if (!brief) return;
    setConfirmRewrite(false);
    await auto.flush();
    gen.mutate(brief);
  };

  const body = (
    <div className="fixed inset-0 z-[135] bg-black/60 flex items-center justify-center p-2 sm:p-4" onClick={onClose}>
      <div className="bg-card border-2 border-border rounded-2xl shadow-2xl w-full max-w-[110rem] h-[92dvh] max-h-[92dvh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Email campaign">
        <div className="flex items-center gap-3 px-4 sm:px-5 py-3 border-b border-border">
          <div className="flex-1 min-w-0">
            <h2 className="font-display font-bold text-lg leading-tight break-words">Email campaign{data ? `: ${data.event.name}` : ""}</h2>
            {data && <p className="text-sm text-muted-foreground">Phase runs {formatRange(data.event.startDate, data.event.endDate)}</p>}
          </div>
          <SaveChip state={auto.state} error={auto.error} onRetry={() => void auto.flush()} />
          <button type="button" onClick={() => setSettingsOpen(true)} className={BTN}><Settings2 className="w-4 h-4" /> <span className="hidden sm:inline">Rules &amp; defaults</span></button>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-secondary" aria-label="Close"><X className="w-6 h-6" /></button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden lg:grid lg:grid-cols-[minmax(22rem,30rem)_minmax(0,1fr)]">
          {(setQ.isLoading || settingsQ.isLoading) && <p className="p-5 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</p>}
          {(setQ.error || settingsQ.error) && <p className="p-5 text-sm text-destructive flex items-center gap-2"><AlertTriangle className="w-4 h-4" /> {((setQ.error ?? settingsQ.error) as Error).message}</p>}

          {data && brief && settings && (
            <>
              {/* ── The brief ── */}
              <div className="p-4 sm:p-5 space-y-4 lg:overflow-y-auto lg:border-r border-border">
                <Field label="What kind of campaign">
                  <div className="flex flex-wrap gap-1.5">
                    {CAMPAIGN_TYPES.map(t => (
                      <button key={t} type="button" aria-pressed={brief.type === t} onClick={() => change({ type: t as CampaignType, skippedSteps: [] }, true)} className={pill(brief.type === t)}>
                        {settings.types[t].label}
                      </button>
                    ))}
                  </div>
                </Field>
                <Field label="Campaign name" hint="used in the Klaviyo campaign names">
                  <input value={brief.campaignName} maxLength={120} onChange={e => change({ campaignName: e.target.value })} onBlur={() => void auto.flush()} className={cn(INPUT, "font-semibold")} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Starts"><input type="date" value={brief.startDate} onChange={e => e.target.value && change({ startDate: e.target.value, endDate: brief.endDate < e.target.value ? e.target.value : brief.endDate }, true)} className={INPUT} /></Field>
                  <Field label="Ends"><input type="date" value={brief.endDate} min={brief.startDate} onChange={e => e.target.value && change({ endDate: e.target.value }, true)} className={INPUT} /></Field>
                </div>
                {(brief.startDate !== data.event.startDate || brief.endDate !== data.event.endDate) && (
                  <p className="text-sm rounded-xl bg-amber-500/15 text-amber-900 dark:text-amber-100 px-3 py-2">
                    The phase on the calendar runs {formatRange(data.event.startDate, data.event.endDate)}; this campaign uses different dates.{" "}
                    <button type="button" className="underline font-semibold" onClick={() => change({ startDate: data.event.startDate, endDate: data.event.endDate }, true)}>Use the phase's dates</button>
                  </p>
                )}
                <Field label="The selling point" hint="what's new or why now, in your own words">
                  <textarea value={brief.sellingPoint} rows={3} maxLength={2000} onChange={e => change({ sellingPoint: e.target.value })} onBlur={() => void auto.flush()} className={cn(INPUT, "resize-y")} />
                </Field>
                <Field label="The offer, as customers get it" hint="blank if there isn't one">
                  <input value={brief.offerText} maxLength={500} placeholder="e.g. Free pack on orders over £39.95" onChange={e => change({ offerText: e.target.value })} onBlur={() => void auto.flush()} className={INPUT} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Discount code">
                    <input value={brief.discountCode} maxLength={60} placeholder="none" onChange={e => change({ discountCode: e.target.value.trim() })} onBlur={() => void auto.flush()} className={cn(INPUT, "font-mono uppercase")} />
                  </Field>
                  <Field label="Lands on">
                    <input value={brief.landingPath} maxLength={300} placeholder={settings.defaultLandingPath === "/" ? "/ (homepage)" : settings.defaultLandingPath}
                      onChange={e => change({ landingPath: e.target.value.trim() })} onBlur={() => void auto.flush()} className={cn(INPUT, "font-mono")} />
                  </Field>
                </div>
                <div className="flex flex-wrap gap-1.5 -mt-2">
                  {[["Homepage", "/"], ["All calzones", "/collections/all"]].map(([label, path]) => (
                    <button key={path} type="button" onClick={() => change({ landingPath: path }, true)} className="text-xs font-semibold px-2.5 py-1.5 rounded-full border border-border hover:bg-secondary/60">{label}</button>
                  ))}
                </div>
                <p className="text-sm text-muted-foreground break-all -mt-1">
                  Every button will go to: <b>{campaignLink(settings.siteUrl, brief.landingPath || settings.defaultLandingPath, brief.discountCode)}</b>
                  {brief.discountCode && " (applies the code, then opens the page)"}
                </p>
                <Field label="Products featured" hint="checked live and in stock on Shopify; the first one's photo is used">
                  <ProductPicker value={brief.productIds} onChange={ids => change({ productIds: ids }, true)} facts={checksQ.data?.products} />
                </Field>
                <Field label="Different photo" hint="optional: paste a link to use instead of the Shopify photo">
                  <input value={brief.heroImageUrl} maxLength={1000} placeholder="https://…" onChange={e => change({ heroImageUrl: e.target.value.trim() })} onBlur={() => void auto.flush()} className={INPUT} />
                </Field>
                <Field label="Facts the emails may use" hint="sell-outs, numbers, deadlines. The writer uses only what's here: it never makes any up">
                  <textarea value={brief.facts} rows={3} maxLength={2000} placeholder="e.g. Sold out in 4 days last time. 300 packs in this drop." onChange={e => change({ facts: e.target.value })} onBlur={() => void auto.flush()} className={cn(INPUT, "resize-y")} />
                </Field>
                <div className="grid grid-cols-[minmax(0,1fr)_9rem] gap-3">
                  <Field label="A real customer review" hint="optional"><input value={brief.reviewQuote} maxLength={400} onChange={e => change({ reviewQuote: e.target.value })} onBlur={() => void auto.flush()} className={INPUT} /></Field>
                  <Field label="Who said it"><input value={brief.reviewName} maxLength={80} onChange={e => change({ reviewName: e.target.value })} onBlur={() => void auto.flush()} className={INPUT} /></Field>
                </div>
                {settings.types[brief.type].tag === "" && (
                  <Field label="Klaviyo tag for this offer" hint="e.g. Free Pack"><input value={brief.tag} maxLength={80} onChange={e => change({ tag: e.target.value })} onBlur={() => void auto.flush()} className={INPUT} /></Field>
                )}

                <StepsList settings={settings} brief={brief} onToggle={key => change({ skippedSteps: brief.skippedSteps.includes(key) ? brief.skippedSteps.filter(k => k !== key) : [...brief.skippedSteps, key] }, true)} />

                <div className="space-y-2 pt-1">
                  {!data.writerReady && <p className="text-sm text-destructive">The writer (AI) isn't set up on this server, so emails can't be written yet.</p>}
                  {confirmRewrite ? (
                    <div className="rounded-xl border-2 border-amber-500/50 bg-amber-500/10 p-3 space-y-2">
                      <p className="text-sm">This rewrites all {live.length} email{live.length === 1 ? "" : "s"} from the brief{live.some(e => e.edited) ? `, including ${live.filter(e => e.edited).length} you changed by hand` : ""}. The version you have now is kept and you can go back to it. Drafts already in Klaviyo are not changed until you create them again.</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={BTN_PRIMARY} onClick={() => void write()}><Sparkles className="w-4 h-4" /> Yes, rewrite them</button>
                        <button type="button" className={BTN} onClick={() => setConfirmRewrite(false)}>Keep what I have</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button" className={cn(BTN_PRIMARY, "w-full")} disabled={gen.isPending || !data.writerReady || planned.length === 0 || !brief.campaignName.trim()}
                      onClick={() => (live.length ? setConfirmRewrite(true) : void write())}>
                      {gen.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Writing {planned.length} email{planned.length === 1 ? "" : "s"}… about a minute</>
                        : <><Sparkles className="w-4 h-4" /> {live.length ? "Rewrite the emails from this brief" : `Write ${planned.length} email${planned.length === 1 ? "" : "s"}`}</>}
                    </button>
                  )}
                  {gen.error && <p className="text-sm text-destructive">{(gen.error as Error).message}</p>}
                  {gen.data?.narrative && !gen.isPending && <p className="text-sm text-muted-foreground"><b>The story:</b> {gen.data.narrative}</p>}
                  <p className="text-xs text-muted-foreground">Writing only makes drafts here in the Planner. Nothing goes to Klaviyo or to customers.</p>
                </div>
              </div>

              {/* ── The emails ── */}
              <div className="p-4 sm:p-5 space-y-4 lg:overflow-y-auto min-w-0">
                {data.emails.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-border p-6 text-center text-muted-foreground">
                    <p className="font-semibold text-foreground">No emails written yet</p>
                    <p className="text-sm">Fill in the brief, then press “Write {planned.length || ""} email{planned.length === 1 ? "" : "s"}”. They appear here to read, change and check.</p>
                  </div>
                ) : (
                  <>
                    <ChecksBar checks={checksQ.data} loading={checksQ.isFetching} onRun={() => void checksQ.refetch()} />
                    <div className="space-y-3">
                      {data.emails.map(e => (
                        <EmailCard key={e.id} email={e} eventId={eventId} audiences={settings.audiences}
                          checks={checkFor(e.id)?.checks} checking={checksQ.isFetching} onChanged={refresh} />
                      ))}
                    </div>
                    <KlaviyoPanel eventId={eventId} emails={data.emails} checks={checksQ.data} canBuild={data.canBuild} klaviyoReady={data.klaviyoReady} />
                  </>
                )}

                {data.generations.length > 1 && (
                  <details>
                    <summary className="cursor-pointer text-sm font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5 py-1"><Undo2 className="w-4 h-4" /> Earlier versions ({data.generations.length - 1})</summary>
                    <ul className="space-y-1.5 mt-2">
                      {data.generations.filter(g => g.generation !== data.generation).map(g => (
                        <li key={g.generation} className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="flex-1 min-w-0">Version {g.generation} · {g.emails} email{g.emails === 1 ? "" : "s"} · {format(parseISO(g.madeAt), "d MMM HH:mm")}</span>
                          <button type="button" className={BTN} disabled={restore.isPending} onClick={() => restore.mutate(g.generation)}>Go back to this</button>
                        </li>
                      ))}
                    </ul>
                    {restore.error && <p className="text-sm text-destructive">{(restore.error as Error).message}</p>}
                  </details>
                )}
                {data.history.length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-sm font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5 py-1"><History className="w-4 h-4" /> History ({data.history.length})</summary>
                    <ol className="space-y-2 mt-2">
                      {data.history.map(h => (
                        <li key={h.id} className="text-sm"><b>{firstName(h.userName)}</b> · {format(parseISO(h.at), "d MMM HH:mm")}<br /><span className="text-muted-foreground break-words">{h.summary}</span></li>
                      ))}
                    </ol>
                  </details>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {settingsOpen && <CampaignSettingsModal onClose={() => setSettingsOpen(false)} />}
    </div>
  );
  return createPortal(body, document.body);
}

/** The steps of this kind of campaign: which are on, and when each would send. */
function StepsList({ settings, brief, onToggle }: { settings: CampaignSettings; brief: CampaignBrief; onToggle: (key: string) => void }) {
  const planned = planCampaignEmails(settings, brief);
  const name = (id: string) => settings.audiences.find(a => a.id === id)?.name ?? id;
  return (
    <Field label="Emails in this campaign" hint="tap to leave one out. Times and audiences come from Rules & defaults">
      <ul className="space-y-1.5">
        {settings.types[brief.type].steps.map(s => {
          const on = !brief.skippedSteps.includes(s.key);
          const plan = planned.find(p => p.stepKey === s.key);
          return (
            <li key={s.key}>
              <button type="button" aria-pressed={on} onClick={() => onToggle(s.key)}
                className={cn("w-full text-left rounded-xl border px-3 py-2 flex items-start gap-2.5", on && plan ? "border-primary/60 bg-primary/5" : "border-border opacity-70")}>
                <span className={cn("mt-0.5 w-5 h-5 rounded-md border-2 flex items-center justify-center flex-shrink-0", on ? "border-primary bg-primary text-primary-foreground" : "border-border")}>{on && <Check className="w-3.5 h-3.5" />}</span>
                <span className="min-w-0 text-sm">
                  <b>{s.label}</b>{" "}
                  {!on ? <span className="text-muted-foreground">left out</span>
                    : plan ? <span className="text-muted-foreground">{ukWhen(plan.sendAt)} → {plan.included.map(name).join(", ") || "nobody yet"}</span>
                    : <span className="text-amber-700 dark:text-amber-300">doesn't fit these dates (falls outside the phase, or shares a day with a later email)</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Field>
  );
}

function ChecksBar({ checks, loading, onRun }: { checks: ChecksResponse | undefined; loading: boolean; onRun: () => void }) {
  const failing = checks?.emails.filter(e => !e.pass).length ?? 0;
  return (
    <div className="rounded-2xl border border-border p-3 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 min-w-0 font-semibold">
          {!checks ? "Checking against Shopify and the website…"
            : failing ? <span className="text-red-600">{failing} email{failing === 1 ? " has" : "s have"} failed checks</span>
            : <span className="text-emerald-600">Every email passes its checks</span>}
        </p>
        <button type="button" className={BTN} disabled={loading} onClick={onRun}>{loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />} Check again</button>
      </div>
      {checks && (
        <ul className="text-sm text-muted-foreground space-y-0.5">
          {checks.discount && <li>Code <b>{checks.discount.code}</b>: {!checks.discount.exists ? "not found on Shopify" : checks.discount.active ? "active on Shopify" : "not active on Shopify"}</li>}
          {checks.link && <li>Link: {checks.link.ok ? <>opens <span className="break-all">{checks.link.finalUrl}</span></> : `didn't open (${checks.link.status ?? "no answer"})`}</li>}
          {checks.products.map(p => <li key={p.id}>{p.title}: {!p.live ? "not live on the website" : p.available === 0 ? "sold out" : p.available == null ? "live and on sale" : `live, ${p.available} in stock`}</li>)}
          {checks.problems.map(p => <li key={p} className="text-destructive">{p}</li>)}
        </ul>
      )}
    </div>
  );
}

/** Create / remove the Klaviyo drafts. Each asks first; neither can schedule or send. */
function KlaviyoPanel({ eventId, emails, checks, canBuild, klaviyoReady }: {
  eventId: number; emails: CampaignEmail[]; checks: ChecksResponse | undefined; canBuild: boolean; klaviyoReady: boolean;
}) {
  const [asking, setAsking] = useState<"create" | "remove" | null>(null);
  const [acceptFailed, setAcceptFailed] = useState(false);
  const [results, setResults] = useState<KlaviyoResult[] | null>(null);
  const push = useCampaignAction(eventId, pushToKlaviyo(eventId));
  const remove = useCampaignAction(eventId, removeFromKlaviyo(eventId));
  const live = emails.filter(e => !e.removed);
  const inKlaviyo = emails.filter(e => e.klaviyo);
  const fresh = live.filter(e => !e.klaviyo).length;
  const behind = live.filter(e => e.klaviyo?.behind).length;
  const failing = live.filter(e => checks?.emails.find(c => c.id === e.id)?.pass === false);
  const busy = push.isPending || remove.isPending;
  const error = (push.error ?? remove.error) as Error | null;

  const run = (kind: "create" | "remove") => {
    setResults(null);
    const done = { onSuccess: (r: { results: KlaviyoResult[] }) => { setResults(r.results); setAsking(null); setAcceptFailed(false); } };
    if (kind === "create") push.mutate({ allowFailedChecks: acceptFailed }, done);
    else remove.mutate({}, done);
  };

  return (
    <div className="rounded-2xl border-2 border-border p-4 space-y-3">
      <div>
        <p className="font-display font-bold">Klaviyo</p>
        <p className="text-sm text-muted-foreground">
          {inKlaviyo.length === 0 ? "None of these emails are in Klaviyo yet." : `${inKlaviyo.length} of these are drafts in Klaviyo${behind ? `; ${behind} out of date` : ""}.`}{" "}
          Creating drafts never schedules or sends anything: each one waits in Klaviyo for you to read it and press Schedule there.
        </p>
      </div>
      {!canBuild ? <p className="text-sm text-muted-foreground">Only Graeme, or someone he has given “Build Klaviyo campaigns” to, can create drafts in Klaviyo.</p>
        : !klaviyoReady ? <p className="text-sm text-destructive">The Planner's Klaviyo write key isn't set up, so drafts can't be created.</p>
        : asking === "create" ? (
          <div className="rounded-xl border-2 border-primary/50 bg-primary/5 p-3 space-y-2.5">
            <p className="font-semibold">Create {live.length} draft{live.length === 1 ? "" : "s"} in Klaviyo?</p>
            <ul className="text-sm space-y-0.5">
              {live.map(e => <li key={e.id}>{e.klaviyo ? "Update" : "Create"}: <b>{e.name}</b> · {ukWhen(e.sendAt)}</li>)}
            </ul>
            <p className="text-sm text-muted-foreground">They will be DRAFTS. An email that is already scheduled or sent in Klaviyo is left exactly as it is.</p>
            {!checks && <p className="text-sm text-amber-700 dark:text-amber-300">The checks haven't finished. The Planner runs them again before creating anything.</p>}
            {failing.length > 0 && (
              <label className="flex items-start gap-2.5 rounded-lg bg-red-500/10 p-2.5 text-sm cursor-pointer">
                <input type="checkbox" checked={acceptFailed} onChange={e => setAcceptFailed(e.target.checked)} className="mt-0.5 w-5 h-5" />
                <span><b className="text-red-700 dark:text-red-300">{failing.length} email{failing.length === 1 ? " has" : "s have"} failed checks</b> ({failing.map(e => e.stepLabel).join(", ")}). Tick to create the drafts anyway; fix them before anything is scheduled.</span>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={BTN_PRIMARY} disabled={busy || (failing.length > 0 && !acceptFailed)} onClick={() => run("create")}>
                {push.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Yes, create the drafts
              </button>
              <button type="button" className={BTN} disabled={busy} onClick={() => setAsking(null)}>Not yet</button>
            </div>
          </div>
        ) : asking === "remove" ? (
          <div className="rounded-xl border-2 border-red-500/50 bg-red-500/5 p-3 space-y-2.5">
            <p className="font-semibold">Remove {inKlaviyo.length} draft{inKlaviyo.length === 1 ? "" : "s"} from Klaviyo?</p>
            <ul className="text-sm space-y-0.5">{inKlaviyo.map(e => <li key={e.id}><b>{e.name}</b></li>)}</ul>
            <p className="text-sm text-muted-foreground">Only drafts the Planner made are removed, and only while they are still drafts. The emails stay here in the Planner, so you can create them again. Changes made by hand in Klaviyo to these drafts are lost.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={cn(BTN_PRIMARY, "bg-red-600")} disabled={busy} onClick={() => run("remove")}>
                {remove.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />} Yes, remove them
              </button>
              <button type="button" className={BTN} disabled={busy} onClick={() => setAsking(null)}>Keep them</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN_PRIMARY} disabled={live.length === 0} onClick={() => { setResults(null); setAsking("create"); }}>
              <Send className="w-4 h-4" /> {inKlaviyo.length === 0 ? "Create drafts in Klaviyo" : fresh || behind ? "Update the drafts in Klaviyo" : "Create the drafts again"}
            </button>
            {inKlaviyo.length > 0 && <button type="button" className={cn(BTN, "text-red-600")} onClick={() => { setResults(null); setAsking("remove"); }}><Trash2 className="w-4 h-4" /> Remove drafts from Klaviyo</button>}
          </div>
        )}
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      {results && (
        <ul className="text-sm space-y-1">
          {results.map(r => (
            <li key={r.id} className={cn(r.result === "failed" ? "text-destructive" : r.result === "left_alone" ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300")}>
              <b>{r.name}</b>: {RESULT_WORDS[r.result] ?? r.result}{r.reason ? ` — ${r.reason}` : ""}
            </li>
          ))}
          {results.length === 0 && <li className="text-muted-foreground">Nothing to do.</li>}
        </ul>
      )}
    </div>
  );
}
