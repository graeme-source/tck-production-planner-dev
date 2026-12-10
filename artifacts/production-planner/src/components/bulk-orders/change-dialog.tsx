/**
 * Bulk order changes — the window that does the change (Graeme, 9 Dec 2026).
 * Four steps, always in this order, so nothing is sent by accident:
 *   1. Set up   the new delivery date (or email only) and the words, editable
 *   2. Check    what will happen, who is left alone and why, and the first
 *               customer's email exactly as it will arrive — then "Yes"
 *   3. Sending  a few orders at a time with a progress bar; can be stopped,
 *               and carried on after a hiccup without anything going twice
 *   4. Done     what was done, order by order
 * Objective C.
 */
import { useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Mail, CalendarDays } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ShopifyOrderNumber } from "@/components/shopify-order-link";
import { call, type BulkAction, type BulkOrderRow, type Filters, type OrderResult, type Preview, type SearchResult } from "./api";

/** Orders per request: small enough that the bar moves and a hiccup loses little. */
const CHUNK = 5;

export interface Draft { toDate: string; sendEmail: boolean; subject: string; body: string }

type Step = "setup" | "check" | "sending" | "done";

export function ChangeDialog({ action, orders, filters, data, draft, onDraft, onClose, onDone }: {
  action: BulkAction;
  orders: BulkOrderRow[];
  filters: Filters;
  data: SearchResult;
  /** The words and date being worked on — kept by the page so closing the window doesn't lose them. */
  draft: Draft;
  onDraft: (d: Draft) => void;
  onClose: () => void;
  /** Called once anything has been sent, so the list refreshes. */
  onDone: () => void;
}) {
  const emailOnly = action === "email_only";
  const [step, setStep] = useState<Step>("setup");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<OrderResult[]>([]);
  const [stopped, setStopped] = useState(false);
  const stopRef = useRef(false);
  const runId = useRef<string>(crypto.randomUUID());
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const selection = useMemo(() => orders.map(o => ({ id: o.id, shownDate: o.deliveryDate })), [orders]);
  const words = { action, toDate: emailOnly ? null : draft.toDate || null, subject: draft.subject, body: draft.body, sendEmail: emailOnly || draft.sendEmail };
  const set = (patch: Partial<Draft>) => onDraft({ ...draft, ...patch });
  const placeholders = data.defaults.placeholders.filter(p => !(emailOnly && p === "{new_date}"));

  const insert = (p: string) => {
    const el = bodyRef.current;
    const at = el ? el.selectionStart : draft.body.length;
    set({ body: draft.body.slice(0, at) + p + draft.body.slice(el ? el.selectionEnd : at) });
  };

  const check = async () => {
    setBusy(true); setError(null);
    try {
      setPreview(await call<Preview>("/preview", { method: "POST", body: JSON.stringify({ orders: selection, ...words }) }));
      setStep("check");
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't check the changes."); }
    finally { setBusy(false); }
  };

  // The first customer's email, sent to whoever is logged in. Changes nothing.
  const [test, setTest] = useState<{ busy: boolean; note: string | null; bad: boolean }>({ busy: false, note: null, bad: false });
  const sendTest = async () => {
    setTest({ busy: true, note: null, bad: false });
    try {
      const r = await call<{ sentTo: string; orderName: string; withLink: boolean }>("/test-email", { method: "POST", body: JSON.stringify({ orders: selection, ...words }) });
      setTest({ busy: false, bad: false, note: `Test sent to ${r.sentTo}, written as ${r.orderName}'s customer would get it.${r.withLink ? ` The link in it is ${r.orderName}'s real link — open it to look, but choosing a day in it will move that order.` : ""}` });
    } catch (e) { setTest({ busy: false, bad: true, note: e instanceof Error ? e.message : "The test email didn't send." }); }
  };

  /** Sends whatever hasn't been done yet. Safe to press again: the server never repeats an order within a run. */
  const send = async (already: OrderResult[]) => {
    const leftAlone = new Set((preview?.leftAlone ?? []).map(l => l.id));
    const doneIds = new Set(already.map(r => r.id));
    const todo = selection.filter(s => !leftAlone.has(s.id) && !doneIds.has(s.id));
    setStep("sending"); setError(null); setStopped(false); stopRef.current = false;
    let acc = already;
    const search = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
    for (let i = 0; i < todo.length; i += CHUNK) {
      if (stopRef.current) { setStopped(true); return; }
      try {
        const r = await call<{ results: OrderResult[] }>("/apply", {
          method: "POST",
          body: JSON.stringify({ runId: runId.current, orders: todo.slice(i, i + CHUNK), search, ...words }),
        });
        acc = [...acc, ...r.results];
        setResults(acc);
        onDone();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Something went wrong part-way.");
        setStopped(true);
        return;
      }
    }
    setStep("done");
  };

  const canTest = (emailOnly || draft.sendEmail) && (emailOnly || !!draft.toDate);
  const total = preview ? selection.length - preview.leftAlone.length : 0;
  const moved = results.filter(r => r.outcome === "moved").length;
  const emailed = results.filter(r => r.emailed).length;
  const notOk = results.filter(r => r.outcome === "skipped" || r.outcome === "failed" || (r.emailError && !r.emailed));
  const sending = step === "sending" && !stopped;

  const title = emailOnly ? `Email ${orders.length} customer${orders.length === 1 ? "" : "s"}` : `Change delivery date — ${orders.length} order${orders.length === 1 ? "" : "s"}`;
  const yes = preview
    ? emailOnly
      ? `Yes — email ${preview.willEmail} customer${preview.willEmail === 1 ? "" : "s"}`
      : `Yes — move ${preview.willMove} order${preview.willMove === 1 ? "" : "s"}${preview.willEmail ? ` and email ${preview.willEmail}` : ", no emails"}`
    : "";

  return (
    <Dialog open onOpenChange={o => { if (!o && !sending) onClose(); }}>
      <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-[760px] max-h-[92dvh] p-0 gap-0 flex flex-col bg-card border-border rounded-2xl">
        <DialogHeader className="p-5 pb-3 shrink-0">
          <DialogTitle className="flex items-center gap-2 pr-8">
            {emailOnly ? <Mail className="w-5 h-5" /> : <CalendarDays className="w-5 h-5" />} {title}
          </DialogTitle>
          <DialogDescription>
            {step === "setup" && (emailOnly ? "Nothing on the orders changes — this only sends your message." : "Choose the new date and edit the email. Nothing is sent until you have checked it and said yes.")}
            {step === "check" && "Read this through. Nothing has been changed or sent yet."}
            {step === "sending" && (stopped ? "Stopped. Nothing is ever sent twice — carry on when ready." : "Working through the orders. Keep this window open.")}
            {step === "done" && "Finished. This is also kept under “What's been done”."}
          </DialogDescription>
        </DialogHeader>

        <div className="px-5 pb-4 space-y-4 overflow-y-auto min-h-0 flex-1">
          {step === "setup" && (
            <>
              {!emailOnly && (
                <div className="space-y-2">
                  <div className="text-sm font-semibold">New delivery date</div>
                  <div className="flex flex-wrap gap-2">
                    {data.dateChoices.slice(0, 8).map(c => (
                      <button key={c.date} type="button" onClick={() => set({ toDate: c.date })}
                        className={cn("h-11 px-3 rounded-lg border-2 text-sm font-semibold",
                          draft.toDate === c.date ? "border-primary bg-primary/5 text-primary" : "border-border bg-card")}>
                        {c.label}
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    or another day
                    <Input type="date" className="w-44" value={draft.toDate} min={data.today} onChange={e => set({ toDate: e.target.value })} />
                  </label>
                  {!data.blackoutsChecked && <p className="text-xs text-amber-700">Couldn't read the website's delivery calendar — check the day is open before sending.</p>}
                  <label className="flex items-center gap-2 text-sm font-semibold pt-1">
                    <input type="checkbox" className="w-5 h-5" checked={draft.sendEmail} onChange={e => set({ sendEmail: e.target.checked })} />
                    Email each customer
                  </label>
                </div>
              )}
              {(emailOnly || draft.sendEmail) && (
                <div className="space-y-2">
                  <label className="block space-y-1">
                    <span className="text-sm font-semibold">Subject</span>
                    <Input value={draft.subject} onChange={e => set({ subject: e.target.value })} />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-sm font-semibold">Message</span>
                    <Textarea ref={bodyRef} value={draft.body} onChange={e => set({ body: e.target.value })} rows={14} className="font-mono text-sm leading-relaxed" />
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-muted-foreground">Filled in for each customer — tap to add:</span>
                    {placeholders.map(p => (
                      <button key={p} type="button" onClick={() => insert(p)} className="px-2 py-1 rounded-md border border-border bg-muted font-mono">{p}</button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {"{link}"} is each customer's own “choose a delivery day” link to the website assistant
                    {emailOnly ? " — it is only included if you put {link} in the message." : " — it is always included, as a green button."}{" "}
                    Replies go to {`hello@thecalzonekitchen.co.uk`}.
                  </p>
                  <button type="button" className="text-xs underline text-muted-foreground"
                    onClick={() => set(emailOnly ? { subject: data.defaults.emailOnlySubject, body: data.defaults.emailOnlyBody } : { subject: data.defaults.subject, body: data.defaults.body })}>
                    Put the starting words back
                  </button>
                </div>
              )}
            </>
          )}

          {step === "check" && preview && (
            <>
              <div className="rounded-xl border-2 border-border p-3 space-y-1 text-sm">
                {!emailOnly && <div><b>{preview.willMove}</b> order{preview.willMove === 1 ? "" : "s"} will move to <b>{preview.toDateLabel}</b> in Shopify (date tag, checkout delivery date, old tags removed).</div>}
                <div><b>{preview.willEmail}</b> customer{preview.willEmail === 1 ? "" : "s"} will be emailed{preview.willEmail ? `, from ${preview.fromName}; replies go to ${preview.replyTo}` : ""}.</div>
                {preview.noEmail.length > 0 && <div className="text-amber-700">{preview.noEmail.length} have no email address{emailOnly ? "" : " — they still move, with no email"}: {preview.noEmail.map(o => o.name).join(", ")}</div>}
              </div>
              {preview.problems.map(p => (
                <div key={p} className="rounded-xl border-2 border-red-300 bg-red-50 text-red-900 p-3 text-sm flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{p}</div>
              ))}
              {preview.warnings.map(w => (
                <div key={w} className="rounded-xl border-2 border-amber-300 bg-amber-50 text-amber-900 p-3 text-sm flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{w}</div>
              ))}
              {preview.leftAlone.length > 0 && (
                <details className="rounded-xl border-2 border-border p-3 text-sm" open={preview.leftAlone.length <= 5}>
                  <summary className="font-semibold cursor-pointer">{preview.leftAlone.length} left alone</summary>
                  <ul className="mt-2 space-y-1">
                    {preview.leftAlone.map(l => <li key={l.id}><ShopifyOrderNumber orderId={l.id} name={l.name} className="font-bold" /> — {l.reason}</li>)}
                  </ul>
                </details>
              )}
              {preview.sample && (
                <div className="space-y-1">
                  <div className="text-sm font-semibold">The email, as {preview.sample.orderName}'s customer will get it</div>
                  <div className="rounded-xl border-2 border-border bg-background p-3 text-sm space-y-2">
                    <div className="font-semibold">{preview.sample.subject}</div>
                    <div className="whitespace-pre-wrap break-words">{preview.sample.body}</div>
                  </div>
                  {preview.sample.withLink && <p className="text-xs text-muted-foreground">The link shows as a green “Choose a delivery day” button. It is a real link for that order — you can try it.</p>}
                </div>
              )}
            </>
          )}

          {(step === "sending" || step === "done") && (
            <>
              <div className="space-y-1">
                <div className="h-3 rounded-full bg-muted overflow-hidden">
                  <div className="h-full bg-primary transition-all" style={{ width: `${total ? Math.round((results.length / total) * 100) : 100}%` }} />
                </div>
                <div className="text-sm tabular-nums flex items-center gap-2">
                  {sending && <Loader2 className="w-4 h-4 animate-spin" />}
                  {step === "done" && <CheckCircle2 className="w-4 h-4 text-green-600" />}
                  {results.length} of {total} done{!emailOnly && ` · ${moved} moved`} · {emailed} emailed{notOk.length ? ` · ${notOk.length} to look at` : ""}
                </div>
              </div>
              {notOk.length > 0 && (
                <div className="rounded-xl border-2 border-amber-300 bg-amber-50 text-amber-900 p-3 text-sm">
                  <div className="font-semibold mb-1">To look at</div>
                  <ul className="space-y-1">
                    {notOk.map(r => (
                      <li key={r.id}><ShopifyOrderNumber orderId={r.id} name={r.name} className="font-bold" /> — {r.outcome === "moved" ? `moved, but the email didn't go: ${r.emailError}` : r.detail ?? r.emailError ?? "not done"}</li>
                    ))}
                  </ul>
                </div>
              )}
              {step === "done" && notOk.length === 0 && <p className="text-sm">Every order went through.</p>}
            </>
          )}

          {error && <div className="rounded-xl border-2 border-red-300 bg-red-50 text-red-900 p-3 text-sm">{error}</div>}
        </div>

        <div className="shrink-0 border-t border-border p-4 flex flex-wrap gap-2 justify-end">
          {/* In the pinned footer so it is seen without scrolling the message. */}
          {test.note && (step === "setup" || step === "check") && (
            <div className={cn("basis-full rounded-xl border-2 p-2.5 text-sm", test.bad ? "border-red-300 bg-red-50 text-red-900" : "border-green-300 bg-green-50 text-green-900")}>{test.note}</div>
          )}
          {step === "setup" && (
            <>
              <Button variant="outline" onClick={sendTest} disabled={test.busy || !canTest} className="mr-auto">
                {test.busy ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <Mail className="w-4 h-4 mr-1" />} Send test email to me
              </Button>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button onClick={check} disabled={busy || (!emailOnly && !draft.toDate)}>
                {busy && <Loader2 className="w-4 h-4 animate-spin mr-1" />} Check before sending
              </Button>
            </>
          )}
          {step === "check" && preview && (
            <>
              <Button variant="outline" onClick={sendTest} disabled={test.busy || !canTest} className="mr-auto">
                {test.busy ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <Mail className="w-4 h-4 mr-1" />} Send test email to me
              </Button>
              <Button variant="outline" onClick={() => setStep("setup")}>Back</Button>
              <Button onClick={() => send([])} disabled={preview.problems.length > 0 || (emailOnly ? preview.willEmail === 0 : preview.willMove === 0)}>{yes}</Button>
            </>
          )}
          {step === "sending" && !stopped && (
            <Button variant="outline" onClick={() => { stopRef.current = true; }}>Stop after this batch</Button>
          )}
          {step === "sending" && stopped && (
            <>
              <Button variant="outline" onClick={onClose}>Close</Button>
              <Button onClick={() => send(results)}>Carry on with the rest</Button>
            </>
          )}
          {step === "done" && <Button onClick={onClose}>Close</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
