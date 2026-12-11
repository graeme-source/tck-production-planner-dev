import { useState, useMemo, useEffect } from "react";
import { useKeepAwake } from "@/hooks/use-keep-awake";
import { applyDraftChecks, applyDraftLines, clearReceivingDraft, loadReceivingDraft, saveReceivingDraft } from "@/lib/receiving-draft";
import { useQueryClient, useQuery, useMutation } from "@tanstack/react-query";
import { PageHeader } from "@/components/page-header";
import { VisitorCheckInButton } from "@/components/visitor-check-in-button";
import {
  Truck, ChevronLeft, ChevronRight, Calendar, Thermometer,
  Check, AlertTriangle, Loader2, ClipboardCheck, X,
  CheckCircle2, AlertCircle, PackageCheck, ArrowRightLeft,
  FileText, Boxes, Pencil, Eye, EyeOff, RotateCcw, PackageOpen, Sparkles, Combine,
} from "lucide-react";
import { format, startOfWeek, addDays, isSameDay, parseISO, isToday } from "date-fns";
import { cn } from "@/lib/utils";
import { SupplierAccountNumber, SupplierCallButton } from "@/components/supplier-call-strip";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/auth-context";
import { usePagePermissions } from "@/hooks/use-page-permissions";
import { toast } from "@/hooks/use-toast";
import { useLocation } from "wouter";
import { packDescriptor, fmtQty, formatLineQty, formatLineQtyParts } from "@/pages/station/shared/prep-helpers";
import { palletReceiptLabel } from "@workspace/units";
import { TempDial } from "@/components/temp-dial";
import {
  CollectionPanel, AddCollectionDialog, useWeekCollections, groupCollections, collectionKey,
  type Collection,
} from "@/components/collections";
import { UnexpectedDeliveryDialog } from "@/components/unexpected-delivery-dialog";
import {
  canCompleteGoodsIn, initialDecision, initialQuantity, isReceivedOrderStatus, lineStatus, lineToSubmit,
  orderShortage, shortLinesOf, shortSignature, undecidedLines, type LineDecision,
  checkShelfLife, londonDeliveryDay, issueEmailToldText, issueLinesOf, newIssueLines, issuePhotoGate, issueLinesMissingCode,
  receivedAfterDamage, reopenDamagedLine, formatReportQty, damageReasonOf, problemMarkMissing, type DeliveryIssueOutcome, type DamageDisposition,
  shopifyUploadsOf,
  stockConfirmLines,
  acceptInvoiceNumbers,
} from "@workspace/goods-in";
import { IssuePhotoStep, IssuePhotoStrip, useRevokeOnUnmount, type IssuePhoto } from "@/components/deliveries/issue-photos";
import { InvoiceCapture } from "@/components/deliveries/invoice-photo-check";
import { usePeople } from "@/components/messages/messages-api";
import { useShortReportSettings, type ShortReportOutcome } from "@/components/deliveries/short-report-api";
import { ShortReportStep } from "@/components/deliveries/short-report-step";
import { ShortReportSettingsModal } from "@/components/deliveries/short-report-settings-modal";
import { ShopifyUploadConfirm } from "@/components/deliveries/shopify-upload-confirm";
import { StockAddConfirm } from "@/components/deliveries/stock-add-confirm";
import { LineReceiptStatus, OrderShortBadge } from "@/components/deliveries/receipt-status";
import {
  ReceivingColumnHeader, ReceivingLineRow, receivingColumnVars, type ReceivingLine,
} from "@/components/deliveries/receiving-line-row";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface POLine {
  id: number;
  purchaseOrderId: number;
  ingredientId: number;
  ingredientName: string;
  ingredientCategory: string | null;
  quantityRequired: number;
  quantityOrdered: number;
  quantityReceived: number;
  unit: string;
  // The ingredient's native unit (kg / g / ml / l / pieces). May differ from
  // `unit` when the line was stored as a pack count ("packs" / "bottles").
  nativeUnit?: string | null;
  /** What one pack is called — "box", "roll" (#327). Null = pack. */
  packName?: string | null;
  unitPrice: number | null;
  checkedOff: boolean;
  goodsInChecked?: boolean;
  notes: string | null;
  useByDate: string | null;
  shelfLifeDays: number | null;
  requiresUseByDate: boolean;
  /** Minimum shelf life on delivery, days (ingredient setting). */
  minDeliveryShelfLifeDays?: number | null;
  /** The supplier's product code (quoted in the issue email). */
  supplierPartNumber?: string | null;
  defaultStorageLocation: string | null;
  stockInPacks?: boolean;
  packWeight?: number | null;
  // Packs per pallet (ingredient setting) — for the "1 pallet — 50 packs"
  // reading of pallet orders.
  palletSize?: number | null;
  /** Linked to a Shopify variant (bought-in brownies): receiving it puts
   *  stock on the store, after a second confirmation. */
  shopifyVariantId?: string | null;
  shopifyProductTitle?: string | null;
  shopifyVariantTitle?: string | null;
  shopifyUnitsPerPack?: string | number | null;
}

interface DeliveryRecordSummary {
  id: number;
  /** When goods-in was first saved — the delivery day on an edit. */
  receivedAt?: string;
  invoiceFiled: boolean;
  allPutAway: boolean;
  kanbansReplaced: boolean;
  chilledTempC: number | null;
  frozenTempC: number | null;
}

interface DeliveryOrder {
  id: number;
  supplierId: number;
  supplierName: string;
  // FK back to the production plan this PO was raised for. Drives the
  // "Edit order" link on un-received deliveries — clicking it opens the
  // orders page on that plan so a manager can amend ordered quantities
  // before goods-in instead of going through the receive flow.
  planId: number | null;
  status: string;
  expectedDeliveryDate: string | null;
  notes: string | null;
  createdAt: string;
  lines: POLine[];
  /** 'unexpected' = recorded at the door with no order in the app
   *  (unexpected-delivery-dialog); 'planned' otherwise. */
  origin?: string;
  /** The day an open order was booked for, when it arrived on another day
   *  and was moved to today. */
  originallyExpectedDate?: string | null;
  requiresTemperature?: boolean;
  /** False for suppliers flagged "no invoices" (Amazon etc.) — the invoice
   *  check is skipped entirely for their deliveries. */
  requiresInvoice?: boolean;
  hasChilled?: boolean;
  hasFrozen?: boolean;
  deliveryRecord?: DeliveryRecordSummary | null;
  /** Short-shelf-life decisions already recorded (one per line). */
  shelfLifeReports?: Array<{
    lineId: number; decision: string; useByDate: string; shelfLifeDays: number; minShelfLifeDays: number;
    decidedByName: string | null; decidedAt: string;
    emailStatus: string; emailError: string | null; emailedToName: string | null; emailedAt: string | null;
    photoIds?: number[];
  }>;
  /** Problem reports already recorded — damaged, short shelf life or
   *  something else (one per line, migrations 0199 and 0433). */
  damageReports?: Array<{
    lineId: number; quantity: number; unit: string | null; note: string | null; disposition: string;
    reason?: string | null; useByDate?: string | null;
    reportedByName: string | null; reportedAt: string;
    emailStatus: string; emailError: string | null; emailedToName: string | null; emailedAt: string | null;
    photoIds?: number[];
  }>;
}

interface CheckConfig {
  id: number;
  supplierId: number;
  label: string;
  isRequired: boolean;
  sortOrder: number;
}

const STATUS_COLORS: Record<string, { bg: string; text: string; label: string; dot: string }> = {
  draft:              { bg: "bg-gray-100 dark:bg-gray-800",           text: "text-gray-600 dark:text-gray-400",   label: "Draft",    dot: "bg-gray-400" },
  placed:             { bg: "bg-blue-100 dark:bg-blue-900/30",         text: "text-blue-700 dark:text-blue-300",   label: "Expected", dot: "bg-blue-500" },
  // Legacy rows from before "any receive → received"; treated like received.
  partially_received: { bg: "bg-green-100 dark:bg-green-900/30",       text: "text-green-700 dark:text-green-300", label: "Received", dot: "bg-green-500" },
  received:           { bg: "bg-green-100 dark:bg-green-900/30",       text: "text-green-700 dark:text-green-300", label: "Received", dot: "bg-green-500" },
};

function StatusBadge({ status }: { status: string }) {
  const s = STATUS_COLORS[status] || STATUS_COLORS.draft;
  return (
    <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full inline-flex items-center gap-1.5", s.bg, s.text)}>
      <span className={cn("w-1.5 h-1.5 rounded-full", s.dot)} />
      {s.label}
    </span>
  );
}

/** Marks a delivery recorded at the door with no order in the app. */
function UnexpectedBadge() {
  return (
    <span className="text-xs font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1 bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
      <Sparkles className="w-3 h-3" />
      Unexpected
    </span>
  );
}

function useWeeklyDeliveries(weekOf: string) {
  return useQuery({
    queryKey: ["/api/deliveries/weekly", weekOf],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/deliveries/weekly?weekOf=${weekOf}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch deliveries");
      return res.json() as Promise<{ weekOf: string; orders: DeliveryOrder[] }>;
    },
  });
}

function useDeliveryDetail(orderId: number | null) {
  return useQuery({
    queryKey: ["/api/deliveries", orderId],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/deliveries/${orderId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch delivery detail");
      return res.json() as Promise<DeliveryOrder & { checks: CheckConfig[] }>;
    },
    enabled: orderId != null,
  });
}

type DotStatus = "done" | "pending" | "na";

interface ProcessingDots {
  received: DotStatus;
  temperature: DotStatus;
  invoice: DotStatus;
  kanbanPutAway: DotStatus;
  fullyProcessed: boolean;
}

function computeProcessingDots(order: DeliveryOrder): ProcessingDots {
  const rec = order.deliveryRecord ?? null;
  const received: DotStatus = rec ? "done" : "pending";

  let temperature: DotStatus;
  if (!order.requiresTemperature) {
    temperature = "na";
  } else if (!rec) {
    temperature = "pending";
  } else {
    const chilledOk = !order.hasChilled || rec.chilledTempC != null;
    const frozenOk = !order.hasFrozen || rec.frozenTempC != null;
    temperature = chilledOk && frozenOk ? "done" : "pending";
  }

  // requiresInvoice === false → supplier never provides one (Amazon etc.):
  // not pending, not done — simply not part of this delivery's checklist.
  const invoice: DotStatus = order.requiresInvoice === false
    ? "na"
    : rec?.invoiceFiled ? "done" : "pending";
  const kanbanPutAway: DotStatus =
    rec?.kanbansReplaced && rec?.allPutAway ? "done" : "pending";

  const required: DotStatus[] = [received, kanbanPutAway];
  if (invoice !== "na") required.push(invoice);
  if (temperature !== "na") required.push(temperature);
  const fullyProcessed = required.every((d) => d === "done");

  return { received, temperature, invoice, kanbanPutAway, fullyProcessed };
}

/** What a dialog line sends: ticked + quantity after any rejected damage. */
function submitOf(l: ReceivingLine) {
  const after = l.damage?.disposition ? receivedAfterDamage(l.quantityReceived, { quantity: l.damage.quantity, disposition: l.damage.disposition }) : l.quantityReceived;
  return lineToSubmit({ decision: l.decision, quantity: after });
}

interface CheckResult {
  checkConfigId: number;
  passed: boolean;
  notes: string;
}

function Dot({
  label,
  icon: Icon,
  status,
  onClick,
  disabled,
}: {
  label: string;
  icon: typeof PackageCheck;
  status: DotStatus;
  onClick?: () => void;
  disabled?: boolean;
}) {
  const isInteractive = !!onClick;
  const base =
    "inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border transition-colors select-none";
  const styles =
    status === "na"
      ? "bg-muted/30 text-muted-foreground border-border/50 opacity-60"
      : status === "done"
      ? "bg-green-100 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-300 dark:border-green-800"
      : "bg-red-50 text-red-700 border-red-200 dark:bg-red-900/20 dark:text-red-300 dark:border-red-900/50";
  if (isInteractive) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={cn(base, styles, "min-h-[44px] sm:min-h-0 text-sm sm:text-xs px-3 sm:px-2.5", disabled ? "cursor-not-allowed" : "hover:opacity-80")}
      >
        <span
          className={cn(
            "w-2 h-2 rounded-full",
            status === "done" ? "bg-green-500" : status === "na" ? "bg-muted-foreground" : "bg-red-500"
          )}
        />
        <Icon className="w-3.5 h-3.5" />
        {label}
      </button>
    );
  }
  return (
    <span className={cn(base, styles)}>
      <span
        className={cn(
          "w-2 h-2 rounded-full",
          status === "done" ? "bg-green-500" : status === "na" ? "bg-muted-foreground" : "bg-red-500"
        )}
      />
      <Icon className="w-3.5 h-3.5" />
      {label}
      {status === "na" && <span className="opacity-70">(n/a)</span>}
    </span>
  );
}

function ReceivingDialog({
  order,
  checks,
  open,
  onClose,
}: {
  order: DeliveryOrder;
  checks: CheckConfig[];
  open: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [lines, setLines] = useState<ReceivingLine[]>([]);
  const [chilledTemp, setChilledTemp] = useState("");
  const [frozenTemp, setFrozenTemp] = useState("");
  const [checkResults, setCheckResults] = useState<CheckResult[]>([]);
  const [notes, setNotes] = useState("");
  // Short-delivery step (Graeme, 2026-10-15): shown before completing a
  // goods-in that's short, with a note and "Also tell…" people.
  const [dialogStep, setDialogStep] = useState<"lines" | "short">("lines");
  const [shopifyConfirmOpen, setShopifyConfirmOpen] = useState(false);
  const [stockConfirmOpen, setStockConfirmOpen] = useState(false);
  const [shortNote, setShortNote] = useState("");
  /** null = not touched yet → the configured people. */
  const [alsoTell, setAlsoTell] = useState<number[] | null>(null);
  const { state: authState } = useAuth();
  const myId = authState.status === "authenticated" ? authState.user.id : null;
  const { data: shortSettings } = useShortReportSettings(open);
  const { data: peopleData } = usePeople(open);
  // Tracks whether the user has made any edit since opening. Lets us prompt
  // before closing the dialog (and lose the in-progress work) on accidental
  // backdrop click / escape.
  const [dirty, setDirty] = useState(false);
  // Photos of the affected items (short shelf life / damaged) — mandatory
  // when this save reports a new issue (Graeme, 2026-10-16).
  const [issuePhotos, setIssuePhotos] = useState<IssuePhoto[]>([]);
  const [photosConfirmed, setPhotosConfirmed] = useState(false);
  // Lines filled in from the invoice: saving asks for the physical check.
  const [invoiceAccepted, setInvoiceAccepted] = useState(false);
  useRevokeOnUnmount(issuePhotos);
  // While a delivery is open: no idle PIN lock, and the screen is asked to
  // stay on (Graeme, 11 Dec 2026 — he lost a big delivery's use-by dates).
  useKeepAwake(open);
  // Set when what he'd typed was put back from the copy kept on this device.
  const [restoredDraft, setRestoredDraft] = useState(false);

  // Suppress the global pull-to-refresh gesture while this dialog is open —
  // a swipe-down inside a long form would otherwise reload the page and
  // discard everything the operator has typed.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.dataset.suppressPullToRefresh ?? null;
    document.body.dataset.suppressPullToRefresh = "1";
    return () => {
      if (prev === null) delete document.body.dataset.suppressPullToRefresh;
      else document.body.dataset.suppressPullToRefresh = prev;
    };
  }, [open]);

  // Reset the dirty flag whenever the dialog (re)opens, so we don't carry
  // a stale "yes you have changes" state from a previous order.
  useEffect(() => { if (open) { setDirty(false); setInvoiceAccepted(false); setRestoredDraft(false); } }, [open]);

  // Keep a copy of what's been typed on this device as it's typed, so a
  // reload, a discarded tab or the PIN pad can't lose it (lib/receiving-draft).
  useEffect(() => {
    if (!open || !dirty || lines.length === 0) return;
    saveReceivingDraft(localStorage, order.id, { lines, chilledTemp, frozenTemp, notes, checkResults }, Date.now());
  }, [open, dirty, order.id, lines, chilledTemp, frozenTemp, notes, checkResults]);

  // User-driven setters — flag dirty so the close-confirm guard can fire.
  const editLines: typeof setLines = (v) => { setDirty(true); setLines(v); };
  const editChilledTemp: typeof setChilledTemp = (v) => { setDirty(true); setChilledTemp(v); };
  const editFrozenTemp: typeof setFrozenTemp = (v) => { setDirty(true); setFrozenTemp(v); };
  const editCheckResults: typeof setCheckResults = (v) => { setDirty(true); setCheckResults(v); };
  const editNotes: typeof setNotes = (v) => { setDirty(true); setNotes(v); };

  useEffect(() => {
    if (open && order) {
      const deliveryDate = order.expectedDeliveryDate ? new Date(order.expectedDeliveryDate + "T00:00:00") : new Date();

      const orderReceived = isReceivedOrderStatus(order.status);
      const reportByLine = new Map((order.shelfLifeReports ?? []).map((r) => [r.lineId, r]));
      const damageByLine = new Map((order.damageReports ?? []).map((r) => [r.lineId, r]));
      setLines(
        order.lines.map((l) => {
          const slReport = reportByLine.get(l.id);
          const dmReport = damageByLine.get(l.id);
          const dmDisposition: DamageDisposition = dmReport?.disposition === "rejected" ? "rejected" : "kept";
          // Reopening: the box shows what arrived, so rejected damage is
          // added back on (it comes off again when saved).
          const reopened = dmReport
            ? reopenDamagedLine({ savedQuantity: l.goodsInChecked ? l.quantityReceived : 0, damage: { quantity: dmReport.quantity, disposition: dmDisposition } })
            : null;
          const facts = { quantityOrdered: l.quantityOrdered, quantityReceived: l.quantityReceived, goodsInChecked: l.goodsInChecked };
          let autoUseByDate = "";
          let useByIsAuto = false;
          if (l.shelfLifeDays != null && l.shelfLifeDays > 0) {
            const d = new Date(deliveryDate);
            d.setDate(d.getDate() + l.shelfLifeDays);
            autoUseByDate = d.toISOString().split("T")[0];
            useByIsAuto = true;
          }
          const existingUseBy = l.useByDate || "";
          return {
            lineId: l.id,
            ingredientName: l.ingredientName,
            ingredientCategory: l.ingredientCategory,
            quantityOrdered: l.quantityOrdered,
            // The box opens at what was recorded, else what was ordered — but
            // it's only sent for a line decided "Received" (lineToSubmit).
            quantityReceived: reopened && reopened.arrived > 0 ? reopened.arrived : initialQuantity(facts),
            unit: l.unit,
            nativeUnit: l.nativeUnit,
            packName: l.packName ?? null,
            useByDate: existingUseBy || autoUseByDate,
            shelfLifeDays: l.shelfLifeDays,
            requiresUseByDate: l.requiresUseByDate ?? false,
            defaultStorageLocation: l.defaultStorageLocation,
            useByIsAuto: existingUseBy === "" && useByIsAuto,
            decision: reopened?.wasReceived ? "received" : initialDecision(orderReceived, facts),
            stockInPacks: l.stockInPacks,
            packWeight: l.packWeight,
            palletSize: l.palletSize,
            minDeliveryShelfLifeDays: l.minDeliveryShelfLifeDays ?? null,
            // Already decided on an earlier save: keep that decision.
            shelfLifeAccepted: slReport?.decision === "accepted" && slReport.useByDate === existingUseBy,
            shelfLifeRejectedUseBy: slReport?.decision === "rejected" ? slReport.useByDate : null,
            shelfLifeReported: !!slReport,
            damage: dmReport
              ? { quantity: dmReport.quantity, disposition: dmDisposition, note: dmReport.note ?? "", reason: damageReasonOf(dmReport.reason), useByDate: dmReport.useByDate?.slice(0, 10) ?? "" }
              : null,
            damageReported: !!dmReport,
          };
        })
      );
      setCheckResults(
        checks.map((c) => ({ checkConfigId: c.id, passed: false, notes: "" }))
      );
      const rec = order.deliveryRecord;
      setChilledTemp(rec?.chilledTempC != null ? String(rec.chilledTempC) : "");
      setFrozenTemp(rec?.frozenTempC != null ? String(rec.frozenTempC) : "");
      setNotes("");
      setDialogStep("lines");
      setShortNote("");
      setAlsoTell(null);
      setIssuePhotos([]);
      setPhotosConfirmed(false);
      // Put back anything typed earlier and never saved.
      const draft = loadReceivingDraft<ReceivingLine, CheckResult>(localStorage, order.id, Date.now());
      if (draft) {
        setLines(fresh => applyDraftLines(fresh, draft, l => l.damageReported || l.shelfLifeReported));
        setCheckResults(fresh => applyDraftChecks(fresh, draft.checkResults ?? []));
        if (draft.chilledTemp) setChilledTemp(draft.chilledTemp);
        if (draft.frozenTemp) setFrozenTemp(draft.frozenTemp);
        if (draft.notes) setNotes(draft.notes);
        setDirty(true);
        setRestoredDraft(true);
      }
    }
  }, [open, order, checks]);

  const FRIDGE_LOCATIONS = new Set(["prep_fridge", "raw_meat_fridge", "production_fridge"]);
  const FREEZER_LOCATIONS = new Set(["raw_freezer", "production_freezer"]);

  const hasChilled = order.lines.some((l) => l.defaultStorageLocation && FRIDGE_LOCATIONS.has(l.defaultStorageLocation));
  const hasFrozen = order.lines.some((l) => l.defaultStorageLocation && FREEZER_LOCATIONS.has(l.defaultStorageLocation));

  const chilledTempMissing = hasChilled && chilledTemp.trim() === "";
  const frozenTempMissing = hasFrozen && frozenTemp.trim() === "";

  // Shelf life is counted from the London day it's received: today, or the
  // day goods-in was first saved when editing.
  const deliveryDay = order.deliveryRecord?.receivedAt ? londonDeliveryDay(order.deliveryRecord.receivedAt) : londonDeliveryDay();
  const shelfLifeOf = (l: ReceivingLine) => checkShelfLife({ deliveryDate: deliveryDay, useByDate: l.useByDate, minDays: l.minDeliveryShelfLifeDays });
  // The Use-by column only shows when some line on this order has one.
  const anyUseBy = lines.some((l) => l.requiresUseByDate || l.minDeliveryShelfLifeDays != null);
  // A received line whose use-by is short needs Accept anyway / Reject it.
  const shelfLifeUndecided = lines
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => l.decision === "received" && l.quantityReceived > 0 && !l.shelfLifeAccepted && shelfLifeOf(l)?.short)
    .map(({ i }) => i);

  // Delivery issues on this save — short shelf life (accepted or rejected)
  // and anything marked as a problem — and the photo gate for the new ones.
  const issues = issueLinesOf(lines.map((l) => {
    const sent = submitOf(l);
    const qtyFmt = { unit: l.unit, nativeUnit: l.nativeUnit, packWeight: l.packWeight, stockInPacks: l.stockInPacks };
    const accepted = l.decision === "received" && sent.quantityReceived > 0 && l.shelfLifeAccepted && !!shelfLifeOf(l)?.short;
    const rejected = !sent.checked && !!l.shelfLifeRejectedUseBy;
    return {
      lineId: l.lineId,
      name: l.ingredientName,
      shelfLife: accepted ? "accepted" as const : rejected ? "rejected" as const : null,
      shelfLifeReported: l.shelfLifeReported,
      shelfLifeQuantityText: formatReportQty(accepted ? sent.quantityReceived : l.quantityOrdered, qtyFmt),
      damage: l.decision === "received" && l.damage?.disposition && l.damage.quantity > 0
        ? { quantity: l.damage.quantity, disposition: l.damage.disposition, note: l.damage.note, reason: l.damage.reason, useByDate: l.damage.useByDate || null }
        : null,
      damageReported: l.damageReported,
      damageQuantityText: l.damage ? formatReportQty(l.damage.quantity, qtyFmt) : "",
    };
  }));
  const newIssues = newIssueLines(issues);
  // New issue lines whose ingredient has no supplier product code: a hint
  // to add one — the email just leaves the code out (never blocks).
  const issuesMissingCode = issueLinesMissingCode(newIssues, new Map(order.lines.map((l) => [l.id, { ingredientId: l.ingredientId ?? null, productCode: l.supplierPartNumber }])));
  const uploadedPhotoIds = issuePhotos.filter((p) => p.status === "done" && p.id != null).map((p) => p.id!);
  const photoGate = issuePhotoGate({ newIssueCount: newIssues.length, uploadedPhotoCount: uploadedPhotoIds.length, allItemsConfirmed: photosConfirmed });
  // A problem mark needs a quantity (no more than arrived) and keep/reject;
  // short shelf life needs the use-by date on them, "something else" needs
  // its words (problemMarkMissing — the server applies the same rule).
  const damageUnfinished = lines.flatMap((l) => {
    if (l.decision !== "received" || !l.damage || l.damageReported) return [];
    const missing = problemMarkMissing(l.damage, l.quantityReceived);
    return missing ? [{ ingredientName: l.ingredientName, missing }] : [];
  });

  const missingRequiredUseBy = lines.some(
    (l) => l.decision === "received" && l.requiresUseByDate && l.quantityReceived > 0 && !l.useByDate
  );
  // Every line must be decided — Received or Not received — before goods-in
  // can be completed (mistake-proofing: a missing item can't slip through
  // un-ticked and be booked in at the ordered quantity).
  const undecided = undecidedLines(lines);
  const allDecided = canCompleteGoodsIn(lines);

  // What this goods-in would report as short, and whether that differs from
  // what was saved before (an edit that changes nothing reports nothing —
  // the server agrees, short_delivery_reports.signature).
  const shortNow = useMemo(() => shortLinesOf(lines.map((l) => ({
    lineId: l.lineId,
    name: l.ingredientName,
    quantityOrdered: l.quantityOrdered,
    quantityReceived: submitOf(l).quantityReceived,
    unit: l.unit,
    nativeUnit: l.nativeUnit,
    packWeight: l.packWeight,
    stockInPacks: l.stockInPacks,
  }))), [lines]);
  const shortSaved = useMemo(() => {
    if (!isReceivedOrderStatus(order.status)) return "";
    return shortSignature(shortLinesOf(order.lines.map((l) => ({
      lineId: l.id, name: l.ingredientName, quantityOrdered: l.quantityOrdered,
      quantityReceived: l.goodsInChecked ? l.quantityReceived : 0, unit: l.unit,
    }))));
  }, [order]);
  const needsShortStep = shortNow.length > 0 && shortSignature(shortNow) !== shortSaved;
  const alsoTellIds = alsoTell ?? shortSettings?.recipientIds ?? [];

  const requiredChecks = checks.filter((c) => c.isRequired);
  const allRequiredPassed = requiredChecks.every((rc) => {
    const result = checkResults.find((cr) => cr.checkConfigId === rc.id);
    return result?.passed;
  });

  const isEditMode = order.status === "received" || order.status === "partially_received";

  const canReceive =
    (allRequiredPassed || requiredChecks.length === 0 || isEditMode) &&
    !chilledTempMissing &&
    !frozenTempMissing &&
    !missingRequiredUseBy &&
    shelfLifeUndecided.length === 0 &&
    damageUnfinished.length === 0 &&
    photoGate.ok &&
    allDecided;

  // Shopify-linked lines whose received quantity this save changes — the
  // same delta the server pushes (it compares with what was saved before).
  const shopifyUploads = shopifyUploadsOf(lines.map((l) => {
    const ol = order.lines.find((x) => x.id === l.lineId);
    return {
      lineId: l.lineId,
      name: l.ingredientName,
      variantId: ol?.shopifyVariantId,
      productTitle: ol?.shopifyProductTitle,
      variantTitle: ol?.shopifyVariantTitle,
      unitsPerPack: ol?.shopifyUnitsPerPack,
      unit: l.unit,
      packWeight: l.packWeight,
      previousReceived: Number(ol?.quantityReceived ?? 0),
      newReceived: submitOf(l).quantityReceived,
    };
  }));

  // Every line and what this save adds to stock — confirmed before saving.
  const stockLines = stockConfirmLines(lines.map((l) => {
    const ol = order.lines.find((x) => x.id === l.lineId);
    return {
      lineId: l.lineId,
      name: l.ingredientName,
      unit: l.unit,
      nativeUnit: l.nativeUnit,
      packWeight: l.packWeight,
      stockInPacks: l.stockInPacks,
      quantityOrdered: l.quantityOrdered,
      previousReceived: ol?.goodsInChecked ? Number(ol.quantityReceived ?? 0) : 0,
      newReceived: submitOf(l).quantityReceived,
    };
  }));

  const receiveMutation = useMutation({
    mutationFn: async ({ shopifyUploadConfirmed }: { shopifyUploadConfirmed: boolean }) => {
      const res = await fetch(`${BASE}/api/deliveries/${order.id}/receive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          // Never a quantity for a line that isn't received: Not received
          // goes as un-ticked 0 (and the server treats any un-ticked line
          // as 0 too).
          lines: lines.map((l) => {
            const sent = submitOf(l);
            return {
              lineId: l.lineId,
              quantityReceived: sent.quantityReceived,
              useByDate: sent.checked ? (l.useByDate || null) : null,
              checked: sent.checked,
              // "Reject it" on a short shelf life: the server records it and
              // tells the supplier.
              shelfLifeRejected: !sent.checked && l.shelfLifeRejectedUseBy ? { useByDate: l.shelfLifeRejectedUseBy } : null,
              // A problem with some or all of it (damaged, short shelf life,
              // something else): recorded and reported with the photos.
              damage: l.decision === "received" && l.damage?.disposition && l.damage.quantity > 0
                ? {
                    quantity: l.damage.quantity, disposition: l.damage.disposition, note: l.damage.note.trim() || null,
                    reason: l.damage.reason,
                    useByDate: l.damage.reason === "short_shelf_life" ? (l.damage.useByDate || null) : null,
                  }
                : null,
            };
          }),
          chilledTempC: chilledTemp ? Number(chilledTemp) : null,
          frozenTempC: frozenTemp ? Number(frozenTemp) : null,
          checkResults,
          notes: notes || null,
          ...(needsShortStep ? { shortReport: { note: shortNote.trim() || null, alsoTellIds } } : {}),
          issuePhotos: { photoIds: uploadedPhotoIds, allItemsConfirmed: photosConfirmed },
          shopifyUploadConfirmed,
        }),
      });
      if (!res.ok) {
        // Show the server's reason — e.g. "complete the collection first" —
        // rather than a generic failure the person can't act on.
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error || "Failed to receive delivery");
      }
      return res.json();
    },
    onSuccess: (data: { shopifySync?: Array<{ ingredientName: string; units: number; newQuantity?: number; error?: string }>; shortReport?: ShortReportOutcome; issues?: DeliveryIssueOutcome | { error: string } | null }) => {
      clearReceivingDraft(localStorage, order.id);
      // Short shelf life / damaged: say what was reported and who was told —
      // or plainly that nobody was — with the photos that went.
      const iss = data?.issues;
      if (iss && "error" in iss) {
        toast({ title: "Supplier not told about the problem items", description: iss.error, variant: "destructive" });
      } else if (iss) {
        const told = issueEmailToldText(iss);
        if (told) {
          toast({
            title: told.ok ? `${iss.supplierName} have been told automatically` : `${iss.supplierName} not told — problem items`,
            description: (
              <div className="space-y-2">
                <p>{told.text}</p>
                <IssuePhotoStrip photoIds={uploadedPhotoIds} />
              </div>
            ),
            ...(told.ok ? {} : { variant: "destructive" as const }),
          });
        }
      }
      // Say where the short-delivery report went — or that it didn't.
      const sr = data?.shortReport;
      if (sr && "error" in sr) {
        toast({ title: "Short-delivery report not sent", description: sr.error, variant: "destructive" });
      } else if (sr && sr.action !== "none" && sr.action !== "same") {
        const where = [sr.teamList ? `the ${sr.teamList.name} list` : null, ...sr.told.map((p) => p.name)].filter(Boolean);
        toast({
          title: sr.action === "resolved" ? "Short-delivery report updated — all received now" : sr.action === "updated" ? "Short-delivery report updated" : "Short-delivery report sent",
          description: where.length ? `Sent to ${where.join(", ")}.` : undefined,
        });
        if (sr.warning) toast({ title: "Check the short-delivery settings", description: sr.warning, variant: "destructive" });
      } else if (sr && sr.action === "same" && sr.told.length) {
        toast({ title: "Short-delivery report sent", description: `Also sent to ${sr.told.map((p) => p.name).join(", ")}.` });
      }
      queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes("/api/deliveries") });
      queryClient.invalidateQueries({ queryKey: ["/api/stock-entries"] });
      // Shopify-linked items (e.g. bought-in brownies) push stock on receipt —
      // tell the operator what went up, and shout if a push failed so the old
      // manual upload can cover it.
      for (const s of data?.shopifySync ?? []) {
        if (s.error) {
          toast({
            title: `Shopify update failed — ${s.ingredientName}`,
            description: `Could not add ${s.units} to Shopify (${s.error}). Update the store stock manually.`,
            variant: "destructive",
          });
        } else {
          toast({
            title: `Shopify stock updated — ${s.ingredientName}`,
            description: `Added ${s.units} to the store${s.newQuantity != null ? ` (now ${s.newQuantity} available)` : ""}.`,
          });
        }
      }
      onClose();
    },
  });

  // Saving adds stock, so the receiver first checks every item's quantity
  // ("Check what's going into stock"); Shopify-linked stock then goes on sale,
  // so it also goes through the "type it again" pop-up (Graeme, 28 Oct 2026).
  const submit = () => setStockConfirmOpen(true);
  const afterStockConfirmed = () => {
    if (shopifyUploads.length > 0) { setStockConfirmOpen(false); setShopifyConfirmOpen(true); }
    else receiveMutation.mutate({ shopifyUploadConfirmed: false }, { onError: () => setStockConfirmOpen(false) });
  };

  const handleClose = () => {
    if (dirty && !receiveMutation.isPending) {
      const ok = window.confirm("You've made changes to this delivery — close without saving?");
      if (!ok) return;
    }
    // Closed on purpose: the kept copy goes too.
    clearReceivingDraft(localStorage, order.id);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      {/* Phone-first card (Graeme, 16 Oct 2026, checking a delivery in on
          his phone): nearly full width, header with a big X that never
          scrolls away, the lines scroll inside, and the save button sits in
          a footer that is always on screen. One compact row per line
          (Graeme, 9 Nov 2026) so a 10-item order fits on the iPad without
          scrolling up and down to find things. */}
      <DialogContent
        className="w-[calc(100vw-1rem)] max-w-none lg:w-[94vw] lg:max-w-[94vw] bg-card border-border rounded-2xl max-h-[92dvh] p-0 gap-0 flex flex-col overflow-hidden [&>button:last-child]:hidden"
        aria-describedby={undefined}
      >
        <DialogHeader className="shrink-0 px-3 sm:px-5 py-2 border-b border-border text-left space-y-0">
          <div className="flex items-center gap-3">
            <div className="flex-1 min-w-0 flex items-center gap-x-3 gap-y-1 flex-wrap">
              <DialogTitle className="min-w-0 font-display text-xl sm:text-2xl font-bold flex items-center gap-2 text-left">
                <Truck className="w-6 h-6 text-primary shrink-0" />
                <span className="min-w-0 break-words">{order.supplierName}</span>
              </DialogTitle>
              {(() => {
                const expectedIsToday = order.expectedDeliveryDate
                  ? isToday(parseISO(order.expectedDeliveryDate))
                  : false;
                const expectedLabel = order.expectedDeliveryDate
                  ? format(parseISO(order.expectedDeliveryDate), "EEE d MMM")
                  : "—";
                return (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm text-muted-foreground">PO #{order.id}</span>
                    {restoredDraft && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-200" title="This was typed earlier on this device and never saved. Photos have to be taken again.">
                        Put back what you typed earlier — not saved yet
                      </span>
                    )}
                    {order.origin === "unexpected" && <UnexpectedBadge />}
                    {order.originallyExpectedDate && (
                      <span className="text-sm text-muted-foreground">
                        (booked for {format(parseISO(order.originallyExpectedDate), "EEE d MMM")})
                      </span>
                    )}
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-semibold text-white",
                        expectedIsToday ? "bg-[#7cb342]" : "bg-red-600"
                      )}
                    >
                      <Calendar className="w-4 h-4" />
                      Expected {expectedLabel}
                      {!expectedIsToday && order.expectedDeliveryDate && " (not today)"}
                    </span>
                  </div>
                );
              })()}
            </div>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close"
              className="h-11 w-11 -mr-1 flex items-center justify-center rounded-xl border border-border hover:bg-secondary/60 shrink-0"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-5 pt-1 pb-3 space-y-6">
          {dialogStep === "short" ? (
            <>
              <ShortReportStep
                lines={shortNow}
                teamListName={shortSettings?.teamListName ?? null}
                note={shortNote}
                onNote={(v) => { setDirty(true); setShortNote(v); }}
                alsoTell={alsoTellIds}
                onAlsoTell={(ids) => { setDirty(true); setAlsoTell(ids); }}
                people={peopleData?.people ?? []}
                myId={myId}
              />
            </>
          ) : (
          <>
          {/* The supplier's own checks lead the delivery (Graeme, 13 Nov
              2026: AB Fruits' "give the driver back the boxes" has to be the
              first thing seen, while the driver is still at the door). */}
          {checks.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4" /> Delivery Checks
              </h3>
              <div className="space-y-2">
                {checks.map((check) => {
                  const result = checkResults.find((cr) => cr.checkConfigId === check.id);
                  return (
                    <div
                      key={check.id}
                      className={cn(
                        "min-h-[52px] flex items-center gap-3 rounded-xl border px-4 py-3 transition-colors cursor-pointer",
                        result?.passed
                          ? "border-green-300 bg-green-50/50 dark:bg-green-900/10 dark:border-green-700"
                          : "border-border hover:bg-secondary/30"
                      )}
                      onClick={() => {
                        editCheckResults((prev) =>
                          prev.map((cr) =>
                            cr.checkConfigId === check.id ? { ...cr, passed: !cr.passed } : cr
                          )
                        );
                      }}
                    >
                      <div
                        className={cn(
                          "w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all flex-shrink-0",
                          result?.passed ? "bg-green-500 border-green-500" : "border-border"
                        )}
                      >
                        {result?.passed && <Check className="w-3.5 h-3.5 text-white" />}
                      </div>
                      <span className="text-base sm:text-sm flex-1 min-w-0 break-words">{check.label}</span>
                      {check.isRequired && (
                        <span className="text-xs text-muted-foreground">Required</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* The invoice, photographed at the front door (Graeme, 1 Dec 2026;
              switched on 2 Dec): one or more pages, saved with this
              delivery and checked against the order — and in the Finance
              invoice library only once Graeme switches that on (3 Dec).
              Any delivery, old ones too. */}
          {/* "Accept — the invoice is right" (2 Dec 2026): received as
              invoiced, missing when not on it; use-by dates stay manual. */}
          <InvoiceCapture orderId={order.id} onAccept={(rows) => {
            const r = acceptInvoiceNumbers(lines, rows.map((x) => ({ lineId: x.lineId, name: x.name, suggestReceived: x.suggestReceived, matches: x.status === "matches", ordered: x.ordered })));
            editLines(r.lines);
            setInvoiceAccepted(true);
            return r;
          }} />

          {/* Wide desktop: the lines on the left, temperatures and
              notes beside them, so the whole delivery is on one screen. */}
          <div className="space-y-6 xl:space-y-0 xl:grid xl:grid-cols-[minmax(0,1fr)_22rem] xl:gap-6 xl:items-start">
          <div style={receivingColumnVars(anyUseBy)}>
            {/* Column titles stay put while the lines scroll under them. */}
            <div className="sticky -top-1 z-10 bg-card">
              <ReceivingColumnHeader anyUseBy={anyUseBy} />
            </div>
            <div className="space-y-3">
              {lines.map((line, idx) => (
                <ReceivingLineRow
                  key={line.lineId}
                  line={line}
                  onChange={(patch) => editLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)))}
                  supplierName={order.supplierName}
                  deliveryDay={deliveryDay}
                  anyUseBy={anyUseBy}
                  slRecord={order.shelfLifeReports?.find((r) => r.lineId === line.lineId)}
                  dmRecord={order.damageReports?.find((r) => r.lineId === line.lineId)}
                />
              ))}
            </div>
          </div>

          <div className="space-y-6">

          {(hasChilled || hasFrozen) && (
            <div>
              {/* Just the title and a red box per reading (Graeme, 10 Nov):
                  no explaining paragraph, no "is required" line — the red
                  box is the reminder. */}
              <h3 className="text-xl font-bold mb-3 flex items-center gap-2">
                <Thermometer className="w-6 h-6" /> Temperature checks
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Same dial as the fridge checklist (Graeme, 2026-09-14):
                    −/+ nudge 0.1°C (hold to spin) with a slider for coarse
                    jumps, −20…+20°C. "Record" reveals the dial at a sensible
                    starting point so an untouched reading still counts as
                    missing, never silently defaulted. */}
                {hasChilled && (
                  <div>
                    {chilledTemp.trim() === "" ? (
                      <button
                        type="button"
                        onClick={() => editChilledTemp("4.0")}
                        className="w-full min-h-[52px] px-3 py-3 rounded-lg border-2 border-destructive bg-destructive/5 text-destructive text-base font-bold hover:bg-destructive/10"
                      >
                        Record chilled temperature
                      </button>
                    ) : (
                      <>
                      <p className="text-base font-semibold mb-1">Chilled (°C)</p>
                      <TempDial
                        value={Number(chilledTemp)}
                        min={-20}
                        max={20}
                        out={false}
                        onStep={d => editChilledTemp((Math.min(20, Math.max(-20, Number(chilledTemp) + d))).toFixed(1))}
                        onSet={v => editChilledTemp(v.toFixed(1))}
                      />
                      </>
                    )}
                  </div>
                )}
                {hasFrozen && (
                  <div>
                    {frozenTemp.trim() === "" ? (
                      <button
                        type="button"
                        onClick={() => editFrozenTemp("-18.0")}
                        className="w-full min-h-[52px] px-3 py-3 rounded-lg border-2 border-destructive bg-destructive/5 text-destructive text-base font-bold hover:bg-destructive/10"
                      >
                        Record frozen temperature
                      </button>
                    ) : (
                      <>
                      <p className="text-base font-semibold mb-1">Frozen (°C)</p>
                      <TempDial
                        value={Number(frozenTemp)}
                        min={-20}
                        max={20}
                        out={false}
                        onStep={d => editFrozenTemp((Math.min(20, Math.max(-20, Number(frozenTemp) + d))).toFixed(1))}
                        onSet={v => editFrozenTemp(v.toFixed(1))}
                      />
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          <div>
            <label className="text-sm font-medium mb-1 block">Delivery Notes</label>
            <textarea
              value={notes}
              onChange={(e) => editNotes(e.target.value)}
              className="w-full px-3 py-2 bg-background border border-border rounded-lg text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 min-h-[60px] resize-none"
              placeholder="Any notes about this delivery..."
            />
          </div>

          {/* Which lines still need a decision — completing is blocked
              until each is Received or Not received. */}
          {undecided.length > 0 && (
            <div className="rounded-xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-950/30 p-3 text-base text-amber-900 dark:text-amber-200">
              <p className="font-bold flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                {undecided.length === 1 ? "1 item still needs" : `${undecided.length} items still need`} Received or Not received:
              </p>
              <p className="mt-1">{undecided.map((i) => lines[i]?.ingredientName).join(", ")}</p>
            </div>
          )}

          {shelfLifeUndecided.length > 0 && (
            <div className="rounded-xl border-2 border-red-500 bg-red-50 dark:bg-red-950/30 p-3 text-base text-red-900 dark:text-red-200">
              <p className="font-bold flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                Short shelf life — choose Accept anyway or Reject it for:
              </p>
              <p className="mt-1">{shelfLifeUndecided.map((i) => lines[i]?.ingredientName).join(", ")}</p>
            </div>
          )}

          {damageUnfinished.length > 0 && (
            <div className="rounded-xl border-2 border-orange-500 bg-orange-50 dark:bg-orange-950/30 p-3 text-base text-orange-900 dark:text-orange-200">
              <p className="font-bold flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                Finish the problem you marked:
              </p>
              <p className="mt-1">{damageUnfinished.map((l) => `${l.ingredientName} — ${l.missing}`).join("; ")}</p>
            </div>
          )}

          {newIssues.length > 0 && (
            <IssuePhotoStep
              orderId={order.id}
              issues={newIssues}
              photos={issuePhotos}
              onPhotos={(update) => { setDirty(true); setIssuePhotos(update); }}
              confirmed={photosConfirmed}
              onConfirmed={(v) => { setDirty(true); setPhotosConfirmed(v); }}
            />
          )}

          {issuesMissingCode.length > 0 && (
            <div className="rounded-xl border border-border bg-secondary/40 p-3 text-sm space-y-1">
              <p className="font-semibold">No supplier code on {issuesMissingCode.length === 1 ? "this item" : "these items"} — add it in Ingredients so the email can quote it:</p>
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {issuesMissingCode.map((m) => (
                  <li key={m.lineId}>
                    {/* New tab: this goods-in stays open and unsaved work isn't lost. */}
                    <a
                      href={`${BASE}/inventory?tab=ingredients&edit=${m.ingredientId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-primary underline underline-offset-2"
                    >
                      {m.name}
                    </a>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">The report still goes without it.</p>
            </div>
          )}

          </div>
          </div>
          </>
          )}
        </div>

        {/* Always on screen, whatever the scroll position. */}
        <div className="shrink-0 border-t border-border bg-card px-3 sm:px-5 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] space-y-2">
          {dialogStep === "short" ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setDialogStep("lines")}
                disabled={receiveMutation.isPending}
                className="min-h-[56px] rounded-xl border-2 border-border font-semibold text-base hover:bg-secondary/50 inline-flex items-center justify-center gap-2"
              >
                <ChevronLeft className="w-5 h-5" /> Back to the items
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={!canReceive || receiveMutation.isPending}
                className="sm:col-span-2 min-h-[56px] rounded-xl bg-primary text-primary-foreground font-bold text-lg hover:bg-primary/90 inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {receiveMutation.isPending
                  ? <><Loader2 className="w-5 h-5 animate-spin" /> Saving…</>
                  : <><CheckCircle2 className="w-5 h-5" /> Send report and {isEditMode ? "update quantities" : "complete goods-in"}</>}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {/* Where the order stands, always in view. */}
              {lines.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "text-sm font-semibold px-3 py-1 rounded-full whitespace-nowrap",
                      allDecided
                        ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300"
                        : "bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200"
                    )}
                  >
                    {lines.length - undecided.length} / {lines.length} decided
                  </span>
                  {allDecided && shortNow.length > 0 && (
                    <span className="text-sm font-semibold px-3 py-1 rounded-full whitespace-nowrap bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-200">
                      {shortNow.length} short
                    </span>
                  )}
                </div>
              )}
              {/* The normal case — everything arrived — stays one tap: every
                  line not yet decided becomes Received at the quantity shown. */}
              {undecided.length > 0 && (
                <button
                  type="button"
                  onClick={() => editLines(lines.map((l) => (l.decision == null ? { ...l, decision: (l.quantityReceived > 0 ? "received" : "not_received") as LineDecision } : l)))}
                  className="min-h-[48px] text-base font-semibold px-4 py-2 rounded-xl border-2 border-green-500 text-green-800 dark:text-green-300 hover:bg-green-50 dark:hover:bg-green-900/20 transition-colors inline-flex items-center gap-1.5"
                >
                  <Check className="w-5 h-5" strokeWidth={3} />
                  {undecided.length === lines.length ? "Mark all received" : `Mark the other ${undecided.length} received`}
                </button>
              )}
            <button
              onClick={() => (needsShortStep ? setDialogStep("short") : submit())}
              disabled={!canReceive || receiveMutation.isPending}
              className={cn(
                "flex-1 min-w-[16rem] min-h-[48px] px-3 py-2 rounded-xl font-bold text-lg text-center flex items-center justify-center gap-2 transition-colors [&>svg]:shrink-0",
                canReceive
                  ? "bg-primary text-primary-foreground hover:bg-primary/90"
                  : "bg-secondary text-muted-foreground cursor-not-allowed"
              )}
            >
              {receiveMutation.isPending ? (
                <><Loader2 className="w-4 h-4 animate-spin" /> Processing...</>
              ) : !allDecided ? (
                <><AlertCircle className="w-4 h-4" /> Mark every item Received or Not received first</>
              ) : missingRequiredUseBy ? (
                <><AlertCircle className="w-4 h-4" /> Set use-by dates for required items</>
              ) : shelfLifeUndecided.length > 0 ? (
                <><AlertCircle className="w-4 h-4" /> Accept or reject the short-dated {shelfLifeUndecided.length === 1 ? "item" : "items"} first</>
              ) : damageUnfinished.length > 0 ? (
                <><AlertCircle className="w-4 h-4" /> Finish the {damageUnfinished.length === 1 ? "problem" : "problems"} you marked first</>
              ) : !photoGate.ok ? (
                <><AlertCircle className="w-4 h-4" /> {photoGate.message}</>
              ) : !canReceive ? (
                <><AlertCircle className="w-4 h-4" /> Complete all required checks first</>
              ) : needsShortStep ? (
                <><AlertTriangle className="w-4 h-4" /> Next: short-delivery report ({shortNow.length} {shortNow.length === 1 ? "item" : "items"})</>
              ) : isEditMode ? (
                <><Pencil className="w-4 h-4" /> Update quantities</>
              ) : (
                <><CheckCircle2 className="w-4 h-4" /> Mark as Received</>
              )}
            </button>
            </div>
          )}
          {receiveMutation.isError && (
            <p className="text-sm text-destructive text-center">
              {receiveMutation.error instanceof Error ? receiveMutation.error.message : "Failed to receive delivery"}
            </p>
          )}
        </div>
        {stockConfirmOpen && (
          <StockAddConfirm
            lines={stockLines}
            saving={receiveMutation.isPending}
            onClose={() => setStockConfirmOpen(false)}
            onConfirm={afterStockConfirmed}
            fromInvoice={invoiceAccepted}
          />
        )}
        {shopifyConfirmOpen && shopifyUploads.length > 0 && (
          <ShopifyUploadConfirm
            uploads={shopifyUploads}
            saving={receiveMutation.isPending}
            onClose={() => setShopifyConfirmOpen(false)}
            onConfirm={() => receiveMutation.mutate({ shopifyUploadConfirmed: true }, { onError: () => setShopifyConfirmOpen(false) })}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function Deliveries() {
  const { state } = useAuth();
  const queryClient = useQueryClient();
  const { canAccess } = usePagePermissions();
  const [, navigate] = useLocation();
  const userRole = state.status === "authenticated" ? state.user.role : "viewer";
  const canEdit = state.status === "authenticated" && (state.user.role === "admin" || state.user.role === "manager");
  const canReceive = state.status === "authenticated" && canAccess(userRole, "/deliveries/receive");

  // ?date=YYYY-MM-DD opens that day — the short-delivery report on the team
  // list and in to-dos links here.
  const [linkedDate] = useState<Date | null>(() => {
    const d = new URLSearchParams(window.location.search).get("date");
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? parseISO(d) : null;
  });
  const [currentDate, setCurrentDate] = useState(() => linkedDate ?? new Date());
  const [selectedDate, setSelectedDate] = useState(() => linkedDate ?? new Date());
  const [shortSettingsOpen, setShortSettingsOpen] = useState(false);

  const weekStart = useMemo(() => startOfWeek(currentDate, { weekStartsOn: 1 }), [currentDate]);
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const weekOfStr = format(weekStart, "yyyy-MM-dd");
  const selectedDateStr = format(selectedDate, "yyyy-MM-dd");

  const { data, isLoading, error } = useWeeklyDeliveries(weekOfStr);

  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const { data: orderDetail } = useDeliveryDetail(selectedOrderId);
  const [receivingOpen, setReceivingOpen] = useState(false);
  const [showProcessed, setShowProcessed] = useState(false);

  const checksMutation = useMutation({
    mutationFn: async (payload: { orderId: number; invoiceFiled?: boolean; kanbansAndPutAway?: boolean }) => {
      const res = await fetch(`${BASE}/api/deliveries/${payload.orderId}/checks`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          invoiceFiled: payload.invoiceFiled,
          kanbansAndPutAway: payload.kanbansAndPutAway,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to update check");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes("/api/deliveries") });
    },
  });

  const [movingOrderId, setMovingOrderId] = useState<number | null>(null);
  const moveMutation = useMutation({
    mutationFn: async ({ orderId, newDate }: { orderId: number; newDate: string }) => {
      const res = await fetch(`${BASE}/api/deliveries/${orderId}/move`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ expectedDeliveryDate: newDate }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to move delivery");
      }
      return res.json();
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/deliveries/weekly"] });
      setMovingOrderId(null);
      const newDateObj = parseISO(variables.newDate);
      const newWeekStart = startOfWeek(newDateObj, { weekStartsOn: 1 });
      if (format(newWeekStart, "yyyy-MM-dd") !== weekOfStr) {
        setCurrentDate(newDateObj);
      }
      setSelectedDate(newDateObj);
    },
  });

  // Two orders from one supplier for one van: the newer joins the older.
  const combineMutation = useMutation({
    mutationFn: async ({ targetId, fromOrderId }: { targetId: number; fromOrderId: number }) => {
      const res = await fetch(`${BASE}/api/orders/purchase-orders/${targetId}/combine`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ fromOrderId }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to combine the orders");
      }
      return res.json();
    },
    onSuccess: (_data, { targetId, fromOrderId }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/deliveries/weekly"] });
      toast({ title: `PO #${fromOrderId} combined into PO #${targetId}` });
    },
    onError: (err: Error) => {
      toast({ title: "Couldn't combine the orders", description: err.message, variant: "destructive" });
    },
  });

  // Completely undo a received delivery (received by mistake).
  const unreceiveMutation = useMutation({
    mutationFn: async (orderId: number) => {
      const res = await fetch(`${BASE}/api/deliveries/${orderId}/unreceive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to undo the delivery");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes("/api/deliveries") });
      queryClient.invalidateQueries({ queryKey: ["/api/stock-entries"] });
      toast({ title: "Delivery undone", description: "Stock reversed and the delivery is back to awaiting." });
    },
    onError: (e: Error) => toast({ title: "Couldn't undo", description: e.message, variant: "destructive" }),
  });

  // Edit the received date of an already-received delivery.
  const [editingDateOrderId, setEditingDateOrderId] = useState<number | null>(null);
  const editDateMutation = useMutation({
    mutationFn: async ({ orderId, receivedAt }: { orderId: number; receivedAt: string }) => {
      const res = await fetch(`${BASE}/api/deliveries/${orderId}/received-date`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ receivedAt }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to update the received date");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes("/api/deliveries") });
      setEditingDateOrderId(null);
      toast({ title: "Received date updated" });
    },
    onError: (e: Error) => toast({ title: "Couldn't update date", description: e.message, variant: "destructive" }),
  });

  const ordersByDay = useMemo(() => {
    const map: Record<string, DeliveryOrder[]> = {};
    for (const day of weekDays) {
      map[format(day, "yyyy-MM-dd")] = [];
    }
    if (data?.orders) {
      for (const order of data.orders) {
        const dateKey = order.expectedDeliveryDate;
        if (dateKey && map[dateKey] !== undefined) {
          map[dateKey].push(order);
        }
      }
    }
    return map;
  }, [data, weekDays]);

  // Collections for the same Mon–Sun window as the orders, so a collection can
  // be matched to its delivery (same supplier + day) client-side.
  const weekEndStr = format(addDays(weekStart, 6), "yyyy-MM-dd");
  const { data: weekCollections } = useWeekCollections(format(weekStart, "yyyy-MM-dd"), weekEndStr);
  const collectionsByKey = useMemo(() => groupCollections(weekCollections), [weekCollections]);

  const [addingCollection, setAddingCollection] = useState<{ supplierId?: number } | null>(null);

  /** Collections on the selected day with no delivery from that supplier —
   *  they get their own card rather than nesting. */
  const standaloneCollections = useMemo(() => {
    const dayOrders = ordersByDay[selectedDateStr] || [];
    const supplierIdsWithOrders = new Set(dayOrders.map(o => o.supplierId));
    return (weekCollections ?? []).filter(c =>
      c.collectionDate === selectedDateStr &&
      c.status !== "cancelled" &&
      !supplierIdsWithOrders.has(c.supplierId),
    );
  }, [weekCollections, ordersByDay, selectedDateStr]);

  // Full supplier rows: the name for collections, and the phone + account
  // number for each delivery card's call strip (#332).
  const { data: suppliersList } = useQuery<Array<{ id: number; name: string; phone?: string | null; orderingPhone?: string | null; accountNumber?: string | null }>>({
    queryKey: ["suppliers-for-collections"],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/suppliers`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    staleTime: 5 * 60 * 1000,
  });

  const selectedDayOrdersAll = ordersByDay[selectedDateStr] || [];
  const selectedDayOrders = useMemo(() => {
    if (showProcessed) return selectedDayOrdersAll;
    return selectedDayOrdersAll.filter((o) => !computeProcessingDots(o).fullyProcessed);
  }, [selectedDayOrdersAll, showProcessed]);
  const hiddenProcessedCount =
    selectedDayOrdersAll.length - selectedDayOrders.length;

  const prevWeek = () => {
    setCurrentDate((d) => addDays(d, -7));
  };
  const nextWeek = () => {
    setCurrentDate((d) => addDays(d, 7));
  };
  const goToday = () => {
    const now = new Date();
    setCurrentDate(now);
    setSelectedDate(now);
  };

  const selectDay = (day: Date) => {
    setSelectedDate(day);
    const dayWeekStart = startOfWeek(day, { weekStartsOn: 1 });
    if (format(dayWeekStart, "yyyy-MM-dd") !== weekOfStr) {
      setCurrentDate(day);
    }
  };

  const openReceiving = (orderId: number) => {
    setSelectedOrderId(orderId);
    setReceivingOpen(true);
  };

  // "Record an unexpected delivery" hands back an order that is now due
  // today (moved or newly created) — show today and open the normal
  // receive dialog on it, so the usual checks and stock update apply.
  const [unexpectedOpen, setUnexpectedOpen] = useState(false);
  const receiveUnexpected = (orderId: number) => {
    setUnexpectedOpen(false);
    queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes("/api/deliveries") });
    goToday();
    openReceiving(orderId);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Front Door — Deliveries"
        description="Everything at the front door: deliveries in, collections out, visitors signing in."
      />

      {/* The page's own buttons live in the page, not the top bar: the bar
          can't wrap, and on a phone or an iPad with the sidebar open they
          ran off the side of the screen (Graeme, 16 Oct 2026: "I couldn't
          scroll across"). Here they wrap onto a second row when they must.
          Visitor check-in belongs to the doorstep, so it lives here with the
          deliveries rather than on the dashboard (Graeme, 2026-09-16). */}
      <div className="flex flex-wrap items-center sm:justify-end gap-2">
        <VisitorCheckInButton />
        {canEdit && (
          <button
            onClick={() => setShortSettingsOpen(true)}
            className="min-h-[44px] px-4 py-2 border border-border rounded-xl font-medium flex items-center gap-2 hover:bg-secondary/50 transition-colors text-sm"
            title="Who hears when a delivery comes in short"
          >
            <AlertTriangle className="w-4 h-4" /> Short-delivery reports
          </button>
        )}
        <button
          onClick={goToday}
          className="min-h-[44px] px-4 py-2 border border-border rounded-xl font-medium flex items-center gap-2 hover:bg-secondary/50 transition-colors text-sm"
        >
          <Calendar className="w-4 h-4" /> Today
        </button>
      </div>

      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <button onClick={prevWeek} aria-label="Previous week" className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-secondary/50 transition-colors">
            <ChevronLeft className="w-5 h-5" />
          </button>
          <span className="text-sm font-semibold text-muted-foreground">
            {format(weekStart, "d MMM")} — {format(addDays(weekStart, 6), "d MMM yyyy")}
          </span>
          <button onClick={nextWeek} aria-label="Next week" className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-secondary/50 transition-colors">
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-7 gap-1 sm:gap-2">
          {weekDays.map((day) => {
            const dateKey = format(day, "yyyy-MM-dd");
            const ordersCount = (ordersByDay[dateKey] || []).length;
            const today = isToday(day);
            const selected = isSameDay(day, selectedDate);

            return (
              <button
                key={dateKey}
                onClick={() => selectDay(day)}
                className={cn(
                  "min-w-0 flex flex-col items-center gap-1 rounded-xl py-3 px-0.5 sm:px-1 transition-all border",
                  selected
                    ? "bg-primary text-primary-foreground border-primary shadow-md"
                    : today
                    ? "border-primary/40 bg-primary/5 hover:bg-primary/10"
                    : "border-border hover:bg-secondary/50"
                )}
              >
                <span className={cn("text-xs font-medium uppercase tracking-wide", selected ? "text-primary-foreground/70" : today ? "text-primary" : "text-muted-foreground")}>
                  {format(day, "EEE")}
                </span>
                <span className={cn("text-lg font-bold leading-none", selected ? "text-primary-foreground" : today ? "text-primary" : "text-foreground")}>
                  {format(day, "d")}
                </span>
                {ordersCount > 0 ? (
                  <span className={cn(
                    "text-xs font-semibold px-1.5 py-0.5 rounded-full min-w-[20px] text-center",
                    selected ? "bg-white/20 text-primary-foreground" : "bg-primary/10 text-primary"
                  )}>
                    {ordersCount}
                  </span>
                ) : (
                  <span className="h-5" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="font-semibold text-lg">
            {isToday(selectedDate) ? "Today" : format(selectedDate, "EEEE, d MMMM")}
            {selectedDayOrdersAll.length > 0 && (
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                {selectedDayOrders.length} of {selectedDayOrdersAll.length} shown
              </span>
            )}
          </h2>
          {/* Side by side and low-key — an unexpected delivery is rare, so it
              sits with Add collection rather than as a big banner
              (Graeme, 2026-09-25). */}
          {canReceive && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={() => setAddingCollection({})}
                className="min-h-[44px] px-3 py-1.5 border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 rounded-lg text-sm font-medium flex items-center gap-2 hover:bg-amber-100 dark:hover:bg-amber-950/50 transition-colors"
                title="Something being collected from us"
              >
                <PackageOpen className="w-4 h-4" />
                Add collection
              </button>
              <button
                onClick={() => setUnexpectedOpen(true)}
                className="min-h-[44px] px-3 py-1.5 border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 rounded-lg text-sm font-medium flex items-center gap-2 hover:bg-amber-100 dark:hover:bg-amber-950/50 transition-colors"
                title="Something has arrived — find its open order (any day), or record it"
              >
                <Truck className="w-4 h-4" />
                Add delivery
              </button>
            </div>
          )}
          {selectedDayOrdersAll.length > 0 && (
            <button
              onClick={() => setShowProcessed((v) => !v)}
              className="min-h-[44px] px-3 py-1.5 border border-border rounded-lg text-sm font-medium flex items-center gap-2 hover:bg-secondary/50 transition-colors"
              title={showProcessed ? "Hide fully processed orders" : "Show fully processed orders"}
            >
              {showProcessed ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              {showProcessed ? "Hide processed" : `Show processed${hiddenProcessedCount > 0 ? ` (${hiddenProcessedCount})` : ""}`}
            </button>
          )}
        </div>

        {isLoading ? (
          <div className="flex justify-center py-12">
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
          </div>
        ) : error ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-destructive text-sm">
            Failed to load deliveries. Please refresh.
          </div>
        ) : selectedDayOrders.length === 0 && standaloneCollections.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-card flex flex-col items-center justify-center py-14 text-muted-foreground">
            <Truck className="w-10 h-10 mb-3 opacity-20" />
            <p className="text-sm font-medium">Nothing expected for this day</p>
            <p className="text-xs mt-1 opacity-70">Select another day, place an order from the Orders page, or use Add delivery if something arrived anyway</p>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Collections with no delivery from that supplier get their own
                card, above the deliveries for the same reason they lead a
                nested card: they're easy to forget. */}
            {standaloneCollections.map(c => (
              <CollectionPanel key={c.id} collection={c} nested={false} canEdit={canReceive} />
            ))}
            {selectedDayOrders.map((order) => {
              const isReceived = order.status === "received" || order.status === "partially_received";
              const dots = computeProcessingDots(order);
              const shortage = orderShortage(isReceived, order.lines.map((l) => ({
                quantityOrdered: l.quantityOrdered, quantityReceived: l.quantityReceived, goodsInChecked: l.goodsInChecked,
              })));
              // A collection scheduled with this delivery has to be handed over
              // first — so the whole card stops being a shortcut into receiving
              // until it's signed for. The server enforces this too.
              const orderCollections = collectionsByKey.get(collectionKey(order.supplierId, selectedDateStr)) ?? [];
              const blockedByCollection = orderCollections.some(c => c.outstanding);
              const cardIsClickable = canReceive && !blockedByCollection;
              const cardSupplier = suppliersList?.find(sp => sp.id === order.supplierId);
              // The oldest open order from this supplier today; a newer card
              // offers to join it.
              const combineTarget = order.status === "placed"
                ? selectedDayOrdersAll.find(o => o.supplierId === order.supplierId && o.status === "placed" && o.id < order.id)
                : undefined;
              return (
                <div
                  key={order.id}
                  onClick={cardIsClickable ? () => openReceiving(order.id) : undefined}
                  role={cardIsClickable ? "button" : undefined}
                  tabIndex={cardIsClickable ? 0 : undefined}
                  onKeyDown={cardIsClickable ? (e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openReceiving(order.id);
                    }
                  } : undefined}
                  className={cn(
                    "rounded-2xl border bg-card overflow-hidden transition-all",
                    dots.fullyProcessed
                      ? "border-green-200 dark:border-green-800 opacity-75"
                      : "border-border hover:border-primary/50 hover:shadow-md",
                    cardIsClickable && "cursor-pointer"
                  )}
                >
                  {/* Collections lead the card. They're the thing that gets
                      forgotten once the driver has gone, so they sit above the
                      supplier header where they can't be scrolled past. */}
                  {orderCollections.map(c => (
                    <CollectionPanel key={c.id} collection={c} nested canEdit={canReceive} />
                  ))}

                  {/* When the card is too narrow for the name and the buttons
                      side by side (a phone, or an iPad with the sidebar open)
                      the buttons wrap under the name and Receive Goods fills
                      the row — side by side they pushed it off the screen and
                      squeezed the name to nothing (Graeme, 16 Oct 2026). Wraps
                      on the card's own width, not the screen's. */}
                  <div className="p-4 flex flex-wrap items-center gap-3 sm:gap-4">
                    <div className="flex items-center gap-3 sm:gap-4 flex-[100_1_16rem] min-w-0">
                    <div className={cn(
                      "w-12 h-12 rounded-xl flex items-center justify-center shrink-0",
                      dots.fullyProcessed ? "bg-green-100 dark:bg-green-900/30" : "bg-primary/10"
                    )}>
                      {dots.fullyProcessed
                        ? <PackageCheck className="w-6 h-6 text-green-600 dark:text-green-400" />
                        : <Truck className="w-6 h-6 text-primary" />
                      }
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-bold text-xl sm:text-2xl break-words min-w-0">{order.supplierName}</h3>
                        {dots.fullyProcessed ? (
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1.5 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300">
                            <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
                            Fully processed
                          </span>
                        ) : isReceived && shortage.label ? null : (
                          <StatusBadge status={order.status} />
                        )}
                        <OrderShortBadge shortage={shortage} />
                        {order.origin === "unexpected" && <UnexpectedBadge />}
                      </div>
                      <p className="text-sm text-muted-foreground mt-1">
                        PO #{order.id} &middot; {order.lines.length} {order.lines.length === 1 ? "item" : "items"}
                        {order.originallyExpectedDate && order.originallyExpectedDate !== order.expectedDeliveryDate && (
                          <> &middot; booked for {format(parseISO(order.originallyExpectedDate), "EEE d MMM")}</>
                        )}
                      </p>
                    </div>
                    </div>

                    <div className="flex-[1_1_auto] flex flex-wrap items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                      {canEdit && !isReceived && (
                        movingOrderId === order.id ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="date"
                              className="min-h-[44px] px-2 py-1.5 text-base sm:text-sm border border-border rounded-lg bg-background focus:outline-none focus:ring-2 focus:ring-primary/30"
                              defaultValue={order.expectedDeliveryDate || ""}
                              onChange={(e) => {
                                if (e.target.value && e.target.value !== order.expectedDeliveryDate) {
                                  moveMutation.mutate({ orderId: order.id, newDate: e.target.value });
                                }
                              }}
                              autoFocus
                            />
                            <button
                              onClick={() => setMovingOrderId(null)}
                              aria-label="Cancel move"
                              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-secondary/50 text-muted-foreground"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setMovingOrderId(order.id)}
                            aria-label="Move to another day"
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-border text-muted-foreground hover:text-foreground hover:bg-secondary/50 transition-colors"
                            title="Move to another day"
                          >
                            <ArrowRightLeft className="w-4 h-4" />
                          </button>
                        )
                      )}
                      {/* No planId gate: POs from queued test production have
                          no plan, and those were exactly the ones that needed
                          editing and couldn't be (2026-08-21). The orders page
                          fetches a plan-less PO by id. */}
                      {canEdit && !isReceived && (
                        <button
                          onClick={(e) => { e.stopPropagation(); navigate(order.planId ? `/orders?planId=${order.planId}&editPo=${order.id}` : `/orders?editPo=${order.id}`); }}
                          className="min-h-[44px] px-3 py-2 rounded-xl border border-border text-sm font-medium hover:bg-secondary/50 transition-colors flex items-center gap-1.5"
                          title="Edit ordered quantities on the orders page (manager / admin)"
                        >
                          <Pencil className="w-4 h-4" />
                          Edit order
                        </button>
                      )}
                      {canEdit && combineTarget && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (confirm(`Combine PO #${order.id} into PO #${combineTarget.id}? Its ${order.lines.length} ${order.lines.length === 1 ? "item moves" : "items move"} across and PO #${order.id} goes. This can't be undone, and the supplier isn't told.`)) {
                              combineMutation.mutate({ targetId: combineTarget.id, fromOrderId: order.id });
                            }
                          }}
                          disabled={combineMutation.isPending}
                          className="min-h-[44px] px-3 py-2 rounded-xl border border-border text-sm font-medium hover:bg-secondary/50 transition-colors flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                          title="This supplier has another order for today"
                        >
                          <Combine className="w-4 h-4" />
                          Combine with PO #{combineTarget.id}
                        </button>
                      )}
                      <SupplierCallButton supplier={cardSupplier} />
                      {canReceive && !isReceived && blockedByCollection && (
                        <span className="text-xs font-medium text-amber-700 dark:text-amber-300 px-3 py-2 rounded-xl bg-amber-100 dark:bg-amber-900/40 flex items-center gap-1.5">
                          <PackageOpen className="w-3.5 h-3.5" />
                          Collection first
                        </span>
                      )}
                      {canReceive && !isReceived && !blockedByCollection && (
                        <button
                          onClick={(e) => { e.stopPropagation(); openReceiving(order.id); }}
                          className="flex-1 min-h-[52px] px-5 py-3 rounded-xl bg-primary text-primary-foreground text-lg font-bold hover:bg-primary/90 transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                        >
                          <PackageCheck className="w-5 h-5" />
                          Receive Goods
                        </button>
                      )}
                      {canReceive && isReceived && (
                        <>
                          {editingDateOrderId === order.id ? (
                            <div className="flex items-center gap-2">
                              <input
                                type="date"
                                autoFocus
                                className="min-h-[44px] px-2 py-1.5 text-base sm:text-sm border border-border rounded-lg bg-background focus:outline-none focus:ring-2 focus:ring-primary/30"
                                defaultValue={format(new Date(), "yyyy-MM-dd")}
                                onChange={(e) => { if (e.target.value) editDateMutation.mutate({ orderId: order.id, receivedAt: e.target.value }); }}
                              />
                              <button onClick={() => setEditingDateOrderId(null)} aria-label="Cancel date change" className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-secondary/50 text-muted-foreground">
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setEditingDateOrderId(order.id)}
                              aria-label="Change the received date"
                              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-border text-muted-foreground hover:text-foreground hover:bg-secondary/50 transition-colors"
                              title="Change the received date"
                            >
                              <Calendar className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            onClick={(e) => { e.stopPropagation(); openReceiving(order.id); }}
                            className="min-h-[44px] px-3 py-2 rounded-xl border border-border text-sm font-medium hover:bg-secondary/50 transition-colors flex items-center gap-1.5"
                            title="Edit received quantities"
                          >
                            <Pencil className="w-4 h-4" />
                            Edit
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (confirm(`Undo this delivery from ${order.supplierName}? It will untick all items, reverse the stock it added, and go back to awaiting delivery.`)) {
                                unreceiveMutation.mutate(order.id);
                              }
                            }}
                            disabled={unreceiveMutation.isPending}
                            className="min-h-[44px] px-3 py-2 rounded-xl border border-destructive/40 text-destructive text-sm font-medium hover:bg-destructive/10 transition-colors flex items-center gap-1.5 disabled:opacity-50"
                            title="Undo this receipt completely"
                          >
                            <RotateCcw className="w-4 h-4" />
                            Undo
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* The account number they'll ask for (#332). */}
                  <SupplierAccountNumber supplier={cardSupplier} />

                  <div
                    className="border-t border-border/50 px-4 py-2.5 bg-secondary/10 flex items-center gap-2 flex-wrap"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Dot
                      label="Received"
                      icon={PackageCheck}
                      status={dots.received}
                    />
                    <Dot
                      label={order.hasFrozen && order.hasChilled ? "Temps" : order.hasFrozen ? "Frozen temp" : "Chilled temp"}
                      icon={Thermometer}
                      status={dots.temperature}
                    />
                    {/* Hidden entirely for no-invoice suppliers (Amazon
                        etc., set on the supplier) — a greyed-out button
                        would still invite taps. */}
                    {dots.invoice !== "na" && (
                      <Dot
                        label="Invoice filed"
                        icon={FileText}
                        status={dots.invoice}
                        disabled={!canReceive || dots.received !== "done" || checksMutation.isPending}
                        onClick={() => {
                          checksMutation.mutate({
                            orderId: order.id,
                            invoiceFiled: dots.invoice !== "done",
                          });
                        }}
                      />
                    )}
                    <Dot
                      label="Kanbans & put away"
                      icon={Boxes}
                      status={dots.kanbanPutAway}
                      disabled={!canReceive || dots.received !== "done" || checksMutation.isPending}
                      onClick={() => {
                        checksMutation.mutate({
                          orderId: order.id,
                          kanbansAndPutAway: dots.kanbanPutAway !== "done",
                        });
                      }}
                    />
                  </div>

                  {order.lines.length > 0 && (
                    <div className="border-t border-border/50 px-4 py-3 bg-secondary/20">
                      <div className="flex flex-wrap gap-2">
                        {order.lines.map((line) => {
                          const ordered = formatLineQtyParts(
                            line.quantityOrdered,
                            line.unit,
                            line.nativeUnit,
                            line.packWeight,
                            line.stockInPacks,
                            line.packName,
                          );
                          const received = formatLineQtyParts(
                            line.quantityReceived,
                            line.unit,
                            line.nativeUnit,
                            line.packWeight,
                            line.stockInPacks,
                            line.packName,
                          );
                          return (
                            <span
                              key={line.id}
                              className={cn(
                                "text-base bg-background border rounded-2xl px-4 py-2 flex flex-col items-start max-w-full min-w-0 break-words",
                                (() => {
                                  const st = lineStatus(isReceived, line);
                                  return st === "not_received" ? "border-red-300 dark:border-red-800"
                                    : st === "short" || st === "unconfirmed" ? "border-amber-300 dark:border-amber-700"
                                    : "border-border";
                                })(),
                              )}
                            >
                              <span className="flex items-baseline gap-2 flex-wrap">
                                <span className="font-bold">{line.ingredientName}</span>
                                <span className="font-bold tabular-nums">× {ordered.primary}</span>
                                {/* Green tick only when ticked and everything
                                    ordered arrived (lib/goods-in lineStatus). */}
                                <LineReceiptStatus
                                  status={lineStatus(isReceived, line)}
                                  receivedLabel={received.primary}
                                  orderedLabel={ordered.primary}
                                />
                              </span>
                              {(() => {
                                const pallet = palletReceiptLabel(line.quantityOrdered, line.unit, {
                                  packWeight: line.packWeight,
                                  palletSize: line.palletSize,
                                  unit: line.nativeUnit ?? line.unit,
                                });
                                return pallet ? (
                                  <span className="text-xs text-muted-foreground mt-0.5">{pallet}</span>
                                ) : null;
                              })()}
                              {ordered.descriptor && (
                                <span className="text-xs text-muted-foreground mt-0.5">
                                  ({ordered.descriptor})
                                </span>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {orderDetail && (
        <ReceivingDialog
          order={orderDetail}
          checks={orderDetail.checks || []}
          open={receivingOpen}
          onClose={() => {
            setReceivingOpen(false);
            setSelectedOrderId(null);
          }}
        />
      )}

      {shortSettingsOpen && <ShortReportSettingsModal onClose={() => setShortSettingsOpen(false)} />}

      <UnexpectedDeliveryDialog
        open={unexpectedOpen}
        onClose={() => setUnexpectedOpen(false)}
        onReceive={receiveUnexpected}
      />

      {addingCollection && (
        <AddCollectionDialog
          suppliers={suppliersList ?? []}
          defaultDate={selectedDateStr}
          defaultSupplierId={addingCollection.supplierId}
          onClose={() => setAddingCollection(null)}
        />
      )}
    </div>
  );
}
