import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ConfirmPostedDialog } from "@/components/finance/confirm-posted";
import { cn } from "@/lib/utils";
import { Link, Redirect, useLocation } from "wouter";
import { isFounderEmail } from "@workspace/feature-registry";
import { CashFlowPanel } from "@/pages/finance-cash-flow";
import { PayrollPanel } from "@/pages/finance-payroll";
import { DeliveriesPanel } from "@/pages/finance-deliveries";
import { CategorySelect, categoryName, useFinanceCategories } from "@/components/finance/category-select";
import { CategoriesEditor } from "@/components/finance/categories-editor";
import { SupplierNameInput } from "@/components/finance/supplier-name-input";
import { DeleteWrongFileButton } from "@/components/finance/delete-wrong-file";
import { DuplicateReview } from "@/components/finance/duplicate-review";
import { CostSpreadPicker, SpreadBadge } from "@/components/finance/cost-spread-picker";
import { spreadOf, type Spread } from "@/lib/cost-spread";
import { BillingPortalChip } from "@/components/finance/billing-portal-chip";
import { TransactionDateFilter } from "@/components/finance/transaction-date-filter";
import { ALL_DATES, inTxnRange, txnRangeLabel, type TxnDateRange } from "@/lib/finance-date-filter";
import { cardholderOptions, defaultPeopleFor, latestNameByCard, matchesPeople, personOf } from "@/lib/finance-people-filter";
import { VendorDefaultCategory } from "@/components/finance/vendor-default-category";
import { AttachConfirmDialog } from "@/components/finance/attach-confirm-dialog";
import { InvoicesLibraryPanel, InvoiceUploadCard, PostedInvoicesList, HistoryList, FilePreview } from "@/pages/finance-invoices";
import { UndoUploadLink } from "@/pages/finance-upload-undo";
import { InboxPanel, InboxRow, useInboxInvoiceEntries, useInvoiceQueue, type InboxQueueEntry } from "@/pages/finance-invoice-queue";
import { InvoiceNotes } from "@/pages/finance-invoice-notes";
import { invoiceMoney, ukDate } from "@/pages/finance-invoice-drop";
import { inboxEntries, inboxTotal, mergeInbox } from "@/lib/finance-inbox";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/auth-context";
import { useSensitivePinGate } from "@/hooks/use-sensitive-pin-gate";
import { financePinGateEnabled } from "@/lib/sensitive-pin";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  ArrowUpDown,
  Banknote,
  Filter as FilterIcon,
  Download,
  ExternalLink,
  CheckCircle2,
  Save,
  Eye,
  ChevronDown,
  ChevronRight,
  FileText,
  Inbox,
  LineChart,
  Loader2,
  Truck,
  Mail,
  Paperclip,
  Plus,
  RefreshCw,
  Search as SearchIcon,
  Upload,
  XCircle,
} from "lucide-react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// Finance / VAT invoice reconciliation — replaces the "Outstanding
// Transactions" Google Sheet. See docs/vat-reconciliation/PLAN.md.
// Access: admin or isBookkeeper (server-enforced; this page just mirrors it).

type FinLine = {
  id: number;
  source: string;
  lineDate: string;
  authDate: string | null;
  descriptor: string;
  merchant: string | null;
  amount: string;
  currency: string;
  originalAmount: string | null;
  originalCurrency: string | null;
  cardLast4: string | null;
  cardholder: string | null;
  vendorId: number | null;
  status: string;
  statusNote: string | null;
  /** "What is this item?" — fin_categories id (migration 0380). */
  categoryId: number | null;
  orderReference: string | null;
  supplierEmail: string | null;
  supplierWebsite: string | null;
  chaseCount: number;
  lastChasedAt: string | null;
  /** Set when the QuickBooks sync matched this line to a posted transaction. */
  qboTxnId: number | null;
  /** When it was found (sync) or ticked (accounts team) as posted; null = not posted. */
  postedDetectedAt: string | null;
  /** A cost to spread (migration 0412): prepayment / capital. */
  spreadKind?: string | null;
  spreadMonths?: number | null;
  spreadFrom?: string | null;
  /** Will never have a VAT invoice: "dla" or "other" (reason in statusNote). */
  noVatReason: string | null;
};

/** What the bookkeeper is told to do with a line that has no VAT invoice. */
function noVatInstruction(line: FinLine): { pill: string; title: string; body: string } | null {
  if (line.noVatReason === "dla") {
    return { pill: "DLA", title: "DLA — please post to the Director's Loan Account", body: "Personal purchase on a business card. No VAT reclaim." };
  }
  if (line.noVatReason) {
    return { pill: "No VAT invoice", title: "No VAT invoice — post without VAT", body: `${line.statusNote ?? "No reason given"}. No VAT reclaim.` };
  }
  return null;
}

type FinVendor = {
  id: number;
  name: string;
  website: string | null;
  accountsEmail: string | null;
  phone: string | null;
  contactName: string | null;
  portalUrl: string | null;
  defaultCategoryId?: number | null;
  invoiceBehaviour: string;
  vatExpectation: string;
  notes: string | null;
  detailsConfirmed: boolean;
};

type FinDocMeta = { id: number; lineId: number; fileName: string; docKind: string; docSource: string; sourceRef: string | null; coversLines?: number; fileMime: string; createdAt: string };

/** The library invoice a document on a line came from, if it did. */
const invoiceIdOf = (d: FinDocMeta) => /^invoice:(\d+)$/.exec(d.sourceRef ?? "")?.[1] ?? null;
const coversSeveral = (d: FinDocMeta) => (d.coversLines ?? 1) > 1;

// What a stored document IS — drives whether a line still needs chasing
// (an order confirmation is evidence you bought it, not a VAT invoice).
const DOC_KINDS: Array<{ value: string; label: string }> = [
  { value: "invoice", label: "VAT invoice" },
  { value: "order_confirmation", label: "Order confirmation" },
  // Kept on the transaction as a reminder, never posted: it stays in
  // Outstanding until the real VAT invoice comes (Graeme, 1 Dec 2026).
  { value: "proforma", label: "Pro forma invoice" },
  { value: "receipt", label: "Receipt" },
  { value: "statement", label: "Statement" },
  { value: "other", label: "Other" },
];

type MatchedBy = { name: string | null; at: string; how: "by_hand" | "automatically" | "from_email" | "no_vat" };

type AttachedInvoice = {
  id: number; supplierName: string | null; invoiceDate: string | null; invoiceNumber: string | null;
  totalAmount: string | null; vatAmount: string | null; currency: string | null; notes: string | null;
  paymentStatus: "paid" | "unpaid" | null; postedAt: string | null;
};

type LinesResponse = {
  lines: FinLine[];
  /** The library invoice behind each attached document, by invoice id. */
  attachedInvoices?: Record<number, AttachedInvoice>;
  /** Who put each transaction in the Inbox, when and how. */
  matchedBy?: Record<number, MatchedBy>;
  documentsByLine: Record<number, FinDocMeta[]>;
  suggestionCounts: Record<number, number>;
  vendors: Record<number, FinVendor>;
};

type MatchRow = {
  id: number;
  score: number;
  signals?: number;
  strength?: "weak" | "medium" | "strong" | "very_strong";
  reasons: string[];
  state: string;
  fromAddress: string | null;
  subject: string | null;
  internalDate: string | null;
  hasPdf: boolean;
  snippet?: string | null;
};

/** What a card statement upload found, in one read. */
function statementSummary(r: { new: number; duplicates: number; foundPosted: number | null; autoMatched: number; autoDone: number; toCheck: number }): string {
  const parts = [`${r.new} new transaction${r.new === 1 ? "" : "s"}, ${r.duplicates} already known.`];
  parts.push(r.foundPosted === null ? "QuickBooks couldn't be checked; it will try again within the hour." : `${r.foundPosted} found posted in QuickBooks.`);
  if (r.autoMatched > 0) parts.push(`${r.autoMatched} invoice${r.autoMatched === 1 ? "" : "s"} matched automatically.`);
  if (r.toCheck > 0) parts.push(`${r.toCheck} invoice${r.toCheck === 1 ? "" : "s"} to check.`);
  return parts.join(" ");
}

async function jsonFetch(url: string, init?: RequestInit) {
  const res = await fetch(url, { credentials: "include", ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

/** Done = posted in QuickBooks + a VAT invoice attached (Graeme, 2026-11-03):
 *  the server closes the line itself and says so with autoDone. */
const AUTO_DONE_TOAST = { title: "Done — posted with a VAT invoice", description: "Moved to Completed and filed in Invoices." };

const STATUS_LABELS: Record<string, { label: string; tone: string }> = {
  open: { label: "Needs invoice", tone: "bg-amber-100 text-amber-900" },
  identified: { label: "Identified", tone: "bg-blue-100 text-blue-900" },
  matched: { label: "Document found", tone: "bg-emerald-100 text-emerald-900" },
  done: { label: "Done", tone: "bg-neutral-200 text-neutral-700" },
  not_needed: { label: "Not needed", tone: "bg-neutral-100 text-neutral-500" },
};

const FILTERS = [
  // Transactions with no invoice yet (Graeme, 6 Nov 2026: not just invoices).
  // Once one has its invoice (or is marked "no VAT invoice") it moves to the
  // Inbox, which is "to be processed" (Graeme, 17 Nov 2026).
  { key: "outstanding", label: "Outstanding transactions" },
  // Every invoice we hold.
  { key: "library", label: "All invoices" },
] as const;

/** What each section's total means, under its count on the tab. */
const SECTION_NOTES: Record<(typeof FILTERS)[number]["key"], string> = {
  outstanding: "awaiting documents",
  library: "in the library",
};

/** Section tabs under the main Finance tabs: the active one gets a green
 *  outline, not a big green block (Graeme, 17 Nov 2026) — the filled green
 *  is kept for the main tabs so they read as the main thing. */
const sectionTabClass = (active: boolean) => cn(
  "rounded-2xl border-2 px-3 py-2 text-center transition-colors bg-white dark:bg-card",
  active ? "border-primary text-primary ring-1 ring-primary shadow-sm" : "border-border text-muted-foreground hover:text-foreground hover:border-primary/50",
);

const gbp = (n: number) => `£${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The Filter button's words: "Filter", "Filter: Not posted", "Filter: Lorna Brown",
 *  "Filter: Not posted · 2 people". */
function filterLabel(posted: string | null, people: readonly string[]): string {
  const bits = [posted, people.length === 1 ? people[0] : people.length > 1 ? `${people.length} people` : null].filter(Boolean);
  return bits.length ? `Filter: ${bits.join(" · ")}` : "Filter";
}

const POSTED_FILTERS = [
  { key: "any", label: "Either" },
  { key: "posted", label: "Posted" },
  { key: "not_posted", label: "Not posted" },
] as const;

// Sorting (Graeme, 2026-11-03): supplier A–Z, transaction date, amount.
const SORTS = [
  { key: "date_desc", label: "Date — newest first" },
  { key: "date_asc", label: "Date — oldest first" },
  { key: "name_asc", label: "Supplier A–Z" },
  { key: "name_desc", label: "Supplier Z–A" },
  { key: "amount_desc", label: "Amount — highest first" },
  { key: "amount_asc", label: "Amount — lowest first" },
] as const;
type SortKey = (typeof SORTS)[number]["key"];

const FINANCE_TABS = [
  { href: "/finance/invoices", label: "Invoices", key: "invoices", icon: FileText },
  { href: "/finance/inbox", label: "Inbox", key: "inbox", icon: Inbox },
  { href: "/finance/deliveries", label: "Deliveries", key: "deliveries", icon: Truck },
  { href: "/finance/cash-flow", label: "Cash flow", key: "cash-flow", icon: LineChart },
  { href: "/finance/payroll", label: "Payroll", key: "payroll", icon: Banknote },
] as const;

/**
 * Finance: the founder's and the accountants' only (Graeme, 2026-10-26 — not
 * managers, not other admins; the server enforces it).
 *
 * Tabs (Graeme, 17 Nov 2026): Invoices first — the one place to add an
 * invoice, with the card transactions and the library — then the Inbox:
 * every invoice uploaded but not yet marked posted in QuickBooks.
 */
export default function FinancePage() {
  const { state } = useAuth();
  const [location] = useLocation();
  const user = state.status === "authenticated" ? state.user : null;
  const founder = Boolean(user && isFounderEmail(user.email));
  // The private PIN, once, on the way in (Graeme, 2026-10-27: "in case
  // anyone gets access to it"). Moving between the Finance tabs doesn't ask
  // again. Who is asked: financePinGateEnabled.
  const gate = financePinGateEnabled(user ? { isFounder: founder, hasPeopleAccess: (user as { hasPeopleAccess?: boolean }).hasPeopleAccess } : null);
  useSensitivePinGate({ enabled: gate, includeAdmins: true, entryKey: "finance", scope: "people" });
  if (!user) return null;
  const allowed = founder || Boolean((user as { isBookkeeper?: boolean }).isBookkeeper);
  if (!allowed) return <Redirect to="/" />;
  // Finance opens on the Inbox — where the accounts team work (Graeme,
  // 19 Nov 2026). Invoices has its own address now: /finance/invoices.
  const tab = location.startsWith("/finance/cash-flow") ? "cash-flow" : location.startsWith("/finance/payroll") ? "payroll"
    : location.startsWith("/finance/invoices") ? "invoices" : location.startsWith("/finance/deliveries") ? "deliveries" : "inbox";
  return (
    <div className="space-y-5">
      <PageHeader title="Finance" description={tab === "cash-flow"
        ? "The bank balance day by day: Shopify payouts in, QuickBooks bills out on their due dates, and anything you add."
        : tab === "inbox"
        ? "Everything to be processed: invoices not yet posted, and card transactions that have their invoice."
        : tab === "deliveries"
        ? "Every delivery taken in at goods-in, and which invoice it was for."
        : tab === "payroll"
        ? "The monthly payroll report from Planday (25th to 24th): hours, pay, sick days, joiners and leavers — download or email it."
        : "Card transactions that still need their invoice, and every invoice we hold."} />
      {/* The only place to add invoices, above the tabs so it's there from
          every Finance page (Graeme, 17 Nov 2026). Uploads go to the Inbox. */}
      <InvoiceUploadCard />
      {/* The main tabs: one full-width row floating on the page, a line
          between each, like The Business tabs (Graeme, 17 Nov 2026). */}
      <nav className="@container flex rounded-2xl border border-border bg-card shadow-sm overflow-hidden divide-x divide-border" aria-label="Finance">
        {FINANCE_TABS.map(t => {
          const active = tab === t.key;
          return (
            <Link key={t.key} href={t.href} aria-current={active ? "page" : undefined}
              className={cn("flex-1 basis-0 min-w-0 min-h-14 flex items-center justify-center gap-2 px-2 text-sm @2xl:text-base font-semibold transition-colors",
                active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-secondary/60")}>
              <t.icon className="hidden @xl:block w-5 h-5 flex-shrink-0" />
              <span className="min-w-0 truncate">{t.label}</span>
              {t.key === "inbox" && <InboxCount active={active} />}
            </Link>
          );
        })}
      </nav>
      {tab === "cash-flow" ? <CashFlowPanel /> : tab === "payroll" ? <PayrollPanel /> : tab === "inbox" ? <InboxTab /> : tab === "deliveries" ? <DeliveriesPanel /> : <InvoicesTab />}
    </div>
  );
}

/** How many invoices wait in the Inbox, on its tab. */
function InboxCount({ active }: { active: boolean }) {
  const inbox = useInvoiceQueue();
  const lines = useQuery<LinesResponse>({ queryKey: ["/api/finance/lines"], queryFn: () => jsonFetch(`${BASE}/api/finance/lines`) });
  const n = inboxEntries(inbox.data).length + (lines.data?.lines ?? []).filter((l) => l.status === "matched").length;
  if (!n) return null;
  return <span className={cn("rounded-full px-2 py-0.5 text-xs tabular-nums", active ? "bg-white/25" : "bg-amber-100 text-amber-900")}>{n}</span>;
}

/** Change a card transaction's status, from either tab. */
function useLineStatus() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status, statusNote }: { id: number; status: string; statusNote?: string | null }) =>
      jsonFetch(`${BASE}/api/finance/lines/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, statusNote }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] }),
    onError: (e: Error) => toast({ title: "Update failed", description: e.message, variant: "destructive" }),
  });
}

/** "Check QuickBooks now" (Graeme, 2026-11-03): after posting, the team
 *  flushes it through instead of waiting for the hourly check. */
function useQboCheck() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => jsonFetch(`${BASE}/api/finance/qbo/check-now`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }) as Promise<{ linesMarkedPosted: number; linesAutoDone: number }>,
    onSuccess: (r) => {
      toast(r.linesMarkedPosted === 0
        ? { title: "QuickBooks checked — nothing new found posted", description: "If you've just posted something, check the amount and date match the card line, or tick Posted on the line." }
        : { title: `QuickBooks checked: ${r.linesMarkedPosted} marked posted`, description: r.linesAutoDone ? `${r.linesAutoDone} had their VAT invoice — done and filed in Invoices.` : "None had a VAT invoice attached yet, so they stay in the Inbox." });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't check QuickBooks", description: e.message, variant: "destructive" }),
  });
}

/** "Graeme Carter matched this from Outstanding transactions on 17 Nov". */
function provenanceText(m: MatchedBy | undefined): string | null {
  if (!m) return null;
  const when = new Date(m.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const who = m.name ?? "Someone";
  if (m.how === "automatically") return `Invoice matched automatically on ${when}`;
  if (m.how === "from_email") return `${who} attached the invoice from the mailbox on ${when}`;
  if (m.how === "no_vat") return `${who} marked this "no VAT invoice" from Outstanding transactions on ${when}`;
  return `${who} matched this from Outstanding transactions on ${when}`;
}

const INBOX_VIEWS = [
  { key: "todo", label: "To process" },
  { key: "matched", label: "Matched to a transaction" },
  { key: "invoice", label: "Just an invoice" },
  { key: "completed", label: "Completed" },
] as const;
type InboxView = (typeof INBOX_VIEWS)[number]["key"];

/** The Inbox (Graeme, 17 Nov 2026) is "to be processed": every uploaded
 *  invoice not yet posted, and every card transaction that has its invoice
 *  (or is marked "no VAT invoice") and isn't done. A matched one carries
 *  its transaction and who matched it. Completed is a filter here. */
function InboxTab() {
  const inbox = useInvoiceQueue();
  const lines = useQuery<LinesResponse>({ queryKey: ["/api/finance/lines"], queryFn: () => jsonFetch(`${BASE}/api/finance/lines`) });
  const statusMutation = useLineStatus();
  const qboCheck = useQboCheck();
  const [view, setView] = useState<InboxView>("todo");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const data = lines.data;
  const q = search.trim().toLowerCase();
  const lineMatches = (l: FinLine) => !q || [l.descriptor, l.merchant, l.vendorId ? data?.vendors[l.vendorId]?.name : null, l.cardholder, l.amount, l.lineDate, l.statusNote]
    .some((v) => v && String(v).toLowerCase().includes(q));
  const matched = (data?.lines ?? []).filter((l) => l.status === "matched").filter(lineMatches);
  const done = (data?.lines ?? []).filter((l) => l.status === "done" || l.status === "not_needed").filter(lineMatches);
  const invoices = inboxEntries(inbox.data);
  const counts: Record<InboxView, number | null> = { todo: matched.length + invoices.length, matched: matched.length, invoice: invoices.length, completed: null };

  // Matched transactions look like the invoices below them — same size, same
  // Mark as posted / View invoice — plus what they're attached to (Graeme,
  // 18 Nov 2026: matched doesn't mean posted).
  const matchedCard = (line: FinLine) => {
        const docs = data?.documentsByLine[line.id] ?? [];
        const doc = docs.find((d) => d.docKind === "invoice") ?? docs[0] ?? null;
        const invId = doc ? invoiceIdOf(doc) : null;
        return (
          <MatchedLineCard
            key={line.id}
            line={line}
            vendor={line.vendorId ? data?.vendors[line.vendorId] ?? null : null}
            doc={doc}
            invoice={invId ? data?.attachedInvoices?.[Number(invId)] ?? null : null}
            provenance={provenanceText(data?.matchedBy?.[line.id])}
            details={expanded === line.id}
            onDetails={() => setExpanded(expanded === line.id ? null : line.id)}
            detailsRow={
              <LineRow
                line={line}
                vendor={line.vendorId ? data?.vendors[line.vendorId] ?? null : null}
                docs={docs}
                suggestionCount={data?.suggestionCounts[line.id] ?? 0}
                expanded
                onToggle={() => setExpanded(null)}
                onStatus={(status, note) => statusMutation.mutate({ id: line.id, status, statusNote: note })}
              />
            }
          />
        );
  };
  const matchedList = (ls: FinLine[]) => <div className="space-y-3">{ls.map(matchedCard)}</div>;
  // Everything view: one list, newest first — matched transactions mixed in
  // with the invoices, not grouped (Graeme, 27 Nov 2026).
  const inboxInvoices = useInboxInvoiceEntries(search);
  const combined = mergeInbox<FinLine, InboxQueueEntry>(
    matched, inboxInvoices.entries,
    (l) => data?.matchedBy?.[l.id]?.at ?? l.lineDate,
    (e) => (e.invoice as { awaitingTransactionAt?: string | null }).awaitingTransactionAt,
  );
  const lineList = (ls: FinLine[]) => (
    <div className="space-y-2">
      {ls.map((line) => (
        <LineRow
          key={line.id}
          line={line}
          vendor={line.vendorId ? data?.vendors[line.vendorId] ?? null : null}
          docs={data?.documentsByLine[line.id] ?? []}
          suggestionCount={data?.suggestionCounts[line.id] ?? 0}
          expanded={expanded === line.id}
          onToggle={() => setExpanded(expanded === line.id ? null : line.id)}
          onStatus={(status, note) => statusMutation.mutate({ id: line.id, status, statusNote: note })}
          provenance={provenanceText(data?.matchedBy?.[line.id])}
        />
      ))}
    </div>
  );
  const heading = (text: string, n: number) => (
    <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">{text} <span className="tabular-nums">· {n}</span></h3>
  );
  const loading = lines.isLoading || inbox.isLoading;

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Inbox" className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {INBOX_VIEWS.map((v) => {
          const active = view === v.key;
          const n = counts[v.key];
          return (
            <button key={v.key} role="tab" aria-selected={active} onClick={() => setView(v.key)}
              className={cn(sectionTabClass(active), "text-sm lg:text-base font-semibold flex items-center justify-center gap-2")}>
              {v.label}
              {n != null && <span className={cn("rounded-full px-2 py-0.5 text-xs tabular-nums", active ? "bg-primary/10" : "bg-secondary text-foreground")}>{n}</span>}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <SearchIcon className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground pointer-events-none" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search supplier, amount, invoice number…"
            className="pl-12 pr-10 h-12 text-base bg-white dark:bg-card shadow-sm" />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label="Clear search">
              <XCircle className="h-5 w-5" />
            </button>
          )}
        </div>
        <Button variant="outline" className="h-12" onClick={() => qboCheck.mutate()} disabled={qboCheck.isPending}
          title="Look for anything just posted in QuickBooks now, instead of waiting for the hourly check">
          {qboCheck.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-1" />}
          {qboCheck.isPending ? "Checking QuickBooks…" : "Check QuickBooks now"}
        </Button>
      </div>

      {loading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : view === "completed" ? (
        <div className="space-y-6">
          <section className="space-y-2">{heading("Transactions done", done.length)}{done.length ? lineList(done) : <p className="text-sm text-muted-foreground">None yet.</p>}</section>
          <section className="space-y-2"><h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Invoices posted</h3><PostedInvoicesList search={search} /></section>
        </div>
      ) : (
        <div className="space-y-6">
          {view === "todo" && (
            <section className="space-y-2">
              {heading("Inbox — newest first", combined.length)}
              {inboxInvoices.isLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : combined.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing here — all caught up.</p>
              ) : (
                <div className="space-y-3">
                  {combined.map((item) => item.kind === "matched"
                    ? matchedCard(item.line)
                    : <InboxRow key={`inv-${item.entry.invoice.id}`} entry={item.entry} />)}
                </div>
              )}
            </section>
          )}
          {view === "matched" && (
            <section className="space-y-2">
              {heading("Matched to a card transaction", matched.length)}
              {matched.length ? matchedList(matched) : <p className="text-sm text-muted-foreground">Nothing matched waiting.</p>}
            </section>
          )}
          {view === "invoice" && (
            <section className="space-y-2">
              {heading("Just an invoice — find its transaction", invoices.length)}
              <InboxPanel hiddenIds={[]} search={search} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function InvoicesTab() {
  const { state } = useAuth();
  const user = state.status === "authenticated" ? state.user : null;
  // The connection settings and who-has-access are the founder's.
  const isAdmin = isFounderEmail(user?.email);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("outstanding");
  const [postedFilter, setPostedFilter] = useState<(typeof POSTED_FILTERS)[number]["key"]>("any");
  const [sort, setSort] = useState<SortKey>("date_desc");
  const [search, setSearch] = useState("");
  // Opens on All dates; "Last month" etc. narrow the list (Graeme, 1 Dec 2026).
  const [dateRange, setDateRange] = useState<TxnDateRange>(ALL_DATES);
  // Whose card (Graeme, 1 Dec 2026). Nobody ticked = everyone.
  const [people, setPeople] = useState<string[]>([]);
  const [csvDragOver, setCsvDragOver] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const libraryYears = useQuery<{ years: Array<{ fy: string; n: number }> }>({
    queryKey: ["/api/finance/invoices", "years-only"],
    queryFn: () => jsonFetch(`${BASE}/api/finance/invoices?yearsOnly=1`),
  });

  const linesQuery = useQuery<LinesResponse>({
    queryKey: ["/api/finance/lines"],
    queryFn: () => jsonFetch(`${BASE}/api/finance/lines`),
  });

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return jsonFetch(`${BASE}/api/finance/uploads`, { method: "POST", body: form });
    },
    onSuccess: (r: any) => {
      toast({ title: "Statement imported", description: statementSummary(r) });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
    },
    onError: (e: Error) => toast({ title: "Import failed", description: e.message, variant: "destructive" }),
  });

  const statusMutation = useLineStatus();

  const data = linesQuery.data;
  const filtered = useMemo(() => {
    const lines = data?.lines ?? [];
    let out = lines;
    if (filter === "outstanding") out = lines.filter((l) => l.status === "open" || l.status === "identified");
    if (postedFilter === "posted") out = out.filter((l) => l.postedDetectedAt);
    else if (postedFilter === "not_posted") out = out.filter((l) => !l.postedDetectedAt);
    if (dateRange.choice !== "all") out = out.filter((l) => inTxnRange(l.lineDate, dateRange));
    if (people.length > 0) {
      const byCard = latestNameByCard(lines);
      out = out.filter((l) => matchesPeople(personOf(l, byCard), people));
    }
    const q = search.trim().toLowerCase();
    if (q) {
      out = out.filter((l) => {
        const vendor = l.vendorId ? data?.vendors[l.vendorId] : null;
        return [l.descriptor, l.merchant, vendor?.name, l.cardholder, l.cardLast4, l.statusNote, l.amount, l.lineDate]
          .some((v) => v && String(v).toLowerCase().includes(q));
      });
    }
    // The name sorted on is the one the row shows.
    const name = (l: FinLine) => ((l.vendorId ? data?.vendors[l.vendorId]?.name : null) ?? l.merchant ?? l.descriptor).toLowerCase();
    const byDate = (a: FinLine, b: FinLine) => a.lineDate.localeCompare(b.lineDate) || a.id - b.id;
    const cmp: Record<SortKey, (a: FinLine, b: FinLine) => number> = {
      date_desc: (a, b) => byDate(b, a),
      date_asc: byDate,
      name_asc: (a, b) => name(a).localeCompare(name(b)) || byDate(b, a),
      name_desc: (a, b) => name(b).localeCompare(name(a)) || byDate(b, a),
      amount_desc: (a, b) => Number(b.amount) - Number(a.amount) || byDate(b, a),
      amount_asc: (a, b) => Number(a.amount) - Number(b.amount) || byDate(b, a),
    };
    return [...out].sort(cmp[sort]);
  }, [data, filter, postedFilter, sort, search, dateRange, people]);

  const personOptions = useMemo(() => {
    const lines = data?.lines ?? [];
    // Names by card from every transaction, so an old "Graeme" line counts
    // as Graeme Carter.
    return cardholderOptions(filter === "outstanding" ? lines.filter((l) => l.status === "open" || l.status === "identified") : lines, latestNameByCard(lines));
  }, [data, filter]);

  // Opens on the signed-in person's own card, once the names are in (Graeme,
  // 1 Dec 2026: "so we only see our own ones on first login"). Once only —
  // after that the filter is theirs to change.
  const peopleDefaulted = useRef(false);
  useEffect(() => {
    if (peopleDefaulted.current || personOptions.length === 0) return;
    peopleDefaulted.current = true;
    setPeople(defaultPeopleFor(user?.name, personOptions));
  }, [personOptions, user?.name]);

  const sections = useMemo(() => {
    const lines = data?.lines ?? [];
    const sum = (ls: FinLine[]) => ({ count: ls.length, total: ls.reduce((s, l) => s + Number(l.amount), 0) });
    return {
      outstanding: sum(lines.filter((l) => l.status === "open" || l.status === "identified")),
      library: { count: (libraryYears.data?.years ?? []).reduce((n, y) => n + y.n, 0), total: null },
    } satisfies Record<(typeof FILTERS)[number]["key"], { count: number; total: number | null }>;
  }, [data, libraryYears.data]);


  return (
    <div className="space-y-6">
      {/* Section tabs, then that section's action + Filter / Sort, then search
          (Graeme, 2026-11-03: make it obvious which section you're in). */}
      <div className="space-y-3">
        <div role="tablist" aria-label="Transactions" className="grid grid-cols-2 gap-2">
          {FILTERS.map((f) => {
            const active = filter === f.key;
            const { count, total } = sections[f.key];
            return (
              <button
                key={f.key}
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(f.key)}
                className={sectionTabClass(active)}
              >
                <span className="flex items-center justify-center gap-2 text-sm lg:text-base font-semibold">
                  {f.label}
                  <span className={cn("rounded-full px-2 py-0.5 text-xs tabular-nums", active ? "bg-primary/10" : "bg-secondary text-foreground")}>{count}</span>
                </span>
                <span className="block text-xs mt-0.5 tabular-nums text-muted-foreground">
                  {total == null ? SECTION_NOTES[f.key] : `${gbp(total)} ${SECTION_NOTES[f.key]}`}
                </span>
              </button>
            );
          })}
        </div>

        {/* The card statement belongs with the transactions it brings in. */}
        {filter === "outstanding" && (
          <Card
            className={`rounded-xl transition-colors ${csvDragOver ? "bg-primary/10 outline-dashed outline-2 outline-primary" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setCsvDragOver(true); }}
            onDragLeave={() => setCsvDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setCsvDragOver(false);
              const f = Array.from(e.dataTransfer.files).find((x) => x.name.toLowerCase().endsWith(".csv"));
              if (f) uploadMutation.mutate(f);
            }}
          >
            <CardContent className="p-3 sm:px-4 flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="font-semibold flex items-start gap-2"><Upload className="h-4 w-4 mt-1 shrink-0 text-primary" /> Card statement</div>
                <div className="text-xs text-muted-foreground">Capital on Tap CSV — drop it here. Re-uploading overlapping exports is safe.</div>
              </div>
              <input
                ref={fileInput}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) uploadMutation.mutate(f);
                  e.target.value = "";
                }}
              />
              <div className="shrink-0 flex flex-col items-start sm:items-end">
                <Button variant="outline" onClick={() => fileInput.current?.click()} disabled={uploadMutation.isPending}>
                  {uploadMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Upload className="h-4 w-4 mr-2" />}
                  {uploadMutation.isPending ? "Uploading and matching…" : "Upload CSV"}
                </Button>
                <UndoUploadLink />
              </div>
            </CardContent>
          </Card>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {filter === "outstanding" && (
            <Button variant="secondary" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4 mr-1" /> Add a transaction
            </Button>
          )}
          {filter !== "library" && <div className="ml-auto flex flex-wrap justify-end gap-2">
            <TransactionDateFilter value={dateRange} onChange={setDateRange} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant={postedFilter === "any" && people.length === 0 ? "outline" : "default"}>
                  <FilterIcon className="h-4 w-4 mr-1" />
                  {filterLabel(POSTED_FILTERS.find((p) => p.key === postedFilter && p.key !== "any")?.label ?? null, people)}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="bottom" collisionPadding={12} className="w-64 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto">
                <DropdownMenuLabel>Posted in QuickBooks</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={postedFilter} onValueChange={(v) => setPostedFilter(v as typeof postedFilter)}>
                  {POSTED_FILTERS.map((f) => (
                    <DropdownMenuRadioItem key={f.key} value={f.key} className="py-2">{f.key === "any" ? "Either (no filter)" : f.label}</DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Whose card</DropdownMenuLabel>
                <DropdownMenuCheckboxItem className="py-2" checked={people.length === 0}
                  onSelect={(e) => e.preventDefault()} onCheckedChange={() => setPeople([])}>
                  Everyone
                </DropdownMenuCheckboxItem>
                {personOptions.map((p) => (
                  <DropdownMenuCheckboxItem key={p.name} className="py-2" checked={people.includes(p.name)}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={(on) => setPeople((cur) => on ? [...cur, p.name] : cur.filter((n) => n !== p.name))}>
                    <span className="flex-1">{p.name}</span>
                    <span className="ml-3 text-xs text-muted-foreground tabular-nums">{p.count}</span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" aria-label="Sort transactions">
                  <ArrowUpDown className="h-4 w-4 mr-1" /><span>Sort<span className="hidden sm:inline">: {SORTS.find((o) => o.key === sort)?.label}</span></span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuRadioGroup value={sort} onValueChange={(v) => setSort(v as SortKey)}>
                  {SORTS.map((o) => <DropdownMenuRadioItem key={o.key} value={o.key} className="py-2">{o.label}</DropdownMenuRadioItem>)}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>}
        </div>

        {filter !== "library" && <div className="relative">
          <SearchIcon className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground pointer-events-none" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search supplier, amount, card, note…"
            className="pl-12 pr-10 h-12 text-base bg-white dark:bg-card shadow-sm"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
            >
              <XCircle className="h-5 w-5" />
            </button>
          )}
        </div>}
      </div>

      {/* A hand-added transaction and its card-statement copy, for a person
          to merge or keep apart (Graeme, 1 Dec 2026). */}
      {filter === "outstanding" && data && (
        <DuplicateReview lines={data.lines} vendorName={(id) => (id ? data.vendors[id]?.name ?? null : null)} />
      )}

      {/* Lines, or every invoice we hold */}
      {filter === "library" ? (
        <InvoicesLibraryPanel showUpload={false} />
      ) : linesQuery.isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : filtered.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-muted-foreground">Nothing here — all caught up.</CardContent></Card>
      ) : (
        <div className="space-y-2">
          {filtered.map((line) => (
            <LineRow
              key={line.id}
              line={line}
              vendor={line.vendorId ? data?.vendors[line.vendorId] ?? null : null}
              docs={data?.documentsByLine[line.id] ?? []}
              suggestionCount={data?.suggestionCounts[line.id] ?? 0}
              expanded={expanded === line.id}
              onToggle={() => setExpanded(expanded === line.id ? null : line.id)}
              onStatus={(status, note) => statusMutation.mutate({ id: line.id, status, statusNote: note })}
            />
          ))}
        </div>
      )}

      {isAdmin && <AdminPanel />}
      {adding && <AddLineDialog onClose={() => setAdding(false)} onAdded={() => { setFilter("outstanding"); setSearch(""); }} />}
    </div>
  );
}

/** Add a transaction by hand (Graeme, 2026-09-28) — paid from another bank
 *  account, or missing from the card export. It lands as "Needs invoice"
 *  and then behaves like every other line. */
function AddLineDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const [lineDate, setLineDate] = useState(today);
  const [descriptor, setDescriptor] = useState("");
  const [merchant, setMerchant] = useState("");
  const [amount, setAmount] = useState("");
  const [paidFrom, setPaidFrom] = useState("");
  const [note, setNote] = useState("");
  const amountNum = Number(amount.replace(/[£,\s]/g, ""));
  const amountOk = amount.trim() !== "" && Number.isFinite(amountNum) && amountNum !== 0;
  const canSave = !!lineDate && descriptor.trim() !== "" && amountOk;

  const add = useMutation({
    mutationFn: () => jsonFetch(`${BASE}/api/finance/lines`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lineDate,
        descriptor: descriptor.trim(),
        merchant: merchant.trim() || null,
        amount: Math.round(amountNum * 100) / 100,
        paidFrom: paidFrom.trim() || null,
        note: note.trim() || null,
      }),
    }),
    onSuccess: () => {
      toast({ title: "Transaction added", description: "It's in Outstanding transactions as \"Needs invoice\"." });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/summary"] });
      onAdded();
      onClose();
    },
    onError: (e: Error) => toast({ title: "Couldn't add it", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[520px] max-h-[92dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Add a transaction</DialogTitle></DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => { e.preventDefault(); if (canSave && !add.isPending) add.mutate(); }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="fin-add-date">Date</Label>
              <Input id="fin-add-date" type="date" value={lineDate} max={today} onChange={(e) => setLineDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fin-add-amount">Amount (£)</Label>
              <Input id="fin-add-amount" inputMode="decimal" placeholder="e.g. 42.50" value={amount} onChange={(e) => setAmount(e.target.value)} />
              {amount.trim() !== "" && !amountOk && <p className="text-xs text-destructive">Enter an amount like 42.50</p>}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fin-add-desc">What the statement says</Label>
            <Input id="fin-add-desc" placeholder="e.g. AMZN MKTP UK*2X4YZ" value={descriptor} onChange={(e) => setDescriptor(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fin-add-merchant">Supplier <span className="text-muted-foreground font-normal">(if you know it)</span></Label>
            <SupplierNameInput id="fin-add-merchant" value={merchant} onChange={setMerchant} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fin-add-from">Paid from</Label>
            <Input id="fin-add-from" placeholder="e.g. Allica current account, Graeme's card" value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fin-add-note">Note <span className="text-muted-foreground font-normal">(optional)</span></Label>
            <Textarea id="fin-add-note" rows={2} placeholder="Anything that helps find the invoice" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!canSave || add.isPending}>
              {add.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />} Add transaction
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const TRANSACTION_SOURCE: Record<string, string> = {
  capital_on_tap: "Capital on Tap card, from a CSV upload",
  allica: "Allica bank, from a CSV upload",
  manual: "added by hand",
  backlog_seed: "from the backlog list",
};

/**
 * An Inbox transaction that has its invoice but isn't posted yet (Graeme,
 * 18 Nov 2026). Laid out like the invoice cards: who and when on the left,
 * what it is and the note, the amount on the right; then what it's attached
 * to; then Mark as posted and View invoice. Posting closes it once posted
 * and invoiced, exactly as the switch on the transaction does.
 */
function MatchedLineCard({ line, vendor, doc, invoice, provenance, details, onDetails, detailsRow }: {
  line: FinLine;
  vendor: FinVendor | null;
  doc: FinDocMeta | null;
  invoice: AttachedInvoice | null;
  provenance: string | null;
  details: boolean;
  onDetails: () => void;
  detailsRow: ReactNode;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showFile, setShowFile] = useState(false);
  const [confirmPost, setConfirmPost] = useState(false);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
  };
  const markPosted = useMutation({
    mutationFn: () => jsonFetch(`${BASE}/api/finance/lines/${line.id}/posted`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ posted: true }),
    }),
    onSuccess: (r: { autoDone?: boolean }) => {
      toast(r.autoDone ? AUTO_DONE_TOAST : { title: "Marked as posted", description: "It stays in the Inbox until it has its VAT invoice." });
      refresh();
    },
    onError: (e: Error) => toast({ title: "Couldn't save that", description: e.message, variant: "destructive" }),
  });
  const detach = useMutation({
    mutationFn: () => jsonFetch(`${BASE}/api/finance/invoices/${invoice!.id}/detach`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }),
    onSuccess: () => { toast({ title: "Invoice taken off this transaction", description: "It's back in the Inbox to match again." }); refresh(); },
    onError: (e: Error) => toast({ title: "Couldn't take it off", description: e.message, variant: "destructive" }),
  });
  // "It's actually an order confirmation" (Graeme, 19 Nov 2026): relabel the
  // document here; anything but a VAT invoice sends it back to Outstanding.
  const relabel = useMutation({
    mutationFn: (docKind: string) => jsonFetch(`${BASE}/api/finance/documents/${doc!.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ docKind }),
    }),
    onSuccess: (_r, docKind) => {
      toast(docKind === "invoice"
        ? { title: "Marked as the VAT invoice" }
        : { title: `Marked as ${DOC_KINDS.find((k) => k.value === docKind)?.label.toLowerCase() ?? "something else"}`, description: "Back in Outstanding until the VAT invoice comes." });
      refresh();
    },
    onError: (e: Error) => toast({ title: "Couldn't change it", description: e.message, variant: "destructive" }),
  });
  const supplier = invoice?.supplierName ?? vendor?.name ?? line.merchant ?? line.descriptor;
  const amount = invoice?.totalAmount ? invoiceMoney(invoice.totalAmount, invoice.currency) : `£${Number(line.amount).toFixed(2)}`;
  const onCard = [
    `${vendor?.name ?? line.merchant ?? line.descriptor}`,
    `£${Number(line.amount).toFixed(2)} on ${ukDate(line.lineDate)}`,
    line.cardLast4 ? `card ${line.cardLast4}` : null,
    line.cardholder,
  ].filter(Boolean).join(" · ");
  const source = TRANSACTION_SOURCE[line.source] ?? null;
  const busy = markPosted.isPending || detach.isPending || relabel.isPending;
  return (
    <Card><CardContent className="p-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-start gap-x-4 gap-y-2">
        <div className="sm:w-56 lg:w-64 shrink-0 min-w-0">
          <div className="font-semibold break-words">{supplier}</div>
          <div className="text-sm text-muted-foreground break-words">
            {invoice?.invoiceDate ? ukDate(invoice.invoiceDate) : line.lineDate}
            {invoice?.invoiceNumber ? ` · No. ${invoice.invoiceNumber}` : ""}
          </div>
          {provenance && <div className="text-xs text-muted-foreground break-words">{provenance}</div>}
        </div>
        <div className="flex-1 min-w-0 flex flex-wrap items-center gap-2">
          <LineCategoryInline line={line} />
          <CostSpreadPicker target={{ lineId: line.id }} spread={spreadOf(line)} defaultFrom={line.lineDate.slice(0, 7)} compact />
          {invoice
            ? <InvoiceNotes invoice={invoice} layout="inline" showCategory={false} />
            : <span className="text-sm text-muted-foreground italic">{line.statusNote ?? ""}</span>}
        </div>
        <div className="shrink-0 sm:text-right font-bold tabular-nums text-lg leading-9">{amount}</div>
      </div>

      <div className="rounded-xl border-2 border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20 px-4 py-3 flex items-start gap-3">
        <Paperclip className="h-5 w-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="font-semibold">Invoice attached to this transaction — not posted yet</div>
          {doc && (
            <label className="flex items-center gap-2 flex-wrap text-sm my-1">
              <span className="font-medium">This document is a</span>
              <select value={doc.docKind} disabled={busy} onChange={(e) => relabel.mutate(e.target.value)}
                className="h-9 rounded-lg border-2 border-emerald-300 bg-background px-2 font-semibold">
                {DOC_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </label>
          )}
          <div className="text-sm break-words">{onCard}</div>
          <div className="text-xs text-muted-foreground break-words">
            {source ? `${source[0].toUpperCase()}${source.slice(1)}` : null}
            {invoice?.vatAmount != null ? `${source ? " · " : ""}VAT on the invoice ${invoiceMoney(invoice.vatAmount, invoice.currency)}` : ""}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => setConfirmPost(true)}>
          {markPosted.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1" />} Mark as posted
        </Button>
        {doc && (
          <Button variant="outline" aria-expanded={showFile} onClick={() => setShowFile((v) => !v)}>
            <Eye className="h-4 w-4 mr-1" /> {showFile ? "Hide invoice" : "View invoice"}
          </Button>
        )}
        <Button variant="ghost" size="sm" aria-expanded={details} onClick={onDetails}>{details ? "Hide transaction" : "Transaction details"}</Button>
        {invoice && (
          <Button variant="ghost" size="sm" className="sm:ml-auto" disabled={busy} onClick={() => detach.mutate()}>Wrong transaction — take it off</Button>
        )}
        {(doc || invoice) && (
          <DeleteWrongFileButton
            className={invoice ? "" : "sm:ml-auto"}
            target={doc ? { documentId: doc.id } : { invoiceId: invoice!.id }}
            what={[supplier, amount, doc?.fileName].filter(Boolean).join(" · ")}
          />
        )}
      </div>

      <ConfirmPostedDialog open={confirmPost} onOpenChange={setConfirmPost}
        what={`${supplier} · ${amount}`}
        onConfirm={() => markPosted.mutate()} />
      {showFile && doc && <FilePreview url={`${BASE}/api/finance/documents/${doc.id}/file`} mime={doc.fileMime} name={doc.fileName} />}
      {details && detailsRow}
    </CardContent></Card>
  );
}

/** The transaction's category, compact, for the matched card's headline row. */
function LineCategoryInline({ line }: { line: FinLine }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (categoryId: number | null) =>
      jsonFetch(`${BASE}/api/finance/lines/${line.id}/category`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ categoryId }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] }),
    onError: (e: Error) => toast({ title: "Couldn't save the category", description: e.message, variant: "destructive" }),
  });
  const value = save.isPending ? (save.variables ?? null) : line.categoryId;
  return <CategorySelect value={value} onChange={(id) => save.mutate(id)} required disabled={save.isPending} className="shrink-0 max-w-full" allowAdd />;
}

/** The category on a transaction's row, on its own line under the name so
 *  the name keeps its room: the name, or an amber "No category yet". */
function LineCategoryLine({ categoryId }: { categoryId: number | null }) {
  const all = useFinanceCategories(true);
  const name = categoryName(all.data, categoryId);
  return name
    ? <div className="text-xs font-semibold text-foreground/80 break-words">{name}</div>
    : <div className="text-xs font-medium text-amber-700 dark:text-amber-400">No category yet</div>;
}

function LineRow({
  line,
  vendor,
  docs,
  suggestionCount,
  expanded,
  onToggle,
  onStatus,
  provenance,
}: {
  line: FinLine;
  vendor: FinVendor | null;
  docs: FinDocMeta[];
  suggestionCount: number;
  expanded: boolean;
  onToggle: () => void;
  onStatus: (status: string, note?: string | null) => void;
  /** In the Inbox: who matched it, when and how. */
  provenance?: string | null;
}) {
  // The pill says what we actually HOLD, not just "Document found": a VAT
  // invoice beats an order confirmation beats the generic label (Graeme,
  // 2026-09-10).
  // Say WHY a line is done when QuickBooks closed it, so a wrong auto-close
  // is easy to spot in Completed and reopen.
  const baseStatus = line.status === "done" && line.qboTxnId
    ? { label: "Posted in QuickBooks", tone: "bg-indigo-100 text-indigo-900" }
    : STATUS_LABELS[line.status] ?? STATUS_LABELS.open;
  const hasInvoiceDoc = docs.some(d => d.docKind === "invoice");
  const hasConfirmationDoc = docs.some(d => d.docKind === "order_confirmation");
  const hasProformaDoc = docs.some(d => d.docKind === "proforma");
  const noVat = noVatInstruction(line);
  const status = noVat && line.status !== "done" && line.status !== "not_needed"
    ? { label: noVat.pill, tone: "bg-violet-600 text-white" }
    : (line.status === "matched" || line.status === "identified") && hasInvoiceDoc
    ? { label: "Invoice attached", tone: "bg-emerald-100 text-emerald-900" }
    : (line.status === "matched" || line.status === "identified") && hasProformaDoc
      ? { label: "Pro forma — needs VAT invoice", tone: "bg-amber-100 text-amber-900" }
    : (line.status === "matched" || line.status === "identified") && hasConfirmationDoc
      ? { label: "Order confirmation — needs VAT invoice", tone: "bg-sky-100 text-sky-900" }
      : baseStatus;
  return (
    <Card className={noVat ? "border-2 border-violet-300 bg-violet-50/70 dark:bg-violet-950/20" : undefined}>
      <div className="flex flex-wrap items-center">
      <button className="flex-1 min-w-[min(100%,22rem)] text-left" onClick={onToggle}>
        <div className="flex items-center gap-3 px-4 py-3">
          {expanded ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
          <div className="flex-1 min-w-0">
            <div className="font-medium truncate">{vendor?.name ?? line.merchant ?? line.descriptor}</div>
            {docs.some((d) => d.docSource === "auto_match") && (
              <div className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Invoice matched automatically</div>
            )}
            <div className="text-xs text-muted-foreground truncate">
              {line.lineDate}
              {line.cardholder ? ` · ${line.cardholder}` : ""}
              {line.cardLast4 ? ` · card ${line.cardLast4}` : ""}
              {line.originalCurrency && line.originalCurrency !== "GBP" ? ` · ${line.originalAmount} ${line.originalCurrency}` : ""}
              {line.source === "manual" ? " · added by hand" : ""}
            </div>
            <LineCategoryLine categoryId={line.categoryId} />
            <SpreadBadge spread={spreadOf(line)} className="mt-1" />
            {provenance && <div className="text-xs font-medium text-primary">{provenance}</div>}
          </div>
          <div className="text-right shrink-0">
            <div className="font-semibold tabular-nums">£{Number(line.amount).toFixed(2)}</div>
          </div>
          <Badge className={`${status.tone} shrink-0`}>{status.label}</Badge>
          {!(line.status === "done" && line.qboTxnId) && (
            <Badge variant="outline" className={`shrink-0 ${line.postedDetectedAt ? "text-indigo-700 border-indigo-300" : "text-muted-foreground"}`}>
              {line.postedDetectedAt ? "Posted" : "Not posted"}
            </Badge>
          )}
          {docs.length > 0 && <Paperclip className="h-4 w-4 text-emerald-600 shrink-0" />}
          {line.chaseCount > 0 && line.status !== "done" && (
            <Badge variant="outline" className="shrink-0 text-amber-700 border-amber-400">chased {line.chaseCount}×</Badge>
          )}
          {suggestionCount > 0 && line.status !== "done" && !hasInvoiceDoc && (
            <Badge variant="outline" className="shrink-0"><Mail className="h-3 w-3 mr-1" />{suggestionCount}</Badge>
          )}
        </div>
      </button>
      {/* Where to get the invoice, without opening it (Graeme, 26 Nov 2026). */}
      {vendor && line.status !== "done" && !hasInvoiceDoc && !noVat && (
        <div className="px-4 pb-3 sm:pb-0 sm:pl-0 sm:pr-4 has-[form]:basis-full has-[form]:pl-11 has-[form]:pb-3">
          <BillingPortalChip vendorId={vendor.id} vendorName={vendor.name} portalUrl={vendor.portalUrl} />
        </div>
      )}
      </div>
      {expanded && (
        <CardContent className="border-t pt-4 space-y-4">
          {noVat ? <NoVatPanel line={line} info={noVat} /> : line.statusNote && <p className="text-sm text-muted-foreground italic">“{line.statusNote}”</p>}
          <LineCategory line={line} />
          <CostSpreadPicker target={{ lineId: line.id }} spread={spreadOf(line)} defaultFrom={line.lineDate.slice(0, 7)} />
          <PostedToggle line={line} />
          {/* The VAT invoice, big and shown straight away — the thing the
              accounts team check (Graeme, 2026-11-03). */}
          {docs.filter((d) => d.docKind === "invoice").map((d) => (
            <div key={d.id} className="rounded-2xl border-2 border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20 p-3 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Badge className="bg-emerald-600 text-white">VAT invoice</Badge>
                <span className="font-medium truncate flex-1 min-w-0">{d.fileName}</span>
                {coversSeveral(d) && <span className="text-xs text-muted-foreground whitespace-nowrap">covers {d.coversLines} transactions</span>}
                <Button size="sm" variant="outline" asChild>
                  <a href={`${BASE}/api/finance/documents/${d.id}/file`} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4 mr-1" /> Open in a new tab</a>
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <a href={`${BASE}/api/finance/documents/${d.id}/file?download=1`}><Download className="h-4 w-4 mr-1" /> Download</a>
                </Button>
              </div>
              <FilePreview url={`${BASE}/api/finance/documents/${d.id}/file`} mime={d.fileMime} name={d.fileName} className="h-[60dvh]" />
            </div>
          ))}
          <DocumentsBlock line={line} docs={docs} />
          {/* Hunting for an invoice only matters while one is expected. */}
          {line.status !== "done" && line.status !== "not_needed" && !noVat && <SupplierFieldsBlock line={line} />}
          {line.status !== "done" && line.status !== "not_needed" && !noVat && <AddFileControl line={line} />}
          {/* Once the VAT invoice is in, mailbox suggestions are just noise. */}
          {(line.status === "open" || line.status === "identified" || line.status === "matched") && !hasInvoiceDoc && !noVat && (
            <SuggestionsBlock lineId={line.id} />
          )}
          {line.status !== "done" && line.status !== "not_needed" && !noVat && <ChaseSupplierBlock line={line} />}
          {vendor && <VendorBlock vendor={vendor} />}
          <StatusButtons line={line} hasInvoiceDoc={hasInvoiceDoc} onStatus={onStatus} />
          <details className="border-t pt-3">
            <summary className="cursor-pointer text-sm font-medium">Who did what, when</summary>
            <div className="mt-2"><HistoryList type="line" id={line.id} /></div>
          </details>
        </CardContent>
      )}
    </Card>
  );
}

/** Supplier contact + order reference — extracted from an attached order
 *  confirmation or typed by hand. Autosaves on blur with visible state.
 *  The chase button lives further down the card, below the mailbox
 *  suggestions (Graeme, 2026-09-10). */
function SupplierFieldsBlock({ line }: { line: FinLine }) {
  const queryClient = useQueryClient();
  const [orderRef, setOrderRef] = useState(line.orderReference ?? "");
  const [supEmail, setSupEmail] = useState(line.supplierEmail ?? "");
  const [supSite, setSupSite] = useState(line.supplierWebsite ?? "");
  const [fieldState, setFieldState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  const saveFields = useMutation({
    mutationFn: () =>
      jsonFetch(`${BASE}/api/finance/lines/${line.id}/supplier`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderReference: orderRef || null,
          supplierEmail: supEmail || null,
          supplierWebsite: supSite || null,
        }),
      }),
    onMutate: () => setFieldState("saving"),
    onSuccess: () => {
      setFieldState("saved");
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: () => setFieldState("error"),
  });
  const dirty =
    (orderRef || "") !== (line.orderReference ?? "") ||
    (supEmail || "") !== (line.supplierEmail ?? "") ||
    (supSite || "") !== (line.supplierWebsite ?? "");
  const onBlur = () => { if (dirty) saveFields.mutate(); };

  return (
    <div>
      <div className="text-sm font-medium mb-2 flex items-center justify-between gap-2">
        <span>Supplier &amp; order</span>
        <span className={`text-xs ${fieldState === "error" ? "text-destructive" : fieldState === "saved" ? "text-emerald-600" : "text-muted-foreground"}`}>
          {fieldState === "saving" && "Saving…"}
          {fieldState === "saved" && "Saved ✓"}
          {fieldState === "error" && "Not saved — check the values"}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <Label className="text-xs">Order number</Label>
          <Input value={orderRef} onChange={(e) => { setOrderRef(e.target.value); setFieldState("idle"); }} onBlur={onBlur} placeholder="e.g. ALX-2214" />
        </div>
        <div>
          <Label className="text-xs">Supplier email</Label>
          <Input value={supEmail} onChange={(e) => { setSupEmail(e.target.value); setFieldState("idle"); }} onBlur={onBlur} placeholder="sales@supplier.co.uk" />
        </div>
        <div>
          <Label className="text-xs">Website</Label>
          <Input value={supSite} onChange={(e) => { setSupSite(e.target.value); setFieldState("idle"); }} onBlur={onBlur} placeholder="https://supplier.co.uk" />
        </div>
      </div>
      {supSite && (
        <a href={supSite} target="_blank" rel="noopener noreferrer" className="inline-block mt-1 text-xs underline text-muted-foreground hover:text-foreground">
          {supSite.replace(/^https?:\/\//, "")}
        </a>
      )}
    </div>
  );
}

/** The transaction in one line, for the attach pop-up. */
function lineSummary(line: FinLine): string {
  return [line.merchant ?? line.descriptor, `£${Number(line.amount).toFixed(2)} on ${line.lineDate}`, line.cardLast4 ? `card ${line.cardLast4}` : null, line.cardholder]
    .filter(Boolean).join(" · ");
}

/** Attach files to a line AFTER the "What are you attaching?" pop-up
 *  (Graeme, 19 Nov 2026) — nothing is saved until the kind is confirmed. */
function useAttachWithConfirm(line: FinLine) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<File[] | null>(null);
  const upload = useMutation({
    mutationFn: async ({ files, kind, spread }: { files: File[]; kind: string; spread: Spread | null }) => {
      let autoDone = false;
      for (const file of files) {
        const form = new FormData();
        form.append("file", file);
        form.append("docKind", kind);
        const r = await jsonFetch(`${BASE}/api/finance/lines/${line.id}/documents`, { method: "POST", body: form }) as { autoDone?: boolean };
        autoDone = autoDone || !!r.autoDone;
      }
      // The optional "Spread the cost" from the pop-up (1 Dec 2026).
      if (spread) {
        await jsonFetch(`${BASE}/api/finance/lines/${line.id}/spread`, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spread }),
        });
      }
      return { autoDone, kind };
    },
    onSuccess: (r) => {
      setPending(null);
      toast(r.autoDone ? AUTO_DONE_TOAST : r.kind === "invoice"
        ? { title: "VAT invoice attached", description: "The transaction is in the Inbox, ready to post." }
        : { title: `${DOC_KINDS.find((k) => k.value === r.kind)?.label ?? "Document"} attached`, description: "It stays in Outstanding until the VAT invoice comes." });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Upload failed", description: e.message, variant: "destructive" }),
  });
  const dialog = (
    <AttachConfirmDialog files={pending} kinds={DOC_KINDS} what={lineSummary(line)} busy={upload.isPending}
      defaultSpreadFrom={line.lineDate.slice(0, 7)}
      onCancel={() => setPending(null)} onConfirm={(kind, spread) => pending && upload.mutate({ files: pending, kind, spread })} />
  );
  return { ask: (files: File[]) => { if (files.length) setPending(files); }, dialog, busy: upload.isPending };
}

/** "Add file" with an up-front kind choice — sits with the other ways of
 *  getting evidence onto the line (just above the mailbox suggestions),
 *  away from the stored-documents list so the two kind dropdowns can't be
 *  confused (Graeme, 2026-09-10). */
function AddFileControl({ line }: { line: FinLine }) {
  const input = useRef<HTMLInputElement>(null);
  const attach = useAttachWithConfirm(line);
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-sm font-medium">Attach from this device:</span>
      <input
        ref={input}
        type="file"
        accept=".pdf,image/*"
        multiple
        className="hidden"
        onChange={(e) => { attach.ask(Array.from(e.target.files ?? [])); e.target.value = ""; }}
      />
      <Button size="sm" variant="outline" onClick={() => input.current?.click()} disabled={attach.busy}>
        {attach.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4 mr-1" />} Add file
      </Button>
      {attach.dialog}
    </div>
  );
}

/** The chase-for-VAT-invoice button + history. Reads the supplier email
 *  from the line (kept fresh by the fields block's autosave). */
function ChaseSupplierBlock({ line }: { line: FinLine }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [chaseOpen, setChaseOpen] = useState(false);
  const supEmail = line.supplierEmail ?? "";
  const orderRef = line.orderReference ?? "";
  const merchant = line.merchant ?? line.descriptor;
  const defaultSubject = `VAT invoice request${orderRef ? ` — order ${orderRef}` : ""}`;
  const defaultMessage =
    `Hi,\n\nPlease could you send us a VAT invoice for ${orderRef ? `order ${orderRef}` : "our recent order"}` +
    ` (${merchant}, £${Number(line.amount).toFixed(2)}, ${line.lineDate})?\n\n` +
    `Please reply to accounts@thecalzonekitchen.co.uk.\n\nThanks,\nThe Calzone Kitchen — Accounts`;
  const [chaseTo, setChaseTo] = useState("");
  const [chaseSubject, setChaseSubject] = useState("");
  const [chaseMessage, setChaseMessage] = useState("");
  const openChase = () => {
    setChaseTo(supEmail);
    setChaseSubject(defaultSubject);
    setChaseMessage(defaultMessage);
    setChaseOpen(true);
  };
  const chase = useMutation({
    mutationFn: () =>
      jsonFetch(`${BASE}/api/finance/lines/${line.id}/chase`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toEmail: chaseTo.trim(), subject: chaseSubject.trim(), message: chaseMessage }),
      }),
    onSuccess: () => {
      toast({ title: "Chase email sent", description: `Sent to ${chaseTo.trim()} — replies go to accounts@.` });
      setChaseOpen(false);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Chase not sent", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="flex items-center gap-3 flex-wrap">
      <Button size="sm" onClick={openChase} disabled={!supEmail.trim()}>
        <Mail className="h-4 w-4 mr-1" /> Chase supplier for VAT invoice
      </Button>
      {!supEmail.trim() && <span className="text-xs text-muted-foreground">Needs a supplier email first (Supplier &amp; order above).</span>}
      {line.chaseCount > 0 && (
        <Badge variant="outline" className="text-amber-700 border-amber-400">
          Chased {line.chaseCount}× — last {line.lastChasedAt ? new Date(line.lastChasedAt).toLocaleDateString("en-GB") : ""}
        </Badge>
      )}

      {chaseOpen && (
        <div className="fixed inset-0 z-[150] bg-black/60 flex items-center justify-center p-4" onClick={() => setChaseOpen(false)}>
          <div className="bg-background rounded-2xl w-full max-w-xl p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold">Chase {merchant} for a VAT invoice</div>
            {line.chaseCount > 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-400 font-medium">
                ⚠ Already chased {line.chaseCount}× — last on {line.lastChasedAt ? new Date(line.lastChasedAt).toLocaleDateString("en-GB") : "?"}. Send again?
              </p>
            )}
            <div>
              <Label className="text-xs">To</Label>
              <Input value={chaseTo} onChange={(e) => setChaseTo(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Subject</Label>
              <Input value={chaseSubject} onChange={(e) => setChaseSubject(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Message</Label>
              <textarea
                value={chaseMessage}
                onChange={(e) => setChaseMessage(e.target.value)}
                rows={8}
                className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Sends from The Calzone Kitchen — Accounts; replies go to accounts@thecalzonekitchen.co.uk.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setChaseOpen(false)}>Cancel</Button>
              <Button size="sm" onClick={() => chase.mutate()} disabled={chase.isPending || !chaseTo.trim() || !chaseSubject.trim() || !chaseMessage.trim()}>
                {chase.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Mail className="h-4 w-4 mr-1" />} Send
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function DocumentsBlock({ line, docs }: { line: FinLine; docs: FinDocMeta[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState<FinDocMeta | null>(null);
  // A dropped file asks what it is before it's saved (19 Nov 2026).
  const attach = useAttachWithConfirm(line);
  const retag = useMutation({
    mutationFn: ({ id, docKind }: { id: number; docKind: string }) =>
      jsonFetch(`${BASE}/api/finance/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ docKind }),
      }),
    onSuccess: (r: { autoDone?: boolean }) => {
      if (r.autoDone) toast(AUTO_DONE_TOAST);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't change the type", description: e.message, variant: "destructive" }),
  });
  const takeOff = useMutation({
    mutationFn: (d: FinDocMeta) => jsonFetch(`${BASE}/api/finance/invoices/${invoiceIdOf(d)}/detach`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }),
    onSuccess: (_r, d) => {
      toast({ title: "Back in the invoice queue", description: coversSeveral(d) ? `Taken off all ${d.coversLines} transactions.` : "It won't be matched to this transaction again." });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't take it off", description: e.message, variant: "destructive" }),
  });

  return (
    <div
      className={`rounded-lg transition-colors ${dragOver ? "bg-primary/10 outline-dashed outline-2 outline-primary p-2 -m-2" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        attach.ask(Array.from(e.dataTransfer.files));
      }}
    >
      {attach.dialog}
      <div className="text-sm font-medium mb-2">Documents</div>
      {docs.length === 0 && (
        <p className="text-sm text-muted-foreground mb-2">None yet — drop a PDF or photo here, or use Add file below.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {docs.map((d) => (
          <div key={d.id} className="inline-flex items-center rounded border text-sm overflow-hidden">
            <button
              onClick={() => setPreview(d)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 hover:bg-accent"
              title="Preview"
            >
              <FileText className="h-4 w-4" />
              <span className="max-w-[220px] truncate">{d.fileName}</span>
              {coversSeveral(d) && <span className="text-xs text-muted-foreground whitespace-nowrap">covers {d.coversLines} transactions</span>}
            </button>
            <select
              value={d.docKind}
              onChange={(e) => retag.mutate({ id: d.id, docKind: e.target.value })}
              className="border-l bg-transparent text-xs px-1.5 py-1.5 text-muted-foreground hover:bg-accent cursor-pointer"
              title="What this document is"
            >
              {DOC_KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
            <a
              href={`${BASE}/api/finance/documents/${d.id}/file?download=1`}
              className="px-2 py-1.5 border-l hover:bg-accent text-muted-foreground"
              title="Download"
            >
              <Download className="h-4 w-4" />
            </a>
            {invoiceIdOf(d) && (
              <button
                onClick={() => takeOff.mutate(d)}
                disabled={takeOff.isPending}
                className="px-2.5 py-1.5 border-l hover:bg-accent text-xs text-muted-foreground"
              >
                Wrong transaction
              </button>
            )}
            <DeleteWrongFileButton compact target={{ documentId: d.id }} what={d.fileName} />
          </div>
        ))}
      </div>

      {/* Same-origin iframe preview — never blob: URLs (the CSP frame-src
          'self' lesson). */}
      {preview && (
        <div className="fixed inset-0 z-[150] bg-black/60 flex items-center justify-center p-4" onClick={() => setPreview(null)}>
          <div className="bg-background rounded-2xl w-full max-w-4xl h-[85vh] max-h-[92dvh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 px-4 py-3 border-b">
              <FileText className="h-4 w-4 shrink-0" />
              <span className="font-medium truncate flex-1">{preview.fileName}</span>
              <Button size="sm" variant="outline" asChild>
                <a href={`${BASE}/api/finance/documents/${preview.id}/file?download=1`}>
                  <Download className="h-4 w-4 mr-1" /> Download
                </a>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
                <XCircle className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex-1 overflow-auto p-3">
              <FilePreview url={`${BASE}/api/finance/documents/${preview.id}/file`} mime={preview.fileMime} name={preview.fileName} className="h-full max-h-none" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SuggestionsBlock({ lineId }: { lineId: number }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const matches = useQuery<MatchRow[]>({
    queryKey: ["/api/finance/lines", lineId, "matches"],
    queryFn: () => jsonFetch(`${BASE}/api/finance/lines/${lineId}/matches`),
  });
  // What each suggested email IS, chosen before attaching (defaults: a PDF
  // is presumed the invoice, a bare email an order confirmation).
  const [attachKinds, setAttachKinds] = useState<Record<number, string>>({});
  const decide = useMutation({
    mutationFn: ({ id, action, docKind, attachmentIndex }: { id: number; action: "confirm" | "reject"; docKind?: string; attachmentIndex?: number }) =>
      jsonFetch(`${BASE}/api/finance/matches/${id}/${action}`, {
        method: "POST",
        ...(docKind ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ docKind, attachmentIndex }) } : {}),
      }),
    onSuccess: (r: { autoDone?: boolean }, vars) => {
      if (r?.autoDone) { toast(AUTO_DONE_TOAST); queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] }); return; }
      toast({
        title: vars.action === "confirm"
          ? `Attached as ${DOC_KINDS.find(k => k.value === vars.docKind)?.label?.toLowerCase() ?? "document"}`
          : "Suggestion dismissed",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const open = (matches.data ?? []).filter((m) => m.state === "suggested");
  const [expandedMatch, setExpandedMatch] = useState<number | null>(null);
  const [fullEmail, setFullEmail] = useState<{ matchId: number; loading: boolean; error?: string; text?: string; from?: string; attachments?: Array<{ filename: string }> } | null>(null);
  const openFullEmail = async (matchId: number) => {
    setFullEmail({ matchId, loading: true });
    try {
      const body = await jsonFetch(`${BASE}/api/finance/matches/${matchId}/email`);
      setFullEmail({ matchId, loading: false, text: body.text, from: body.from, attachments: body.attachments });
    } catch (e) {
      setFullEmail({ matchId, loading: false, error: (e as Error).message });
    }
  };
  if (matches.isLoading) return <div className="text-sm text-muted-foreground">Checking mailbox suggestions…</div>;
  if (open.length === 0) return null;

  return (
    <div>
      <div className="text-sm font-medium mb-2">Found in the mailbox — is one of these it?</div>
      <div className="space-y-2">
        {open.map((m) => (
          <div key={m.id} className="rounded border px-3 py-2">
          <div className="flex items-center gap-3">
            <button onClick={() => setExpandedMatch(expandedMatch === m.id ? null : m.id)} className="shrink-0 text-muted-foreground hover:text-foreground" aria-label="Show email content">
              {expandedMatch === m.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </button>
            <Mail className="h-4 w-4 shrink-0 text-muted-foreground" />
            <div className="flex-1 min-w-0 cursor-pointer" onClick={() => setExpandedMatch(expandedMatch === m.id ? null : m.id)}>
              <div className="text-sm truncate">{m.subject ?? "(no subject)"}</div>
              <div className="text-xs text-muted-foreground truncate">
                {m.fromAddress} · {m.internalDate ? new Date(m.internalDate).toLocaleDateString("en-GB") : ""}
                {m.hasPdf ? " · PDF attached" : ""} · {m.reasons.join("; ")}
              </div>
            </div>
            <Badge
              className={`shrink-0 ${
                m.strength === "very_strong" ? "bg-emerald-600 text-white"
                : m.strength === "strong" ? "bg-emerald-100 text-emerald-900"
                : m.strength === "medium" ? "bg-amber-100 text-amber-900"
                : "bg-neutral-100 text-neutral-600"
              }`}
            >
              {m.strength === "very_strong" ? "Very strong" : m.strength === "strong" ? "Strong" : m.strength === "medium" ? "Medium" : "Weak"}
            </Badge>
            <select
              value={attachKinds[m.id] ?? (m.hasPdf ? "invoice" : "order_confirmation")}
              onChange={(e) => setAttachKinds(prev => ({ ...prev, [m.id]: e.target.value }))}
              className="h-8 shrink-0 rounded-md border bg-background text-xs px-1.5"
              title="What this email is"
            >
              {DOC_KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
            <Button
              size="sm"
              onClick={() => decide.mutate({ id: m.id, action: "confirm", docKind: attachKinds[m.id] ?? (m.hasPdf ? "invoice" : "order_confirmation") })}
              disabled={decide.isPending}
            >
              <CheckCircle2 className="h-4 w-4 mr-1" /> Attach
            </Button>
            <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: m.id, action: "reject" })} disabled={decide.isPending}>
              <XCircle className="h-4 w-4" />
            </Button>
          </div>
          {expandedMatch === m.id && (
            <div className="mt-2 ml-11 rounded bg-secondary/40 p-3 text-sm space-y-2">
              {m.snippet ? (
                <p className="whitespace-pre-wrap text-foreground/90">{m.snippet}{m.snippet.length >= 400 ? "…" : ""}</p>
              ) : (
                <p className="text-muted-foreground italic">No summary stored for this email yet — read the full email below.</p>
              )}
              <Button size="sm" variant="outline" onClick={() => openFullEmail(m.id)}>
                <Mail className="h-4 w-4 mr-1" /> Read the full email
              </Button>
              <EmailAttachments
                matchId={m.id}
                busy={decide.isPending}
                onAttach={(attachmentIndex, docKind) => decide.mutate({ id: m.id, action: "confirm", docKind, attachmentIndex })}
              />
            </div>
          )}
          </div>
        ))}
      </div>

      {fullEmail && (
        <div className="fixed inset-0 z-[150] bg-black/60 flex items-center justify-center p-4" onClick={() => setFullEmail(null)}>
          <div className="bg-background rounded-2xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 px-4 py-3 border-b">
              <Mail className="h-4 w-4 shrink-0" />
              <span className="font-medium truncate flex-1">{fullEmail.from ?? "Email"}</span>
              <Button size="sm" variant="ghost" onClick={() => setFullEmail(null)}><XCircle className="h-4 w-4" /></Button>
            </div>
            <div className="flex-1 overflow-auto p-4">
              {fullEmail.loading ? (
                <div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Fetching from the mailbox…</div>
              ) : fullEmail.error ? (
                <p className="text-sm text-destructive">{fullEmail.error}</p>
              ) : (
                <>
                  {(fullEmail.attachments?.length ?? 0) > 0 && (
                    <div className="mb-4">
                      <EmailAttachments
                        matchId={fullEmail.matchId}
                        busy={decide.isPending}
                        onAttach={(attachmentIndex, docKind) => { decide.mutate({ id: fullEmail.matchId, action: "confirm", docKind, attachmentIndex }); setFullEmail(null); }}
                      />
                    </div>
                  )}
                  <pre className="whitespace-pre-wrap text-sm font-sans">{fullEmail.text || "(no text content)"}</pre>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type EmailAttachment = { index: number; filename: string; contentType: string; size: number; previewable: boolean };

/** The files on a suggested email, each previewable and attachable on its
 *  own (Graeme, 2026-11-03): an "order confirmation" email often carries the
 *  VAT invoice — the thing we're actually after. */
function EmailAttachments({ matchId, busy, onAttach }: { matchId: number; busy: boolean; onAttach: (attachmentIndex: number, docKind: string) => void }) {
  const email = useQuery<{ attachments?: EmailAttachment[] }>({
    queryKey: ["/api/finance/matches", matchId, "email"],
    queryFn: () => jsonFetch(`${BASE}/api/finance/matches/${matchId}/email`),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const [open, setOpen] = useState<number | null>(null);
  const files = email.data?.attachments ?? [];

  if (email.isLoading) return <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking the email's attachments…</div>;
  if (email.isError) return <p className="text-xs text-destructive">{(email.error as Error).message}</p>;
  if (files.length === 0) return <p className="text-xs text-muted-foreground">No files attached to this email.</p>;

  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Attached to this email — look for the VAT invoice
      </div>
      {files.map((f) => {
        const url = `${BASE}/api/finance/matches/${matchId}/attachments/${f.index}`;
        return (
          <div key={f.index} className="rounded-xl border bg-background p-3 space-y-2">
            <div className="flex items-start gap-2">
              <Paperclip className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 break-words text-sm font-medium">{f.filename}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {f.previewable ? (
                <Button size="sm" variant="outline" onClick={() => setOpen(open === f.index ? null : f.index)}>
                  {open === f.index ? "Hide" : "Preview"}
                </Button>
              ) : (
                <Button size="sm" variant="outline" asChild>
                  <a href={`${url}?download=1`}><Download className="h-4 w-4 mr-1" /> Download</a>
                </Button>
              )}
              <Button size="sm" onClick={() => onAttach(f.index, "invoice")} disabled={busy}>
                <CheckCircle2 className="h-4 w-4 mr-1" /> Attach as VAT invoice
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onAttach(f.index, "order_confirmation")} disabled={busy}>
                Attach as order confirmation
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onAttach(f.index, "proforma")} disabled={busy}>
                Attach as pro forma
              </Button>
            </div>
            {open === f.index && <FilePreview url={url} mime={f.contentType} name={f.filename} />}
          </div>
        );
      })}
    </div>
  );
}

function VendorBlock({ vendor }: { vendor: FinVendor }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    website: vendor.website ?? "",
    accountsEmail: vendor.accountsEmail ?? "",
    phone: vendor.phone ?? "",
    contactName: vendor.contactName ?? "",
    portalUrl: vendor.portalUrl ?? "",
    notes: vendor.notes ?? "",
  });
  const save = useMutation({
    mutationFn: () =>
      jsonFetch(`${BASE}/api/finance/vendors/${vendor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim() === "" ? null : v.trim()]))
        ),
      }),
    onSuccess: () => {
      toast({ title: "Supplier details saved" });
      setEditing(false);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  const known = [
    vendor.website && ["Website", vendor.website],
    vendor.accountsEmail && ["Accounts email", vendor.accountsEmail],
    vendor.phone && ["Phone", vendor.phone],
    vendor.contactName && ["Contact", vendor.contactName],
    vendor.portalUrl && ["Invoice portal", vendor.portalUrl],
    vendor.notes && ["Notes", vendor.notes],
  ].filter(Boolean) as [string, string][];

  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        <div className="text-sm font-medium">Supplier: {vendor.name}</div>
        {!vendor.detailsConfirmed && known.length > 0 && <Badge variant="outline">estimates</Badge>}
        <Button size="sm" variant="ghost" onClick={() => setEditing(!editing)}>{editing ? "Cancel" : "Edit"}</Button>
      </div>
      <div className="mb-2"><VendorDefaultCategory vendorId={vendor.id} value={vendor.defaultCategoryId ?? null} /></div>
      {!editing ? (
        known.length === 0 ? (
          <p className="text-sm text-muted-foreground">No supplier details yet — click Edit to add what you know.</p>
        ) : (
          <dl className="text-sm grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {known.map(([k, v]) => (
              <div key={k} className="flex gap-2 min-w-0">
                <dt className="text-muted-foreground shrink-0">{k}:</dt>
                <dd className="truncate">{/^https?:\/\//.test(v) ? <a className="underline" href={v} target="_blank" rel="noreferrer">{v}</a> : v}</dd>
              </div>
            ))}
          </dl>
        )
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {(
            [
              ["website", "Website"],
              ["accountsEmail", "Accounts email"],
              ["phone", "Phone"],
              ["contactName", "Contact name"],
              ["portalUrl", "Invoice portal URL"],
            ] as const
          ).map(([key, label]) => (
            <div key={key}>
              <Label className="text-xs">{label}</Label>
              <Input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            </div>
          ))}
          <div className="sm:col-span-2">
            <Label className="text-xs">Notes</Label>
            <Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} />
          </div>
          <div className="sm:col-span-2">
            <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />} Save supplier
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Posted in QuickBooks yes/no — saves on tap with visible state. Separate
 *  from done: a posted line can still be waiting for its invoice. */
/** "What is this item?" on a card transaction (Graeme, 18 Nov 2026): one of
 *  the fixed categories, saved the moment it's chosen. */
function LineCategory({ line }: { line: FinLine }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (categoryId: number | null) =>
      jsonFetch(`${BASE}/api/finance/lines/${line.id}/category`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId }),
      }),
    onSuccess: (r: { noVatReason?: string | null }) => {
      // Choosing the DLA category marks it "No VAT invoice" and moves it on.
      if (r.noVatReason === "dla") toast({ title: "Marked DLA — no VAT invoice", description: "It's in the Inbox to be posted." });
      else if (r.noVatReason === null) toast({ title: "DLA marking taken off", description: "It needs a VAT invoice again." });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't save the category", description: e.message, variant: "destructive" }),
  });
  const value = save.isPending ? (save.variables ?? null) : line.categoryId;
  return (
    <label className="flex items-center gap-3 flex-wrap">
      <span className="text-sm font-semibold">What is this item?</span>
      <CategorySelect value={value} onChange={(id) => save.mutate(id)} required disabled={save.isPending} className="min-w-[16rem]" allowAdd />
      <span className="text-xs text-muted-foreground">{save.isPending ? "Saving…" : save.isError ? "Not saved" : save.isSuccess ? "Saved" : ""}</span>
    </label>
  );
}

function PostedToggle({ line }: { line: FinLine }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (posted: boolean) =>
      jsonFetch(`${BASE}/api/finance/lines/${line.id}/posted`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ posted }),
      }),
    onSuccess: (r: { autoDone?: boolean }) => {
      if (r.autoDone) toast(AUTO_DONE_TOAST);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't save posted", description: e.message, variant: "destructive" }),
  });
  const posted = save.isPending ? Boolean(save.variables) : Boolean(line.postedDetectedAt);
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="flex items-center gap-3">
      <Switch id={`posted-${line.id}`} checked={posted} onCheckedChange={(v) => (v ? setConfirm(true) : save.mutate(false))} disabled={save.isPending} />
      <ConfirmPostedDialog open={confirm} onOpenChange={setConfirm}
        what={`${line.merchant ?? line.descriptor} · £${Number(line.amount).toFixed(2)}`}
        onConfirm={() => save.mutate(true)} />
      <Label htmlFor={`posted-${line.id}`} className="text-sm">Posted in QuickBooks</Label>
      <span className="text-xs text-muted-foreground">
        {save.isPending ? "Saving…" : save.isError ? "Not saved" : save.isSuccess ? "Saved" : "Done by itself once it's posted and has a VAT invoice."}
      </span>
    </div>
  );
}

/** The note, and closing the transaction — kept well apart (Graeme, 1 Dec
 *  2026: the green button beside the note said "Mark done", which reads like
 *  saving the note but takes the line off Outstanding). The note saves with
 *  its own Save note button, Enter, or tapping away. Mark done sits on its
 *  own row at the far side and asks first. Neither touches "Posted". */
function StatusButtons({ line, hasInvoiceDoc, onStatus }: { line: FinLine; hasInvoiceDoc: boolean; onStatus: (status: string, note?: string | null) => void }) {
  const [note, setNote] = useState(line.statusNote ?? "");
  const [saveAsked, setSaveAsked] = useState(false);
  const [confirmDone, setConfirmDone] = useState(false);
  const isClosed = line.status === "done" || line.status === "not_needed";
  const dirty = note.trim() !== (line.statusNote ?? "").trim();
  // The last text sent, so tapping Save note (which also blurs the box)
  // doesn't send the same note twice.
  const sent = useRef<string | null>(null);
  const saveNote = () => {
    if (!dirty || sent.current === note.trim()) return;
    sent.current = note.trim();
    setSaveAsked(true);
    onStatus(line.status, note.trim() || null);
  };
  const saveState = dirty ? (saveAsked ? "Saving…" : "Not saved yet") : saveAsked ? "Saved" : "";
  return (
    <div className="space-y-3 border-t pt-3">
      <div className="space-y-2">
        <Label className="text-xs">Note (what happened / where things stand)</Label>
        <div className="flex gap-2 flex-wrap items-center">
          <Input
            className="flex-1 min-w-[220px]"
            value={note}
            onChange={(e) => { setNote(e.target.value); setSaveAsked(false); sent.current = null; }}
            onBlur={saveNote}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveNote(); } }}
            placeholder="e.g. posted to factory equipment, invoice attached"
          />
          <Button size="sm" onClick={saveNote} disabled={!dirty}>
            <Save className="h-4 w-4 mr-1" /> Save note
          </Button>
          <span className="text-xs text-muted-foreground min-w-[5.5rem]" aria-live="polite">{saveState}</span>
        </div>
      </div>
      <div className="flex gap-2 flex-wrap items-center justify-end">
        {!isClosed ? (
          <>
            {!line.noVatReason && !hasInvoiceDoc && <NoVatControl line={line} />}
            {confirmDone ? (
              <div className="flex items-center gap-2 flex-wrap justify-end rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2">
                <span className="text-sm">Take this off Outstanding? It isn't marked posted.</span>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDone(false)}>Cancel</Button>
                <Button size="sm" variant="outline" onClick={() => { setConfirmDone(false); onStatus("done", note.trim() || null); }}>
                  <CheckCircle2 className="h-4 w-4 mr-1" /> Yes, mark done
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setConfirmDone(true)}>
                <CheckCircle2 className="h-4 w-4 mr-1" /> Mark done
              </Button>
            )}
          </>
        ) : (
          // Reopening keeps the QuickBooks link; the sync never closes lines
          // (it only ticks Posted), so it stays open until the invoice is in.
          <Button
            size="sm"
            variant="outline"
            onClick={() => onStatus("open", note && note !== line.statusNote ? note
              : line.qboTxnId ? "Posted in QuickBooks without an invoice — reopened" : (note || null))}
          >
            Reopen — still needs invoice
          </Button>
        )}
      </div>
    </div>
  );
}

/** The instruction to the bookkeeper on a line with no VAT invoice, and the
 *  way back if it does need one after all. */
function NoVatPanel({ line, info }: { line: FinLine; info: { title: string; body: string } }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const undo = useMutation({
    mutationFn: () => jsonFetch(`${BASE}/api/finance/lines/${line.id}/no-vat`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: null }),
    }),
    onSuccess: () => { toast({ title: "Back to needing a VAT invoice" }); queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] }); },
    onError: (e: Error) => toast({ title: "Couldn't change it", description: e.message, variant: "destructive" }),
  });
  return (
    <div className="rounded-2xl bg-violet-600 text-white p-4 flex flex-col sm:flex-row sm:items-center gap-3">
      <div className="flex-1 min-w-0">
        <div className="text-lg font-semibold">{info.title}</div>
        <div className="text-sm text-white/90">{info.body}</div>
      </div>
      {line.status !== "done" && line.status !== "not_needed" && (
        <Button size="sm" variant="secondary" onClick={() => undo.mutate()} disabled={undo.isPending} className="shrink-0">
          It does need a VAT invoice
        </Button>
      )}
    </div>
  );
}

/** The one control for "this will never have a VAT invoice" (Graeme,
 *  2026-11-03 — it replaced "Not needed"): DLA, or another reason. The line
 *  goes to To be processed with its posting instruction. */
function NoVatControl({ line }: { line: FinLine }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState(false);
  const [reason, setReason] = useState("");
  const mark = useMutation({
    mutationFn: (body: { reason: "dla" | "other"; note?: string }) => jsonFetch(`${BASE}/api/finance/lines/${line.id}/no-vat`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }),
    onSuccess: () => {
      toast({ title: "Sent to the bookkeeper", description: line.postedDetectedAt
        ? "It's under To be processed — already posted, so they'll check it went to the right place and mark it done."
        : "It's under To be processed with the posting instruction. It closes once they've posted it." });
      setOpen(false);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't save", description: e.message, variant: "destructive" }),
  });
  if (!open) {
    return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>No VAT invoice</Button>;
  }
  return (
    <div className="w-full rounded-xl border-2 border-violet-300 bg-violet-50 dark:bg-violet-950/20 p-3 space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold flex-1">Why is there no VAT invoice?</span>
        <Button size="icon" variant="ghost" onClick={() => setOpen(false)} aria-label="Cancel"><XCircle className="h-4 w-4" /></Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="bg-violet-600 hover:bg-violet-700 text-white" onClick={() => mark.mutate({ reason: "dla" })} disabled={mark.isPending}>
          DLA — personal purchase on a business card
        </Button>
        <Button variant="outline" onClick={() => setOther(true)} disabled={mark.isPending}>Another reason</Button>
      </div>
      {other && (
        <div className="flex flex-wrap gap-2">
          <Input className="flex-1 min-w-[220px] bg-white dark:bg-card" value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. supplier isn't VAT registered" autoFocus />
          <Button onClick={() => mark.mutate({ reason: "other", note: reason.trim() })} disabled={!reason.trim() || mark.isPending}>
            Send to the bookkeeper
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Admin panel: mailbox connection + finance access

function AdminPanel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const mailbox = useQuery<any>({
    queryKey: ["/api/finance/mailbox"],
    queryFn: () => jsonFetch(`${BASE}/api/finance/mailbox`),
  });
  const users = useQuery<any[]>({
    queryKey: ["/api/finance/access"],
    queryFn: () => jsonFetch(`${BASE}/api/finance/access`),
  });

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [scanSince, setScanSince] = useState("");
  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");

  const saveMailbox = useMutation({
    mutationFn: () =>
      jsonFetch(`${BASE}/api/finance/mailbox`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emailAddress: email, password, ...(scanSince ? { scanSince } : {}) }),
      }),
    onSuccess: (r: { login?: { ok: boolean; reason?: string } }) => {
      if (r.login && !r.login.ok) {
        toast({ title: "Saved, but the login didn't work", description: r.login.reason, variant: "destructive" });
      } else {
        toast({ title: "Password works — mailbox connected", description: "Logged in to the mailbox. Run a sync to pick up new emails." });
      }
      setPassword("");
      queryClient.invalidateQueries({ queryKey: ["/api/finance/mailbox"] });
    },
    onError: (e: Error) => toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  const syncNow = useMutation({
    mutationFn: () => jsonFetch(`${BASE}/api/finance/mailbox/sync`, { method: "POST" }),
    onSuccess: () => {
      toast({
        title: "Sync started",
        description: "Running in the background — a first backfill can take a while. Check back here; suggestions appear as it indexes.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/mailbox"] });
    },
    onError: (e: Error) => toast({ title: "Sync failed to start", description: e.message, variant: "destructive" }),
  });

  const qbo = useQuery<any>({
    queryKey: ["/api/finance/qbo/status"],
    queryFn: () => jsonFetch(`${BASE}/api/finance/qbo/status`),
  });
  const qboSync = useMutation({
    mutationFn: () => jsonFetch(`${BASE}/api/finance/qbo/sync`, { method: "POST" }),
    onSuccess: () => {
      toast({ title: "QuickBooks sync started", description: "Card lines it finds in QuickBooks are ticked Posted — they stay open until the invoice is in." });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/qbo/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Sync failed to start", description: e.message, variant: "destructive" }),
  });

  // Auto-import: which QBO account's purchases become lines automatically
  // (the Capital on Tap card — replaces the CSV upload).
  const qboAccounts = useQuery<{ accounts: Array<{ name: string; purchases: number }> }>({
    queryKey: ["/api/finance/qbo/accounts"],
    queryFn: () => jsonFetch(`${BASE}/api/finance/qbo/accounts`),
    enabled: Boolean(qbo.data?.connected),
  });
  const [autoImportPick, setAutoImportPick] = useState("");
  useEffect(() => {
    setAutoImportPick(qbo.data?.autoImportAccount ?? "");
  }, [qbo.data?.autoImportAccount]);
  const saveAutoImport = useMutation({
    mutationFn: (account: string | null) =>
      jsonFetch(`${BASE}/api/finance/qbo/auto-import`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account }),
      }) as Promise<{ imported: number }>,
    onSuccess: (d, account) => {
      toast({
        title: account ? "Auto-import on" : "Auto-import off",
        description: account ? `${d.imported} line${d.imported === 1 ? "" : "s"} imported now; new card purchases arrive with every hourly sync.` : "Card lines come from CSV uploads again.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/qbo/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't save", description: e.message, variant: "destructive" }),
  });

  const scanRange = useMutation({
    mutationFn: () =>
      jsonFetch(`${BASE}/api/finance/mailbox/scan-range`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: rangeFrom, ...(rangeTo ? { to: rangeTo } : {}) }),
      }),
    onSuccess: () => {
      toast({ title: "Period scan started", description: "Running in the background — suggestions appear as it indexes that period." });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/mailbox"] });
    },
    onError: (e: Error) => toast({ title: "Scan failed to start", description: e.message, variant: "destructive" }),
  });

  // Invite an external accountant: viewer role + bookkeeper flag on the
  // invite itself, so on accepting they land straight in the finance-only
  // view — no employment contract, no onboarding gate, no lean curriculum
  // (Graeme, 2026-09-09). Lives here because Settings is charter-frozen
  // and finance access is managed on this page anyway.
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteFallbackUrl, setInviteFallbackUrl] = useState<string | null>(null);
  const inviteAccountant = useMutation({
    mutationFn: async (): Promise<{ emailSent: boolean; inviteUrl?: string }> =>
      jsonFetch(`${BASE}/api/auth/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail.trim(), role: "viewer", isBookkeeper: true }),
      }),
    onSuccess: (r) => {
      setInviteFallbackUrl(r.emailSent ? null : r.inviteUrl ?? null);
      toast(r.emailSent
        ? { title: "Invite sent", description: `${inviteEmail.trim()} has 48 hours to accept — they'll land straight on this page.` }
        : { title: "Invite created — email didn't send", description: "Copy the link below and send it to them yourself.", variant: "destructive" });
      setInviteEmail("");
      queryClient.invalidateQueries({ queryKey: ["/api/finance/access"] });
    },
    onError: (e: Error) => toast({ title: "Couldn't create the invite", description: e.message, variant: "destructive" }),
  });

  const toggleAccess = useMutation({
    mutationFn: ({ userId, isBookkeeper }: { userId: number; isBookkeeper: boolean }) =>
      jsonFetch(`${BASE}/api/finance/access/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isBookkeeper }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/finance/access"] }),
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  // Closed by default: connection settings are set-once admin plumbing, and
  // open they pushed the invoice list off the screen (Graeme, 2026-09-28).
  const [open, setOpen] = useState(false);

  return (
    <Card>
      <CardHeader className={open ? undefined : "py-4"}>
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          className="w-full flex items-center gap-2 text-left"
        >
          <CardTitle className="flex-1 flex items-center gap-2 text-base"><Banknote className="h-4 w-4" /> Admin — connections & access</CardTitle>
          <span className="text-xs text-muted-foreground">{open ? "Hide" : "Show"}</span>
          {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
        </button>
      </CardHeader>
      {open && (
      <CardContent className="space-y-6">
        <CategoriesEditor />
        <div>
          <div className="text-sm font-medium mb-2 flex items-center gap-2"><Mail className="h-4 w-4" /> Mailbox (one.com IMAP)</div>
          {mailbox.data ? (
            <p className="text-sm text-muted-foreground mb-2">
              Connected: <span className="font-medium">{mailbox.data.emailAddress}</span>
              {mailbox.data.lastSyncAt ? ` · last synced ${new Date(mailbox.data.lastSyncAt).toLocaleString("en-GB")}` : " · never synced"}
              {mailbox.data.lastError && <span className="text-destructive"> · {mailbox.data.lastError}</span>}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground mb-2">Not connected yet. Enter the mailbox and its password (stored encrypted; the app only ever reads).</p>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label className="text-xs">Email address</Label>
              <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="graeme@thecalzonekitchen.co.uk" autoComplete="off" />
            </div>
            <div>
              <Label className="text-xs">Mailbox password</Label>
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </div>
            <div>
              <Label className="text-xs">Scan mail since (backfill)</Label>
              <Input type="date" value={scanSince} onChange={(e) => setScanSince(e.target.value)} />
            </div>
          </div>
          <div className="flex gap-2 mt-3 flex-wrap">
            <Button size="sm" onClick={() => saveMailbox.mutate()} disabled={saveMailbox.isPending || !email || !password}>
              {saveMailbox.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />} {saveMailbox.isPending ? "Checking the password…" : "Save connection"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => syncNow.mutate()} disabled={syncNow.isPending || !mailbox.data}>
              {syncNow.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <RefreshCw className="h-4 w-4 mr-1" />} Sync now
            </Button>
          </div>
          <div className="mt-4 pt-3 border-t">
            <Label className="text-xs">Scan a specific period (e.g. June, to cover old transactions)</Label>
            <div className="flex gap-2 mt-1 flex-wrap items-center">
              <Input type="date" value={rangeFrom} onChange={(e) => setRangeFrom(e.target.value)} className="w-40" />
              <span className="text-muted-foreground text-sm">to</span>
              <Input type="date" value={rangeTo} onChange={(e) => setRangeTo(e.target.value)} className="w-40" />
              <Button size="sm" variant="outline" onClick={() => scanRange.mutate()} disabled={scanRange.isPending || !rangeFrom || !mailbox.data}>
                {scanRange.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Mail className="h-4 w-4 mr-1" />} Scan this period
              </Button>
            </div>
          </div>
        </div>

        <div>
          <div className="text-sm font-medium mb-2 flex items-center gap-2"><Banknote className="h-4 w-4" /> QuickBooks (read-only)</div>
          {!qbo.data?.configured ? (
            <p className="text-sm text-muted-foreground">
              Needs the Intuit app credentials first: create an app at developer.intuit.com
              (Accounting scope), set its redirect URI to <code className="text-xs bg-secondary px-1 rounded">{`${window.location.origin}/api/finance/qbo/callback`}</code>,
              then add <code className="text-xs bg-secondary px-1 rounded">QBO_CLIENT_ID</code> and <code className="text-xs bg-secondary px-1 rounded">QBO_CLIENT_SECRET</code> to the server environment.
            </p>
          ) : qbo.data?.connected ? (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                Connected to company {qbo.data.realmId}
                {qbo.data.lastSyncAt ? ` · last synced ${new Date(qbo.data.lastSyncAt).toLocaleString("en-GB")}` : " · never synced"}
                {typeof qbo.data.mirroredTxns === "number" ? ` · ${qbo.data.mirroredTxns} posted transactions mirrored` : ""}
                {qbo.data.lastError && <span className="text-destructive"> · {qbo.data.lastError}</span>}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => qboSync.mutate()} disabled={qboSync.isPending}>
                  {qboSync.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <RefreshCw className="h-4 w-4 mr-1" />} Sync now
                </Button>
                {/* Signs in to QuickBooks again — what fixes a login that can't
                    be read or has expired (2026-10-26). Keeps the mirrored data. */}
                <Button size="sm" variant={qbo.data.lastError ? "default" : "outline"} asChild>
                  <a href={`${BASE}/api/finance/qbo/connect`}>Reconnect QuickBooks</a>
                </Button>
              </div>

              {/* Auto-import: purchases from one QBO account (the Capital on
                  Tap card) become lines here automatically — the CSV
                  upload's replacement (Graeme, 2026-09-12). Freshness note:
                  QuickBooks' API only shows ACCEPTED transactions, so a
                  card purchase appears once it has left the bank feed's
                  "For review" (or instantly, when CoT posts it itself). */}
              <div className="pt-3 border-t border-border space-y-1.5">
                <div className="text-sm font-medium">Auto-import card transactions</div>
                <p className="text-xs text-muted-foreground">
                  Purchases paid from the chosen QuickBooks account appear here as lines
                  automatically — no more CSV exports. Only transactions from the switch-on
                  date forward are imported{qbo.data.autoImportSince ? ` (importing since ${new Date(`${qbo.data.autoImportSince}T00:00:00`).toLocaleDateString("en-GB")})` : ""}.
                  A purchase shows up once it's been accepted into QuickBooks from the bank feed.
                </p>
                <div className="flex gap-2 items-center flex-wrap">
                  <select
                    className="px-3 py-2 bg-background border border-border rounded-lg text-sm min-w-[220px]"
                    value={autoImportPick}
                    onChange={(e) => setAutoImportPick(e.target.value)}
                  >
                    <option value="">Off — don't auto-import</option>
                    {(qboAccounts.data?.accounts ?? []).map((a: { name: string; purchases: number }) => (
                      <option key={a.name} value={a.name}>{a.name} ({a.purchases} purchases)</option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    onClick={() => saveAutoImport.mutate(autoImportPick || null)}
                    disabled={saveAutoImport.isPending || autoImportPick === (qbo.data.autoImportAccount ?? "")}
                  >
                    {saveAutoImport.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null} Save
                  </Button>
                  {qbo.data.autoImportAccount && (
                    <span className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                      Importing from “{qbo.data.autoImportAccount}”
                    </span>
                  )}
                </div>
                {(qboAccounts.data?.accounts ?? []).length === 0 && (
                  <p className="text-xs text-muted-foreground">No payment accounts seen yet — run a sync first; account names arrive with the next mirrored purchases.</p>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                Not connected. Connecting lets the app see which transactions are already
                posted and tick them Posted (they stay open until the invoice is in) — read-only, it never
                changes anything in QuickBooks.
              </p>
              <Button size="sm" asChild>
                <a href={`${BASE}/api/finance/qbo/connect`}>Connect QuickBooks</a>
              </Button>
            </div>
          )}
        </div>

        <div>
          <div className="text-sm font-medium mb-2">Accountants — who can see finance</div>
          <p className="text-xs text-muted-foreground mb-2">
            Switched-on users get an accountant view: this page plus Deliveries, and
            nothing of the production app — no onboarding, contracts or lean lessons.
            Admins always see everything.
          </p>
          <div className="flex gap-2 mb-3 flex-wrap items-end">
            <div className="flex-1 min-w-[220px]">
              <Label className="text-xs">Invite an accountant by email</Label>
              <Input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="accounts@yourbookkeeper.co.uk"
                autoComplete="off"
              />
            </div>
            <Button
              size="sm"
              onClick={() => inviteAccountant.mutate()}
              disabled={inviteAccountant.isPending || !inviteEmail.trim()}
            >
              {inviteAccountant.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1" />} Send invite
            </Button>
          </div>
          {inviteFallbackUrl && (
            <p className="text-xs text-amber-700 dark:text-amber-400 mb-3 break-all">
              Email failed to send — give them this link instead (valid 48h):{" "}
              <span className="font-mono">{inviteFallbackUrl}</span>
            </p>
          )}
          <div className="space-y-1">
            {(users.data ?? []).map((u) => (
              <div key={u.id} className="flex items-center justify-between rounded border px-3 py-2">
                <div className="text-sm">
                  {u.name} <span className="text-muted-foreground">({u.email}{u.role === "admin" ? " · admin, always has access" : ""})</span>
                </div>
                {u.role !== "admin" && (
                  <Switch
                    checked={u.isBookkeeper}
                    onCheckedChange={(v) => toggleAccess.mutate({ userId: u.id, isBookkeeper: v })}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      </CardContent>
      )}
    </Card>
  );
}
