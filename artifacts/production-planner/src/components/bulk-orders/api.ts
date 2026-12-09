/**
 * Bulk order changes — the page's types and its calls to
 * /api/bulk-order-changes (Graeme, 9 Dec 2026). Objective C.
 */
import { useQuery } from "@tanstack/react-query";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface BulkOrderRow {
  id: number;
  name: string;
  customerName: string;
  hasEmail: boolean;
  postcode: string | null;
  town: string | null;
  orderedAt: string;
  orderedDay: string;
  tags: string[];
  subscription: boolean;
  deliveryDate: string | null;
  dateSource: "tag" | "checkout" | null;
  lines: Array<{ title: string; quantity: number }>;
  waiting: boolean;
  lockedReason: string | null;
  adminUrl: string;
}

export interface Filters {
  postcode: string;
  product: string;
  tag: string;
  subscription: "" | "only" | "exclude";
  from: string;
  to: string;
  orderedFrom: string;
  orderedTo: string;
}
export const NO_FILTERS: Filters = { postcode: "", product: "", tag: "", subscription: "", from: "", to: "", orderedFrom: "", orderedTo: "" };
export type SortKey = "ordered" | "delivery" | "postcode";
export interface Sort { key: SortKey; dir: "asc" | "desc" }
/** Which way a column sorts the first time it is tapped. */
export const FIRST_DIR: Record<SortKey, "asc" | "desc"> = { ordered: "desc", delivery: "asc", postcode: "asc" };

export interface SearchResult {
  today: string;
  orders: BulkOrderRow[];
  total: number;
  scanDays: number;
  dateChoices: Array<{ date: string; label: string }>;
  blackoutsChecked: boolean;
  writesBlocked: boolean;
  defaults: { subject: string; body: string; emailOnlySubject: string; emailOnlyBody: string; placeholders: string[] };
}

export type BulkAction = "reschedule" | "email_only";
export interface Selection { id: number; shownDate: string | null }

export interface Preview {
  action: BulkAction;
  toDate: string | null;
  toDateLabel: string | null;
  problems: string[];
  warnings: string[];
  willMove: number;
  willEmail: number;
  noEmail: Array<{ id: number; name: string }>;
  leftAlone: Array<{ id: number; name: string; reason: string }>;
  sample: { orderName: string; subject: string; body: string; withLink: boolean } | null;
  replyTo: string;
  fromName: string;
}

export interface OrderResult {
  id: number;
  name: string;
  outcome: "moved" | "emailed" | "skipped" | "failed";
  detail: string | null;
  fromDate: string | null;
  emailed: boolean;
  emailWithLink: boolean;
  emailError: string | null;
  repeat: boolean;
}

export interface RunSummary {
  runId: string;
  at: string;
  byName: string | null;
  action: string;
  toDate: string | null;
  searchSummary: string | null;
  moved: number;
  emailed: number;
  skipped: number;
  failed: number;
  emailSubject: string | null;
  orders: Array<{ id: number; name: string; postcode: string | null; fromDate: string | null; outcome: string; detail: string | null; emailed: boolean; emailError: string | null; adminUrl: string }>;
}

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}/api/bulk-order-changes${path}`, {
    credentials: "include",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  const body = await res.json().catch(() => ({})) as { error?: string; details?: { fieldErrors?: Record<string, string[]> } };
  if (!res.ok) {
    const field = body.details?.fieldErrors ? Object.values(body.details.fieldErrors)[0]?.[0] : undefined;
    throw new Error(field ?? body.error ?? `HTTP ${res.status}`);
  }
  return body as T;
}

const queryOf = (f: Filters, sort: Sort) => {
  const q = new URLSearchParams({ sort: sort.key, dir: sort.dir });
  for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
  return q.toString();
};

export function useBulkOrders(filters: Filters, sort: Sort) {
  return useQuery<SearchResult>({
    queryKey: ["bulk-order-changes", "orders", filters, sort],
    queryFn: () => call<SearchResult>(`/orders?${queryOf(filters, sort)}`),
    staleTime: 30_000,
    placeholderData: prev => prev,
  });
}

export function useBulkHistory(enabled: boolean) {
  return useQuery<{ runs: RunSummary[] }>({
    queryKey: ["bulk-order-changes", "history"],
    queryFn: () => call<{ runs: RunSummary[] }>("/history"),
    enabled,
  });
}

/** "Fri 11 Dec" from YYYY-MM-DD. */
export function shortDate(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, day, 12)));
}

/** The filters that are set, as short labels for the chips. */
export function filterChips(f: Filters): Array<{ key: keyof Filters | "delivery" | "ordered"; label: string; clear: Partial<Filters> }> {
  const range = (a: string, b: string) => (a && b ? (a === b ? shortDate(a) : `${shortDate(a)} – ${shortDate(b)}`) : a ? `from ${shortDate(a)}` : `up to ${shortDate(b)}`);
  const out: ReturnType<typeof filterChips> = [];
  if (f.postcode.trim()) out.push({ key: "postcode", label: `Postcode: ${f.postcode.trim().toUpperCase()}`, clear: { postcode: "" } });
  if (f.product.trim()) out.push({ key: "product", label: `Product: ${f.product.trim()}`, clear: { product: "" } });
  if (f.tag.trim()) out.push({ key: "tag", label: `Tag: ${f.tag.trim()}`, clear: { tag: "" } });
  if (f.subscription) out.push({ key: "subscription", label: f.subscription === "only" ? "Subscription orders" : "Not subscription", clear: { subscription: "" } });
  if (f.from || f.to) out.push({ key: "delivery", label: `Delivery: ${range(f.from, f.to)}`, clear: { from: "", to: "" } });
  if (f.orderedFrom || f.orderedTo) out.push({ key: "ordered", label: `Ordered: ${range(f.orderedFrom, f.orderedTo)}`, clear: { orderedFrom: "", orderedTo: "" } });
  return out;
}
