import { cloneElement, Fragment, useState, useMemo, useRef, useCallback, useEffect } from "react";
import { useFounderArea } from "@/hooks/use-founder-area";
import { TodayNcRoas } from "@/components/ad-efficiency/today-nc-roas";
import { useSpendSources } from "@/components/ad-efficiency/api";
import { Redirect } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/page-header";
import { FounderNav } from "@/components/founder-nav";
import { Skeleton } from "@/components/ui/skeleton";
import { useRefreshSpin } from "@/hooks/use-refresh-spin";
import { format, startOfMonth, getDaysInMonth, formatDistanceToNow } from "date-fns";
import { monthForecast } from "@workspace/revenue-targets";
import {
  TrendingUp,
  Calendar,
  BarChart2,
  Calculator,
  ChefHat,
  RefreshCw,
  ChevronDown,
  ShoppingBag,
  Repeat,
  UserPlus,
  Package,
  AlertCircle,
  Tag,
  Check,
  Megaphone,
  Pencil,
  Percent,
} from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  addDays,
  customWindow,
  DEFAULT_PERIOD,
  periodWindow,
  windowRoas,
  type PeriodPresetId,
  type PeriodWindow,
  type RoasResult,
} from "@/lib/roas";
import { revenueForTags } from "@/lib/order-type-totals";
import { describePeriod, openingPeriod, PeriodPicker } from "@/components/period-picker";
import { SalesTrendPanel, TrendChip } from "@/components/sales-trend-panel";
import { TodaySalesLine } from "@/components/today-sales-line";
import { DispatchOrdersPanel } from "@/components/dispatch-orders-panel";
import type { TrendMetricId } from "@/lib/sales-trend-view";
import { TargetsProgress } from "@/components/revenue-targets/targets-progress";
import { OrderMarginTile } from "@/components/founder/order-margin-tile";
import { EditTargetsButton } from "@/components/revenue-targets/edit-targets-dialog";
import { AdEfficiencyRow } from "@/components/ad-efficiency/ad-efficiency-row";
import { NewVsReturningCard } from "@/components/new-vs-returning-card";
import { EmailRevenueCard } from "@/components/email-revenue-card";
import { KpiGradeStrip, type KpiGradeStripProps } from "@/components/numbers-benchmarks/kpi-grade-strip";
import { useDayPace } from "@/components/numbers-benchmarks/api";
import { useSalesTrend } from "@/hooks/use-sales-trend";
import { benchmarkDays, dayForecast, londonHoursGone, shareOfDayDone, type KpiId } from "@/lib/numbers-benchmarks";
import { PeriodChange, previousCaption, usePreviousPeriod } from "@/components/period-change";
import { completeSpend } from "@/lib/period-compare";
import { useEmailRevenue } from "@/components/email-revenue-card";
import { ShopifyOrderNumber } from "@/components/shopify-order-link";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

const CUSTOMER_TYPES = [
  { id: "newCustomer", tag: "new-customer", label: "New Customers", icon: UserPlus, color: "text-blue-500", bg: "bg-blue-500/10" },
  { id: "recurringSub", tag: "Subscription Recurring Order", label: "Recurring Subscriptions", icon: Repeat, color: "text-violet-500", bg: "bg-violet-500/10" },
  { id: "newSub", tag: "Subscription New Order", label: "New Subscriptions", icon: ShoppingBag, color: "text-emerald-500", bg: "bg-emerald-500/10" },
  { id: "wholesale", tag: "wholesale", label: "Wholesale", icon: Package, color: "text-amber-500", bg: "bg-amber-500/10" },
] as const;

type CustomerTypeId = (typeof CUSTOMER_TYPES)[number]["id"];

function customerType(id: CustomerTypeId): (typeof CUSTOMER_TYPES)[number] {
  const found = CUSTOMER_TYPES.find((t) => t.id === id);
  if (!found) throw new Error(`Unknown customer type: ${id}`);
  return found;
}

/** The two tags that together make up "subscription revenue". Named here
 *  once so the tile and any future use can't drift apart. */
const SUBSCRIPTION_TAGS = [customerType("recurringSub").tag, customerType("newSub").tag] as const;

// Wholesale has no tile of its own (Graeme, 2026-09-18 — "not interested in
// it for now"), but it stays in CUSTOMER_TYPES: it is still fetched, still
// counted, and still reachable as a tab in the order breakdown, so putting
// the tile back is a one-line change rather than a re-import.

function formatGBP(amount: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function getDefaultDateRange(): { from: string; to: string } {
  const today = new Date();
  const from = format(startOfMonth(today), "yyyy-MM-dd");
  const to = format(today, "yyyy-MM-dd");
  return { from, to };
}

async function fetchSalesSummary(from: string, to: string) {
  const res = await fetch(
    `${BASE}/api/shopify/sales-summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    { credentials: "include" },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<{
    from: string;
    to: string;
    totalRevenue: number;
    orderCount: number;
    /** Orders with revenue above £0 — AOV's divisor (£0 resends left out). */
    paidOrderCount: number;
    /** totalRevenue ÷ paidOrderCount; null with no paid orders. */
    aov: number | null;
    dayCount: number;
    averageDailyRevenue: number;
    estimatedMonthlyRevenue: number;
    todayRevenue: number;
    todayOrderCount: number;
    todayPaidOrderCount: number;
    todayAov: number | null;
    /** Today's orders tagged "new-customer" — a subset of todayRevenue /
     *  todayOrderCount, by the same rules (lib/order-revenue.ts). */
    todayNewCustomerRevenue: number;
    todayNewCustomerOrderCount: number;
    /** 0–100 unrounded; null with no revenue / no orders yet today. */
    todayNewCustomerRevenueSharePercent: number | null;
    todayNewCustomerOrderSharePercent: number | null;
  }>;
}

/** The New customers today tile's small line: "34% of today's sales · 28% of orders". */
function newCustomerShareLine(revenueShare: number | null, orderShare: number | null): string | undefined {
  if (revenueShare == null && orderShare == null) return undefined;
  const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v)}%`);
  return `${pct(revenueShare)} of today's sales · ${pct(orderShare)} of orders`;
}

/** The AOV tiles' sub-line: what the figure is divided out of. */
function aovSub(revenue: number, paidOrders: number, none: string): string {
  if (paidOrders <= 0) return none;
  return `${formatGBP(revenue)} ÷ ${paidOrders} paid order${paidOrders !== 1 ? "s" : ""}`;
}

async function fetchConversion(from: string, to: string) {
  const res = await fetch(
    `${BASE}/api/shopify/conversion?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    { credentials: "include" },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<{
    from: string;
    to: string;
    sessions: number | null;
    orderCount: number | null;
    conversionRate: number | null;
  }>;
}

/** Every recorded day of ad spend across a span. Days with nothing recorded
 *  are ABSENT from `days` — not returned as zero — so the rolling ROAS can
 *  tell "we spent nothing" from "nobody has told us yet". */
async function fetchAdSpendRange(from: string, to: string) {
  const res = await fetch(
    `${BASE}/api/founder-focus/ad-spend/range?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    { credentials: "include" },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<{
    from: string;
    to: string;
    days: Array<{
      date: string;
      /** The day's total: Meta + Google Ads. Null when a channel is missing. */
      amount: number | null;
      /** The Meta channel's source — what the pencil edits. */
      source: "manual" | "meta" | null;
      syncedAt: string | null;
      meta?: number | null;
      google?: number | null;
      missing?: "meta" | "google" | null;
    }>;
    google?: { firstDate: string | null };
  }>;
}

interface MetaSyncRecord {
  ok: boolean;
  ranAt: string;
  message: string;
  error: string | null;
  inserted: number;
  updated: number;
  skippedManual: number;
  timezone: { aligned: boolean; warning: string | null } | null;
}

/** Whether the Meta ad account is wired up, and what the last sync did.
 *  Always 200 — "not connected" is a state to show, not an error. */
async function fetchMetaStatus() {
  const res = await fetch(`${BASE}/api/meta-ads/status`, { credentials: "include" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<{
    connected: boolean;
    accountId: string | null;
    message: string | null;
    reportingTimezone: string;
    lastSync: MetaSyncRecord | null;
  }>;
}

async function refreshFromMeta() {
  const res = await fetch(`${BASE}/api/meta-ads/refresh`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<MetaSyncRecord & { connected: boolean }>;
}

async function saveAdSpend(date: string, amount: number | null) {
  const res = await fetch(`${BASE}/api/founder-focus/ad-spend`, {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date, amount }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<{ date: string; amount: number | null }>;
}

async function fetchOrdersByType(from: string, to: string) {
  const res = await fetch(
    `${BASE}/api/shopify/orders-by-type?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    { credentials: "include" },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<{
    from: string;
    to: string;
    groups: Array<{
      tag: string;
      count: number;
      orders: Array<{
        id: number;
        orderNumber: string;
        customerName: string;
        date: string;
        total: number;
        fulfillmentStatus: string;
      }>;
    }>;
  }>;
}

/** A panel's coloured title bar, given the title the tile was handed. */
type GradeBar = React.ReactElement<KpiGradeStripProps>;
const titled = (grade: GradeBar, title: string, qualifier?: string) => cloneElement(grade, { title, qualifier });

/** A tile's trend graph switch: open state and how to flip it. */
interface TrendToggle {
  open: boolean;
  onToggle: () => void;
}

/**
 * The outer shell of a tile. With a trend toggle the whole tile becomes the
 * button that opens its graph (a big target for an iPad thumb), with the
 * "Trend" chip showing that it can; without one it's the plain panel it was.
 */
/** The Trend button on its own line at the foot of a tile, so it never
 *  squeezes the title or figure above it (Graeme, 2026-09-26). mt-auto keeps
 *  the buttons level across tiles of different heights in the same row. */
function TrendFooter({ trend }: { trend?: TrendToggle }) {
  if (!trend) return null;
  return (
    <div className="mt-auto pt-1">
      <TrendChip open={trend.open} />
    </div>
  );
}

function TileShell({ trend, className, children }: { trend?: TrendToggle; className: string; children: React.ReactNode }) {
  if (!trend) return <div className={className}>{children}</div>;
  return (
    <button
      type="button"
      onClick={trend.onToggle}
      aria-expanded={trend.open}
      className={`${className} text-left w-full hover-lift transition-all cursor-pointer ${trend.open ? "ring-2 ring-primary" : "ring-0"}`}
    >
      {children}
    </button>
  );
}

/**
 * One ROAS figure, in the same shape as the other tiles in the block.
 *
 * The whole point of this component is the unavailable branch. It shows an
 * em-dash and the reason, never a 0% — "the ads made nothing" and "nobody
 * has told us what we spent" look identical as a number and could not be
 * further apart as a decision.
 */
function RoasTile({
  title,
  result,
  loading,
  windowLabel,
  trend,
  grade,
  change,
}: {
  grade: GradeBar;
  /** Up or down on the previous period (PeriodChange). */
  change?: React.ReactNode;
  title: string;
  result: RoasResult;
  loading?: boolean;
  /** e.g. "11 Sep – 17 Sep", shown so the window is never in doubt. */
  windowLabel?: string;
  trend?: TrendToggle;
}) {
  return (
    <TileShell trend={trend} className="glass-panel p-5 rounded-2xl overflow-hidden flex flex-col gap-3">
      <div className="-mx-5 -mt-5 mb-1">{titled(grade, title)}</div>
      <div className="flex items-center gap-4">
      <div className="flex-1 min-w-0">
        {loading ? (
          <Skeleton className="h-7 w-16 mt-1" />
        ) : result.available ? (
          <>
            <div className="flex items-baseline gap-2 flex-wrap">
              <p className="text-2xl font-display font-bold">{result.percent}%</p>
              {change}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5 truncate">
              {formatGBP(result.revenue)} ÷ {formatGBP(result.spend)} spend
            </p>
          </>
        ) : (
          <>
            <p className="text-2xl font-display font-bold text-muted-foreground">—</p>
            <p className="text-xs text-muted-foreground mt-0.5 truncate" title={result.reason}>
              {result.reason}
            </p>
          </>
        )}
        {windowLabel && <p className="text-xs text-muted-foreground/70 mt-0.5 truncate">{windowLabel}</p>}
      </div>
      </div>
      <TrendFooter trend={trend} />
    </TileShell>
  );
}

/**
 * A money figure for the selected period, in the same shape as the tiles
 * around it. `null` means the orders haven't loaded — shown as a dash, not
 * as £0.00, for the same reason the ROAS tile refuses to print a 0%.
 */
function MoneyTile({
  title,
  value,
  sub,
  loading,
  trend,
  grade,
  change,
}: {
  grade: GradeBar;
  change?: React.ReactNode;
  title: string;
  value: number | null;
  sub?: string;
  loading?: boolean;
  trend?: TrendToggle;
}) {
  return (
    <TileShell trend={trend} className="glass-panel p-5 rounded-2xl overflow-hidden flex flex-col gap-3">
      <div className="-mx-5 -mt-5 mb-1">{titled(grade, title)}</div>
      <div className="flex items-center gap-4">
      <div className="flex-1 min-w-0">
        {loading ? (
          <Skeleton className="h-7 w-20 mt-1" />
        ) : (
          <>
            <div className="flex items-baseline gap-2 flex-wrap">
              <p className={`text-2xl font-display font-bold ${value == null ? "text-muted-foreground" : ""}`}>
                {value == null ? "—" : formatGBP(value)}
              </p>
              {value != null && change}
            </div>
            {sub && <p className="text-xs text-muted-foreground mt-0.5 truncate">{sub}</p>}
          </>
        )}
      </div>
      </div>
      <TrendFooter trend={trend} />
    </TileShell>
  );
}

function KpiCard({
  title,
  qualifier,
  value,
  sub,
  loading,
  error,
  trend,
  extra,
  belowValue,
  className,
  grade,
  change,
}: {
  /** The coloured title bar. */
  grade: GradeBar;
  /** Up or down on the previous period (PeriodChange), beside the figure. */
  change?: React.ReactNode;
  title: string;
  /** Small grey words under the title that pin down what it means, e.g.
   *  "Sales this month" under "Average Daily". */
  qualifier?: string;
  /** More below the figure (e.g. progress against the monthly targets). */
  extra?: React.ReactNode;
  /** A second figure straight under the main one, as big (e.g. today's
   *  new-customer ROAS under the new-customer sales). */
  belowValue?: React.ReactNode;
  /** Extra grid classes, e.g. a wider tile. */
  className?: string;
  value: string;
  sub?: string;
  loading?: boolean;
  error?: boolean;
  trend?: TrendToggle;
}) {
  return (
    <TileShell trend={trend} className={`glass-panel p-5 rounded-2xl overflow-hidden flex flex-col gap-3 ${className ?? ""}`}>
      <div className="-mx-5 -mt-5 mb-1">{titled(grade, title, qualifier)}</div>
      {loading ? (
        <Skeleton className="h-9 w-40" />
      ) : error ? (
        <p className="text-destructive text-sm flex items-center gap-1">
          <AlertCircle className="w-4 h-4" /> Error
        </p>
      ) : (
        <>
          <div className="flex items-baseline gap-2 flex-wrap">
            <p className="text-3xl font-display font-bold">{value}</p>
            {change}
          </div>
          {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
          {belowValue}
          {extra}
        </>
      )}
      <TrendFooter trend={trend} />
    </TileShell>
  );
}

function FulfillmentBadge({ status }: { status: string }) {
  const s = status.toLowerCase();
  if (s === "fulfilled") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
        Fulfilled
      </span>
    );
  }
  if (s === "partial") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400">
        Partial
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground">
      Unfulfilled
    </span>
  );
}

function OrderTable({
  orders,
}: {
  orders: Array<{
    id: number;
    orderNumber: string;
    customerName: string;
    date: string;
    total: number;
    fulfillmentStatus: string;
  }>;
}) {
  if (orders.length === 0) {
    return (
      <div className="py-12 text-center text-muted-foreground text-sm">
        No orders in this period.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className="text-left py-3 px-4 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
              Order
            </th>
            <th className="text-left py-3 px-4 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
              Customer
            </th>
            <th className="text-left py-3 px-4 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
              Date
            </th>
            <th className="text-right py-3 px-4 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
              Total
            </th>
            <th className="text-right py-3 px-4 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
              Status
            </th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr
              key={order.id}
              className="border-b border-border/50 hover:bg-secondary/30 transition-colors"
            >
              <td className="py-3 px-4 font-medium text-primary"><ShopifyOrderNumber orderId={order.id} name={order.orderNumber} /></td>
              <td className="py-3 px-4">{order.customerName}</td>
              <td className="py-3 px-4 text-muted-foreground">
                {format(new Date(order.date + "T00:00:00"), "d MMM yyyy")}
              </td>
              <td className="py-3 px-4 text-right font-medium tabular-nums">
                {formatGBP(order.total)}
              </td>
              <td className="py-3 px-4 text-right">
                <FulfillmentBadge status={order.fulfillmentStatus} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OrderTypeCard({
  type,
  count,
  dayCount,
  isActive,
  onClick,
  loading,
  trend,
  grade,
  change,
}: {
  grade: GradeBar;
  change?: React.ReactNode;
  type: (typeof CUSTOMER_TYPES)[number];
  count: number;
  dayCount: number;
  isActive: boolean;
  onClick: () => void;
  loading?: boolean;
  /** The count's graph, on its own chip — tapping the tile still opens the orders. */
  trend?: TrendToggle;
}) {
  const { label } = type;
  const dailyAvg = dayCount > 1 ? (count / dayCount).toFixed(1) : null;
  return (
    <div
      className={`glass-panel rounded-2xl overflow-hidden flex flex-col w-full hover-lift transition-all
        ${isActive || trend?.open ? "ring-2 ring-primary" : "ring-0"}`}
    >
    {titled(grade, label)}
    <button
      onClick={onClick}
      aria-expanded={isActive}
      className="p-5 pb-3 w-full min-w-0 flex items-center gap-4 text-left cursor-pointer"
    >
      <div className="flex-1 min-w-0">
        {loading ? (
          <Skeleton className="h-7 w-12 mt-1" />
        ) : (
          <>
            <div className="flex items-baseline gap-2 flex-wrap">
              <p className="text-2xl font-display font-bold">{count}</p>
              {change}
            </div>
            {dailyAvg !== null && (
              <p className="text-xs text-muted-foreground mt-0.5">Daily avg: {dailyAvg}</p>
            )}
          </>
        )}
      </div>
      <ChevronDown
        className={`w-4 h-4 text-muted-foreground transition-transform shrink-0 ${isActive ? "rotate-180" : ""}`}
      />
    </button>
    {trend && (
      <div className="px-5 pb-4 mt-auto">
        <TrendChip open={trend.open} onClick={trend.onToggle} />
      </div>
    )}
    </div>
  );
}

export default function FounderView() {
  // The founder, or someone he granted Business Numbers (founder.numbers).
  // Anyone else goes to the first Business tab they CAN open, or home.
  // EVERYTHING shown on Numbers is for whoever passes this door (Graeme,
  // 27 Nov 2026) — a new panel's API takes requireFounderArea("founder.numbers"),
  // never requireFounder. Only writes (targets, benchmarks) stay the founder's.
  const { ready, canNumbers, home } = useFounderArea();

  if (!ready) return null;
  if (!canNumbers) return <Redirect to={home ?? "/"} />;

  return <FounderDashboard />;
}

function sectionHeading(text: string) {
  return (
    <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-4">
      {text}
    </h2>
  );
}

function FounderDashboard() {
  const founderRefresh = useRefreshSpin();
  const today = new Date();
  const todayStr = format(today, "yyyy-MM-dd");
  // Today's ad spend so far: New customers today's target is this × the
  // ROAS target (2 Dec 2026). Same query as the ROAS line under the figure.
  const todaySpend = useSpendSources(todayStr, todayStr).data?.days.find(d => d.date === todayStr)?.amount ?? null;
  const monthStart = format(startOfMonth(today), "yyyy-MM-dd");

  // ── Fixed date range: always this month → today ──────────────────────────
  const {
    data: monthSummary,
    isLoading: monthLoading,
    isFetching: monthFetching,
    error: monthError,
    refetch: refetchMonth,
    dataUpdatedAt: monthUpdatedAt,
  } = useQuery({
    queryKey: ["founder-month-summary", monthStart, todayStr],
    queryFn: () => fetchSalesSummary(monthStart, todayStr),
    staleTime: 5 * 60 * 1000,
  });

  // ── Period state — ONE selection drives every tile below ─────────────────
  // Yesterday is the default: it is the most recent period that has actually
  // finished, so it is the first honest read of the day. Today is offered
  // next to it, clearly labelled as still running.
  // The same on a phone (Graeme, 3 Dec 2026).
  const [periodId, setPeriodId] = useState<PeriodPresetId | "custom">(() => openingPeriod(DEFAULT_PERIOD));
  const [customFrom, setCustomFrom] = useState(() => periodWindow(openingPeriod(DEFAULT_PERIOD), new Date()).from);
  const [customTo, setCustomTo] = useState(() => periodWindow(openingPeriod(DEFAULT_PERIOD), new Date()).to);

  const period = useMemo(
    () => (periodId === "custom" ? customWindow(customFrom, customTo, today) : periodWindow(periodId, today)),
    // todayStr, not `today`: a new Date() every render would rebuild this
    // constantly, but the window only moves when the London day does.
    [periodId, customFrom, customTo, todayStr],
  );
  const from = period.from;
  const to = period.to;

  // Benchmarks (Graeme, 5 Nov 2026): the running day counts as the share of a
  // normal day that's usually done by now.
  const { data: dayPace } = useDayPace();
  const hoursGone = londonHoursGone(today);
  const dayShare = (kpi: KpiId) => shareOfDayDone(dayPace?.[kpi], hoursGone);
  // Month-end forecast: today counts at where its pace says it will finish
  // (the Today's Sales tile's forecast) when that beats the finished days'
  // average, else at taken-so-far plus the average for the rest of the day —
  // so it moves with today's sales (Graeme, 29 Nov + 2 Dec 2026). One rule
  // with the server (@workspace/revenue-targets monthForecast).
  const monthEnd = monthSummary ? monthForecast({
    monthToDate: monthSummary.totalRevenue,
    todaySoFar: monthSummary.todayRevenue,
    dayCount: monthSummary.dayCount,
    daysInMonth: getDaysInMonth(today),
    todayEnd: dayForecast(monthSummary.todayRevenue, dayShare("sales")),
  }) : null;
  const forecastMonth = monthEnd?.estimatedMonthlyRevenue;
  const todayWindow = useMemo(() => periodWindow("today", today), [todayStr]);
  const periodDays = (kpi: KpiId) => benchmarkDays(period, dayShare(kpi));
  const { data: periodTrendData } = useSalesTrend(from, to, null, !period.empty);

  // ── Up or down on the previous period (Graeme, 30 Nov 2026) ──────────────
  // Like Shopify: the same length straight before, months by the calendar,
  // and a running period against the previous one at the same time of day
  // (lib/period-compare.ts). Both sides from the trend read, so they're
  // counted by the same rules.
  const prevPeriod = usePreviousPeriod(period, hoursGone);
  const curFig = periodTrendData?.totals;
  const prevFig = prevPeriod.figures;
  const vsPrev = (
    current: number | null | undefined,
    previous: number | null | undefined,
    fmt: (v: number) => string = formatGBP,
    caption = prevPeriod.caption,
  ) => <PeriodChange current={current} previous={previous} caption={caption} formatValue={fmt} />;
  const fmtCount = (v: number) => (Math.round(v * 10) / 10).toLocaleString("en-GB");
  const fmtPercent = (v: number) => `${Math.round(v)}%`;
  // At a Glance: today against yesterday at this time; the month so far
  // against the same days of last month at this time; the forecast against
  // last month's whole total.
  const prevToday = usePreviousPeriod(todayWindow, hoursGone);
  const { data: todayTrend } = useSalesTrend(todayWindow.from, todayWindow.to, null);
  const monthWindow = useMemo(() => periodWindow("monthToDate", today), [todayStr]);
  const prevMonth = usePreviousPeriod(monthWindow, hoursGone);
  const { data: monthTrend } = useSalesTrend(monthWindow.from, monthWindow.to, null);
  const lastMonthWindow = useMemo(() => periodWindow("lastMonth", today), [todayStr]);
  const { data: lastMonthTrend } = useSalesTrend(lastMonthWindow.from, lastMonthWindow.to, null);
  const lastMonthName = format(new Date(`${lastMonthWindow.from}T12:00:00`), "MMMM");

  function applyPreset(id: PeriodPresetId) {
    const win = periodWindow(id, new Date());
    setCustomFrom(win.from);
    setCustomTo(win.to);
    setPeriodId(id);
  }

  function handleManualDateChange(field: "from" | "to", val: string) {
    if (field === "from") setCustomFrom(val);
    else setCustomTo(val);
    setPeriodId("custom");
  }

  // ── Period queries — all four keyed on the SAME window ───────────────────
  // There used to be two sets of these: one pinned to yesterday for the
  // "Yesterday's Order Analysis" block and one driven by the picker, saying
  // much the same thing twice (Graeme, 2026-09-18). One window now feeds
  // every tile. An empty period (month-to-date on the 1st) fetches nothing.
  const periodEnabled = !period.empty;

  const {
    data: periodSummary,
    isLoading: periodLoading,
    isFetching: periodFetching,
    error: periodError,
    refetch: refetchPeriod,
    dataUpdatedAt: periodUpdatedAt,
  } = useQuery({
    queryKey: ["founder-period-summary", from, to],
    queryFn: () => fetchSalesSummary(from, to),
    staleTime: 5 * 60 * 1000,
    enabled: periodEnabled,
  });

  const {
    data: orderTypes,
    isLoading: orderTypesLoading,
    isFetching: orderTypesFetching,
    error: orderTypesError,
    refetch: refetchOrderTypes,
    dataUpdatedAt: orderTypesUpdatedAt,
  } = useQuery({
    queryKey: ["founder-orders-by-type", from, to],
    queryFn: () => fetchOrdersByType(from, to),
    staleTime: 5 * 60 * 1000,
    enabled: periodEnabled,
  });

  // Storefront conversion (sessions → orders) via ShopifyQL, over the same
  // period. conversionRate = orderCount / sessions, matching what Shopify
  // Admin's online-store conversion report shows.
  const {
    data: periodConversion,
    isLoading: conversionLoading,
    isFetching: conversionFetching,
    error: conversionError,
    refetch: refetchConversion,
    dataUpdatedAt: conversionUpdatedAt,
  } = useQuery({
    queryKey: ["founder-conversion", from, to],
    queryFn: () => fetchConversion(from, to),
    staleTime: 5 * 60 * 1000,
    enabled: periodEnabled,
  });
  // The previous period's conversion. Shopify's sessions come by the day, so
  // a running period is set against the previous period's whole days — fine
  // for a rate, and the caption says so.
  const prevWin = prevPeriod.window;
  const { data: prevConversion } = useQuery({
    queryKey: ["founder-conversion", prevWin?.from, prevWin?.to],
    queryFn: () => fetchConversion(prevWin!.from, prevWin!.to),
    staleTime: 5 * 60 * 1000,
    enabled: periodEnabled && !!prevWin,
  });
  const conversionCaption = previousCaption(prevWin ? { ...prevWin, cutAtHour: null } : null);
  // Klaviyo's email revenue is by the day too, so it gets no arrow while
  // the period is still running.
  const { data: prevEmail } = useEmailRevenue(prevWin?.from ?? "", prevWin?.to ?? "", periodEnabled && !!prevWin && prevWin.cutAtHour == null);

  // Ad spend for every day of the period. Days with nothing recorded are
  // absent rather than zero, which is what lets the ROAS tile tell "we spent
  // nothing" from "nobody has told us yet".
  const {
    data: periodSpend,
    isLoading: adSpendLoading,
    isFetching: adSpendFetching,
    refetch: refetchAdSpend,
  } = useQuery({
    queryKey: ["founder-ad-spend-range", from, to],
    queryFn: () => fetchAdSpendRange(from, to),
    staleTime: 5 * 60 * 1000,
    enabled: periodEnabled,
  });

  // ── Ad spend for the period ──────────────────────────────────────────────
  const spendRows = useMemo(() => periodSpend?.days ?? [], [periodSpend]);
  const spendByDate = useMemo(() => {
    const m = new Map<string, (typeof spendRows)[number]>();
    for (const row of spendRows) if (row.amount != null) m.set(row.date, row);
    return m;
  }, [spendRows]);
  const recordedDays = useMemo(
    () => period.days.filter((d) => spendByDate.has(d)).length,
    [period, spendByDate],
  );
  const missingSpendDays = period.dayCount - recordedDays;
  /** Total of the days we actually have. null when we have none, so the tile
   *  shows "Set…" rather than a £0.00 that would read as "we spent nothing". */
  const periodSpendTotal = useMemo(() => {
    if (recordedDays === 0) return null;
    return period.days.reduce((sum, d) => sum + (spendByDate.get(d)?.amount ?? 0), 0);
  }, [period, spendByDate, recordedDays]);

  // Typing a figure only makes sense for one day at a time, so the pencil
  // appears only on a single-day period. Multi-day periods are read-only —
  // pick Yesterday (or a single custom day) to correct a figure.
  const editableDay = period.dayCount === 1 ? period.days[0] : null;
  const editableRow = editableDay ? spendRows.find((r) => r.date === editableDay) ?? null : null;

  const [editingSpend, setEditingSpend] = useState(false);
  const [spendInput, setSpendInput] = useState("");
  const adSpendMutation = useMutation({
    mutationFn: (amount: number | null) => {
      if (!editableDay) throw new Error("Pick a single day to edit its ad spend");
      return saveAdSpend(editableDay, amount);
    },
    onSuccess: () => { setEditingSpend(false); refetchAdSpend(); },
  });

  // Is Meta connected? Until the credentials exist in Railway this stays
  // false and the panel says so — it must never show a £0, which would read
  // as "we spent nothing" rather than "nobody has told us yet".
  const { data: metaStatus, refetch: refetchMetaStatus } = useQuery({
    queryKey: ["meta-ads-status"],
    queryFn: fetchMetaStatus,
    staleTime: 5 * 60 * 1000,
  });
  const metaQueryClient = useQueryClient();
  const metaRefresh = useMutation({
    mutationFn: refreshFromMeta,
    // A sync writes several days at once, so the whole period is stale —
    // including the New customers today tile's ROAS, which reads its spend
    // through the ad-efficiency queries.
    onSuccess: () => {
      refetchAdSpend();
      refetchMetaStatus();
      for (const key of ["ad-efficiency-spend-sources", "founder-ad-spend-range", "founder-numbers-trend"]) {
        void metaQueryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  // Pull the latest spend from Meta as the page opens (Graeme, 13 Nov 2026:
  // "I always have to refresh it … so I don't have to keep clicking the
  // button"). Once per visit, only when Meta is connected.
  const autoMetaRefreshed = useRef(false);
  useEffect(() => {
    if (autoMetaRefreshed.current || !metaStatus?.connected) return;
    autoMetaRefreshed.current = true;
    metaRefresh.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metaStatus?.connected]);
  const lastSync = metaRefresh.data ?? metaStatus?.lastSync ?? null;

  // The one line under the Ad Spend figure. Every branch has to be true
  // without a number to lean on — "not connected" and "sync failed" are
  // real states, and saying nothing would leave a stale figure looking live.
  const metaSpendNote = useMemo((): { text: string; title?: string; warning?: string | null } => {
    if (metaRefresh.isPending) return { text: "Refreshing from Meta…" };
    if (metaRefresh.isError) {
      return { text: "Tap the arrows to try Meta again", warning: "Couldn't reach Meta just now — the figure shown is the last one we had." };
    }
    if (!metaStatus) return { text: "Typed in by hand" };
    if (!metaStatus.connected) {
      return {
        text: "Not connected to Meta yet — typed in by hand",
        title: metaStatus.message ?? undefined,
      };
    }
    const warning = lastSync?.ok === false
      ? "Last sync with Meta failed, so this may be out of date."
      : lastSync?.timezone && !lastSync.timezone.aligned
        ? lastSync.timezone.warning
        : null;

    // One day: say exactly where that day's figure came from. The total
    // includes Google Ads when its script has sent the day; the pencil only
    // ever edits the Meta part.
    if (editableDay) {
      const googleNote = editableRow?.google != null
        ? ` + Google Ads ${formatGBP(editableRow.google)}`
        : "";
      const googleWarning = editableRow?.missing === "google"
        ? "No Google Ads figure for this day yet, so the total isn't complete."
        : null;
      if (editableRow?.source === "manual") {
        return {
          text: `${googleNote ? `Meta ${formatGBP(editableRow.meta ?? 0)} typed in by you` : "Typed in by you — Meta won't overwrite it"}${googleNote}`,
          warning: googleWarning ?? warning,
        };
      }
      if (editableRow?.source === "meta") {
        const when = editableRow.syncedAt
          ? `${formatDistanceToNow(new Date(editableRow.syncedAt))} ago`
          : "just now";
        return { text: `From Meta, ${when}${googleNote}`, title: lastSync?.message, warning: googleWarning ?? warning };
      }
      return { text: `No figure from Meta for this day yet${googleNote}`, warning };
    }

    // Several days: how much of the period we actually have, and how it got
    // here. A total over four of seven days must never look like a week.
    if (recordedDays === 0) {
      return { text: `No ad spend recorded for these ${period.dayCount} days`, warning };
    }
    const typed = period.days.filter((d) => spendByDate.get(d)?.source === "manual").length;
    const withGoogle = period.days.some((d) => spendByDate.get(d)?.google != null) ? " + Google Ads" : "";
    const provenance = (typed === 0
      ? "all from Meta"
      : typed === recordedDays
        ? "all typed in by you"
        : `${typed} typed in by you`) + withGoogle;
    return {
      text: `${recordedDays} of ${period.dayCount} days recorded · ${provenance}`,
      warning: missingSpendDays > 0
        ? `${missingSpendDays} day${missingSpendDays === 1 ? "" : "s"} in this period have no spend figure, so this total is only part of the story.`
        : warning,
    };
  }, [metaRefresh.isPending, metaRefresh.isError, metaStatus, lastSync, editableDay, editableRow, recordedDays, missingSpendDays, period, spendByDate]);

  function submitAdSpend() {
    const trimmed = spendInput.trim();
    if (trimmed === "") { adSpendMutation.mutate(null); return; }
    const n = Number(trimmed.replace(/[£,\s]/g, ""));
    if (Number.isFinite(n) && n >= 0) adSpendMutation.mutate(Math.round(n * 100) / 100);
  }

  // ── Order breakdown expand ────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [expandedPanel, setExpandedPanel] = useState(false);

  function handleTypeClick(tag: string) {
    if (activeTab === tag && expandedPanel) setExpandedPanel(false);
    else { setActiveTab(tag); setExpandedPanel(true); }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const queryClient = useQueryClient();
  const isAnyFetching = monthFetching || periodFetching || orderTypesFetching || conversionFetching || adSpendFetching;
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const latestDataUpdate = useMemo(() => {
    const timestamps = [monthUpdatedAt, periodUpdatedAt, orderTypesUpdatedAt, conversionUpdatedAt].filter(Boolean);
    return timestamps.length > 0 ? new Date(Math.max(...timestamps)) : null;
  }, [monthUpdatedAt, periodUpdatedAt, orderTypesUpdatedAt, conversionUpdatedAt]);

  const handleRefresh = useCallback(async () => {
    await Promise.all([
      refetchMonth(),
      refetchPeriod(),
      refetchOrderTypes(),
      refetchConversion(),
      refetchAdSpend(),
      queryClient.invalidateQueries({ queryKey: ["pnl-tracker-predict"] }),
      // The At a Glance ROAS cards read the daily trend series + spend sources.
      queryClient.invalidateQueries({ queryKey: ["founder-numbers-trend"] }),
      queryClient.invalidateQueries({ queryKey: ["ad-efficiency-spend-sources"] }),
    ]);
  }, [refetchMonth, refetchPeriod, refetchOrderTypes, refetchConversion, refetchAdSpend, queryClient]);

  function getGroupCount(tag: string) {
    return orderTypes?.groups.find((g) => g.tag === tag)?.count ?? 0;
  }
  function getGroupOrders(tag: string) {
    return orderTypes?.groups.find((g) => g.tag === tag)?.orders ?? [];
  }

  // ── Period revenue and ROAS ───────────────────────────────────────────────
  // All of it from the one orders-by-type read for the selected period.
  // revenueForTags dedupes by order id, so the combined subscription figure
  // can't double-count an order that carries both subscription tags.
  const newCustomerRevenue = useMemo(
    () => revenueForTags(orderTypes?.groups, [customerType("newCustomer").tag]),
    [orderTypes],
  );
  const subscriptionRevenue = useMemo(
    () => revenueForTags(orderTypes?.groups, SUBSCRIPTION_TAGS),
    [orderTypes],
  );

  const periodRoas = useMemo(
    () => windowRoas({ window: period, revenue: newCustomerRevenue, spendDays: spendRows }),
    [period, newCustomerRevenue, spendRows],
  );
  const roasLoading = orderTypesLoading || adSpendLoading;

  // ── Trend graphs ──────────────────────────────────────────────────────────
  // Graeme, 2026-09-25: a line graph behind each tile "so I can see visually
  // what I've done over that period". One graph open per section. It is a
  // full-width item INSIDE the tiles' grid, placed straight after its own
  // tile, and the grids pack densely: on a phone (one column) the graph
  // opens right under the tile tapped instead of below every tile, and on
  // wider screens the rest of the row backfills so it opens under the
  // tile's row (Graeme, 2026-09-26). At a Glance is today's
  // figures, so only Today's Sales / Today's AOV (by the hour) and This Month
  // to Date (by the day) have one — the two month averages don't.
  type GlanceTrend = "todaySales" | "newCustomersToday" | "todayAov" | "monthToDate";
  const [glanceTrend, setGlanceTrend] = useState<GlanceTrend | null>(null);
  const [newCustomerTrendMetric, setNewCustomerTrendMetric] = useState<TrendMetricId>("newCustomerOrders");
  const newCustomerLine = monthSummary
    ? newCustomerShareLine(monthSummary.todayNewCustomerRevenueSharePercent, monthSummary.todayNewCustomerOrderSharePercent)
    : undefined;
  const [periodTrend, setPeriodTrend] = useState<TrendMetricId | null>(null);
  const glanceToggle = (id: GlanceTrend): TrendToggle => ({
    open: glanceTrend === id,
    onToggle: () => setGlanceTrend((cur) => (cur === id ? null : id)),
  });
  const periodToggle = (id: TrendMetricId, alsoOpenFor: TrendMetricId[] = []): TrendToggle => ({
    open: periodTrend === id || (periodTrend != null && alsoOpenFor.includes(periodTrend)),
    onToggle: () => setPeriodTrend((cur) => (cur === id || (cur != null && alsoOpenFor.includes(cur)) ? null : id)),
  });
  // Today against the same weekday last week, drawn faintly behind today.
  const lastWeekStr = addDays(todayStr, -7);
  const lastWeekName = `Last ${format(new Date(`${lastWeekStr}T12:00:00`), "EEEE")}`;
  const periodCaption = describePeriod(period) + (period.includesToday ? " · today is still running" : "");
  const periodPanel = (metrics: TrendMetricId[]) =>
    periodTrend && metrics.includes(periodTrend) ? (
      <div className="col-span-full">
        <SalesTrendPanel
          key={`${from}-${to}`}
          metric={periodTrend}
          from={from}
          to={to}
          periodCaption={periodCaption}
          alternatives={periodTrend === "revenue" || periodTrend === "orders"
            ? [{ metric: "revenue", label: "Sales" }, { metric: "orders", label: "Orders" }]
            : periodTrend === "newCustomerRevenueShare" || periodTrend === "newCustomerShare"
              ? [{ metric: "newCustomerRevenueShare", label: "Revenue" }, { metric: "newCustomerShare", label: "Orders" }]
              : undefined}
          onSwitchMetric={setPeriodTrend}
          onClose={() => setPeriodTrend(null)}
        />
      </div>
    ) : null;

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-8">
      <FounderNav />
      <PageHeader
        title="Numbers"
        action={
          <div className="flex items-center gap-3">
            {/* No subtitle or "Last updated" (Graeme, 2026-10-11: "just making
                the screen look busy"). */}
            <button
              onClick={() => { founderRefresh.triggerSpin(); handleRefresh(); }}
              disabled={isAnyFetching}
              className="inline-flex items-center gap-2 text-sm font-medium px-4 py-2 rounded-lg bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 active:scale-95 transition-all disabled:opacity-60 disabled:pointer-events-none"
            >
              <RefreshCw className={`w-4 h-4 ${isAnyFetching || founderRefresh.spinning ? "animate-spin" : ""}`} />
              {isAnyFetching ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        }
      />

      {/* ── Section 1: Fixed At-a-Glance KPIs (always this month) ──────────── */}
      <section>
        {/* The monthly targets live here (Graeme, 2026-10-08): progress on
            the Month to Date tile, and the founder's Edit targets button. */}
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
            {"At a Glance — " + format(today, "MMMM yyyy")}
          </h2>
          <EditTargetsButton />
        </div>
        {/* Six tiles in three equal columns (Graeme, 2 Dec 2026 — Month to
            Date and Forecast were two wide): two rows of three on a wide
            screen, three rows of two on the iPad. */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 grid-flow-row-dense">
          <KpiCard
            title="Today's Sales"
            value={monthSummary ? formatGBP(monthSummary.todayRevenue) : "—"}
            sub={monthSummary ? `${monthSummary.todayOrderCount} order${monthSummary.todayOrderCount !== 1 ? "s" : ""} today` : undefined}
            loading={monthLoading}
            error={!!monthError}
            trend={glanceToggle("todaySales")}
            change={vsPrev(todayTrend?.totals.revenue, prevToday.figures?.revenue, formatGBP, prevToday.caption)}
            grade={<KpiGradeStrip kpi="sales" value={monthSummary?.todayRevenue} days={benchmarkDays(todayWindow, dayShare("sales"))} forecast={dayForecast(monthSummary?.todayRevenue, dayShare("sales"))} />}
            // Today's line by the hour, in the tile (Graeme, 2 Dec 2026).
            extra={<TodaySalesLine today={todayStr} lastWeek={lastWeekStr} />}
          />
          {glanceTrend === "todaySales" && (
            <div className="col-span-full">
              <SalesTrendPanel
                key={`todaySales-${todayStr}`}
                metric="revenue"
                from={todayStr}
                to={todayStr}
                title="Sales by the hour — today"
                periodCaption={`${format(today, "EEE d MMM")} so far, against ${lastWeekName.charAt(0).toLowerCase()}${lastWeekName.slice(1)} (dashed)`}
                seriesName="Today"
                compare={{ date: lastWeekStr, name: lastWeekName }}
                onClose={() => setGlanceTrend(null)}
              />
            </div>
          )}
          {/* New customers today, straight after Today's Sales (Graeme,
              2026-10-21). The same orders as Today's Sales split by the
              "new-customer" tag, so it is always a part of that figure. */}
          <KpiCard
            title="New customers today"
            value={monthSummary ? formatGBP(monthSummary.todayNewCustomerRevenue) : "—"}
            sub={monthSummary ? `${monthSummary.todayNewCustomerOrderCount} new-customer order${monthSummary.todayNewCustomerOrderCount !== 1 ? "s" : ""}` : undefined}
            extra={newCustomerLine ? <p className="text-xs text-muted-foreground">{newCustomerLine}</p> : undefined}
            belowValue={monthSummary ? <TodayNcRoas date={todayStr} newCustomerRevenue={monthSummary.todayNewCustomerRevenue} /> : undefined}
            loading={monthLoading}
            error={!!monthError}
            trend={glanceToggle("newCustomersToday")}
            change={vsPrev(todayTrend?.totals.newCustomerRevenue, prevToday.figures?.newCustomerRevenue, formatGBP, prevToday.caption)}
            grade={<KpiGradeStrip kpi="newCustomerRevenue" value={monthSummary?.todayNewCustomerRevenue} days={benchmarkDays(todayWindow, dayShare("newCustomerRevenue"))} adSpend={todaySpend} />}
          />
          {glanceTrend === "newCustomersToday" && (
            <div className="col-span-full">
              <SalesTrendPanel
                key={`newCustomersToday-${todayStr}`}
                metric={newCustomerTrendMetric}
                from={todayStr}
                to={todayStr}
                title="New customers by the hour — today"
                periodCaption={`${format(today, "EEE d MMM")} so far, against ${lastWeekName.charAt(0).toLowerCase()}${lastWeekName.slice(1)} (dashed)`}
                seriesName="Today"
                compare={{ date: lastWeekStr, name: lastWeekName }}
                alternatives={[
                  { metric: "newCustomerOrders", label: "Orders" },
                  { metric: "newCustomerRevenue", label: "Sales" },
                ]}
                onSwitchMetric={setNewCustomerTrendMetric}
                onClose={() => setGlanceTrend(null)}
              />
            </div>
          )}
          <KpiCard
            title="Month to Date"
            value={monthSummary ? formatGBP(monthSummary.totalRevenue) : "—"}
            sub={monthSummary ? `${monthSummary.orderCount} orders this month` : undefined}
            loading={monthLoading}
            error={!!monthError}
            trend={glanceToggle("monthToDate")}
            change={vsPrev(monthTrend?.totals.revenue, prevMonth.figures?.revenue, formatGBP, prevMonth.caption)}
            grade={<KpiGradeStrip kpi="monthlySales" value={forecastMonth} forecast={forecastMonth} />}
            // Sales so far against the minimum and this month's stretch,
            // and the projected month-end against each.
            extra={monthSummary ? (
              <TargetsProgress
                compact
                monthToDate={monthSummary.totalRevenue}
                projected={forecastMonth ?? monthSummary.estimatedMonthlyRevenue}
              />
            ) : undefined}
          />
          {glanceTrend === "monthToDate" && (
            <div className="col-span-full">
              <SalesTrendPanel
                key={`month-${monthStart}-${todayStr}`}
                metric="revenue"
                from={monthStart}
                to={todayStr}
                title="Daily sales this month"
                periodCaption={`${format(startOfMonth(today), "d MMM")} to today · today is still running`}
                onClose={() => setGlanceTrend(null)}
              />
            </div>
          )}
          {/* Today's AOV sits third, next to the other "today" figures
              (Graeme, 2026-09-25); the two month-average tiles follow. */}
          <KpiCard
            title="Today's AOV"
            // Order totals as Shopify charges them (lib/order-revenue
            // getNetRevenue: total_price less refunds) — shipping included
            // (Graeme, 2 Dec 2026).
            qualifier="Including shipping fees charged"
            value={monthSummary?.todayAov != null ? formatGBP(monthSummary.todayAov) : "—"}
            sub={monthSummary ? aovSub(monthSummary.todayRevenue, monthSummary.todayPaidOrderCount, "No paid orders yet today") : undefined}
            loading={monthLoading}
            error={!!monthError}
            trend={glanceToggle("todayAov")}
            change={vsPrev(todayTrend?.totals.aov, prevToday.figures?.aov, formatGBP, prevToday.caption)}
            grade={<KpiGradeStrip kpi="aov" value={monthSummary?.todayAov} />}
          />
          {glanceTrend === "todayAov" && (
            <div className="col-span-full">
              <SalesTrendPanel
                key={`todayAov-${todayStr}`}
                metric="aov"
                from={todayStr}
                to={todayStr}
                title="AOV by the hour — today"
                periodCaption={`${format(today, "EEE d MMM")} so far, against ${lastWeekName.charAt(0).toLowerCase()}${lastWeekName.slice(1)} (dashed)`}
                seriesName="Today"
                compare={{ date: lastWeekStr, name: lastWeekName }}
                onClose={() => setGlanceTrend(null)}
              />
            </div>
          )}
          <KpiCard
            title="Average Daily"
            qualifier="Sales this month"
            value={monthSummary ? formatGBP(monthSummary.averageDailyRevenue) : "—"}
            sub={monthSummary ? `Over ${monthSummary.dayCount} day${monthSummary.dayCount !== 1 ? "s" : ""} so far` : undefined}
            // Same days on both sides, so the daily averages move exactly as the totals do.
            change={vsPrev(monthTrend?.totals.revenue, prevMonth.figures?.revenue, formatGBP, prevMonth.caption)}
            loading={monthLoading}
            error={!!monthError}
            grade={<KpiGradeStrip kpi="sales" value={monthSummary?.averageDailyRevenue} />}
          />
          <KpiCard
            title="Forecast"
            qualifier="Estimated monthly"
            value={forecastMonth != null ? formatGBP(forecastMonth) : "—"}
            sub={monthEnd
              ? `${getDaysInMonth(today)}-day month · today counted as ${formatGBP(monthEnd.todayCountedAs)} (${monthEnd.todayBasis === "pace" ? "on today's pace" : monthEnd.todayBasis === "rest-at-average" ? `taken so far + the rest of the day at the ${formatGBP(monthEnd.finishedDayAverage ?? 0)} finished-day average` : monthEnd.todayBasis === "average" ? "the finished days' average" : "taken so far"})`
              : `Based on ${getDaysInMonth(today)}-day month`}
            loading={monthLoading}
            error={!!monthError}
            grade={<KpiGradeStrip kpi="monthlySales" value={forecastMonth} />}
            change={vsPrev(forecastMonth, lastMonthTrend?.totals.revenue, formatGBP, `vs ${lastMonthName}'s total`)}
          />
        </div>
        {/* Advertising efficiency (Graeme, 2026-10-11): new-customer ROAS
            7-day and this month, ROAS on total sales 30-day, against his
            targets, with the "What to do" line. */}
        <AdEfficiencyRow />
      </section>

      {/* ── Analysis — ONE period drives every tile ────────────────────────
          Was "Order Analysis" until 28 Nov 2026 (Graeme: "not actually an
          accurate term. It's just analysis with a date range"). This used to
          be two blocks: a fixed "Yesterday's Order Analysis"
          and a "Period Analysis" below it, saying much the same thing twice
          (Graeme, 2026-09-18). They are now one section on one selector,
          with Yesterday as the default because it is the most recent period
          that has actually finished. */}
      <section>
        {sectionHeading("Analysis — " + period.label)}

        {/* Picker row */}
        <div className="mb-5">
          <PeriodPicker periodId={periodId} period={period} todayStr={todayStr} onPreset={applyPreset} onDate={handleManualDateChange}>
            {periodError && (
              <p className="text-destructive text-sm flex items-center gap-1">
                <AlertCircle className="w-4 h-4" />
                {(periodError as Error).message}
              </p>
            )}
          </PeriodPicker>
        </div>

        {period.empty ? (
          <div className="glass-panel rounded-2xl p-6 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 shrink-0 text-muted-foreground mt-0.5" />
            <div>
              <p className="text-sm font-medium">No complete days in this period yet</p>
              <p className="text-xs text-muted-foreground mt-1">
                Every period except Today is made of finished days, and this one has none so far.
                Pick Today to see the day in progress.
              </p>
            </div>
          </div>
        ) : (
          <>
            {(orderTypesError || conversionError) && (
              <div className="glass-panel rounded-2xl p-5 flex items-center gap-3 text-destructive mb-4">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <p className="text-sm">{((orderTypesError ?? conversionError) as Error).message}</p>
              </div>
            )}

            {/* Every panel the same size, in ONE grid (Graeme, 13 Nov 2026:
                "there's no more weight or importance on the other ones"):
                the period totals lead, then new customers and spend, then
                subscriptions and conversion, and New vs returning and Email
                revenue last. Trend panels open full width under their row. */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 grid-flow-row-dense">
              <KpiCard
                title={`Total Sales — ${period.label}`}
                value={periodSummary ? formatGBP(periodSummary.totalRevenue) : "—"}
                sub={periodSummary ? `${periodSummary.orderCount} orders` : undefined}
                loading={periodLoading}
                error={!!periodError}
                trend={periodToggle("revenue", ["orders"])}
                change={vsPrev(curFig?.revenue, prevFig?.revenue)}
                grade={period.id === "monthToDate"
                  ? <KpiGradeStrip kpi="monthlySales" value={forecastMonth} forecast={forecastMonth} />
                  : <KpiGradeStrip kpi="sales" value={periodSummary?.totalRevenue} days={periodDays("sales")} />}
              />
              {periodPanel(["revenue", "orders"])}
              <KpiCard
                title={`AOV — ${period.label}`}
                value={periodSummary?.aov != null ? formatGBP(periodSummary.aov) : "—"}
                sub={periodSummary ? aovSub(periodSummary.totalRevenue, periodSummary.paidOrderCount, "No paid orders in this period") : undefined}
                loading={periodLoading}
                error={!!periodError}
                trend={periodToggle("aov")}
                change={vsPrev(curFig?.aov, prevFig?.aov)}
                grade={<KpiGradeStrip kpi="aov" value={periodSummary?.aov} />}
              />
              {periodPanel(["aov"])}
              {/* The Average row of Every order, for this period (4 Dec 2026). */}
              <OrderMarginTile from={from} to={to} label={period.label} empty={period.empty} />

              {/* New customers, and what they cost. The count tile is also
                  the drill-down: tap it for the orders. */}
              <OrderTypeCard
                type={customerType("newCustomer")}
                count={getGroupCount(customerType("newCustomer").tag)}
                dayCount={period.dayCount}
                isActive={activeTab === customerType("newCustomer").tag && expandedPanel}
                onClick={() => handleTypeClick(customerType("newCustomer").tag)}
                loading={orderTypesLoading}
                trend={periodToggle("newCustomerOrders")}
                change={vsPrev(curFig?.newCustomerOrders, prevFig?.newCustomerOrders, fmtCount)}
                grade={<KpiGradeStrip kpi="newCustomers" value={orderTypesLoading ? null : getGroupCount(customerType("newCustomer").tag)} days={periodDays("newCustomers")} />}
              />
              {periodPanel(["newCustomerOrders"])}
              <MoneyTile
                title="New Customer Revenue"
                value={newCustomerRevenue}
                loading={orderTypesLoading}
                trend={periodToggle("newCustomerRevenue")}
                change={vsPrev(curFig?.newCustomerRevenue, prevFig?.newCustomerRevenue)}
                grade={<KpiGradeStrip kpi="newCustomerRevenue" value={newCustomerRevenue} days={periodDays("newCustomerRevenue")} adSpend={periodRoas.available ? periodRoas.spend : null} />}
              />
              {periodPanel(["newCustomerRevenue"])}
              <RoasTile
                title="New Customer ROAS"
                result={periodRoas}
                loading={roasLoading}
                trend={periodToggle("roas")}
                change={vsPrev(curFig?.roasPercent, prevFig?.roasPercent, fmtPercent)}
                grade={<KpiGradeStrip kpi="newCustomerRoas" value={periodRoas.available ? periodRoas.percent : null} />}
              />
              {periodPanel(["roas"])}

              {/* Ad Spend — synced from the Meta Marketing API when it's
                  connected, typed in with the pencil when it isn't. A typed
                  figure always wins: it pins the day and no sync overwrites
                  it. Typing is offered only on a single-day period, because
                  spend is stored per day; multi-day periods show the total
                  of the days we have, and say how many that is. It never
                  shows a £0 for "nobody has told us yet". */}
              <div className={`glass-panel p-5 rounded-2xl overflow-hidden flex flex-col gap-3 ${periodTrend === "adSpend" ? "ring-2 ring-primary" : ""}`}>
                <div className="-mx-5 -mt-5 mb-1 empty:hidden">
                  <KpiGradeStrip kpi="adSpend" title="Ad Spend" value={periodSpendTotal} days={periodDays("adSpend")} />
                </div>
                <div className="flex items-center gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 empty:hidden">
                    {metaStatus?.connected && (
                      <button
                        onClick={() => metaRefresh.mutate()}
                        disabled={metaRefresh.isPending}
                        className="shrink-0 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-50"
                        title="Refresh from Meta"
                        aria-label="Refresh from Meta"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${metaRefresh.isPending ? "animate-spin" : ""}`} />
                      </button>
                    )}
                  </div>
                  {adSpendLoading ? (
                    <Skeleton className="h-7 w-16 mt-1" />
                  ) : editingSpend && editableDay ? (
                    <div className="flex items-center gap-1.5 mt-1">
                      <input
                        autoFocus
                        inputMode="decimal"
                        value={spendInput}
                        onChange={(e) => setSpendInput(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") submitAdSpend(); if (e.key === "Escape") setEditingSpend(false); }}
                        placeholder="£0.00"
                        className="w-24 px-2 py-1 rounded-lg border border-border bg-background text-lg font-display font-bold focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                      <button
                        onClick={submitAdSpend}
                        disabled={adSpendMutation.isPending}
                        className="p-1.5 rounded-lg bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50"
                        aria-label="Save ad spend"
                      >
                        <Check className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <>
                      {editableDay ? (
                        <button
                          // The pencil edits the Meta part; Google Ads is added on top by the server.
                          onClick={() => { const m = editableRow?.meta ?? editableRow?.amount; setSpendInput(m != null ? String(m) : ""); setEditingSpend(true); }}
                          className="group flex items-center gap-2 text-left"
                          title="Enter this day's Meta ad spend (Google Ads is added automatically)"
                        >
                          <span className={`text-2xl font-display font-bold ${periodSpendTotal == null ? "text-muted-foreground" : ""}`}>
                            {periodSpendTotal != null ? formatGBP(periodSpendTotal) : "Set…"}
                          </span>
                          {vsPrev(completeSpend(curFig), completeSpend(prevFig))}
                          <Pencil className="w-3.5 h-3.5 text-muted-foreground opacity-60 group-hover:opacity-100" />
                        </button>
                      ) : (
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <p className={`text-2xl font-display font-bold ${periodSpendTotal == null ? "text-muted-foreground" : ""}`}>
                            {periodSpendTotal != null ? formatGBP(periodSpendTotal) : "—"}
                          </p>
                          {vsPrev(completeSpend(curFig), completeSpend(prevFig))}
                        </div>
                      )}
                      {/* One honest line about where this number came from. It
                          never fills in a figure the app doesn't actually have. */}
                      <p className="text-xs text-muted-foreground mt-0.5 truncate" title={metaSpendNote.title}>
                        {metaSpendNote.text}
                      </p>
                      {metaSpendNote.warning && (
                        <p className="text-xs text-amber-600 dark:text-amber-500 mt-0.5 flex items-start gap-1">
                          <AlertCircle className="w-3 h-3 mt-0.5 shrink-0" />
                          <span>{metaSpendNote.warning}</span>
                        </p>
                      )}
                    </>
                  )}
                </div>
                </div>
                {/* Its own button, not the whole tile: the tile already holds
                    the pencil and the Meta refresh. */}
                <div className="mt-auto pt-1">
                  <TrendChip open={periodTrend === "adSpend"} onClick={periodToggle("adSpend").onToggle} />
                </div>
              </div>
              {periodPanel(["adSpend"])}

              {/* Subscriptions, and the storefront's own conversion.
                  Conversion Rate has no graph: it is Shopify's own session
                  metric (ShopifyQL), not something the orders mirror holds. */}
              {(["recurringSub", "newSub"] as const).map((id) => (
                <Fragment key={id}>
                <OrderTypeCard
                  type={customerType(id)}
                  count={getGroupCount(customerType(id).tag)}
                  dayCount={period.dayCount}
                  isActive={activeTab === customerType(id).tag && expandedPanel}
                  onClick={() => handleTypeClick(customerType(id).tag)}
                  loading={orderTypesLoading}
                  trend={periodToggle(id === "recurringSub" ? "recurringSubOrders" : "newSubOrders")}
                  change={id === "recurringSub"
                    ? vsPrev(curFig?.recurringSubOrders, prevFig?.recurringSubOrders, fmtCount)
                    : vsPrev(curFig?.newSubOrders, prevFig?.newSubOrders, fmtCount)}
                  grade={<KpiGradeStrip kpi={id === "recurringSub" ? "recurringSubs" : "newSubs"} value={orderTypesLoading ? null : getGroupCount(customerType(id).tag)} days={periodDays(id === "recurringSub" ? "recurringSubs" : "newSubs")} />}
                />
                {periodPanel([id === "recurringSub" ? "recurringSubOrders" : "newSubOrders"])}
                </Fragment>
              ))}
              {/* Recurring and new subscription orders combined, deduped by
                  order id so an order carrying both tags is counted once. */}
              <MoneyTile
                title="Total Subscription Revenue"
                value={subscriptionRevenue}
                sub="Recurring and new combined"
                loading={orderTypesLoading}
                trend={periodToggle("subscriptionRevenue")}
                change={vsPrev(curFig?.subscriptionRevenue, prevFig?.subscriptionRevenue)}
                grade={<KpiGradeStrip kpi="subscriptionRevenue" value={subscriptionRevenue} days={periodDays("subscriptionRevenue")} />}
              />
              {periodPanel(["subscriptionRevenue"])}

              {/* Conversion Rate — Shopify's own online-store metric via
                  ShopifyQL. Session-based, so subscription renewals are
                  inherently excluded. */}
              <div className="glass-panel p-5 rounded-2xl overflow-hidden flex flex-col gap-3">
                <div className="-mx-5 -mt-5 mb-1 empty:hidden">
                  <KpiGradeStrip kpi="conversionRate" title="Conversion Rate" value={periodConversion?.conversionRate == null ? null : periodConversion.conversionRate * 100} />
                </div>
                <div className="flex items-center gap-4">
                <div className="flex-1 min-w-0">
                  {conversionLoading ? (
                    <Skeleton className="h-7 w-16 mt-1" />
                  ) : periodConversion?.conversionRate != null ? (
                    <>
                      <div className="flex items-baseline gap-2 flex-wrap">
                        <p className="text-2xl font-display font-bold">{(periodConversion.conversionRate * 100).toFixed(2)}%</p>
                        {vsPrev(periodConversion.conversionRate * 100, prevConversion?.conversionRate == null ? null : prevConversion.conversionRate * 100, (v) => `${v.toFixed(2)}%`, conversionCaption)}
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5 truncate">
                        {periodConversion.orderCount != null && periodConversion.sessions != null
                          ? `${periodConversion.orderCount} of ${periodConversion.sessions} sessions · Shopify metric`
                          : "Shopify metric"}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-2xl font-display font-bold text-muted-foreground">—</p>
                      <p className="text-xs text-muted-foreground mt-0.5">No Shopify session data for this period</p>
                    </>
                  )}
                </div>
                </div>
              </div>
              {/* New vs returning and Email revenue, same size as the rest, last
                  (Graeme, 13 Nov 2026). */}
              <NewVsReturningCard
                from={from}
                to={to}
                periodLabel={period.label}
                trendOpen={periodTrend === "newCustomerRevenueShare" || periodTrend === "newCustomerShare"}
                // New customers' share of sales, up or down.
                change={vsPrev(curFig?.newCustomerRevenueSharePercent, prevFig?.newCustomerRevenueSharePercent, fmtPercent)}
                // Revenue first; Orders is a flick away in the graph (Graeme, 26 Nov 2026).
                onToggleTrend={periodToggle("newCustomerRevenueShare", ["newCustomerShare"]).onToggle}
                // The grade stays on share of ORDERS — that's what the benchmark was set on.
                grade={<KpiGradeStrip kpi="newCustomerShare" title={`New vs returning customers — ${period.label}`} qualifier="Split of sales in this period · graded on share of orders" value={periodTrendData?.totals.newCustomerSharePercent} />}
              />
              {periodPanel(["newCustomerRevenueShare", "newCustomerShare"])}
              {/* Klaviyo's email revenue, flows vs campaigns (Graeme, 2026-11-09). */}
              <EmailRevenueCard
                from={from}
                to={to}
                periodLabel={period.label}
                totalSales={periodSummary?.totalRevenue}
                previousRevenue={prevWin?.cutAtHour == null && prevEmail?.connected && prevEmail.ok ? prevEmail.split.revenue : null}
                previousCaption={prevPeriod.caption}
              />
            </div>

            {/* Drill-down. Tap any count tile above to open the orders behind
                it; the tab strip then reaches every order type, wholesale
                included — it has no tile of its own but is not lost. */}
            {expandedPanel && activeTab && (
              <div className="glass-panel rounded-2xl mt-4 overflow-hidden">
                <Tabs value={activeTab} onValueChange={setActiveTab}>
                  <div className="border-b border-border px-4 pt-4">
                    <TabsList className="bg-transparent gap-1 flex-wrap h-auto">
                      {CUSTOMER_TYPES.map((type) => (
                        <TabsTrigger
                          key={type.tag}
                          value={type.tag}
                          className="text-xs data-[state=active]:bg-primary data-[state=active]:text-primary-foreground rounded-lg"
                        >
                          {type.label}
                          <span className="ml-1.5 tabular-nums text-[10px] opacity-70">
                            ({getGroupCount(type.tag)})
                          </span>
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </div>
                  {CUSTOMER_TYPES.map((type) => (
                    <TabsContent key={type.tag} value={type.tag} className="m-0">
                      {orderTypesLoading ? (
                        <div className="p-6 space-y-3">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <Skeleton key={i} className="h-10 w-full" />
                          ))}
                        </div>
                      ) : (
                        <OrderTable orders={getGroupOrders(type.tag)} />
                      )}
                    </TabsContent>
                  ))}
                </Tabs>
              </div>
            )}
          </>
        )}
      </section>

      {/* Every order lives on its own page, Orders — the tab to the left of
          Numbers — on every screen since 1 Dec 2026 (touch screens since
          28 Nov). */}

      {/* ── Section 4: Dispatch Orders ─────────────────────────────────────────
          The Kitchen Dashboard's own panel — same component, same data, so a
          change to it shows on both pages (Graeme, 2026-09-26). */}
      <section>
        <DispatchOrdersPanel />
      </section>
    </div>
  );
}
