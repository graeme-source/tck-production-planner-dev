/**
 * One email of a campaign: read it, change it, see its checks and see what
 * it will look like (11 Dec 2026). Every field autosaves with a visible
 * save state. Nothing here touches Klaviyo.
 */
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronDown, ExternalLink, Eye, Loader2, RotateCcw, Trash2 } from "lucide-react";
import type { CampaignAudience, CampaignCheck } from "@workspace/marketing-calendar";
import { useAutosave } from "@/hooks/use-autosave";
import { SaveChip } from "@/components/save-chip";
import { cn } from "@/lib/utils";
import { EmailPreviewView } from "../email-preview";
import { AudienceChips, BTN, Field, INPUT } from "./bits";
import { patchEmail, setEmailRemoved, ukDay, ukTime, ukWhen, useCampaignAction, useCampaignEmailPreview, type CampaignEmail, type EmailPatch } from "./api";

const CHECK_ICON: Record<CampaignCheck["state"], { cls: string; word: string }> = {
  ok: { cls: "text-emerald-600", word: "Passed" },
  fail: { cls: "text-red-600", word: "Failed" },
  manual: { cls: "text-amber-600", word: "For you to read" },
};

export function EmailCard({ email, eventId, audiences, checks, checking, onChanged }: {
  email: CampaignEmail; eventId: number; audiences: CampaignAudience[];
  checks: CampaignCheck[] | undefined; checking: boolean;
  /** An edit was saved: the checks are out of date. */
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [showEmail, setShowEmail] = useState(false);
  const [draft, setDraft] = useState(email);
  // Changes waiting to be saved, merged into one request.
  const waiting = useRef<EmailPatch>({});
  const auto = useAutosave<EmailPatch>(async patch => {
    waiting.current = {};
    try { await patchEmail(email.id, patch); } catch (err) { waiting.current = { ...patch, ...waiting.current }; throw err; }
    onChanged();
  });
  // A fresh copy from the server replaces the form unless something is mid-save.
  useEffect(() => {
    if (auto.state === "idle" || auto.state === "saved") setDraft(email);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email]);

  const set = (patch: EmailPatch, now = false) => {
    const { sendDay, sendTime, ...rest } = patch;
    setDraft(d => ({ ...d, ...rest }));
    waiting.current = { ...waiting.current, ...patch };
    auto.schedule(waiting.current);
    if (now) void auto.flush();
  };
  const remove = useCampaignAction(eventId, setEmailRemoved);
  const preview = useCampaignEmailPreview(email.id, `${email.headline}|${email.body}|${email.caption}|${email.heroImageUrl}|${email.linkUrl}|${email.reviewQuote}`, showEmail && auto.state !== "dirty" && auto.state !== "saving");

  const failed = checks?.filter(c => c.state === "fail") ?? [];
  const text = (key: "subject" | "previewText" | "headline" | "caption" | "heroAlt" | "name" | "tag" | "linkUrl" | "heroImageUrl" | "reviewQuote" | "reviewName", extra?: string) => (
    <input value={draft[key]} onChange={e => set({ [key]: e.target.value })} onBlur={() => void auto.flush()} className={cn(INPUT, extra)} />
  );

  if (email.removed) {
    return (
      <div className="rounded-2xl border border-dashed border-border p-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span className="flex-1 min-w-0"><b className="line-through">{email.name}</b> — taken out of this campaign.
          {email.klaviyo && <> It is still a draft in Klaviyo: use “Remove drafts from Klaviyo” to clear it.</>}</span>
        {email.klaviyo && <a href={email.klaviyo.url} target="_blank" rel="noreferrer" className={BTN}>Open in Klaviyo <ExternalLink className="w-4 h-4" /></a>}
        <button type="button" className={BTN} disabled={remove.isPending} onClick={() => remove.mutate({ id: email.id, removed: false })}><RotateCcw className="w-4 h-4" /> Put back</button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border bg-card overflow-hidden">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="w-full text-left px-4 py-3 flex items-start gap-3 hover:bg-secondary/40">
        <div className="flex-1 min-w-0 space-y-0.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{email.stepLabel} · {ukWhen(draft.sendAt)}{email.edited && " · edited by hand"}</p>
          <p className="font-semibold break-words">{draft.subject || "(no subject)"}</p>
          <p className="text-sm text-muted-foreground break-words">{draft.previewText}</p>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {checking && !checks ? <span className="text-xs text-muted-foreground inline-flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking…</span>
              : !checks ? null
              : failed.length ? <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-500/15 text-red-700 dark:text-red-300 inline-flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> {failed.length} check{failed.length === 1 ? "" : "s"} failed</span>
              : <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" /> Checks passed</span>}
            {email.klaviyo
              ? <span className={cn("text-xs font-bold px-2 py-0.5 rounded-full", email.klaviyo.behind ? "bg-amber-500/20 text-amber-800 dark:text-amber-200" : "bg-sky-500/15 text-sky-700 dark:text-sky-300")}>
                  {email.klaviyo.behind ? "Draft in Klaviyo is out of date" : "Draft in Klaviyo"}</span>
              : <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-secondary text-muted-foreground">Not in Klaviyo yet</span>}
          </div>
        </div>
        <ChevronDown className={cn("w-5 h-5 mt-1 flex-shrink-0 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="border-t border-border p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SaveChip state={auto.state} error={auto.error} onRetry={() => void auto.flush()} />
            <div className="flex flex-wrap gap-2">
              {email.klaviyo && <a href={email.klaviyo.url} target="_blank" rel="noreferrer" className={BTN}>Open in Klaviyo <ExternalLink className="w-4 h-4" /></a>}
              <button type="button" className={BTN} onClick={() => setShowEmail(s => !s)}><Eye className="w-4 h-4" /> {showEmail ? "Hide the email" : "Show the email"}</button>
              <button type="button" className={cn(BTN, "text-red-600")} disabled={remove.isPending} onClick={() => remove.mutate({ id: email.id, removed: true })}><Trash2 className="w-4 h-4" /> Take out</button>
            </div>
          </div>

          <div className={cn("grid gap-4", showEmail && "xl:grid-cols-2")}>
            <div className="space-y-4 min-w-0">
              <Field label="Subject line" hint={`${[...draft.subject].length} characters (aim for 45 or fewer, one emoji)`}>{text("subject", "font-semibold")}</Field>
              <Field label="Preview text" hint="a new hook, different in every email">{text("previewText")}</Field>
              <div className="grid sm:grid-cols-2 gap-4">
                <Field label="Headline" hint="2 to 6 words, capitals">{text("headline", "font-semibold")}</Field>
                <Field label="Caption under the photo">{text("caption")}</Field>
              </div>
              <Field label="Body" hint="the template adds “Hi <first name>” above and “Thanks, TCK” below">
                <textarea value={draft.body} onChange={e => set({ body: e.target.value })} onBlur={() => void auto.flush()} rows={9} className={cn(INPUT, "resize-y")} />
              </Field>
              <div className="grid sm:grid-cols-2 gap-4">
                <Field label="Sends on">
                  <input type="date" defaultValue={ukDay(email.sendAt)} key={`d${email.sendAt}`} onChange={e => e.target.value && set({ sendDay: e.target.value }, true)} className={INPUT} />
                </Field>
                <Field label="At (UK time)">
                  <input type="time" defaultValue={ukTime(email.sendAt)} key={`t${email.sendAt}`} onChange={e => e.target.value && set({ sendTime: e.target.value })} onBlur={() => void auto.flush()} className={INPUT} />
                </Field>
              </div>
              <Field label="Goes to">
                <AudienceChips audiences={audiences} value={draft.included} tone="in" onChange={v => set({ included: v }, true)} />
              </Field>
              <Field label="Left out">
                <AudienceChips audiences={audiences} value={draft.excluded} tone="out" onChange={v => set({ excluded: v }, true)} />
              </Field>
              <details>
                <summary className="cursor-pointer text-sm font-semibold text-muted-foreground py-1">More: link, photo, review, name in Klaviyo</summary>
                <div className="space-y-4 pt-3">
                  <Field label="Where every button goes">{text("linkUrl")}</Field>
                  <Field label="Photo link" hint="paste a link to a different photo to change it">
                    <div className="flex gap-3 items-start">
                      {draft.heroImageUrl && <img src={draft.heroImageUrl} alt="" className="w-20 h-20 rounded-lg object-cover border border-border flex-shrink-0" />}
                      {text("heroImageUrl")}
                    </div>
                  </Field>
                  <Field label="Photo description" hint="for people who can't see the photo">{text("heroAlt")}</Field>
                  <div className="grid sm:grid-cols-[minmax(0,1fr)_12rem] gap-4">
                    <Field label="Review under the stars" hint="a real one only">{text("reviewQuote")}</Field>
                    <Field label="Who said it">{text("reviewName")}</Field>
                  </div>
                  <div className="grid sm:grid-cols-[minmax(0,1fr)_12rem] gap-4">
                    <Field label="Campaign name in Klaviyo">{text("name")}</Field>
                    <Field label="Tag">{text("tag")}</Field>
                  </div>
                </div>
              </details>

              {checks && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Checks</p>
                  <ul className="space-y-1.5">
                    {checks.map(c => (
                      <li key={c.key} className="text-sm flex gap-2">
                        <span className={cn("font-bold flex-shrink-0 w-28", CHECK_ICON[c.state].cls)}>{CHECK_ICON[c.state].word}</span>
                        <span className="min-w-0 break-words"><b>{c.label}.</b> {c.detail}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            {showEmail && (
              <div className="min-w-0">
                <EmailPreviewView q={preview} loadingText="Putting the email together…"
                  note="Shown in TCK's Klaviyo template with this email's words. The customer's name and the unsubscribe link are filled in when it sends." />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
