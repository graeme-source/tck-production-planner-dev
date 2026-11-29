/**
 * Dashboard warning for managers: orders with no delivery date (Graeme,
 * 23 Nov 2026). An order more than ten minutes old with no delivery-date tag
 * and no "waiting" tag never reaches a packing list, so it's shown here to be
 * checked. A manager either picks its delivery day (the date is written to
 * Shopify for them, and the customer is emailed the day with a link to
 * choose another unless that's unticked) or marks it as fine, which takes it
 * off the list for good. Wholesale and 8-pack orders stay on the wholesale
 * list above.
 * Rules: api-server lib/undated-orders-rules.ts.
 *
 * With "Email the customer" ticked, Set delivery date first opens the email
 * to read (Graeme, 29 Nov 2026): Cancel changes nothing; "Send email and set"
 * sets the day and sends it. Unticked, the day is set straight away.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CalendarCheck, Check, Loader2, Mail } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const KEY = ["undated-orders"] as const;

interface UndatedOrder {
  id: number;
  name: string;
  customer: string | null;
  placedAt: string;
  bookedDate: string | null;
  note: string | null;
  hasEmail?: boolean;
  items: Array<{ title: string; variant: string | null; quantity: number }>;
  adminUrl: string;
  suggestedDate: string | null;
}
interface Payload { orders: UndatedOrder[]; deliveryDates: string[]; blackoutsChecked?: boolean }

/** "Tue 24 Nov" for a YYYY-MM-DD day. */
const niceDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
/** "Mon 23 Nov, 11:52" for when the order was placed. */
const placedWhen = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

/** What the server says happened about emailing the customer. */
interface EmailResult {
  sent: boolean;
  to: string | null;
  withLink: boolean;
  skipped: "not_asked" | "no_address" | "day_they_chose" | null;
  error: string | null;
}

async function post<T = unknown>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE}/api/undated-orders/${path}`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!res.ok) {
    const failed = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(failed.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/** The second line of the "date set" message: what the customer was told. */
function emailOutcome(email: EmailResult | undefined): string {
  if (!email) return "The delivery date has been added in Shopify.";
  if (email.sent) {
    return email.withLink
      ? `Emailed ${email.to} with a link to choose another day.`
      : `Emailed ${email.to}. The link couldn't be made, so they're asked to reply if the day doesn't suit.`;
  }
  if (email.skipped === "not_asked") return "The customer wasn't emailed.";
  if (email.skipped === "no_address") return "There's no email address on the order, so the customer wasn't emailed.";
  if (email.skipped === "day_they_chose") return "It's the day the customer chose at checkout, so no email was needed.";
  return "The delivery date has been added in Shopify.";
}

export function UndatedOrdersBanner({ userRole }: { userRole?: string }) {
  const allowed = userRole === "admin" || userRole === "manager";
  const qc = useQueryClient();
  const { data } = useQuery<Payload>({
    queryKey: KEY,
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/undated-orders`, { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    enabled: allowed,
    refetchInterval: 60_000,
  });
  // The day picked for each order, until it's saved.
  const [picked, setPicked] = useState<Record<number, string>>({});
  // Orders whose "email the customer" tick has been taken off (it starts on).
  const [noEmail, setNoEmail] = useState<Record<number, boolean>>({});
  // "Mark as fine" asks once more before it goes for good.
  const [confirming, setConfirming] = useState<number | null>(null);
  // The email being read before it's sent.
  const [preview, setPreview] = useState<{ order: UndatedOrder; deliveryDate: string } | null>(null);

  const done = () => qc.invalidateQueries({ queryKey: KEY });
  const fail = (e: Error) => toast({ title: "Not done", description: e.message, variant: "destructive" });
  const setDate = useMutation({
    mutationFn: (v: { order: UndatedOrder; deliveryDate: string; emailCustomer: boolean }) =>
      post<{ email?: EmailResult }>(`${v.order.id}/delivery-date`, { deliveryDate: v.deliveryDate, emailCustomer: v.emailCustomer }),
    onSuccess: (r, v) => {
      setPreview(null);
      if (r.email?.error) {
        // The date is set; only the email failed. Say so loudly — the
        // customer doesn't know their day yet.
        toast({
          title: `${v.order.name} is set for ${niceDay(v.deliveryDate)}, but the email didn't send`,
          description: `Tell the customer another way. (${r.email.error})`,
          variant: "destructive",
        });
      } else {
        toast({ title: `${v.order.name} is set for ${niceDay(v.deliveryDate)}`, description: emailOutcome(r.email) });
      }
      return done();
    },
    onError: fail,
  });
  const markFine = useMutation({
    mutationFn: (order: UndatedOrder) => post(`${order.id}/mark-fine`, {}),
    onSuccess: (_r, order) => {
      setConfirming(null);
      toast({ title: `${order.name} marked as fine`, description: "It won't be shown here again." });
      return done();
    },
    onError: fail,
  });

  if (!allowed || !data || data.orders.length === 0) return null;
  const count = data.orders.length;
  const busy = setDate.isPending || markFine.isPending;

  return (
    <div role="alert" className="mb-3 rounded-2xl border-2 border-amber-500 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-3">
      <div>
        <p className="flex items-center gap-2 text-lg font-display font-bold text-amber-900 dark:text-amber-100">
          <AlertTriangle className="w-5 h-5 flex-shrink-0" />
          {count === 1 ? "1 order has no delivery date. Please check it." : `${count} orders have no delivery date. Please check them.`}
        </p>
        <p className="text-sm text-muted-foreground">
          Without a delivery date an order never reaches a packing list. Give it a day, or mark it as fine if it doesn't need sending.
        </p>
        {data.blackoutsChecked === false && (
          <p className="mt-1 text-sm font-medium text-amber-900 dark:text-amber-100">
            The website's delivery calendar couldn't be read just now, so blackout days aren't left out of the list. Check the day is open on the website before you set it.
          </p>
        )}
      </div>
      <ul className="space-y-3">
        {data.orders.map(order => {
          const day = picked[order.id] ?? order.suggestedDate ?? data.deliveryDates[0] ?? "";
          const saving = setDate.isPending && setDate.variables?.order.id === order.id;
          // No email when it's the day they chose at checkout (nothing has
          // changed for them) or there's no address to send to.
          const sameAsBooked = !!order.bookedDate && order.bookedDate === day;
          const canEmail = order.hasEmail !== false && !sameAsBooked;
          const emailCustomer = canEmail && !noEmail[order.id];
          const marking = markFine.isPending && markFine.variables?.id === order.id;
          return (
            <li key={order.id} className="rounded-xl border border-border bg-card p-3 space-y-2">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                {/* The order number is the link to the order in Shopify (Graeme, 29 Nov 2026). */}
                <a href={order.adminUrl} target="_blank" rel="noreferrer" title="Open this order in Shopify"
                  className="text-base font-bold text-primary underline underline-offset-2">
                  {order.name}
                </a>
                {order.customer && <span>{order.customer}</span>}
                <span className="text-sm text-muted-foreground">placed {placedWhen(order.placedAt)}</span>
              </div>
              <p className="text-sm">
                {order.items.map(i => `${i.quantity} × ${i.title}${i.variant ? ` (${i.variant})` : ""}`).join(", ")}
              </p>
              {order.bookedDate && (
                <p className="text-sm text-muted-foreground">The customer booked <b className="text-foreground">{niceDay(order.bookedDate)}</b> at checkout.</p>
              )}
              {order.note && <p className="text-sm text-muted-foreground">Order note: {order.note}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-sm text-muted-foreground" htmlFor={`undated-day-${order.id}`}>Deliver on</label>
                <select
                  id={`undated-day-${order.id}`}
                  value={day}
                  onChange={e => setPicked(prev => ({ ...prev, [order.id]: e.target.value }))}
                  disabled={busy}
                  className="h-11 px-2 border border-border rounded-lg text-base bg-background"
                >
                  {data.deliveryDates.map(d => <option key={d} value={d}>{niceDay(d)}</option>)}
                </select>
                <button type="button" disabled={busy || !day}
                  onClick={() => (emailCustomer ? setPreview({ order, deliveryDate: day }) : setDate.mutate({ order, deliveryDate: day, emailCustomer: false }))}
                  className="h-11 px-4 rounded-xl bg-primary text-primary-foreground font-bold flex items-center gap-2 disabled:opacity-50">
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CalendarCheck className="w-4 h-4" />} Set delivery date
                </button>
                {confirming === order.id ? (
                  <>
                    <button type="button" disabled={busy} onClick={() => markFine.mutate(order)}
                      className="h-11 px-4 rounded-xl border-2 border-amber-600 bg-card font-bold flex items-center gap-2 disabled:opacity-50">
                      {marking ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Yes, it doesn't need sending
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirming(null)}
                      className="h-11 px-3 rounded-xl text-sm font-medium text-muted-foreground disabled:opacity-50">
                      Keep it here
                    </button>
                  </>
                ) : (
                  <button type="button" disabled={busy} onClick={() => setConfirming(order.id)}
                    className="h-11 px-4 rounded-xl border-2 border-border bg-card font-bold flex items-center gap-2 disabled:opacity-50">
                    <Check className="w-4 h-4" /> Mark as fine
                  </button>
                )}
              </div>
              {canEmail ? (
                <label className="flex items-start gap-2 text-sm cursor-pointer">
                  <input type="checkbox" className="mt-0.5 h-5 w-5 flex-shrink-0 accent-primary" checked={emailCustomer} disabled={busy}
                    onChange={e => setNoEmail(prev => ({ ...prev, [order.id]: !e.target.checked }))} />
                  <span>
                    <b>Email the customer.</b>{" "}
                    <span className="text-muted-foreground">
                      They're told it's booked for {day ? niceDay(day) : "the day you pick"} and given a link to choose another day themselves.
                    </span>
                  </span>
                </label>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {sameAsBooked
                    ? "No email will be sent: it's the day the customer chose at checkout."
                    : "No email will be sent: there's no email address on this order."}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {preview && (
        <EmailPreviewDialog
          order={preview.order}
          deliveryDate={preview.deliveryDate}
          sending={setDate.isPending}
          onCancel={() => { if (!setDate.isPending) setPreview(null); }}
          onSend={() => setDate.mutate({ order: preview.order, deliveryDate: preview.deliveryDate, emailCustomer: true })}
        />
      )}
    </div>
  );
}

interface EmailPreview {
  name: string;
  to: string | null;
  willSend: boolean;
  skipped: "no_address" | "day_they_chose" | null;
  subject: string;
  body: string;
}

/** The customer's email, to read before anything is set or sent. */
function EmailPreviewDialog({ order, deliveryDate, sending, onCancel, onSend }: {
  order: UndatedOrder; deliveryDate: string; sending: boolean; onCancel: () => void; onSend: () => void;
}) {
  const q = useQuery<EmailPreview>({
    queryKey: ["undated-orders", "email-preview", order.id, deliveryDate],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/undated-orders/${order.id}/email-preview?deliveryDate=${deliveryDate}`, { credentials: "include" });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 0,
    retry: 1,
  });
  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
      <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-2xl max-h-[92dvh] flex flex-col gap-3 rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl"><Mail className="w-5 h-5" /> Email for {order.name}</DialogTitle>
          <DialogDescription>Read it through. Nothing is set or sent until you press Send.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto space-y-3">
          {q.isPending ? (
            <p className="flex items-center gap-2 text-base text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin" /> Writing the email…</p>
          ) : q.isError ? (
            <p className="text-base font-semibold text-destructive">{q.error.message}</p>
          ) : (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">To</dt><dd className="font-semibold break-all">{q.data.to ?? "no email address"}</dd>
                <dt className="text-muted-foreground">Subject</dt><dd className="font-semibold">{q.data.subject}</dd>
              </dl>
              {!q.data.willSend && (
                <p className="rounded-xl border-2 border-amber-500 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm font-medium">
                  {q.data.skipped === "day_they_chose"
                    ? "This is the day the customer chose at checkout, so no email will go. The day will just be set."
                    : "There's no email address on this order, so no email will go. The day will just be set."}
                </p>
              )}
              <div className="rounded-xl border border-border bg-background px-4 py-3 text-base whitespace-pre-wrap break-words">{q.data.body}</div>
              <p className="text-xs text-muted-foreground">The link to choose another day is made when the email is sent. A copy goes to Graeme.</p>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" onClick={onSend} disabled={sending || !q.isSuccess}
            className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground text-base font-bold flex items-center gap-2 disabled:opacity-50">
            {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <CalendarCheck className="w-5 h-5" />}
            {q.data && !q.data.willSend ? `Set ${niceDay(deliveryDate)}` : `Send email and set ${niceDay(deliveryDate)}`}
          </button>
          <button type="button" onClick={onCancel} disabled={sending}
            className="min-h-12 px-5 rounded-xl border-2 border-border bg-card text-base font-semibold disabled:opacity-50">
            Cancel
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
