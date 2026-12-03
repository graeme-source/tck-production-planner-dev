/**
 * Orders page: the big-week packaging check (Graeme, 2 Dec 2026 — 800+
 * orders in a week and the small insulation nearly ran out: "tell us on the
 * ordering page… consider ordering these key items sooner, before the kanban
 * gets pulled"). Looks at the orders booked to go out over the next 7 days
 * and names any flagged supply that would run out before more could arrive.
 * Rules: api-server lib/despatch-packaging-rules.ts.
 *
 * Kept to a sentence and a list of names (Graeme, 3 Dec 2026: "There are so
 * many different numbers and stuff. All we want to know is that orders are
 * substantially higher than normal … Just say orders are higher than normal.
 * Consider ordering extra of these items, and then just list the items").
 * It only speaks up in a week 15% or more over usual — a slightly bigger
 * week is what the kanban's own safety stock is for — and never names an
 * item whose extra is already on order. The sums behind a name are one tap
 * away ("Why?"), hidden until asked for (lib/packaging-why.ts).
 */
import { useState } from "react";
import { format, parseISO } from "date-fns";
import { PackageSearch, Settings2, TriangleAlert } from "lucide-react";
import { packagingWhy } from "@/lib/packaging-why";
import { usePackagingForecast, type PackagingItemForecast } from "./api";
import { PackagingSetupDialog } from "./setup-dialog";

const day = (iso: string) => format(parseISO(iso), "EEE d MMM");

/** One listed item: its name, and the sums it was listed on when asked. */
function EarlyItem({ item }: { item: PackagingItemForecast }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <b>{item.name}</b>
      {item.onOrder > 0 && <span className="text-muted-foreground"> (some is on order, but not enough or not soon enough)</span>}
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="ml-2 min-h-[44px] sm:min-h-0 px-1 text-sm underline underline-offset-2 text-muted-foreground hover:text-foreground">
        {open ? "Hide" : "Why?"}
      </button>
      {open && (
        <div className="text-sm text-muted-foreground space-y-0.5 pb-1">
          {packagingWhy(item, day).map(line => <p key={line}>{line}</p>)}
        </div>
      )}
    </li>
  );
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

  const busy = data.week?.busy ?? false;
  // Only in a week well above normal, and only what still needs ordering.
  const early = busy ? data.items.filter(i => i.status === "order_early") : [];
  const notCounted = data.items.filter(i => i.status === "not_counted");

  return (
    <div className="space-y-2">
      {early.length > 0 && (
        <div role="alert" className="rounded-2xl border-2 border-red-500 bg-red-50 dark:bg-red-950/30 p-4 space-y-2">
          <p className="flex items-start gap-2 text-lg font-display font-bold text-red-800 dark:text-red-200">
            <TriangleAlert className="w-5 h-5 flex-shrink-0 mt-1" />
            Orders are higher than normal. Consider ordering extra of {early.length === 1 ? "this" : "these"}:
          </p>
          <ul className="list-disc pl-9 space-y-1 text-base">
            {early.map(i => <EarlyItem key={i.ingredientId} item={i} />)}
          </ul>
        </div>
      )}
      {notCounted.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          <b>Can't check {notCounted.map(i => i.name).join(", ")}:</b> no stock count in the last four months. Count {notCounted.length === 1 ? "it" : "them"} once and the check starts.
        </div>
      )}
      <div className="rounded-xl bg-secondary/60 px-4 py-2 flex flex-wrap items-center gap-3">
        <p className="flex-1 basis-64 text-sm text-muted-foreground">
          <b className="text-foreground">Packaging check:</b>{" "}
          {!busy ? "orders are about normal." : early.length > 0 ? "orders are higher than normal." : "orders are higher than normal, and there's enough packaging for them."}
          {!data.ordersFresh && " Shopify couldn't be asked just now, so the newest orders may be missing."}
        </p>
        {setupButton("Change")}
      </div>
      {dialog}
    </div>
  );
}
