/**
 * Campaign rules & defaults (Graeme, 11 Dec 2026: "all of this needs to be
 * visible so I can see what settings it's generating and update it").
 * Objective I.
 *
 * Everything the builder decides by itself lives here and can be changed:
 * the audiences it knows, who each kind of email goes to and leaves out,
 * when each step sends, the tags, the landing page, the sender, and the
 * rulebook the writer follows. Autosaves with a visible save state.
 * Anyone with Sales & Marketing can read it; changing it needs "Build
 * Klaviyo campaigns".
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "wouter";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import { CAMPAIGN_TYPES, type CampaignSettings, type CampaignStepDefault, type CampaignType } from "@workspace/marketing-calendar";
import { useAutosave } from "@/hooks/use-autosave";
import { SaveChip } from "@/components/save-chip";
import { cn } from "@/lib/utils";
import { useEscapeToClose } from "../use-escape";
import { AudienceChips, BTN, Field, INPUT, pill } from "./bits";
import { originalRulebook, saveSettings, useCampaignSettings, useRefreshSettings } from "./api";

const ANCHORS: Array<[CampaignStepDefault["timing"]["anchor"], string]> = [["start", "the first day"], ["middle", "the middle day"], ["end", "the last day"]];

export function CampaignSettingsModal({ onClose }: { onClose: () => void }) {
  const q = useCampaignSettings();
  const refreshAll = useRefreshSettings();
  const [s, setS] = useState<CampaignSettings | null>(null);
  useEffect(() => { if (q.data && s == null) setS(q.data.settings); }, [q.data, s]);
  const auto = useAutosave<CampaignSettings>(saveSettings, 1000);
  const close = async () => { await auto.flush(); refreshAll(); onClose(); };
  useEscapeToClose(() => void close());
  const [tab, setTab] = useState<CampaignType>("offer");
  const canEdit = q.data?.canBuild === true;

  const change = (patch: Partial<CampaignSettings>) => {
    if (!s) return;
    const next = { ...s, ...patch };
    setS(next);
    auto.schedule(next);
  };
  const changeType = (patch: Partial<CampaignSettings["types"][CampaignType]>) => s && change({ types: { ...s.types, [tab]: { ...s.types[tab], ...patch } } });
  const changeStep = (i: number, patch: Partial<CampaignStepDefault>) => s && changeType({ steps: s.types[tab].steps.map((st, j) => (j === i ? { ...st, ...patch } : st)) });
  const addStep = () => {
    if (!s) return;
    const steps = s.types[tab].steps;
    let n = steps.length + 1;
    while (steps.some(st => st.key === `step_${n}`)) n++;
    changeType({ steps: [...steps, { key: `step_${n}`, label: "New email", timing: { anchor: "start", offsetDays: 0, time: "10:30" }, included: [], excluded: [], purpose: "" }] });
  };

  const body = (
    <div className="fixed inset-0 z-[138] bg-black/60 flex items-center justify-center p-2 sm:p-4" onClick={e => { e.stopPropagation(); void close(); }}>
      <div className="bg-card border-2 border-border rounded-2xl shadow-2xl w-full max-w-6xl max-h-[92dvh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}
        role="dialog" aria-modal="true" aria-label="Campaign rules and defaults">
        <div className="flex items-center gap-3 px-4 sm:px-5 py-3 border-b border-border">
          <div className="flex-1 min-w-0">
            <h2 className="font-display font-bold text-lg leading-tight">Campaign rules &amp; defaults</h2>
            <p className="text-sm text-muted-foreground">What the builder uses when it plans and writes. Changes apply to emails written from now on.</p>
          </div>
          <SaveChip state={auto.state} error={auto.error} onRetry={() => void auto.flush()} />
          <button onClick={() => void close()} className="p-2 rounded-lg hover:bg-secondary" aria-label="Close"><X className="w-6 h-6" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-6">
          {q.isLoading && <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</p>}
          {q.error && <p className="text-sm text-destructive">{(q.error as Error).message}</p>}
          {s && (
            <fieldset disabled={!canEdit} className="space-y-6 min-w-0">
              {!canEdit && (
                <p className="rounded-xl bg-secondary px-3 py-2 text-sm">You can read these, but only Graeme, or someone he has given “Build Klaviyo campaigns” to, can change them.</p>
              )}
              <p className="text-sm text-muted-foreground">
                Who can create Klaviyo drafts and change this page is set in <Link href="/settings?tab=team" className="underline font-semibold text-foreground">Settings → Team &amp; Access</Link>, under “Build Klaviyo campaigns”.
              </p>

              {/* ── Each kind of campaign ── */}
              <section className="space-y-3">
                <h3 className="font-display font-bold">Each kind of campaign: its emails, when they send, who gets them</h3>
                <div className="flex flex-wrap gap-1.5">
                  {CAMPAIGN_TYPES.map(t => <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)} className={pill(tab === t)}>{s.types[t].label}</button>)}
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  <Field label="Called"><input value={s.types[tab].label} maxLength={60} onChange={e => changeType({ label: e.target.value })} className={INPUT} /></Field>
                  <Field label="Klaviyo tag" hint="blank = typed on each campaign"><input value={s.types[tab].tag} maxLength={80} onChange={e => changeType({ tag: e.target.value })} className={INPUT} /></Field>
                </div>
                <ul className="space-y-3">
                  {s.types[tab].steps.map((st, i) => (
                    <li key={st.key} className="rounded-2xl border border-border p-3 space-y-3">
                      <div className="grid grid-cols-2 lg:grid-cols-[minmax(0,1fr)_11rem_7rem_8rem_auto] gap-3 items-end">
                        <Field label="Email" className="col-span-2 lg:col-span-1"><input value={st.label} maxLength={60} onChange={e => changeStep(i, { label: e.target.value })} className={cn(INPUT, "font-semibold")} /></Field>
                        <Field label="Sends on">
                          <select value={st.timing.anchor} onChange={e => changeStep(i, { timing: { ...st.timing, anchor: e.target.value as CampaignStepDefault["timing"]["anchor"] } })} className={INPUT}>
                            {ANCHORS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        </Field>
                        <Field label="Plus days">
                          <input type="number" min={-60} max={60} value={st.timing.offsetDays} onChange={e => changeStep(i, { timing: { ...st.timing, offsetDays: Math.max(-60, Math.min(60, Math.round(Number(e.target.value) || 0))) } })} className={INPUT} />
                        </Field>
                        <Field label="At (UK)">
                          <input type="time" value={st.timing.time} onChange={e => e.target.value && changeStep(i, { timing: { ...st.timing, time: e.target.value } })} className={INPUT} />
                        </Field>
                        <button type="button" className={cn(BTN, "text-red-600")} disabled={s.types[tab].steps.length <= 1} aria-label={`Remove ${st.label}`}
                          onClick={() => changeType({ steps: s.types[tab].steps.filter((_, j) => j !== i) })}><Trash2 className="w-4 h-4" /></button>
                      </div>
                      <Field label="Goes to"><AudienceChips audiences={s.audiences} value={st.included} tone="in" disabled={!canEdit} onChange={v => changeStep(i, { included: v })} /></Field>
                      <Field label="Left out"><AudienceChips audiences={s.audiences} value={st.excluded} tone="out" disabled={!canEdit} onChange={v => changeStep(i, { excluded: v })} /></Field>
                      <Field label="What this email is for" hint="told to the writer">
                        <textarea value={st.purpose} rows={2} maxLength={600} onChange={e => changeStep(i, { purpose: e.target.value })} className={cn(INPUT, "resize-y")} />
                      </Field>
                    </li>
                  ))}
                </ul>
                <button type="button" className={BTN} disabled={s.types[tab].steps.length >= 8} onClick={addStep}><Plus className="w-4 h-4" /> Add an email to {s.types[tab].label}</button>
              </section>

              {/* ── Audiences ── */}
              <section className="space-y-3">
                <h3 className="font-display font-bold">Audiences the builder knows</h3>
                <p className="text-sm text-muted-foreground">Klaviyo lists and segments, by their id (the code at the end of the list's address in Klaviyo). Add one here to be able to bring it in or leave it out.</p>
                <ul className="space-y-2">
                  {s.audiences.map((a, i) => (
                    <li key={i} className="grid grid-cols-[minmax(0,1fr)_8rem_auto] gap-2">
                      <input value={a.name} maxLength={120} placeholder="Name" onChange={e => change({ audiences: s.audiences.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} className={INPUT} />
                      <input value={a.id} maxLength={32} placeholder="Id" onChange={e => change({ audiences: s.audiences.map((x, j) => (j === i ? { ...x, id: e.target.value.trim() } : x)) })} className={cn(INPUT, "font-mono")} />
                      <button type="button" className={cn(BTN, "text-red-600")} aria-label={`Remove ${a.name}`} onClick={() => change({ audiences: s.audiences.filter((_, j) => j !== i) })}><Trash2 className="w-4 h-4" /></button>
                    </li>
                  ))}
                </ul>
                <button type="button" className={BTN} onClick={() => change({ audiences: [...s.audiences, { id: "", name: "" }] })}><Plus className="w-4 h-4" /> Add an audience</button>
              </section>

              {/* ── Basics ── */}
              <section className="space-y-3">
                <h3 className="font-display font-bold">Names, sender and links</h3>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <Field label="Start every campaign name with" hint="blank once the trial is over"><input value={s.namePrefix} maxLength={30} onChange={e => change({ namePrefix: e.target.value })} className={INPUT} /></Field>
                  <Field label="Sender name"><input value={s.senderName} maxLength={80} onChange={e => change({ senderName: e.target.value })} className={INPUT} /></Field>
                  <Field label="Sender email" hint="blank = Klaviyo's usual"><input value={s.senderEmail} maxLength={200} onChange={e => change({ senderEmail: e.target.value.trim() })} className={INPUT} /></Field>
                  <Field label="Website"><input value={s.siteUrl} onChange={e => change({ siteUrl: e.target.value.trim() })} className={cn(INPUT, "font-mono")} /></Field>
                  <Field label="Usual landing page" hint="/ is the homepage"><input value={s.defaultLandingPath} onChange={e => change({ defaultLandingPath: e.target.value.trim() })} className={cn(INPUT, "font-mono")} /></Field>
                  <Field label="Klaviyo template id" hint="TPL - General"><input value={s.generalTemplateId} onChange={e => change({ generalTemplateId: e.target.value.trim() })} className={cn(INPUT, "font-mono")} /></Field>
                </div>
              </section>

              {/* ── The rulebook ── */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display font-bold flex-1">The rulebook the writer follows</h3>
                  <button type="button" className={BTN} onClick={() => void originalRulebook().then(r => change({ rulebook: r.rulebook }))}>Back to Tommy's original</button>
                </div>
                <p className="text-sm text-muted-foreground">Tommy's email rules, given to the writer in full every time. Change the words here to change how every future email is written.</p>
                <textarea value={s.rulebook} maxLength={60000} rows={18} onChange={e => change({ rulebook: e.target.value })} className={cn(INPUT, "font-mono text-sm resize-y")} />
              </section>
              {q.data?.updatedByName && q.data.updatedAt && <p className="text-xs text-muted-foreground">Last changed by {q.data.updatedByName}.</p>}
            </fieldset>
          )}
        </div>
      </div>
    </div>
  );
  return createPortal(body, document.body);
}
