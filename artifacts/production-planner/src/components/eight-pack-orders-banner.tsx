import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { PackageCheck, Loader2, AlertTriangle, CheckCircle2, ArrowRight, Store, MessageSquareText, Clock } from "lucide-react";
import { QueuedBagOrdersStrip } from "@/components/queued-bag-orders";
import { cn } from "@/lib/utils";
import { toast } from "@/hooks/use-toast";
import { ShopifyOrderNumber } from "@/components/shopify-order-link";
import { OrderDateCalendar } from "@/components/order-date-calendar";
import { useEightPackBagsOnHand } from "@/components/eight-pack-bags-on-hand";
import { allocateBagsOnHand } from "@/lib/eight-pack-shortfall";
import { packLabel, packTotals } from "@/lib/pack-label";
import { bagMakeDays } from "@workspace/business-days";

const BASE = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";

interface QueueLine {
  lineId: number;
  productTitle: string | null;
  variantTitle: string | null;
  quantity: number;
  recipeId: number | null;
  recipeName: string | null;
}
interface QueueOrder {
  orderId: number;
  name: string;
  customerName: string;
  tags: string;
  kind: "eight_pack" | "wholesale_2pack";
  existingDateTag: string | null;
  proposedDeliveryDate: string;
  lines: QueueLine[];
  // The order's free-text note, plus the delivery date scanned out of it (and
  // the phrase it came from). Optional so an older cached server response
  // degrades to no note shown.
  note?: string | null;
  noteSuggestedDate?: string | null;
  noteMatchedText?: string | null;
  // Tagged local-delivery: it leaves on a supplier's van, so processing books
  // a collection with them (Graeme, 13 Nov 2026). Optional for older caches.
  localDelivery?: boolean;
}
interface PlanInfo { planId: number; planDate: string; status: string; recipeIds: number[]; }
interface QueuePayload {
  generatedAt: string;
  today: string;
  // First day bags may be produced: today before the 7 a.m. London cutoff,
  // tomorrow after it. Optional so an older cached server response degrades
  // to the previous behaviour (today).
  earliestProductionDate?: string;
  deliveryDates: string[];
  // Delivery options for tag-only wholesale (2-pack) orders — governed by the
  // 14:00 despatch cutoff rather than production, so after 2 p.m. next-day
  // delivery drops off. Optional for older cached server responses.
  wholesaleDeliveryDates?: string[];
  // Near delivery days the checkout has closed to customers but a manager may
  // still choose for 8-pack orders (make today, despatch tomorrow).
  overrideDeliveryDates?: string[];
  wholesaleOverrideDeliveryDates?: string[];
  // False when the website's delivery calendar couldn't be read, so blackout
  // days couldn't be left out of the delivery days offered.
  blackoutsChecked?: boolean;
  plansByDespatchDate: Record<string, PlanInfo>;
  // Suppliers whose driver collects our local-delivery orders.
  collectors?: Array<{ id: number; name: string }>;
  orders: QueueOrder[];
}

const DEFAULT_8PACK_ROLES: Record<string, boolean> = { admin: true, manager: true, employee: false, viewer: false };

function use8PackBannerRoles() {
  const [roles, setRoles] = useState<Record<string, boolean>>(DEFAULT_8PACK_ROLES);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    fetch(`${BASE}/api/app-settings/dashboard_8pack_banner_roles`, { credentials: "include" })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d?.value) { try { setRoles({ ...DEFAULT_8PACK_ROLES, ...JSON.parse(d.value) }); } catch { /* keep defaults */ } } })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);
  return { roles, loaded };
}

// ── date helpers (string math, UTC-noon) ──
function addDaysStr(s: string, n: number): string {
  const d = new Date(`${s}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function fmtNice(s: string): string {
  return new Date(`${s}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

// Collection days for a local-delivery order: delivery − 3 up to the
// delivery day, never before today; defaults to the delivery day. Same rule
// as the server (api-server lib/local-delivery-collection-rules.ts) —
// change both together.
const COLLECTION_MAX_DAYS_BEFORE_DELIVERY = 3;
function collectionDateOptions(deliveryDate: string, today: string): string[] {
  const out: string[] = [];
  for (let back = COLLECTION_MAX_DAYS_BEFORE_DELIVERY; back >= 0; back--) {
    const d = addDaysStr(deliveryDate, -back);
    if (d >= today) out.push(d);
  }
  return out;
}
/** "" = No collection. */
const NO_COLLECTION = "";

type OrderStatus =
  | { ok: true; planId: number; despatchDate: string; productionDate: string; tagOnly?: boolean }
  | { ok: false; reason: string; canQueue?: boolean };

// Bags don't have to be made on the despatch day — any plan from 1 to 3 days
// before delivery can carry them (Graeme, 2026-08). This checks ONE candidate
// production date for an order.
function evaluateProduction(order: QueueOrder, productionDate: string, plans: Record<string, PlanInfo>): OrderStatus {
  const plan = plans[productionDate];
  const unmapped = order.lines.filter(l => l.recipeId == null);
  if (unmapped.length) return { ok: false, reason: `Unrecognised product: ${unmapped.map(l => l.productTitle ?? "?").join(", ")}` };
  // No plan for that day yet: it can be QUEUED — tagged now like Process, the
  // bags go on the plan the moment it's made (Graeme, 22 Nov 2026).
  if (!plan) return { ok: false, reason: `No production plan for ${fmtNice(productionDate)} yet — queue it and the bags go on that plan when it's made`, canQueue: true };
  const planRecipes = new Set(plan.recipeIds);
  const missing = order.lines.filter(l => l.recipeId != null && !planRecipes.has(l.recipeId));
  if (missing.length) return { ok: false, reason: `Not on the ${fmtNice(plan.planDate)} plan: ${[...new Set(missing.map(l => l.recipeName))].join(", ")}` };
  return { ok: true, planId: plan.planId, despatchDate: "", productionDate };
}

function evaluate(order: QueueOrder, deliveryDate: string, productionDate: string, plans: Record<string, PlanInfo>): OrderStatus {
  // Wholesale 2-pack-only orders are tag-only: no plan needed, always ready once a
  // delivery day is chosen (the 2-packs reach the plan via the normal order sync).
  if (order.kind === "wholesale_2pack") {
    return { ok: true, planId: -1, despatchDate: addDaysStr(deliveryDate, -1), productionDate: addDaysStr(deliveryDate, -1), tagOnly: true };
  }
  const status = evaluateProduction(order, productionDate, plans);
  if (!status.ok) return status;
  return { ...status, despatchDate: addDaysStr(deliveryDate, -1) };
}

// Candidate production days for a delivery: despatch day (delivery − 1) back
// to delivery − 3, never before `earliestProduction`. Earliest first.
// The PICKER passes today — today stays choosable all day as a deliberate
// override (Graeme, 2026-12-09). The DEFAULT passes the cutoff day (today
// before 7 a.m., tomorrow after it — Graeme, 2026-08-25).
// A Tuesday delivery's PICKER also offers the Friday before (Graeme,
// 10 Dec 2026) — the rule is shared with the server: bagMakeDays. The
// default never picks that Friday by itself.
function productionCandidates(deliveryDate: string, earliestProduction: string, forPicker = false): string[] {
  return bagMakeDays(deliveryDate, earliestProduction, { withFridayBefore: forPicker });
}

// Default production day: the EARLIEST candidate whose plan already has every
// product on it — make it as soon as possible. When none qualifies, default
// to delivery − 2 (produce and chill one day, wrap/pack/despatch the next)
// rather than the despatch day itself: producing, wrapping and despatching
// all on the same day is a squeeze reserved for when time has run out
// (Graeme, 2026-08-20). Falls back to the despatch day only when delivery − 2
// is before the earliest production day.
function defaultProductionDate(order: QueueOrder, deliveryDate: string, earliestProduction: string, plans: Record<string, PlanInfo>): string {
  const candidates = productionCandidates(deliveryDate, earliestProduction);
  for (const d of candidates) {
    if (evaluateProduction(order, d, plans).ok) return d;
  }
  const dayBeforeDespatch = addDaysStr(deliveryDate, -2);
  return dayBeforeDespatch >= earliestProduction ? dayBeforeDespatch : addDaysStr(deliveryDate, -1);
}

export function EightPackOrdersBanner({ userRole }: { userRole?: string }) {
  const { roles, loaded: rolesLoaded } = use8PackBannerRoles();
  const [data, setData] = useState<QueuePayload | null>(null);
  const [open, setOpen] = useState(false);
  const allowed = rolesLoaded && !!userRole && roles[userRole] === true;

  async function fetchQueue() {
    try {
      const res = await fetch(`${BASE}/api/wholesale-bags/queue`, { credentials: "include" });
      if (!res.ok) return;
      setData(await res.json());
    } catch (err) {
      console.warn("[8PackBanner] fetch failed:", err);
    }
  }

  useEffect(() => {
    if (!allowed) return;
    fetchQueue();
    const interval = setInterval(fetchQueue, 30000);
    return () => clearInterval(interval);
  }, [allowed]);

  if (!allowed) return null;
  // Orders queued for a plan that doesn't exist yet (Graeme, 22 Nov 2026) —
  // shown even when there's nothing left to process, red once overdue.
  if (!data || data.orders.length === 0) return <QueuedBagOrdersStrip />;

  const count = data.orders.length;
  const eightCount = data.orders.filter(o => o.kind === "eight_pack").length;
  const wholesaleCount = count - eightCount;
  const banner = [
    eightCount > 0 ? `${eightCount} 8-pack` : null,
    wholesaleCount > 0 ? `${wholesaleCount} wholesale` : null,
  ].filter(Boolean).join(" + ");

  return (
    <div className="sticky top-0 z-20 -mx-6 px-6 pb-2 pt-0 bg-background/80 backdrop-blur-sm">
      <div className="rounded-xl border border-indigo-300 dark:border-indigo-800 bg-card overflow-hidden shadow-sm">
        <button
          onClick={() => setOpen(true)}
          className="w-full flex items-center gap-2 px-4 py-2.5 bg-indigo-50 dark:bg-indigo-950/30 border-b border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100/70 dark:hover:bg-indigo-900/30 transition-colors text-left"
        >
          <PackageCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 flex-shrink-0" />
          <span className="text-sm font-semibold text-indigo-700 dark:text-indigo-300">
            {count} order{count !== 1 ? "s" : ""} to process <span className="font-normal text-indigo-600/70 dark:text-indigo-400/70 whitespace-nowrap">({banner})</span>
          </span>
          <span className="ml-auto flex items-center gap-1 text-xs font-medium text-indigo-600/70 dark:text-indigo-400/70">
            Review &amp; process <ArrowRight className="w-3.5 h-3.5" />
          </span>
        </button>
      </div>
      <QueuedBagOrdersStrip className="mt-2" />

      {open && (
        <ReviewDialog
          data={data}
          onClose={() => setOpen(false)}
          onProcessed={fetchQueue}
        />
      )}
    </div>
  );
}

function ReviewDialog({ data, onClose, onProcessed }: { data: QueuePayload; onClose: () => void; onProcessed: () => void }) {
  const queryClient = useQueryClient();
  const earliestProduction = data.earliestProductionDate ?? data.today;
  // per-order selected delivery date
  const [selected, setSelected] = useState<Record<number, string>>(() => {
    const init: Record<number, string> = {};
    for (const o of data.orders) init[o.orderId] = o.proposedDeliveryDate;
    return init;
  });
  // per-order selected production day — defaults to the EARLIEST plan (within
  // delivery − 3 … − 1) that already has all the order's products on it.
  const [selectedProduction, setSelectedProduction] = useState<Record<number, string>>(() => {
    const init: Record<number, string> = {};
    for (const o of data.orders) init[o.orderId] = defaultProductionDate(o, o.proposedDeliveryDate, data.earliestProductionDate ?? data.today, data.plansByDespatchDate);
    return init;
  });
  // Local-delivery orders: the day the collecting supplier's driver takes it
  // ("" = No collection). Defaults to the delivery day.
  const collectors = data.collectors ?? [];
  const [selectedCollection, setSelectedCollection] = useState<Record<number, string>>(() => {
    const init: Record<number, string> = {};
    for (const o of data.orders) if (o.localDelivery) init[o.orderId] = o.proposedDeliveryDate;
    return init;
  });
  const [selectedCollector, setSelectedCollector] = useState<Record<number, number>>({});
  const collectorFor = (order: QueueOrder) =>
    collectors.find(c => c.id === selectedCollector[order.orderId]) ?? collectors[0] ?? null;
  const [processing, setProcessing] = useState<number | null>(null);
  const [done, setDone] = useState<Set<number>>(new Set());

  /** The plan/tag status, plus: a collection needs someone to collect it. */
  const statusOf = (order: QueueOrder): OrderStatus => {
    const s = evaluate(order, selected[order.orderId], selectedProduction[order.orderId], data.plansByDespatchDate);
    if ((s.ok || s.canQueue) && order.localDelivery && selectedCollection[order.orderId] && collectors.length === 0) {
      return { ok: false, reason: "No supplier collects local deliveries — tick it on the supplier (Suppliers → Ordering), or choose No collection" };
    }
    return s;
  };

  const changeDelivery = (order: QueueOrder, deliveryDate: string) => {
    setSelected(prev => ({ ...prev, [order.orderId]: deliveryDate }));
    // The collection follows the delivery day unless it's been turned off.
    if (order.localDelivery) {
      setSelectedCollection(prev => ({ ...prev, [order.orderId]: prev[order.orderId] === NO_COLLECTION ? NO_COLLECTION : deliveryDate }));
    }
    // Re-derive the best production day for the new delivery date.
    setSelectedProduction(prev => ({
      ...prev,
      [order.orderId]: defaultProductionDate(order, deliveryDate, earliestProduction, data.plansByDespatchDate),
    }));
  };

  async function processOrder(order: QueueOrder) {
    const deliveryDate = selected[order.orderId];
    const productionDate = selectedProduction[order.orderId];
    const collectionDate = order.localDelivery ? (selectedCollection[order.orderId] ?? NO_COLLECTION) : NO_COLLECTION;
    const collector = collectionDate ? collectorFor(order) : null;
    setProcessing(order.orderId);
    try {
      const res = await fetch(`${BASE}/api/wholesale-bags/process`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.orderId, deliveryDate, productionDate, collectionDate, collectorSupplierId: collector?.id ?? null }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        // Say whether the customer heard about their date — a send that
        // silently failed is indistinguishable from one that worked.
        const emailNote = body.emailed === true
          ? " Customer emailed their scheduled date."
          : body.emailed === false
            ? " ⚠ Customer NOT emailed (no address or send failed)."
            : "";
        const collectionNote = body.collection
          ? ` Collection booked: ${body.collection.supplierName}, ${fmtNice(body.collection.date)}.`
          : body.collectionError ? ` ⚠ ${body.collectionError}` : "";
        toast({
          title: `Processed ${order.name}`,
          description: (order.kind === "eight_pack"
            ? `Bags on the ${fmtNice(productionDate)} plan · delivering ${fmtNice(deliveryDate)}.`
            : `Tagged for delivery ${fmtNice(deliveryDate)}.`) + collectionNote + emailNote,
          variant: body.collectionError ? "destructive" : undefined,
        });
        setDone(prev => new Set(prev).add(order.orderId));
        onProcessed();
      } else if (res.status === 207) {
        toast({ title: `${order.name}: tagged, but check bags`, description: body.warning ?? "Some bags need adding manually.", variant: "destructive" });
        setDone(prev => new Set(prev).add(order.orderId));
        onProcessed();
      } else {
        const detail = body.recipesNotOnPlan?.length
          ? `Not on plan: ${body.recipesNotOnPlan.join(", ")}`
          : body.unmappedProducts?.length
            ? `Unrecognised: ${body.unmappedProducts.join(", ")}`
            : body.error ?? "Could not process.";
        toast({ title: `Couldn't process ${order.name}`, description: detail, variant: "destructive" });
      }
    } catch (err) {
      toast({ title: "Process failed", description: err instanceof Error ? err.message : "Network error", variant: "destructive" });
    } finally {
      setProcessing(null);
    }
  }

  /** Queue it for a make-day with no plan yet (POST /wholesale-bags/queue-order). */
  async function queueOrder(order: QueueOrder) {
    const deliveryDate = selected[order.orderId];
    const productionDate = selectedProduction[order.orderId];
    const collectionDate = order.localDelivery ? (selectedCollection[order.orderId] ?? NO_COLLECTION) : NO_COLLECTION;
    const collector = collectionDate ? collectorFor(order) : null;
    setProcessing(order.orderId);
    try {
      const res = await fetch(`${BASE}/api/wholesale-bags/queue-order`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.orderId, deliveryDate, productionDate, collectionDate, collectorSupplierId: collector?.id ?? null }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        toast({
          title: `Queued ${order.name}`,
          description: `Tagged for delivery ${fmtNice(deliveryDate)}. The bags go on the ${fmtNice(productionDate)} plan automatically when it's made.`
            + (body.emailed === false ? " ⚠ Customer NOT emailed (no address or send failed)." : body.emailed === true ? " Customer emailed their scheduled date." : ""),
        });
        setDone(prev => new Set(prev).add(order.orderId));
        void queryClient.invalidateQueries({ queryKey: ["queued-bag-orders"] });
        onProcessed();
      } else {
        toast({ title: `Couldn't queue ${order.name}`, description: body.unmappedProducts?.length ? `Unrecognised: ${body.unmappedProducts.join(", ")}` : body.error ?? "Could not queue.", variant: "destructive" });
      }
    } catch (err) {
      toast({ title: "Queue failed", description: err instanceof Error ? err.message : "Network error", variant: "destructive" });
    } finally {
      setProcessing(null);
    }
  }

  const remaining = data.orders.filter(o => !done.has(o.orderId));
  const readyCount = remaining.filter(o => statusOf(o).ok).length;
  const eightPackOrders = data.orders.filter(o => o.kind === "eight_pack");
  const wholesaleOrders = data.orders.filter(o => o.kind === "wholesale_2pack");

  // 8-pack bags already in the production fridge, shared across the
  // unprocessed bag orders earliest delivery first, so each line can say
  // "N in fridge · make M". A suggestion only — Process still puts the
  // order's full bag count on the plan; the planner trims it if the fridge
  // bags really are spare.
  const { bagsOnHand } = useEightPackBagsOnHand();
  const bagAllocation = allocateBagsOnHand(
    eightPackOrders
      .filter(o => !done.has(o.orderId))
      .sort((a, b) => (selected[a.orderId] ?? "").localeCompare(selected[b.orderId] ?? ""))
      .flatMap(o => o.lines
        .filter(l => l.recipeId != null)
        .map(l => ({ key: `${o.orderId}:${l.lineId}`, recipeId: l.recipeId as number, bags: l.quantity }))),
    bagsOnHand,
  );

  async function processAllReady() {
    for (const o of remaining) {
      if (statusOf(o).ok) {
        // sequential to keep Shopify writes orderly
        // eslint-disable-next-line no-await-in-loop
        await processOrder(o);
      }
    }
  }

  const renderCard = (order: QueueOrder) => {
    const isDone = done.has(order.orderId);
    const delivery = selected[order.orderId];
    const production = selectedProduction[order.orderId];
    const status = statusOf(order);
    const collection = order.localDelivery ? (selectedCollection[order.orderId] ?? NO_COLLECTION) : null;
    const collector = collectorFor(order);
    const collectionOptions = collectionDateOptions(delivery, data.today);
    const isWholesale = order.kind === "wholesale_2pack";
    // Choosable from today; the default (above) still starts at the cutoff day.
    const prodCandidates = productionCandidates(delivery, data.today, true);
    // 2-pack-only orders are limited by the 14:00 despatch cutoff, not by
    // production, so they get their own (possibly earlier) delivery options.
    const kindDates = (isWholesale ? data.wholesaleDeliveryDates : undefined) ?? data.deliveryDates;
    // merge the proposed date into options if it's outside the standard window
    const overrideDates = (isWholesale ? data.wholesaleOverrideDeliveryDates : data.overrideDeliveryDates) ?? [];
    const options = [...new Set([...overrideDates, order.proposedDeliveryDate, ...kindDates])].sort();
    // Choosing a make day ahead of the usual cutoff (today, after 7am) pulls
    // the delivery forward to make + 2 — make, despatch, deliver — when that
    // day is on offer (Graeme, 2026-12-09). Any other choice leaves it alone.
    const pickProduction = (d: string) => {
      setSelectedProduction(prev => ({ ...prev, [order.orderId]: d }));
      if (d >= earliestProduction) return;
      const sooner = options.find(o => o >= addDaysStr(d, 2));
      if (sooner && sooner < delivery) {
        setSelected(prev => ({ ...prev, [order.orderId]: sooner }));
        if (order.localDelivery) {
          setSelectedCollection(prev => ({ ...prev, [order.orderId]: prev[order.orderId] === NO_COLLECTION ? NO_COLLECTION : sooner }));
        }
      }
    };
    return (
      <div
        key={order.orderId}
        className={cn(
          "rounded-xl border p-3",
          isDone ? "border-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/20 opacity-70"
            : status.ok ? "border-border bg-card"
              : "border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/10",
        )}
      >
        <div className="flex items-center justify-between gap-3 mb-2">
          <div className="min-w-0">
            <ShopifyOrderNumber orderId={order.orderId} name={order.name} className="font-semibold" />
            {order.customerName && <span className="text-sm text-muted-foreground ml-2">{order.customerName}</span>}
            {order.existingDateTag && (
              <span className="text-xs ml-2 px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">requested {fmtNice(order.existingDateTag)}</span>
            )}
            {order.noteSuggestedDate && (
              <span
                className="text-xs ml-2 px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900/40 text-sky-800 dark:text-sky-300"
                title={order.noteMatchedText ? `Read from the order note: “${order.noteMatchedText}”` : "Read from the order note"}
              >
                note asks {fmtNice(order.noteSuggestedDate)}
              </span>
            )}
          </div>
          {isDone && <CheckCircle2 className="w-5 h-5 text-emerald-500 flex-shrink-0" />}
        </div>

        {/* The note itself, in full — the date chip above is only a reading
            of it, and the human confirming the date needs the actual words
            (allergies, gate codes, "not before 9am"…) in front of them. */}
        {order.note && (
          <div className="flex items-start gap-2 rounded-lg border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/20 px-3 py-2 mb-2">
            <MessageSquareText className="w-4 h-4 text-sky-600 dark:text-sky-400 flex-shrink-0 mt-0.5" />
            <span className="text-sm whitespace-pre-wrap min-w-0">{order.note}</span>
          </div>
        )}

        {/* What's on the order, plainly: each line says 8-pack bag or 2-pack
            (Graeme, 1 Dec 2026), with the total up top. */}
        <p className="text-base font-bold mb-1.5">{packTotals(order.lines)}</p>
        <div className="flex flex-col gap-1.5 text-base mb-3">
          {order.lines.map(l => (
            <span key={l.lineId} className={cn("flex flex-wrap items-center gap-x-2 gap-y-1", !isWholesale && l.recipeId == null && "text-amber-600 dark:text-amber-400")}>
              <span className="font-bold tabular-nums">{l.quantity} ×</span> {l.recipeName ?? l.productTitle ?? "?"}
              {packLabel(l.variantTitle) && (
                <span className={cn("text-sm font-semibold px-2 py-0.5 rounded-full",
                  /^8-pack/.test(packLabel(l.variantTitle)!) ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300"
                    : "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300")}>
                  {packLabel(l.variantTitle)}
                </span>
              )}
              {!isWholesale && l.recipeId == null && " (unrecognised)"}
              {!isWholesale && !isDone && l.recipeId != null && (() => {
                const a = bagAllocation.get(`${order.orderId}:${l.lineId}`);
                if (!a || a.fromFridge <= 0) return null;
                return (
                  <span
                    className="ml-1.5 text-xs px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-300 tabular-nums"
                    title="8-pack bags already in the production fridge (Stock Control), shared across these orders earliest delivery first. Suggestion only — check they aren't already promised to another order."
                  >
                    {a.fromFridge} in fridge · make {a.toMake}
                  </span>
                );
              })()}
            </span>
          ))}
        </div>

        {!isDone && (
          <div className="space-y-2">
            {/* Make above Deliver — top to bottom in the order things happen
                (Graeme, 2026-09-26). */}
            <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 max-w-md">
              {!isWholesale && (
                <>
                  <label className="text-sm text-muted-foreground">Make</label>
                  <select
                    value={production}
                    onChange={e => pickProduction(e.target.value)}
                    className="px-2 py-1.5 border border-border rounded-lg text-sm bg-background"
                    title="Which production plan the bags go on — up to 3 days before delivery (a Tuesday delivery can also use the Friday before). Defaults to the earliest plan that already has these products."
                  >
                    {prodCandidates.map(d => {
                      const s = evaluateProduction(order, d, data.plansByDespatchDate);
                      return (
                        <option key={d} value={d}>
                          {fmtNice(d)}{d < earliestProduction ? " (today — after 7am)" : ""}{s.ok ? "" : ` — ${data.plansByDespatchDate[d] ? "missing products" : "no plan"}`}
                        </option>
                      );
                    })}
                  </select>
                </>
              )}

              {/* Local delivery: the day the collecting supplier's driver
                  takes it — booked on their delivery at goods-in (Graeme,
                  13 Nov 2026). Between Make and Deliver: the order things
                  happen. */}
              {collection != null && (
                <>
                  <label className="text-sm text-muted-foreground">Collect</label>
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <select
                      value={collection}
                      onChange={e => setSelectedCollection(prev => ({ ...prev, [order.orderId]: e.target.value }))}
                      className="px-2 py-1.5 border border-border rounded-lg text-sm bg-background"
                      aria-label="Collection day"
                      title="The day the driver collects this order — it goes at the top of their delivery at goods-in."
                    >
                      {collectionOptions.map(d => <option key={d} value={d}>{fmtNice(d)}{d === delivery ? " (delivery day)" : ""}</option>)}
                      <option value={NO_COLLECTION}>No collection</option>
                    </select>
                    {collection && collectors.length > 1 && (
                      <select
                        value={collector?.id ?? ""}
                        onChange={e => setSelectedCollector(prev => ({ ...prev, [order.orderId]: Number(e.target.value) }))}
                        className="px-2 py-1.5 border border-border rounded-lg text-sm bg-background"
                        aria-label="Collected by"
                      >
                        {collectors.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    )}
                    {collection && collectors.length === 1 && collector && (
                      <span className="text-sm text-muted-foreground">by {collector.name}</span>
                    )}
                  </div>
                </>
              )}

              <label className="text-sm text-muted-foreground">Deliver</label>
              <select
                value={delivery}
                onChange={e => changeDelivery(order, e.target.value)}
                className="px-2 py-1.5 border border-border rounded-lg text-sm bg-background"
              >
                {options.map(d => <option key={d} value={d}>{fmtNice(d)}{overrideDates.includes(d) ? " (closed at checkout)" : ""}</option>)}
              </select>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              {status.ok ? (
                <span className="text-xs text-muted-foreground">
                  {status.tagOnly
                    ? `→ tag ${fmtNice(delivery)} + production`
                    : `→ bags on the ${fmtNice(production)} plan · delivers ${fmtNice(delivery)}`}
                  {collection && collector ? ` · ${collector.name} collects ${fmtNice(collection)}` : ""}
                </span>
              ) : (
                <span className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" /> {status.reason}
                </span>
              )}

              {!status.ok && status.canQueue ? (
                <button
                  onClick={() => queueOrder(order)}
                  disabled={processing === order.orderId}
                  className="ml-auto flex items-center gap-1.5 text-sm px-3 py-1.5 bg-amber-500 text-white rounded-lg font-semibold hover:bg-amber-600 disabled:opacity-50"
                >
                  {processing === order.orderId ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clock className="w-3.5 h-3.5" />}
                  Queue for {fmtNice(production)}
                </button>
              ) : (
                <button
                  onClick={() => processOrder(order)}
                  disabled={!status.ok || processing === order.orderId}
                  className="ml-auto flex items-center gap-1.5 text-sm px-3 py-1.5 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 disabled:opacity-50"
                >
                  {processing === order.orderId ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PackageCheck className="w-3.5 h-3.5" />}
                  Process
                </button>
              )}
            </div>
          </div>
        )}

        {!isDone && (
          <OrderDateCalendar
            today={data.today}
            delivery={delivery}
            production={isWholesale ? undefined : production}
            candidates={isWholesale ? [] : prodCandidates.map(d => {
              const s = evaluateProduction(order, d, data.plansByDespatchDate);
              return { date: d, ok: s.ok, reason: s.ok ? undefined : (data.plansByDespatchDate[d] ? "missing products" : "no plan") };
            })}
            onPickProduction={isWholesale ? undefined : pickProduction}
          />
        )}
      </div>
    );
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-3xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PackageCheck className="w-5 h-5 text-indigo-500" /> Process 8-pack &amp; wholesale orders
          </DialogTitle>
          {/* The long explanation went (Graeme, 1 Dec 2026: "I'm never going
              to read it"); screen readers still get one line. */}
          <DialogDescription className="sr-only">Pick when to make and deliver each order, then Process.</DialogDescription>
        </DialogHeader>

        {data.blackoutsChecked === false && (
          <p className="rounded-lg border border-amber-400 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm font-medium text-amber-900 dark:text-amber-100">
            The website's delivery calendar couldn't be read just now, so blackout days aren't left out of the days below. Check the day is open on the website before you process an order.
          </p>
        )}

        <div className="space-y-5">
          {eightPackOrders.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center gap-3 pb-2 border-b-2 border-indigo-200 dark:border-indigo-800">
                <PackageCheck className="w-7 h-7 text-indigo-500 flex-shrink-0" />
                <h3 className="text-2xl font-bold text-indigo-700 dark:text-indigo-300">
                  {eightPackOrders.length} 8-pack bag order{eightPackOrders.length === 1 ? "" : "s"}
                </h3>
              </div>
              <div className="space-y-3">{eightPackOrders.map(renderCard)}</div>
            </section>
          )}

          {wholesaleOrders.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center gap-3 pb-2 border-b-2 border-teal-200 dark:border-teal-800">
                <Store className="w-7 h-7 text-teal-600 dark:text-teal-400 flex-shrink-0" />
                <h3 className="text-2xl font-bold text-teal-700 dark:text-teal-300">
                  {wholesaleOrders.length} wholesale 2-pack order{wholesaleOrders.length === 1 ? "" : "s"}
                </h3>
              </div>
              <div className="space-y-3">{wholesaleOrders.map(renderCard)}</div>
            </section>
          )}
        </div>

        {readyCount > 1 && (
          <div className="flex justify-end pt-2 border-t border-border">
            <button
              onClick={processAllReady}
              disabled={processing !== null}
              className="flex items-center gap-1.5 text-sm px-4 py-2 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 disabled:opacity-50"
            >
              {processing !== null ? <Loader2 className="w-4 h-4 animate-spin" /> : <PackageCheck className="w-4 h-4" />}
              Process all ready ({readyCount})
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
