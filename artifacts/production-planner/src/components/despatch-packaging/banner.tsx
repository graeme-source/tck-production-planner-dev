/**
 * Orders page: the big-week packaging check (Graeme, 2 Dec 2026 — 800+
 * orders in a week and the small insulation nearly ran out: "tell us on the
 * ordering page… consider ordering these key items sooner, before the kanban
 * gets pulled"). Looks at the orders booked to go out over the next 7 days
 * and names any flagged supply that would run out before the kanban could
 * get more in. Rules: api-server lib/despatch-packaging-rules.ts.
 */
import { useState } from "react";
import { format, parseISO } from "date-fns";
import { PackageSearch, Settings2, TriangleAlert } from "lucide-react";
import { usePackagingForecast, type DespatchPackagingForecast, type PackagingItemForecast } from "./api";
import { PackagingSetupDialog } from "./setup-dialog";

const day = (iso: string) => format(parseISO(iso), "EEE d MMM");
const n = (v: number) => v.toLocaleString("en-GB");

function orderWhen(i: PackagingItemForecast, today: string): string {
  if (i.urgency === "now" || i.orderBy == null) return "Order now — it may run out before a delivery can arrive";
  if (i.urgency === "today" || i.orderBy <= today) return "Order today";
  return `Order by ${day(i.orderBy)}`;
}

function EarlyItem({ item, today }: { item: PackagingItemForecast; today: string }) {
  const b = item.basis;
  return (
    <li className="rounded-xl border border-border bg-card p-3 space-y-1">
      <p className="text-base">
        <b>{item.name}</b>
        {item.supplierName ? <span className="text-muted-foreground"> · {item.supplierName}</span> : null}
      </p>
      <p className="text-base">
        About <b>{n(item.stock ?? 0)}</b> left · the next 7 days need <b>{n(item.need)}</b>
        {item.runsOutOn ? <> · runs out <b>{item.runsOutOn === today ? "today" : day(item.runsOutOn)}</b></> : null}
      </p>
      <p className="text-base font-bold text-red-800 dark:text-red-200">
        {orderWhen(item, today)}{item.suggestedOrder ? `: ${item.suggestedOrder}` : ""} (short by {n(item.shortBy)})
      </p>
      {item.onOrder > 0 && (
        <p className="text-sm text-muted-foreground">
          {n(item.onOrder)} already on order{item.inboundDue < item.onOrder ? `, ${n(item.inboundDue)} due in the next 7 days` : ""} — counted, and it still isn't enough or arrives too late.
        </p>
      )}
      {b && (
        <p className="text-sm text-muted-foreground">
          Worked out, not counted: {n(b.countedQty)} at the last count ({day(b.countedOn)})
          {b.receivedSince > 0 ? `, plus ${n(b.receivedSince)} delivered` : ""}
          {b.ordersSince > 0 ? `, less ${n(b.usedSince)} used by ${n(b.ordersSince)} orders since` : ""}. If that looks wrong, count it.
        </p>
      )}
    </li>
  );
}

function volumeText(f: DespatchPackagingForecast): string {
  if (!f.week) return "";
  return `${n(f.week.booked)} orders booked to go out in the next 7 days${f.week.usual > 0 ? ` (usually about ${n(f.week.usual)})` : ""}`;
}

export function DespatchPackagingBanner({ canManage }: { canManage: boolean }) {
  const { data, error } = usePackagingForecast(canManage);
  const [setupOpen, setSetupOpen] = useState(false);
  if (!canManage) return null;

  const setupButton = (label: string) => (
    <button type="button" onClick={() => setSetupOpen(true)}
      className="h-11 px-4 rounded-xl border-2 border-border bg-card font-bold flex items-center gap-2 flex-shrink-0">
      <Settings2 className="w-4 h-4" /> {label}
    </button>
  );
  const dialog = <PackagingSetupDialog open={setupOpen} onOpenChange={setSetupOpen} />;

  if (error) {
    return (
      <div className="rounded-xl bg-secondary/60 px-4 py-2 text-sm text-muted-foreground">
        The packaging check couldn't be worked out just now ({(error as Error).message}). Check boxes, insulation and ice packs by eye.
      </div>
    );
  }
  if (!data) return null;

  if (!data.setUp) {
    return (
      <div className="rounded-xl bg-secondary/60 px-4 py-3 flex flex-wrap items-center gap-3">
        <p className="flex-1 basis-64 text-sm text-muted-foreground flex items-start gap-2">
          <PackageSearch className="w-5 h-5 flex-shrink-0" />
          <span><b className="text-foreground">Big-week packaging check isn't set up.</b> Choose your small boxes, insulation and ice packs, and this page will warn when a big week would run them out.</span>
        </p>
        {setupButton("Set up")}
        {dialog}
      </div>
    );
  }

  const early = data.items.filter(i => i.status === "order_early");
  const notCounted = data.items.filter(i => i.status === "not_counted");
  const fine = data.items.filter(i => i.status === "ok" || i.status === "kanban_covers");
  const busy = data.week?.busy ?? false;

  return (
    <div className="space-y-2">
      {early.length > 0 && (
        <div role="alert" className="rounded-2xl border-2 border-red-500 bg-red-50 dark:bg-red-950/30 p-4 space-y-3">
          <div>
            <p className="flex items-start gap-2 text-lg font-display font-bold text-red-800 dark:text-red-200">
              <TriangleAlert className="w-5 h-5 flex-shrink-0 mt-1" />
              {busy
                ? `An unusually big week: order ${early.length === 1 ? "this" : "these"} now, before the kanban is pulled`
                : `Packaging will run out before the kanban can get more in`}
            </p>
            <p className="text-sm text-muted-foreground">
              {volumeText(data)}. The kanban card's safety stock won't last until its delivery arrives.
            </p>
          </div>
          <ul className="space-y-2">
            {early.map(i => <EarlyItem key={i.ingredientId} item={i} today={data.today} />)}
          </ul>
        </div>
      )}
      {notCounted.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          <b>Can't check {notCounted.map(i => i.name).join(", ")}:</b> no stock count in the last four months to work from. Count {notCounted.length === 1 ? "it" : "them"} once and the check starts.
          {" "}The next 7 days need {notCounted.map(i => `${n(i.need)} ${i.name}`).join(", ")}.
        </div>
      )}
      <div className="rounded-xl bg-secondary/60 px-4 py-2 flex flex-wrap items-center gap-3">
        <p className="flex-1 basis-64 text-sm text-muted-foreground">
          <b className="text-foreground">Packaging check:</b> {volumeText(data)}.
          {fine.length > 0 && <> Enough for them: {fine.map(i => `${i.name} (about ${n(i.stock ?? 0)} left, ${n(i.need)} needed${i.status === "kanban_covers" ? ", the kanban will cover it" : ""})`).join("; ")}.</>}
          {!data.ordersFresh && " Shopify couldn't be asked just now, so the newest orders may be missing."}
        </p>
        {setupButton("Change")}
      </div>
      {dialog}
    </div>
  );
}
