/**
 * "Update order limits" pop-out on the end-of-week card (Graeme, 1 Dec
 * 2026). The maximum orders per DELIVERY day, kept the same as Zapiet's
 * "Maximum number of orders per day" — Zapiet's API doesn't share them. Each
 * day's expected further orders then stop at the room left under its limit
 * (Friday's despatch → Saturday's limit). Each box saves as you leave it.
 * Objective C.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const ALL_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
type Limits = Partial<Record<(typeof ALL_DAYS)[number], number>>;
const title = (d: string) => d.charAt(0).toUpperCase() + d.slice(1);

/** This week's orders so far, per delivery weekday (shown beside the box). */
export type PlacedByWeekday = Partial<Record<string, { placed: number; date: string }>>;

export function OrderLimitsLink({ weekdays, placed }: { weekdays: string[]; placed: PlacedByWeekday }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="text-xs font-medium text-primary hover:underline underline-offset-2 self-start">
        Update order limits
      </button>
      {open && <OrderLimitsDialog weekdays={weekdays} placed={placed} onClose={() => setOpen(false)} />}
    </>
  );
}

function OrderLimitsDialog({ weekdays, placed, onClose }: { weekdays: string[]; placed: PlacedByWeekday; onClose: () => void }) {
  const q = useQuery<{ limits: Limits }>({
    queryKey: ["week-end-stock", "limits"],
    queryFn: async () => {
      const r = await fetch(`${BASE}/api/week-end-stock/limits`, { credentials: "include" });
      if (!r.ok) throw new Error(`Couldn't load the limits (${r.status})`);
      return r.json();
    },
  });
  const days = ALL_DAYS.filter(d => weekdays.includes(d));
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-md max-h-[92dvh] overflow-y-auto rounded-2xl">
        <DialogHeader>
          <DialogTitle>Order limits per delivery day</DialogTitle>
          <DialogDescription>
            Keep these the same as Zapiet's maximum orders per day. They're delivery days — Friday's despatch is Saturday's limit.
          </DialogDescription>
        </DialogHeader>
        {q.isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</p>
        ) : q.error ? (
          <p className="text-sm text-destructive">{(q.error as Error).message}</p>
        ) : (
          <div className="space-y-3">
            {days.map(d => <LimitRow key={d} day={d} value={q.data?.limits[d] ?? null} placed={placed[d]} />)}
          </div>
        )}
        <div className="flex justify-end pt-2">
          <button type="button" onClick={onClose} className="min-h-11 px-5 rounded-xl bg-primary text-primary-foreground font-semibold">Done</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LimitRow({ day, value, placed }: { day: string; value: number | null; placed?: { placed: number; date: string } }) {
  const qc = useQueryClient();
  const [text, setText] = useState(value != null ? String(value) : "");
  useEffect(() => setText(value != null ? String(value) : ""), [value]);
  const save = useMutation({
    mutationFn: async (n: number | null) => {
      const r = await fetch(`${BASE}/api/week-end-stock/limits`, {
        method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limits: { [day]: n } }),
      });
      if (!r.ok) throw new Error(r.status === 403 ? "Managers only" : "Couldn't save");
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["week-end-stock"] }); },
  });
  const commit = () => {
    const t = text.trim();
    const n = t === "" ? null : Number(t);
    if (n != null && (!Number.isInteger(n) || n < 0)) return;
    if (n === value) return;
    save.mutate(n);
  };
  return (
    <label className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="w-28 font-medium">{title(day)}</span>
      <input
        inputMode="numeric" value={text}
        onChange={e => setText(e.target.value.replace(/[^0-9]/g, ""))}
        onBlur={commit} onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        placeholder="No limit" aria-label={`${title(day)} order limit`}
        className="w-28 h-11 rounded-lg border-2 border-border bg-background px-3 text-base tabular-nums"
      />
      <span className="text-xs text-muted-foreground inline-flex items-center gap-1 min-w-[5rem]" aria-live="polite">
        {save.isPending ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving…</>
          : save.isError ? <span className="text-destructive">{(save.error as Error).message}</span>
          : save.isSuccess ? <><Check className="w-3.5 h-3.5" /> Saved</>
          : placed ? `${placed.placed} placed so far` : null}
      </span>
    </label>
  );
}
