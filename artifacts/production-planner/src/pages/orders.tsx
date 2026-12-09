import { Fragment, useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { clearIngredientMark, OUTSTANDING_KEY } from "@/components/queued-production/api";
import { QueuedOrdersReminder } from "@/components/queued-production/orders-reminder";
import { MenuChangeOrdersAdvice } from "@/components/menu-changes/orders-advice";
import { WhatsThis } from "@/components/whats-this";
import { DespatchPackagingBanner } from "@/components/despatch-packaging/banner";
import { FORECAST_KEY as PACKAGING_FORECAST_KEY } from "@/components/despatch-packaging/api";
import { WishListToBuy } from "@/components/wish-list/orders-to-buy";
import { NewerPlanBanner } from "@/components/newer-plan-banner";
import { orderingPlan, rememberedPlanId, staleOrderingPlan } from "@/lib/newer-plan";
import { StandingOrderChip } from "@/components/standing-order-chip";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { OrderTotalPill, OrderTotalBar } from "@/components/order-total-pill";
import { cn } from "@/lib/utils";
import { logWarning } from "@/lib/warning-log";
import { useAuth } from "@/contexts/auth-context";
import { UncoveredIngredientsBanner, type UncoveredIngredient } from "@/components/uncovered-ingredients-banner";
import { AlertTriangle,
  ShoppingCart,
  Package,
  Building2,
  Check,
  CheckCircle2,
  Loader2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  StickyNote,
  Truck,
  Filter,
  Search,
  X,
  LayoutGrid,
  Plus,
  ChevronLeft,
  ChevronRight,
  Calendar,
  RefreshCw,
  Clock,
  Refrigerator,
  Trash2,
  Mail,
  MessageCircle,
  Users,
  GripVertical,
  ScanLine,
  Copy,
  Scissors,
  FlaskConical,
  Pencil,
} from "lucide-react";
import { Link } from "wouter";
import { format, parseISO } from "date-fns";
import { SupplierNotesDialog } from "@/components/supplier-notes-dialog";
import { useOrderEmailTemplate } from "@/hooks/use-order-email-template";
import { OrderSplitDialog, useCancelOrderSplit, type OrderSplit } from "@/components/order-split-dialog";
import { splitDateLabel } from "@workspace/business-days";
import { QrScanner } from "@/components/qr-scanner";
import {
  DndContext, DragOverlay, PointerSensor, useSensor, useSensors,
  useDraggable, useDroppable, pointerWithin, type DragEndEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  nextBusinessDay,
  formatDeliveryDate,
  toISODate,
} from "@workspace/business-days";
import { parseISODate, resolveDeliveryDate } from "@/lib/order-delivery";
import { kanbanWaitingLabel } from "@/lib/kanban-waiting";
import { connectedInventoryLabel, type ConnectedInventoryInfo } from "@/lib/connected-inventory-label";
import { editingFirst, kanbansToPutBack, openOrdersForSupplier, orderTargetFor, placedOrderEditState, showsPendingCard } from "@/lib/supplier-order-target";
import { cutoffStatus, sortByCutoff, type CutoffStatus, type SupplierCutoffInfo } from "@/lib/supplier-cutoff";
import { SupplierCutoffBadge } from "@/components/supplier-cutoff-badge";
import { SupplierSopBanner, SupplierSopAddButton } from "@/components/supplier-sop";
import { useNow } from "@/hooks/use-now";
import { orderForSupplierSearch } from "@/lib/search-word-groups";
import { filterAddItemIngredients } from "@/lib/add-item-filter";
import { formatCount, kanbanOrderPacks, nativeToStockCount, packNoun, positivePalletSize, packsToBaseQty } from "@workspace/units";
import { StockCheckDialog, StockCheckTrigger } from "@/pages/station/shared/stock-check-entry";
import { OrderLastCheck } from "@/components/order-last-check";
import { londonToday } from "@/lib/station-training";
import { UsedInLink } from "@/components/ingredient-usage-dialog";
import {
  buildOrderMessage,
  orderMessageLinks,
  type OrderMessageExtras,
  costPerUnitLabel,
  hydratePlacedLine,
  lineTotal,
  orderQtyDisplay,
  packSizeLabel,
  palletPriceLabel,
  placedLineQuantity,
} from "@/lib/order-line-text";
import { toast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import {
  hasMinimum,
  orderValueAtSupplier,
  priceAtSupplier,
  suggestTopUps,
  type CardForTopUp,
  type IngredientPricing,
  type TopUpSuggestion,
} from "@/lib/minimum-order";
import { MinimumOrderNotice } from "@/components/minimum-order-notice";
import { PackPriceEditor } from "@/components/pack-price-editor";
import { suggestedPacks, surplusDependsOnDeliveryDay, withDeliverySurplus, type SurplusLineFields } from "@/lib/order-line-surplus";
import {
  expectedAtCountLabel,
  stockBoxStartsBlank,
  showsStockCheckButton,
  type ExpectedStock,
  type StockBasis,
} from "@/lib/expected-stock-label";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// SurplusLineFields: which surplus applied and why ("Surplus 130% (delivery
// Tue)") plus the inputs to re-work it when the delivery date moves.
type OrderLine = SurplusLineFields & {
  // For miscellaneous lines (operator-typed one-offs) this is a synthetic
  // negative id so React key lookups keep working; the backend receives null
  // plus a description string. See isMisc below.
  ingredientId: number;
  ingredientName: string;
  unit: string;
  totalRequired: number;
  stockOnHand: number;
  surplusTarget: number;
  packWeight: number;
  costPerPack: number;
  supplierPartNumber: string | null;
  orderQty: number;
  packsToOrder: number;
  isKanban: boolean;
  /** Pulled kanbans: how long the stock should last (19 Nov 2026). */
  stockLeft?: {
    days: number; label: string; basis: "usage" | "deliveries";
    /** Last order day that still arrives in time (supplier lead time + order days). */
    orderBy: string | null; urgency: "now" | "today" | "last_chance" | "plenty"; nextOrderDay: string | null;
  } | null;
  // The kanban floor the backend applied to packsToOrder (null when not a
  // kanban line). The stock-edit recompute must respect it — see updateStock.
  kanbanFloorPacks?: number | null;
  orderingUrl: string | null;
  lastStockCheckAt: string | null;
  // True when this item is daily-stock-checked but has enough stock to not
  // need ordering this round. Hidden by default; surfaced via the "Show
  // non-required stock-checked items" toggle so operators can verify their
  // stock checks went through.
  belowRequirement?: boolean;
  // When true, Required / Surplus / Ordered render in whole packs; recipes
  // and internal maths still use native units.
  stockInPacks?: boolean;
  // Undelivered quantity already on the way on open purchase orders, with
  // per-delivery expected dates. Advisory — shown under the stock figure so
  // the person ordering knows what tomorrow's delivery brings; the order
  // suggestion itself deliberately ignores it.
  inboundQty?: number;
  inboundDeliveries?: Array<{ date: string | null; qty: number; unit: string; poId: number }>;
  // Raw units today's prep takes out of the counted stock — prep still to
  // do, plus prep ticked AFTER the stock check (lib/outstanding-prep.ts) —
  // added to the requirement server-side; shown as the "−N for today's
  // prep" chip. Not "still to prep": once prep is done the deduction rightly
  // stays, and that wording made the team think it wasn't working
  // (Graeme, 2026-10-15).
  prepOutstandingQty?: number;
  /** False = a kanban item nobody stock-checks; its stock figure only ever
   *  grows with deliveries, so it isn't shown as a count. */
  stockCounted?: boolean;
  /** Where stockOnHand came from (running stock, 15 Oct 2026): today's
   *  count, the EXPECTED figure (last count + deliveries − usage), or
   *  neither. Manager page only — never shown at stations or count screens. */
  stockBasis?: StockBasis;
  expectedStock?: ExpectedStock | null;
  /** Counted today: what the app expected at that count. */
  expectedAtLastCount?: number | null;
  // Packs per supplier case. When set, the pack count to order rounds up to the
  // nearest whole case. Null/absent means order in individual packs.
  caseSizePacks?: number | null;
  // Misc one-off lines not tied to an ingredient record. ingredientId is a
  // synthetic negative number for UI purposes; serialiser sends null.
  isMisc?: boolean;
  description?: string | null;
  // The ingredient's own unit when `unit` is a pack-count unit ("packs").
  nativeUnit?: string | null;
  // Pallet ordering (kanban unit "pallet"): packsToOrder/editedPacks stay
  // SUPPLIER PACKS; palletSize (packs per pallet) makes the line read
  // "1 pallet — 50 packs · 1,800 each". palletSizeMissing = pallet item with
  // no pallet size set — ordered as 1 pack per pallet, with a warning.
  palletSize?: number | null;
  orderInPallets?: boolean;
  palletSizeMissing?: boolean;
  // "Split with another supplier" (#248 + #328) — the splits behind
  // splitAwayPacks / splitInPacks (SurplusLineFields), for the line's notes.
  splitsAway?: OrderSplit[];
  splitsIn?: OrderSplit[];
  /** Queued test production on this card — fixed packs, included in
   *  splitInPacks (components/queued-production, 30 Oct 2026). */
  testProduction?: Array<{ productionDate: string; packs: number }>;
  /** Standing weekly order due today (#348) — "Every Fri" and its fixed
   *  packs, a floor on this line (standingFloorPacks, SurplusLineFields). */
  standingOrder?: { label: string; packs: number };
  /** Connected Inventory: a product fridge item topped up to its maximum
   *  from Shopify's stock (api lib/connected-inventory). */
  connectedInventory?: ConnectedInventoryInfo;
  /** What one pack is called — "box", "roll" (#327). Null = pack. */
  packName?: string | null;
};

type SupplierOrder = {
  supplier: {
    id: number;
    name: string;
    contactName: string | null;
    email: string | null;
    phone: string | null;
    orderingPhone: string | null;
    website: string | null;
    leadTimeDays?: number;
    cutoffTime?: string;
    /** Present when a placed, undelivered PO exists but is past its edit
     *  cutoff — this draft is a NEW order, not an amendment of that one. */
    lockedOpenPo?: { id: number; expectedDeliveryDate: string };
  };
  lines: OrderLine[];
};

type CalculateResponse = {
  planId: number;
  planName: string;
  planDate: string;
  suppliers: SupplierOrder[];
  /** Suppliers ordered today — the calc gives them no card today, so the
   *  page lists them and a tap adds one back by hand (#351/#384). */
  orderedToday?: Array<{ supplierId: number; supplierName: string; orderIds: number[] }>;
  /** Ingredients the plan needs that nothing would order: no kanban and
   *  stock check off, or no supplier (23 Nov 2026). */
  uncoveredIngredients?: UncoveredIngredient[];
  /** The same, for ones a manager marked as never ordered. */
  notOrderedIngredients?: UncoveredIngredient[];
};

type PurchaseOrder = {
  id: number;
  supplierId: number;
  supplierName: string | null;
  planId: number | null;
  status: string;
  createdAt: string;
  placedAt: string | null;
  /** YYYY-MM-DD; null on a draft that was never placed. */
  expectedDeliveryDate: string | null;
  notes: string | null;
  /** A collection or service — ordered, never delivered (No delivery items, 26 Nov 2026). */
  noDelivery?: boolean;
  lines: Array<{
    id: number;
    // Null for miscellaneous one-off lines (samples, packaging trials, etc.).
    // The misc name is stored in `description` and surfaced via ingredientName.
    ingredientId: number | null;
    ingredientName: string | null;
    orderingUrl: string | null;
    quantityRequired: string;
    quantityOrdered: string;
    unit: string;
    unitPrice: string | null;
    checkedOff: boolean;
    notes?: string | null;
    // Ingredient sizes — used to rebuild pack counts on reopen.
    nativeUnit?: string | null;
    packWeight?: string | null;
    palletSize?: number | null;
    kanbanUnit?: string | null;
  }>;
};

type Plan = {
  id: number;
  name: string;
  planDate: string;
  status: string;
  prepDate?: string | null;
};

/** A placed order reopened into the To Order view for editing. Its delivery
 *  date is kept so the card starts at the order's own date, not today + lead
 *  time (fix-queue #194). */
type ReopenedOrder = { id: number; expectedDeliveryDate: string | null; openedAt: number };

type EditableLine = OrderLine & {
  checked: boolean;
  editedPacks: number;
  editedStock: number;
  stockDirty: boolean;
  // Manual additions from the per-supplier "+ Add item" picker. These are
  // always orderable regardless of belowRequirement state.
  isManual?: boolean;
};

type SupplierIngredient = {
  id: number;
  name: string;
  unit: string;
  packWeight: number | string | null;
  costPerPack: number | string | null;
  supplierPartNumber: string | null;
  orderingUrl: string | null;
};

type KanbanIngredient = {
  ingredientId: number;
  ingredientName: string | null;
  ingredientUnit: string | null;
  kanbanQuantity: number | null;
  kanbanOrderAmount: number | null;
  kanbanUnit: string;
  packWeight: number | null;
  costPerPack: number | null;
  palletSize?: number | null;
  /** "boxes (30 kg)" — the words after the order amount (server-built). */
  orderUnitLabel?: string | null;
  supplierId: number | null;
  supplierName: string | null;
  secondarySupplierId: number | null;
  supplierPartNumber: string | null;
  orderingUrl: string | null;
  /** The Ingredients list's "Used in" count (same server helper). */
  usedInRecipes?: number;
  /** Pulled but put off with "Not today": the day it's back on the orders. */
  waitingUntil?: string | null;
  usedInSubRecipes?: number;
};

// ── Drag & drop: move a line to a different supplier's order ─────────
// Each ingredient row carries a grip handle (drag source) and every pending
// supplier card is a drop target. Dropping a row on another card removes it
// from its current order and adds it to that supplier's order.

/** Table row wrapper that makes the line draggable via a leading grip cell.
 *  Only the grip carries the drag listeners so the checkbox / number inputs
 *  in the rest of the row keep working normally. */
function DraggableLineRow({
  dragId,
  dragDisabled,
  className,
  children,
}: {
  dragId: string;
  dragDisabled: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({ id: dragId, disabled: dragDisabled });
  return (
    <tr ref={setNodeRef} className={cn(className, isDragging && "opacity-30")}>
      <td className="p-1 pl-2 w-8">
        {!dragDisabled && (
          <button
            type="button"
            {...attributes}
            {...listeners}
            className="p-1.5 rounded cursor-grab active:cursor-grabbing text-muted-foreground/40 hover:text-muted-foreground touch-none"
            title="Drag onto another supplier to order it from them instead"
            aria-label="Drag to another supplier"
          >
            <GripVertical className="w-4 h-4" />
          </button>
        )}
      </td>
      {children}
    </tr>
  );
}

/** Wraps a pending supplier card as a drop target; highlights while a
 *  dragged row hovers over it. */
function DroppableSupplierCard({
  supplierId,
  className,
  children,
}: {
  supplierId: number;
  className?: string;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `supplier-${supplierId}` });
  return (
    <div
      ref={setNodeRef}
      data-supplier-card={supplierId}
      className={cn(className, isOver && "ring-2 ring-primary border-primary/50 bg-primary/5")}
    >
      {children}
    </div>
  );
}

// How many to order for a line, in the same unit shown on screen (packs /
// bottles / base unit). Mirrors the order-quantity cell in the table.
// Inbound-PO quantities are stored in the ingredient's unit (kg), so whole
// catering packs read as decimals — 2 × 2.27 kg tubs = "+4.54 kg", which
// looks like a data error to anyone who orders in packs. When the quantity
// is a whole number of packs, say so and keep the kg in brackets.
function inboundQtyLabel(qty: number, unit: string, packWeight: number): string {
  if (packWeight > 0) {
    const packs = qty / packWeight;
    const rounded = Math.round(packs);
    if (rounded >= 1 && Math.abs(packs - rounded) < 0.02) {
      return `${rounded} pack${rounded === 1 ? "" : "s"} (${qty} ${unit})`;
    }
  }
  return `${qty} ${unit}`;
}

// Line wording (order quantity, pack size, cost per unit, the supplier
// email / WhatsApp text) lives in lib/order-line-text.ts — pure and tested.

// The Email order / WhatsApp / WhatsApp group links are built by
// orderMessageLinks in lib/order-line-text.ts, in the template's wording.
// WhatsApp group opens WhatsApp with no number so the operator picks the
// chat (WhatsApp can't pre-target a group).

/** "Thu 23 Oct" for a placed order's YYYY-MM-DD delivery date. */
function orderDueText(iso: string | null | undefined): string {
  const d = parseISODate(iso);
  return d ? formatDeliveryDate(d) : "no date set";
}

export default function Orders() {
  const queryClient = useQueryClient();
  const { state: authState } = useAuth();
  const canManageOrders = authState.status === "authenticated"
    && (authState.user.role === "admin" || authState.user.role === "manager");
  const initialPlanId = (() => {
    const urlParam = new URLSearchParams(window.location.search).get("planId");
    if (urlParam) return Number(urlParam);
    // A choice made earlier today stands; one left from another day doesn't —
    // the page then opens on the plan today's orders are for (11 Nov 2026).
    return rememberedPlanId(sessionStorage.getItem("orders_selectedPlanId"), londonToday());
  })();
  const [selectedPlanId, setSelectedPlanIdRaw] = useState<number | null>(initialPlanId);
  const setSelectedPlanId = useCallback((id: number | null) => {
    setSelectedPlanIdRaw(id);
    setDeliveryDates({});
    if (id) {
      sessionStorage.setItem("orders_selectedPlanId", JSON.stringify({ id, on: londonToday() }));
    } else {
      sessionStorage.removeItem("orders_selectedPlanId");
    }
  }, []);
  const [viewFilter, setViewFilter] = useState<"pending" | "placed">("pending");
  const [expandedSuppliers, setExpandedSuppliers] = useState<Set<number>>(new Set());
  const [editableLines, setEditableLines] = useState<Record<number, EditableLine[]>>({});
  // The line whose stock-check dialog is open.
  const [stockDialog, setStockDialog] = useState<{ supplierId: number; idx: number; line: EditableLine } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{ supplierId: number; supplierName: string; deliveryDate: string; deliveryDateISO: string } | null>(null);
  const [deliveryDates, setDeliveryDates] = useState<Record<number, Date>>({});
  // Read by the calc-merge effect: a refetch must keep a moved delivery
  // date's surplus (surplus by delivery day), without re-running the merge
  // on every date change (changeDeliveryDate re-works the lines itself).
  const deliveryDatesRef = useRef(deliveryDates);
  deliveryDatesRef.current = deliveryDates;

  const [kanbanSearchOpen, setKanbanSearchOpen] = useState(false);
  // Scan a physical kanban card straight from the orders page — queues the
  // ingredient for today's order via the same endpoint the station-side
  // scanner uses, then refreshes the calculated list so it appears at once.
  const [scanKanbanOpen, setScanKanbanOpen] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [kanbanSearch, setKanbanSearch] = useState("");
  const debouncedKanbanSearch = useDebouncedValue(kanbanSearch);
  const [selectedKanbanIds, setSelectedKanbanIds] = useState<Set<number>>(new Set());
  const [addedKanbanIngredientIds, setAddedKanbanIngredientIds] = useState<Set<number>>(new Set());
  const [kanbanOnlySupplierInfo, setKanbanOnlySupplierInfo] = useState<Record<number, { id: number; name: string }>>({});
  // Per-row supplier override for the Add Kanbans dialog. Keyed by ingredientId.
  // Defaults to the ingredient's primary supplier; operators can route to any
  // supplier (secondary or otherwise) via the dropdown.
  const [kanbanSupplierOverrides, setKanbanSupplierOverrides] = useState<Record<number, number>>({});

  // When the operator adds a kanban/manual item to a supplier whose order
  // was already placed today, we "reopen" that PO into the pending view so
  // they can edit + resubmit. Maps supplierId → existing PO id so the place
  // mutation can route to the resubmit endpoint instead of creating a new PO.
  const [reopenedPlacedOrders, setReopenedPlacedOrders] = useState<Record<number, ReopenedOrder>>({});
  // The order just opened for editing: its card (now at the top of To Order)
  // is scrolled into view once it's drawn.
  const [scrollToSupplierId, setScrollToSupplierId] = useState<number | null>(null);

  // Suppliers whose placed order stays as it is while a SECOND, separate
  // order (own delivery date, own confirmation, own send) is built on the To
  // Order tab — fix-queue #194. Kept per plan in sessionStorage so a refresh
  // doesn't fold the new order's queued kanbans back out of sight.
  const [separateOrderSuppliers, setSeparateOrderSuppliers] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!selectedPlanId) { setSeparateOrderSuppliers(new Set()); return; }
    try {
      const raw = sessionStorage.getItem(`orders_separateSuppliers_${selectedPlanId}`);
      const ids = raw ? (JSON.parse(raw) as number[]) : [];
      setSeparateOrderSuppliers(new Set(ids.filter(n => Number.isFinite(n))));
    } catch {
      setSeparateOrderSuppliers(new Set());
    }
  }, [selectedPlanId]);
  const updateSeparateOrderSuppliers = useCallback((fn: (prev: Set<number>) => Set<number>) => {
    setSeparateOrderSuppliers(prev => {
      const next = fn(prev);
      if (next === prev) return prev;
      try {
        if (!selectedPlanId) return next;
        if (next.size === 0) sessionStorage.removeItem(`orders_separateSuppliers_${selectedPlanId}`);
        else sessionStorage.setItem(`orders_separateSuppliers_${selectedPlanId}`, JSON.stringify([...next]));
      } catch { /* storage blocked — the in-memory state still works */ }
      return next;
    });
  }, [selectedPlanId]);

  // "Add to order #N / Start a separate order" questions waiting for an
  // answer, one per supplier, asked in turn. `apply` adds the line(s) once
  // the operator has picked which order they go on.
  const [orderChoices, setOrderChoices] = useState<Array<{
    supplierId: number;
    supplierName: string;
    orders: PurchaseOrder[];
    what: string;
    apply: () => void;
  }>>([]);

  // Issue 5: global toggle to show items that are daily stock-checked but
  // aren't required because we have enough stock. Default hidden.
  const [showNonRequired, setShowNonRequired] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return sessionStorage.getItem("orders_showNonRequired") === "true";
  });
  useEffect(() => {
    sessionStorage.setItem("orders_showNonRequired", String(showNonRequired));
  }, [showNonRequired]);

  // Issue 4: per-supplier "Add item" picker. Opens a dialog listing every
  // ingredient assigned to that supplier so operators can add one-off
  // manual lines without waiting for an auto-calc.
  const [addItemDialog, setAddItemDialog] = useState<{ supplierId: number; supplierName: string } | null>(null);
  // Type-to-filter in the Add item dialog (fix-queue #377 / #342).
  const [addItemSearch, setAddItemSearch] = useState("");

  // "Split with another supplier" (#248 + #328): the line being split.
  const [splitDialog, setSplitDialog] = useState<{ supplierId: number; supplierName: string; line: EditableLine } | null>(null);
  const refreshCalc = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["order-calculate"] });
  }, [queryClient]);
  const cancelSplit = useCancelOrderSplit(refreshCalc);
  // Today's supplier keeps the rest straight away — also when the person has
  // typed a stock figure, which a refetch deliberately doesn't overwrite.
  const applySplitLocally = useCallback((supplierId: number, split: OrderSplit) => {
    setEditableLines(prev => {
      const lines = prev[supplierId];
      if (!lines) return prev;
      return {
        ...prev,
        [supplierId]: lines.map(l => l.ingredientId !== split.ingredientId ? l : {
          ...l,
          editedPacks: Math.max(0, l.editedPacks - split.packs),
          splitAwayPacks: (l.splitAwayPacks ?? 0) + split.packs,
          splitsAway: [...(l.splitsAway ?? []), split],
        }),
      };
    });
    refreshCalc();
  }, [refreshCalc]);

  // Operator-dismissed supplier cards for the current plan. Persisted in
  // sessionStorage so a refresh doesn't re-surface them; cleared when the
  // plan selector changes. Used when the system suggests an order the team
  // has decided not to place this round.
  const [dismissedSupplierIds, setDismissedSupplierIds] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!selectedPlanId) { setDismissedSupplierIds(new Set()); return; }
    const raw = sessionStorage.getItem(`orders_dismissedSuppliers_${selectedPlanId}`);
    if (!raw) { setDismissedSupplierIds(new Set()); return; }
    try {
      const ids = JSON.parse(raw) as number[];
      setDismissedSupplierIds(new Set(ids.filter(n => Number.isFinite(n))));
    } catch {
      setDismissedSupplierIds(new Set());
    }
  }, [selectedPlanId]);
  const persistDismissed = useCallback((next: Set<number>) => {
    if (!selectedPlanId) return;
    if (next.size === 0) sessionStorage.removeItem(`orders_dismissedSuppliers_${selectedPlanId}`);
    else sessionStorage.setItem(`orders_dismissedSuppliers_${selectedPlanId}`, JSON.stringify([...next]));
  }, [selectedPlanId]);

  // Confirmation modal state for dismissing a supplier card. Two-step so the
  // operator can't drop an order accidentally.
  const [dismissConfirm, setDismissConfirm] = useState<{ supplierId: number; supplierName: string } | null>(null);

  // Drag-and-drop "order from elsewhere" overrides: ingredientId → the
  // supplier the operator dragged it to. Applied after every calc merge so a
  // refetch doesn't resurrect the line under its original supplier, and
  // persisted per plan (sessionStorage) so a refresh keeps the routing.
  const [movedLines, setMovedLines] = useState<Record<number, number>>({});
  useEffect(() => {
    if (!selectedPlanId) { setMovedLines({}); return; }
    const raw = sessionStorage.getItem(`orders_movedLines_${selectedPlanId}`);
    if (!raw) { setMovedLines({}); return; }
    try {
      const parsed = JSON.parse(raw) as Record<number, number>;
      setMovedLines(parsed && typeof parsed === "object" ? parsed : {});
    } catch {
      setMovedLines({});
    }
  }, [selectedPlanId]);
  const persistMovedLines = useCallback((next: Record<number, number>) => {
    if (!selectedPlanId) return;
    if (Object.keys(next).length === 0) sessionStorage.removeItem(`orders_movedLines_${selectedPlanId}`);
    else sessionStorage.setItem(`orders_movedLines_${selectedPlanId}`, JSON.stringify(next));
  }, [selectedPlanId]);

  // Lines the operator deleted from a draft order this round. Without this,
  // placing ANY order refetches the calc and resurrects deleted lines under
  // their suppliers. Persisted per plan; cleared per item when the operator
  // manually re-adds it (kanban pull or "+ Add item").
  const [removedLines, setRemovedLines] = useState<Record<number, true>>({});
  useEffect(() => {
    if (!selectedPlanId) { setRemovedLines({}); return; }
    const raw = sessionStorage.getItem(`orders_removedLines_${selectedPlanId}`);
    if (!raw) { setRemovedLines({}); return; }
    try {
      const ids = JSON.parse(raw) as number[];
      const next: Record<number, true> = {};
      for (const id of ids) if (Number.isFinite(id)) next[id] = true;
      setRemovedLines(next);
    } catch {
      setRemovedLines({});
    }
  }, [selectedPlanId]);
  const persistRemovedLines = useCallback((next: Record<number, true>) => {
    if (!selectedPlanId) return;
    const ids = Object.keys(next).map(Number);
    if (ids.length === 0) sessionStorage.removeItem(`orders_removedLines_${selectedPlanId}`);
    else sessionStorage.setItem(`orders_removedLines_${selectedPlanId}`, JSON.stringify(ids));
  }, [selectedPlanId]);
  // Every manual add path calls this so a re-added item stops being
  // suppressed and behaves like any other line again.
  const clearRemovedMark = useCallback((ingredientId: number) => {
    setRemovedLines(prev => {
      if (!prev[ingredientId]) return prev;
      const next = { ...prev };
      delete next[ingredientId];
      persistRemovedLines(next);
      return next;
    });
  }, [persistRemovedLines]);

  // The line being dragged right now — rendered as a floating chip via
  // DragOverlay so the operator sees what they're carrying between cards.
  const [activeDrag, setActiveDrag] = useState<{ line: EditableLine; fromSupplierId: number } | null>(null);
  const dndSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  // "+ Add Supplier Order" dialog — picks any supplier, even ones the calc
  // didn't suggest. Adds an empty card the operator can fill via the existing
  // "Copy order" feedback — which supplier's order text was just copied, so
  // the button can flash "Copied" for a moment.
  const [copiedOrderSupplierId, setCopiedOrderSupplierId] = useState<number | null>(null);
  const copyOrderText = async (supplierId: number, supplierName: string, lines: EditableLine[], deliveryText: string) => {
    const text = buildOrderMessage(supplierName, lines, deliveryText, messageExtras(supplierId));
    try {
      await navigator.clipboard.writeText(text);
      setCopiedOrderSupplierId(supplierId);
      setTimeout(() => setCopiedOrderSupplierId(prev => (prev === supplierId ? null : prev)), 2000);
    } catch {
      toast({ title: "Couldn't copy", description: "Your browser blocked clipboard access — use Email order instead and copy from there.", variant: "destructive" });
    }
  };

  // "+ Add item" / Misc flow.
  const [addSupplierDialogOpen, setAddSupplierDialogOpen] = useState(false);
  const [addSupplierSearch, setAddSupplierSearch] = useState("");
  const debouncedAddSupplierSearch = useDebouncedValue(addSupplierSearch);

  // Supplier directory — powers the "+ Add supplier order" picker AND
  // hydrates contact details onto manually-added / kanban-only / reopened
  // supplier cards. Those cards used to be built with email/phone hardcoded
  // to null (the producers only know id + name), which silently hid the
  // Email order and WhatsApp buttons on supplies-only orders even when the
  // supplier record had the contact saved. Declared early: the pending-card
  // assembly below reads it during render.
  const { data: pickerSuppliers = [] } = useQuery<Array<{
    id: number; name: string; contactName: string | null; email: string | null;
    phone: string | null; orderingPhone: string | null; website: string | null;
    leadTimeDays?: number; cutoffTime?: string;
    orderFrequency?: string | null; orderDays?: string | null;
    lockedOpenPo?: { id: number; expectedDeliveryDate: string };
    /** Minimum order spend in £; null = no minimum. */
    minimumOrderValue?: number | null;
    /** Orders go by email: the card's main button is Email order. */
    orderByEmail?: boolean;
    accountNumber?: string | null;
    notes?: string | null;
  }>>({
    queryKey: ["suppliers-directory"],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/suppliers`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load suppliers");
      return res.json();
    },
  });
  const supplierDirectory = new Map(pickerSuppliers.map(s => [s.id, s]));
  const { data: orderEmailTemplate } = useOrderEmailTemplate();
  const messageExtras = (supplierId: number): OrderMessageExtras => {
    const s = supplierDirectory.get(supplierId);
    return { template: orderEmailTemplate, contactName: s?.contactName, accountNumber: s?.accountNumber };
  };
  const [notesFor, setNotesFor] = useState<{ id: number; name: string; notes: string | null } | null>(null);

  // Primary + secondary supplier pack prices per ingredient (Graeme,
  // 2026-10-01). Prices every line at the supplier whose card it sits on, and
  // powers the minimum-order top-up suggestions. See lib/minimum-order.ts.
  const { data: supplierPricingRows = [] } = useQuery<IngredientPricing[]>({
    queryKey: ["supplier-pricing"],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/supplier-pricing`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load supplier prices");
      return res.json();
    },
  });
  const pricingById = new Map(supplierPricingRows.map(r => [r.ingredientId, r]));
  /** The lines with each pack price set to the price at `supplierId` (the
   *  secondary price for an item moved onto its secondary supplier). Same
   *  order and length as the input, so row indexes still line up. */
  const priceLinesFor = (supplierId: number, lines: EditableLine[]): EditableLine[] =>
    lines.map(l => {
      const p = priceAtSupplier(l, supplierId, pricingById.get(l.ingredientId));
      return p.price === l.costPerPack ? l : { ...l, costPerPack: p.price };
    });
  // Re-sorts the To Order cards by cut-off once a minute (each card's own
  // countdown ticks faster — see SupplierCutoffBadge).
  const sortNow = useNow(60_000);

  // Confirmation modal state for deleting a placed PO from the inline edit
  // card (manager / admin only). Mirrors dismissConfirm — second click guard
  // so a fat-finger doesn't nuke a real placed order.
  const [deleteOrderConfirm, setDeleteOrderConfirm] = useState<{ poId: number; supplierId: number; supplierName: string } | null>(null);

  const { data: plans } = useQuery<Plan[]>({
    queryKey: ["production-plans-list"],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/production-plans`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load plans");
      return res.json();
    },
    // Always re-read on coming back: a plan made elsewhere must show up.
    staleTime: 0,
  });

  const activePlans = (plans ?? []).filter(p => p.status === "active");
  const selectedPlan = activePlans.find(p => p.id === selectedPlanId) ?? null;
  // The selected plan's prep has started (its stock is in), and a later plan
  // is the one today's orders are for — offer it.
  const newerPlan = staleOrderingPlan(activePlans, selectedPlanId, londonToday());

  useEffect(() => {
    if (activePlans.length > 0 && !selectedPlanId) {
      const target = orderingPlan(activePlans, londonToday());
      if (target) setSelectedPlanId(target.id);
    }
  }, [activePlans.length, selectedPlanId, setSelectedPlanId]);

  const { data: calculated, isLoading: calcLoading, error: calcError } = useQuery<CalculateResponse>({
    queryKey: ["order-calculate", selectedPlanId],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/orders/calculate?planId=${selectedPlanId}`, { credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || body.error || "Failed to calculate orders");
      }
      return res.json();
    },
    enabled: !!selectedPlanId,
  });

  // Fetch every placed PO linked to the selected plan so the "Placed for
  // this Plan" tab shows them regardless of when they were placed —
  // yesterday's order shouldn't drop off when the calendar flips.
  const { data: placedOrders = [] } = useQuery<PurchaseOrder[]>({
    queryKey: ["purchase-orders-for-plan", selectedPlanId],
    queryFn: async () => {
      if (!selectedPlanId) return [];
      const res = await fetch(`${BASE}/api/orders/purchase-orders?planId=${selectedPlanId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load orders");
      return res.json();
    },
    enabled: !!selectedPlanId,
  });

  useEffect(() => {
    if (!calculated?.suppliers) return;
    setEditableLines(prev => {
      const next: Record<number, EditableLine[]> = {};
      const calcSupplierIds = new Set(calculated.suppliers.map(s => s.supplier.id));

      for (const so of calculated.suppliers) {
        // A reopened placed order is being edited: its card mirrors the PO,
        // not the calc. Freeze it — the hydrated PO lines carry none of the
        // manual/misc/kanban flags, so the merge below would wipe them.
        if (reopenedPlacedOrders[so.supplier.id]) {
          next[so.supplier.id] = prev[so.supplier.id] ?? [];
          continue;
        }
        const existing = prev[so.supplier.id] ?? [];
        const calcIngIds = new Set(so.lines.map(l => l.ingredientId));
        // Preserve operator-added lines that the API doesn't know about:
        //   • manual ingredient adds via "+ Add item"
        //   • misc one-off lines
        //   • kanbans whose orderDayTarget != today (weekly suppliers) and so
        //     don't come back from /calculate, but the operator has explicitly
        //     queued for this round.
        // Otherwise placing an order on supplier A invalidates the calc query,
        // and the refetched response wipes B's queued kanbans on its way back.
        const preservedLocals = existing.filter(l =>
          (l.isManual || l.isMisc || l.isKanban) && !calcIngIds.has(l.ingredientId)
        );
        const movedDate = deliveryDatesRef.current[so.supplier.id];
        const merged = so.lines.map(calcLine => {
          // The calc's surplus is for its own estimated delivery; if the
          // operator moved the date, re-work day-dependent surplus for it.
          const l = movedDate ? withDeliverySurplus(calcLine, movedDate) : calcLine;
          if (l !== calcLine) l.packsToOrder = suggestedPacks(l, l.stockOnHand);
          // Preserve in-flight operator edits (pack count, stock count, check
          // toggle) so a refetch doesn't blow away their typing.
          const prior = existing.find(e => e.ingredientId === l.ingredientId);
          if (prior && !prior.isManual && !prior.isMisc) {
            return {
              ...l,
              // A pulled kanban STAYS a kanban across refetches — losing the
              // flag is what let the calc re-absorb and re-sort it.
              isKanban: prior.isKanban || l.isKanban,
              checked: prior.checked,
              editedPacks: prior.stockDirty ? prior.editedPacks : l.packsToOrder,
              editedStock: prior.stockDirty ? prior.editedStock : l.stockOnHand,
              stockDirty: prior.stockDirty,
            };
          }
          return {
            ...l,
            checked: false,
            editedPacks: l.packsToOrder,
            editedStock: l.stockOnHand,
            stockDirty: false,
          };
        });
        // Anything the operator ADDED (pulled kanbans, manual items, misc
        // lines) keeps the position it was added in — at the bottom, in
        // added order — permanently. Without this, the next calc refetch
        // folded a pulled kanban into the alphabetically-sorted calc lines
        // and it jumped mid-list while someone was working down it
        // (Graeme, 2026-09-10).
        const tailIds = existing
          .filter(l => l.isKanban || l.isManual || l.isMisc)
          .map(l => l.ingredientId);
        const tailSet = new Set(tailIds);
        const body = merged.filter(l => !tailSet.has(l.ingredientId));
        const tail = tailIds
          .map(id =>
            merged.find(l => l.ingredientId === id)
            ?? preservedLocals.find(l => l.ingredientId === id))
          .filter((l): l is EditableLine => l != null);
        const tailIncluded = new Set(tail.map(l => l.ingredientId));
        const extraLocals = preservedLocals.filter(l => !tailIncluded.has(l.ingredientId));
        next[so.supplier.id] = [...body, ...tail, ...extraLocals];
      }

      // Suppliers that exist only via locally-added kanbans/manual items
      // (not in calculated.suppliers) — keep their lines so they don't
      // vanish when an unrelated supplier's order is placed.
      for (const sidStr of Object.keys(prev)) {
        const sid = Number(sidStr);
        if (calcSupplierIds.has(sid)) continue;
        // Same freeze as above: a reopened PO's supplier may not appear in
        // the calc at all (nothing currently required) — keep its lines
        // verbatim instead of dropping the hydrated PO lines.
        if (reopenedPlacedOrders[sid]) {
          next[sid] = prev[sid] ?? [];
          continue;
        }
        const preserved = (prev[sid] ?? []).filter(l => l.isManual || l.isMisc || l.isKanban);
        if (preserved.length > 0) next[sid] = preserved;
      }

      // Re-apply drag-and-drop supplier moves: the calc always regenerates a
      // required line under its primary supplier, so RELOCATE it to wherever
      // the operator dragged it. Doing a physical move (not just a filter)
      // means the routing also survives a full page reload, where the
      // in-memory moved copy is gone and only the sessionStorage override
      // remains. Dedup guard covers the in-session case where the moved
      // isManual copy already sits on the destination.
      for (const [ingIdStr, targetSid] of Object.entries(movedLines)) {
        const ingId = Number(ingIdStr);
        for (const sidStr of Object.keys(next)) {
          const sid = Number(sidStr);
          if (sid === targetSid) continue;
          // Never pull lines out of a reopened PO being edited.
          if (reopenedPlacedOrders[sid]) continue;
          const idx = next[sid].findIndex(l => l.ingredientId === ingId && !l.isMisc);
          if (idx === -1) continue;
          const [line] = next[sid].splice(idx, 1);
          const targetArr = next[targetSid] ?? (next[targetSid] = []);
          if (!targetArr.some(l => l.ingredientId === ingId)) {
            targetArr.push({ ...line, isManual: true, supplierPartNumber: null });
          }
        }
      }

      // Operator-deleted lines stay deleted across refetches. Manual re-adds
      // clear the mark at add time, so this filter can be unconditional.
      for (const sidStr of Object.keys(next)) {
        const sid = Number(sidStr);
        // Removal marks are about the pending calc round — they must not
        // silently drop lines that exist on a reopened placed order.
        if (reopenedPlacedOrders[sid]) continue;
        next[sid] = next[sid].filter(l => !(l.ingredientId > 0 && removedLines[l.ingredientId]));
      }

      return next;
    });
    setExpandedSuppliers(prev => {
      const next = new Set(prev);
      for (const s of calculated.suppliers) next.add(s.supplier.id);
      return next;
    });
  }, [calculated, movedLines, removedLines, reopenedPlacedOrders]);

  const { data: kanbanIngredients = [] } = useQuery<KanbanIngredient[]>({
    queryKey: ["kanbans-ingredients-for-orders"],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/kanbans/ingredients`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load kanban ingredients");
      return res.json();
    },
    enabled: kanbanSearchOpen,
  });

  // One list for the whole page, always loaded. A second copy that only
  // loaded with the kanban search left the Split dropdown empty (Graeme,
  // 2026-11-04).
  const allSuppliers = pickerSuppliers;

  // For a given kanban row, produce the supplier options in priority order:
  // primary first, then secondary, then the rest alphabetically.
  const supplierOptionsFor = useCallback((k: KanbanIngredient) => {
    const list = allSuppliers ?? [];
    const primary = k.supplierId != null ? list.find(s => s.id === k.supplierId) : undefined;
    const secondary = k.secondarySupplierId != null && k.secondarySupplierId !== k.supplierId
      ? list.find(s => s.id === k.secondarySupplierId)
      : undefined;
    const primaryId = primary?.id;
    const secondaryId = secondary?.id;
    const rest = list
      .filter(s => s.id !== primaryId && s.id !== secondaryId)
      .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
    return [
      ...(primary ? [{ ...primary, label: `${primary.name} (primary)` }] : []),
      ...(secondary ? [{ ...secondary, label: `${secondary.name} (secondary)` }] : []),
      ...rest.map(s => ({ ...s, label: s.name })),
    ];
  }, [allSuppliers]);

  const effectiveSupplierIdFor = useCallback((k: KanbanIngredient) => {
    return kanbanSupplierOverrides[k.ingredientId] ?? k.supplierId ?? null;
  }, [kanbanSupplierOverrides]);

  const filteredKanbanIngredients = debouncedKanbanSearch.trim()
    ? kanbanIngredients.filter(k =>
        (k.ingredientName ?? "").toLowerCase().includes(debouncedKanbanSearch.toLowerCase()) ||
        (k.supplierName ?? "").toLowerCase().includes(debouncedKanbanSearch.toLowerCase())
      )
    : kanbanIngredients;

  const toggleKanbanSelection = (ingredientId: number) => {
    setSelectedKanbanIds(prev => {
      const next = new Set(prev);
      if (next.has(ingredientId)) next.delete(ingredientId);
      else next.add(ingredientId);
      return next;
    });
  };

  // Core reopen routine — given a placed PO, hydrate its lines into
  // editableLines, register it as reopened so the place mutation routes to
  // resubmit, and make the supplier visible in the pending view.
  const reopenPlacedOrder = useCallback((placedPO: PurchaseOrder) => {
    const supplierId = placedPO.supplierId;
    if (reopenedPlacedOrders[supplierId]) return; // already reopened — no-op

    setEditableLines(prev => {
      // The reopened card represents the placed PO, so start from the PO's
      // lines and keep only operator-added locals (kanban/manual/misc) from
      // whatever was pending. Keeping the calc-suggested lines here made the
      // edit view show the whole suggested shopping list instead of the
      // order's actual items — and resubmit would then replace the PO with it.
      const existing = (prev[supplierId] ?? []).filter(l => l.isManual || l.isMisc || l.isKanban);
      const existingIngredientIds = new Set(existing.map(l => l.ingredientId));
      // Misc lines from the API have ingredientId = null; give each a unique
      // synthetic negative id so React keys stay stable and downstream code
      // (which keys by ingredientId) doesn't collapse them into a single row.
      let miscIdCounter = -1;
      while (existing.some(l => l.ingredientId === miscIdCounter)) miscIdCounter--;
      const hydratedFromPO: EditableLine[] = placedPO.lines
        .filter(l => l.ingredientId == null || !existingIngredientIds.has(l.ingredientId))
        .map(l => {
          const qtyOrdered = Number(l.quantityOrdered) || 0;
          const isMisc = l.ingredientId == null;
          // Rebuild real pack counts from the ingredient's sizes (1,800 each
          // of a 36-per-box item = 50 boxes) so the line total stays packs ×
          // pack price; legacy "1 pallets" lines become pallet_size packs.
          const hydrated = hydratePlacedLine({
            quantityOrdered: qtyOrdered,
            unit: l.unit ?? "kg",
            isMisc,
            packWeight: l.packWeight,
            palletSize: l.palletSize,
            nativeUnit: l.nativeUnit,
            kanbanUnit: l.kanbanUnit,
          });
          const unit = hydrated.unit;
          const packs = hydrated.packs;
          // For misc lines the backend folds the operator-typed name into
          // ingredientName via a description fallback. Keep a copy on the
          // line so the resubmit payload preserves it round-trip.
          const miscName = isMisc ? (l.ingredientName ?? "Misc item") : null;
          const syntheticId = isMisc ? miscIdCounter-- : (l.ingredientId as number);
          return {
            ingredientId: syntheticId,
            ingredientName: l.ingredientName ?? (isMisc ? "Misc item" : `Ingredient #${l.ingredientId}`),
            unit,
            nativeUnit: l.nativeUnit ?? null,
            totalRequired: Number(l.quantityRequired) || 0,
            stockOnHand: 0,
            surplusTarget: 0,
            packWeight: hydrated.packWeight,
            palletSize: hydrated.palletSize,
            orderInPallets: hydrated.orderInPallets,
            costPerPack: Number(l.unitPrice) || 0,
            supplierPartNumber: null,
            orderQty: qtyOrdered,
            packsToOrder: packs,
            isKanban: false,
            isMisc: isMisc || undefined,
            description: miscName,
            orderingUrl: l.orderingUrl ?? null,
            lastStockCheckAt: null,
            belowRequirement: false,
            checked: true, // it was already placed; pre-check so resend works
            editedPacks: packs,
            editedStock: 0,
            stockDirty: false,
          };
        });
      return { ...prev, [supplierId]: [...hydratedFromPO, ...existing] };
    });

    // Make the supplier appear in the pending view even though it's placed
    const dptSupplierIds = new Set((calculated?.suppliers ?? []).map(s => s.supplier.id));
    if (!dptSupplierIds.has(supplierId)) {
      setKanbanOnlySupplierInfo(prev => ({
        ...prev,
        [supplierId]: { id: supplierId, name: placedPO.supplierName ?? `Supplier #${supplierId}` },
      }));
    }

    setReopenedPlacedOrders(prev => ({
      ...prev,
      [supplierId]: { id: placedPO.id, expectedDeliveryDate: placedPO.expectedDeliveryDate ?? null, openedAt: Date.now() },
    }));
    setScrollToSupplierId(supplierId);
    // The card starts at the order's OWN delivery date (fix-queue #194). A
    // date moved earlier in this session belonged to a different order for
    // this supplier — drop it, or it would silently move this one.
    setDeliveryDates(prev => {
      if (!(supplierId in prev)) return prev;
      const next = { ...prev };
      delete next[supplierId];
      return next;
    });
    setExpandedSuppliers(prev => new Set([...prev, supplierId]));
  }, [reopenedPlacedOrders, calculated?.suppliers]);

  // Deep-link from the deliveries page: ?editPo=N pops the matching placed
  // order into edit mode as soon as the placed-orders query lands. We strip
  // the param after handling so a refresh doesn't keep re-opening it.
  useEffect(() => {
    const url = new URL(window.location.href);
    const editPoParam = url.searchParams.get("editPo");
    if (!editPoParam) return;
    const editPoId = Number(editPoParam);
    if (!Number.isFinite(editPoId)) return;
    // Strip the param FIRST: the fallback below is async, and leaving it in
    // place would re-fire this effect on every placedOrders update while the
    // fetch is in flight.
    url.searchParams.delete("editPo");
    window.history.replaceState({}, "", url.toString());
    const target = placedOrders.find(o => o.id === editPoId);
    if (target) {
      handleEditPlacedOrder(target);
      return;
    }
    // Not in the plan-scoped list — a PO with no plan (queued test
    // production) or another plan's. Fetch it by id; every order must be
    // editable whether or not a plan stands behind it (Graeme, 2026-08-21).
    (async () => {
      try {
        const res = await fetch(`${BASE}/api/orders/purchase-orders?id=${editPoId}`, { credentials: "include" });
        const list = res.ok ? await res.json() : [];
        if (list[0]) handleEditPlacedOrder(list[0]);
        else toast({ title: "Order not found", description: `Purchase order #${editPoId} no longer exists.`, variant: "destructive" });
      } catch {
        toast({ title: "Couldn't open the order", description: "Try again from the Deliveries page.", variant: "destructive" });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placedOrders]);

  // Used by the "Edit" button on a placed order card — switches the plan
  // selector (if needed) and view filter, then reopens the PO for editing.
  const handleEditPlacedOrder = useCallback((order: PurchaseOrder) => {
    // If the placed order belongs to a different plan than the currently
    // selected one, switch the plan selector so the reopened card appears
    // in the pending view for that plan.
    if (order.planId && order.planId !== selectedPlanId) {
      setSelectedPlanId(order.planId);
    } else if (placedOrderEditState(order, reopenedPlacedOrders, separateOrderSuppliers) === "supplier-busy") {
      // One in-progress card per supplier: another of its orders (or a new
      // separate one) is already open. Mixing them would put lines on the
      // wrong order.
      toast({
        title: `Another ${order.supplierName ?? "supplier"} order is open`,
        description: "Finish (or clear) the order already on the To Order tab, then edit this one.",
        variant: "destructive",
      });
      setViewFilter("pending");
      return;
    }
    reopenPlacedOrder(order);
    setViewFilter("pending");
  }, [selectedPlanId, setSelectedPlanId, reopenPlacedOrder, reopenedPlacedOrders, separateOrderSuppliers]);

  // Drop a single line from the in-progress order. Used when an
  // auto-included stock-check item shouldn't actually be ordered this round —
  // simpler to remove than to leave it sitting at qty 0 and risk it slipping
  // through. Only affects local edit state; the line is never sent to the
  // backend on save (POST/resubmit serialise editableLines).
  const removeLine = useCallback((supplierId: number, ingredientId: number) => {
    // A queued kanban is persisted server-side so it survives navigation —
    // deleting its line must un-queue it there too, or the next page load
    // resurrects it.
    const wasKanban = (editableLines[supplierId] ?? []).some(l => l.ingredientId === ingredientId && l.isKanban);
    if (wasKanban) {
      fetch(`${BASE}/api/kanbans/unqueue`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ingredientId }),
      }).catch(() => {});
    }
    setEditableLines(prev => {
      const lines = prev[supplierId] ?? [];
      const next = lines.filter(l => l.ingredientId !== ingredientId);
      return { ...prev, [supplierId]: next };
    });
    // Real ingredients regenerate from the calc on every refetch (e.g. after
    // placing another supplier's order) — mark them removed so they STAY
    // removed until manually re-added. Misc lines (negative synthetic ids)
    // never regenerate, so no mark needed.
    if (ingredientId > 0) {
      setRemovedLines(prev => {
        const next = { ...prev, [ingredientId]: true as const };
        persistRemovedLines(next);
        return next;
      });
      // A removed line shouldn't keep a drag-move routing either.
      setMovedLines(prev => {
        if (prev[ingredientId] == null) return prev;
        const next = { ...prev };
        delete next[ingredientId];
        persistMovedLines(next);
        return next;
      });
      toast({
        title: "Item removed from this order",
        description: "It won't be re-added automatically this round. Use \u201c+ Add item\u201d to bring it back.",
      });
    }
  }, [persistRemovedLines, persistMovedLines, editableLines]);

  // Remove a previously-pulled kanban from the pending order. Used when the
  // operator pulled one by accident — tapping the same item again drops the
  // order-table line, matching the mental model of putting the card back on
  // the board.
  const handleUnpullKanban = (ingredientId: number) => {
    // Persisted server-side (scan or Add Kanbans queue) — put the card back
    // there too, or the next page load resurrects the line.
    fetch(`${BASE}/api/kanbans/unqueue`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ingredientId }),
    }).catch(() => {});
    dropKanbanLines([ingredientId]);
  };

  // "Not today" (Graeme, 2026-11-10): the kanban stays pulled but leaves
  // today's orders and comes back tomorrow, every day until it's ordered —
  // so tape can wait for the next box order instead of going on its own.
  const snoozeKanbans = async (requested: number[]): Promise<boolean> => {
    // Too close to put off (Graeme, 2026-11-19): a kanban whose last order
    // day is today stays on the order, with a warning saying why.
    const kanbanLine = (id: number) => Object.values(editableLines).flat().find(l => l.ingredientId === id && l.isKanban);
    const mustOrder = requested.filter(id => { const u = kanbanLine(id)?.stockLeft?.urgency; return u === "today" || u === "now"; });
    const ingredientIds = requested.filter(id => !mustOrder.includes(id));
    if (mustOrder.length > 0) {
      const names = mustOrder.map(id => kanbanLine(id)?.ingredientName).filter(Boolean).join(", ");
      toast({
        variant: "destructive",
        title: "Too close to put off — order it today",
        description: `${names}: if it's not ordered today, it won't arrive before it runs out.`,
      });
    }
    const lastChance = ingredientIds.map(kanbanLine).filter(l => l?.stockLeft?.urgency === "last_chance");
    if (ingredientIds.length === 0) return mustOrder.length === 0;
    try {
      const res = await fetch(`${BASE}/api/kanbans/snooze`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ingredientIds }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      toast({ variant: "destructive", title: "Not saved", description: "Couldn't put the kanban off until tomorrow — try again." });
      return false;
    }
    dropKanbanLines(ingredientIds);
    queryClient.invalidateQueries({ queryKey: ["kanbans-ingredients-for-orders"] });
    if (lastChance.length > 0) {
      toast({
        title: "Put off — that was the last time",
        description: lastChance.map(l => `${l!.ingredientName}: order by ${l!.stockLeft?.orderBy ? format(parseISO(l!.stockLeft.orderBy), "EEE d MMM") : "the next order day"}`).join(" · ") + ". It can't be put off again.",
      });
    }
    return mustOrder.length === 0;
  };

  const dropKanbanLines = (ingredientIds: number[]) => {
    const drop = new Set(ingredientIds);
    const suppliersLeftEmpty: number[] = [];
    setEditableLines(prev => {
      const updated: Record<number, EditableLine[]> = {};
      for (const [sid, lines] of Object.entries(prev)) {
        const numSid = Number(sid);
        const filtered = lines.filter(l => !(drop.has(l.ingredientId) && l.isKanban));
        if (filtered.length > 0) updated[numSid] = filtered;
        else suppliersLeftEmpty.push(numSid);
      }
      return updated;
    });
    // Drop temporary (kanban-only) supplier entries whose final line just
    // disappeared, so we don't leave an empty supplier header behind.
    if (suppliersLeftEmpty.length > 0) {
      setKanbanOnlySupplierInfo(prev => {
        const next = { ...prev };
        for (const sid of suppliersLeftEmpty) delete next[sid];
        return next;
      });
    }
    setAddedKanbanIngredientIds(prev => {
      const next = new Set(prev);
      for (const id of drop) next.delete(id);
      return next;
    });
  };

  const handleAddSelectedKanbans = () => {
    const toAdd = kanbanIngredients.filter(
      k =>
        selectedKanbanIds.has(k.ingredientId) &&
        !addedKanbanIngredientIds.has(k.ingredientId) &&
        effectiveSupplierIdFor(k) != null
    );
    // One question per supplier that already has a placed order and no card
    // open: add to that order, or start a separate one (#194). Kanbans for
    // every other supplier are added straight away, exactly as before. A
    // kanban isn't queued until its order is picked, so cancelling the
    // question leaves nothing half-added.
    const bySupplier = new Map<number, KanbanIngredient[]>();
    for (const kanban of toAdd) {
      const sid = effectiveSupplierIdFor(kanban)!;
      bySupplier.set(sid, [...(bySupplier.get(sid) ?? []), kanban]);
    }
    for (const [sid, kanbans] of bySupplier) {
      const name = allSuppliers.find(s => s.id === sid)?.name
        ?? kanbans[0].supplierName ?? `Supplier #${sid}`;
      withOrderTarget(sid, name, kanbans.map(k => k.ingredientName ?? "Item").join(", "),
        () => kanbans.forEach(k => addKanbanLine(k, sid)));
    }
    setKanbanSearchOpen(false);
    setKanbanSearch("");
    setSelectedKanbanIds(new Set());
    setKanbanSupplierOverrides({});
  };

  const addKanbanLine = (kanban: KanbanIngredient, supplierId: number) => {
    // Persist the pull server-side (kanban_items, queued for today) so the
    // added line survives navigation and plan regeneration — the line below
    // is just the optimistic view of what /calculate will now re-emit on
    // every load. Placing the order flips the row to 'ordered' as usual.
    fetch(`${BASE}/api/kanbans/queue`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ingredientId: kanban.ingredientId, supplierId }),
    }).then(async r => {
      // A refusal (not just a lost connection) must say so too — it used to
      // show the line and quietly lose it on the next visit.
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    }).catch(() => {
      toast({
        title: "Kanban not saved",
        description: `${kanban.ingredientName ?? "Item"} was added to the screen but couldn't be saved — it may disappear if you leave the page.`,
        variant: "destructive",
      });
    });
    // Same conversion as the server's kanban-only lines (@workspace/units):
    // a pallet card orders pallet_size packs. A "weight" card's amount is
    // still read as a pack count here, exactly as the server's kanban-only
    // path does (unchanged — see routes/orders.ts). Pallet and weight lines
    // are in the item's own unit; pack and bottle cards stay pack-counted.
    const packWeight = Number(kanban.packWeight) > 0 ? Number(kanban.packWeight) : 1;
    const kanbanPacks = kanbanOrderPacks(kanban.kanbanOrderAmount ?? kanban.kanbanQuantity, kanban.kanbanUnit === "weight" ? "pack" : kanban.kanbanUnit, {
      packWeight,
      palletSize: kanban.palletSize,
    });
    const qty = kanbanPacks.packs;
    const nativeUnit = kanban.ingredientUnit ?? "kg";
    const unit =
      kanban.kanbanUnit === "pack" ? "packs"
      : kanban.kanbanUnit === "bottle" ? "bottles"
      : nativeUnit;
    const newLine: EditableLine = {
      ingredientId: kanban.ingredientId,
      ingredientName: kanban.ingredientName ?? "Unknown",
      unit,
      totalRequired: 0,
      stockOnHand: 0,
      surplusTarget: 0,
      packWeight,
      nativeUnit,
      palletSize: positivePalletSize(kanban.palletSize),
      orderInPallets: kanban.kanbanUnit === "pallet",
      palletSizeMissing: kanbanPacks.warning === "pallet-size-missing",
      costPerPack: kanban.costPerPack ?? 0,
      // The part number belongs to the primary supplier — only quote it
      // when the kanban is actually being ordered from them.
      supplierPartNumber: supplierId === kanban.supplierId ? (kanban.supplierPartNumber ?? null) : null,
      orderQty: unit === "packs" || unit === "bottles" ? qty : packsToBaseQty(qty, packWeight),
      packsToOrder: qty,
      kanbanFloorPacks: qty,
      isKanban: true,
      orderingUrl: kanban.orderingUrl ?? null,
      lastStockCheckAt: null,
      checked: false,
      editedPacks: qty,
      editedStock: 0,
      stockDirty: false,
    };
    const supplierName =
      allSuppliers.find(s => s.id === supplierId)?.name
      ?? (supplierId === kanban.supplierId ? kanban.supplierName : null)
      ?? `Supplier #${supplierId}`;
    // Which order this joins was settled before we got here
    // (withOrderTarget): the supplier's open card, a reopened placed
    // order, or a new separate order.
    clearRemovedMark(kanban.ingredientId);
    setEditableLines(prev => {
      const existing = prev[supplierId] ?? [];
      const alreadyHas = existing.some(l => l.ingredientId === kanban.ingredientId);
      if (alreadyHas) return prev;
      return { ...prev, [supplierId]: [...existing, newLine] };
    });
    const dptSupplierIds = new Set((calculated?.suppliers ?? []).map(s => s.supplier.id));
    if (!dptSupplierIds.has(supplierId)) {
      setKanbanOnlySupplierInfo(prev => ({
        ...prev,
        [supplierId]: { id: supplierId, name: supplierName },
      }));
    }
    setExpandedSuppliers(prev => new Set([...prev, supplierId]));
    setAddedKanbanIngredientIds(prev => new Set([...prev, kanban.ingredientId]));
  };

  // Issue 4: fetch every ingredient belonging to the supplier whose "Add
  // item" picker is open. Keyed by supplierId so switching suppliers
  // re-fetches fresh data.
  const { data: addItemIngredients = [], isLoading: addItemLoading, error: addItemError } = useQuery<SupplierIngredient[]>({
    queryKey: ["supplier-ingredients", addItemDialog?.supplierId],
    queryFn: async () => {
      if (!addItemDialog) return [];
      const res = await fetch(`${BASE}/api/orders/suppliers/${addItemDialog.supplierId}/ingredients`, { credentials: "include" });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`HTTP ${res.status} — ${body.slice(0, 200)}`);
      }
      const data = await res.json();
      return data.ingredients ?? [];
    },
    enabled: !!addItemDialog,
    retry: false,
  });

  // The 10 Oct removal was meant for the order lines themselves; the Add
  // item picker gets its search back (Graeme, 2026-11-02, #377) because
  // big suppliers list 100+ ingredients.
  const filteredAddItemIngredients = filterAddItemIngredients(addItemIngredients, addItemSearch);

  // Miscellaneous one-off line — operator types a description + qty instead
  // of picking a real ingredient. Used for samples, packaging trials, etc.
  // Saved with ingredientId null + description on the PO line so goods-in
  // still has something to tick off when it arrives.
  const [miscForm, setMiscForm] = useState<{ description: string; quantity: string; unit: string }>({
    description: "", quantity: "1", unit: "each",
  });
  const miscIdCounter = useRef(-1);
  const handleAddMiscItem = () => {
    if (!addItemDialog) return;
    const desc = miscForm.description.trim();
    const qty = Number(miscForm.quantity);
    if (!desc) { toast({ title: "Description required", variant: "destructive" }); return; }
    if (!Number.isFinite(qty) || qty <= 0) { toast({ title: "Quantity must be > 0", variant: "destructive" }); return; }
    const supplierId = addItemDialog.supplierId;
    // The "+ Add item" picker only opens on a card that is already settled as
    // a new, separate or reopened order (see withOrderTarget), so the line
    // simply joins that card.
    const syntheticId = miscIdCounter.current--;
    const newLine: EditableLine = {
      ingredientId: syntheticId,
      ingredientName: desc,
      description: desc,
      isMisc: true,
      unit: miscForm.unit || "each",
      totalRequired: qty,
      stockOnHand: 0,
      surplusTarget: 0,
      packWeight: 1,
      costPerPack: 0,
      supplierPartNumber: null,
      orderQty: qty,
      packsToOrder: qty,
      isKanban: false,
      orderingUrl: null,
      lastStockCheckAt: null,
      belowRequirement: false,
      checked: false,
      editedPacks: qty,
      editedStock: 0,
      stockDirty: false,
      isManual: true,
    };
    setEditableLines(prev => {
      const existing = prev[supplierId] ?? [];
      return { ...prev, [supplierId]: [...existing, newLine] };
    });
    setExpandedSuppliers(prev => new Set([...prev, supplierId]));
    setMiscForm({ description: "", quantity: "1", unit: "each" });
    setAddItemDialog(null);
    setAddItemSearch("");
   
  };

  const handleAddManualItem = (ingredient: SupplierIngredient) => {
    if (!addItemDialog) return;
    const supplierId = addItemDialog.supplierId;
    clearRemovedMark(ingredient.id);
    const packWeight = Number(ingredient.packWeight) || 1;
    const costPerPack = Number(ingredient.costPerPack) || 0;
    const newLine: EditableLine = {
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      unit: ingredient.unit ?? "kg",
      nativeUnit: ingredient.unit ?? "kg",
      totalRequired: 0,
      stockOnHand: 0,
      surplusTarget: 0,
      packWeight,
      costPerPack,
      supplierPartNumber: ingredient.supplierPartNumber,
      orderQty: packWeight,
      packsToOrder: 1,
      isKanban: false,
      orderingUrl: ingredient.orderingUrl,
      lastStockCheckAt: null,
      belowRequirement: false,
      checked: false,
      editedPacks: 1,
      editedStock: 0,
      stockDirty: false,
      isManual: true,
    };
    setEditableLines(prev => {
      const existing = prev[supplierId] ?? [];
      // If the line already exists (e.g. auto-calc added it but non-required
      // and toggle was off), just bump it to orderable rather than duplicate.
      const dupIdx = existing.findIndex(l => l.ingredientId === ingredient.id);
      if (dupIdx >= 0) {
        const updated = [...existing];
        updated[dupIdx] = { ...updated[dupIdx], isManual: true, belowRequirement: false, editedPacks: Math.max(1, updated[dupIdx].editedPacks) };
        return { ...prev, [supplierId]: updated };
      }
      return { ...prev, [supplierId]: [...existing, newLine] };
    });
    setExpandedSuppliers(prev => new Set([...prev, supplierId]));
    setAddItemDialog(null);
    setAddItemSearch("");
   
  };

  const placeMutation = useMutation({
    mutationFn: async ({ supplierId, lines, deliveryDate, keepSeparate }: { supplierId: number; lines: EditableLine[]; deliveryDate?: string; keepSeparate?: boolean }) => {
      // Never send non-required informational lines to the PO endpoint —
      // they're display-only. Manual-added and kanban lines always go through.
      const orderableLines = lines.filter(l => l.isKanban || l.isManual || !l.belowRequirement);
      const payloadLines = orderableLines.map(l => ({
        // Misc lines carry a synthetic negative id client-side; server wants null.
        ingredientId: l.isMisc ? null : l.ingredientId,
        description: l.isMisc ? (l.description ?? l.ingredientName) : null,
        quantityRequired: l.orderQty,
        // Pack-counted units store the pack count; everything else stores
        // base units (packs × pack size) — how goods-in reads it. A pallet
        // line saves as base units (1 pallet of gel packs = 1,800 each at
        // £6.84 a box) with "1 pallet (50 × 36 each)" kept in notes.
        ...placedLineQuantity(l),
        checkedOff: l.checked,
      }));

      // Reopened placed order → hit the resubmit endpoint instead of create+place.
      // This REPLACES the old lines with the new full set and bumps placedAt.
      const reopenedPOId = reopenedPlacedOrders[supplierId]?.id;
      if (reopenedPOId) {
        const resubmitRes = await fetch(`${BASE}/api/orders/purchase-orders/${reopenedPOId}/resubmit`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ lines: payloadLines, expectedDeliveryDate: deliveryDate }),
        });
        if (!resubmitRes.ok) {
          const body = await resubmitRes.text();
          throw new Error(`Failed to resubmit order: ${body.slice(0, 200)}`);
        }
        return resubmitRes.json();
      }

      const createRes = await fetch(`${BASE}/api/orders/purchase-orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          supplierId,
          planId: selectedPlanId,
          lines: payloadLines,
        }),
      });
      if (!createRes.ok) throw new Error("Failed to create order");
      const order = await createRes.json();

      const placeRes = await fetch(`${BASE}/api/orders/purchase-orders/${order.id}/place`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ expectedDeliveryDate: deliveryDate, keepSeparate }),
      });
      if (!placeRes.ok) throw new Error("Failed to place order");
      return placeRes.json();
    },
    onSuccess: (result, variables) => {
      if (result?.combinedIntoOrderId) toast({ title: `Combined into PO #${result.combinedIntoOrderId}` });
      queryClient.invalidateQueries({ queryKey: ["purchase-orders-for-plan"] });
      queryClient.invalidateQueries({ queryKey: ["order-calculate"] });
      // What's on order has changed: the big-week packaging check re-reads
      // straight away, so a warning the order has solved goes (3 Dec 2026).
      queryClient.invalidateQueries({ queryKey: PACKAGING_FORECAST_KEY });
      // Drop the placed supplier's editable lines + locally-added-kanban
      // tracking so the merge in the calc useEffect doesn't keep showing
      // already-placed lines as still-pending. Other suppliers' state is
      // untouched — that's the whole point of the merge.
      if (variables?.supplierId) {
        const placedSupplierId = variables.supplierId;
        const placedIngredientIds = new Set(
          (variables.lines ?? [])
            .map(l => l.ingredientId)
            .filter((id): id is number => Number.isFinite(id) && id >= 0),
        );
        setEditableLines(prev => {
          if (!(placedSupplierId in prev)) return prev;
          const next = { ...prev };
          delete next[placedSupplierId];
          return next;
        });
        setKanbanOnlySupplierInfo(prev => {
          if (!(placedSupplierId in prev)) return prev;
          const next = { ...prev };
          delete next[placedSupplierId];
          return next;
        });
        setAddedKanbanIngredientIds(prev => {
          if (placedIngredientIds.size === 0) return prev;
          const next = new Set(prev);
          for (const iid of placedIngredientIds) next.delete(iid);
          return next;
        });
        // After a successful resubmit, drop the supplier from the reopened set
        // so the card moves back to the Placed tab on the next render.
        setReopenedPlacedOrders(prev => {
          if (!prev[placedSupplierId]) return prev;
          const next = { ...prev };
          delete next[placedSupplierId];
          return next;
        });
        // The date moved for THIS order is now saved on it. Left behind, it
        // would become the starting date of the next order or edit for the
        // same supplier and quietly override that order's own date (#194).
        setDeliveryDates(prev => {
          if (!(placedSupplierId in prev)) return prev;
          const next = { ...prev };
          delete next[placedSupplierId];
          return next;
        });
        // A separate second order is now placed in its own right — the
        // supplier goes back to "everything placed" (#194).
        updateSeparateOrderSuppliers(prev => {
          if (!prev.has(placedSupplierId)) return prev;
          const next = new Set(prev);
          next.delete(placedSupplierId);
          return next;
        });
      }
      setConfirmDialog(null);
    },
  });

  const toggleSupplier = (id: number) => {
    setExpandedSuppliers(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleLineCheck = useCallback((supplierId: number, idx: number) => {
    setEditableLines(prev => {
      const updated = { ...prev };
      const lines = [...(updated[supplierId] || [])];
      lines[idx] = { ...lines[idx], checked: !lines[idx].checked };
      updated[supplierId] = lines;
      return updated;
    });
  }, []);

  const updatePacks = useCallback((supplierId: number, idx: number, packs: number) => {
    setEditableLines(prev => {
      const updated = { ...prev };
      const lines = [...(updated[supplierId] || [])];
      lines[idx] = { ...lines[idx], editedPacks: Math.max(0, packs) };
      updated[supplierId] = lines;
      return updated;
    });
  }, []);

  // A price changed from the line's unlock icon (PackPriceEditor): the new
  // price shows straight away; the order being built is kept as it is.
  const updateLinePrice = useCallback((supplierId: number, idx: number, price: number) => {
    setEditableLines(prev => {
      const updated = { ...prev };
      const lines = [...(updated[supplierId] || [])];
      if (!lines[idx]) return prev;
      lines[idx] = { ...lines[idx], costPerPack: price };
      updated[supplierId] = lines;
      return updated;
    });
    queryClient.invalidateQueries({ queryKey: ["supplier-pricing"] });
  }, [queryClient]);

  const updateStock = useCallback((supplierId: number, idx: number, newStock: number) => {
    setEditableLines(prev => {
      const updated = { ...prev };
      const lines = [...(updated[supplierId] || [])];
      const line = { ...lines[idx], editedStock: Math.max(0, newStock), stockDirty: true };
      // Recalculate packs based on new stock. Mirror the backend: deduct
      // undelivered inbound on open POs, round up to whole packs, kanban
      // floor, then up to the nearest whole case (lib/order-line-surplus).
      line.editedPacks = suggestedPacks(line, newStock);
      lines[idx] = line;
      updated[supplierId] = lines;
      return updated;
    });
  }, []);

  const saveStockCheck = useCallback(async (ingredientId: number, quantity: number) => {
    try {
      const res = await fetch(`${BASE}/api/orders/stock-check`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ ingredientId, quantity }),
      });
      if (!res.ok) throw new Error(res.status === 423 ? "PIN needed — unlock and try again" : `Stock check not saved (${res.status})`);
      const data = await res.json();
      // Update the lastStockCheckAt for this ingredient across all suppliers
      setEditableLines(prev => {
        const updated = { ...prev };
        for (const [sid, lines] of Object.entries(updated)) {
          updated[Number(sid)] = lines.map(l =>
            l.ingredientId === ingredientId
              ? { ...l, stockOnHand: quantity, lastStockCheckAt: data.checkedAt, stockDirty: false }
              : l
          );
        }
        return updated;
      });
    } catch (err) {
      console.error("Stock check save failed:", err);
      throw err;
    }
  }, []);

  const handleRecalculate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["order-calculate", selectedPlanId] });
  }, [queryClient, selectedPlanId]);

  const suppliers = calculated?.suppliers ?? [];

  const placedForPlan = placedOrders.filter(o => o.status === "placed" && o.planId === selectedPlanId);
  const placedSupplierIds = new Set(placedForPlan.map(o => o.supplierId));
  // Suppliers whose placed order has been "reopened" via a kanban/manual add
  // are shown in the pending view so the operator can resubmit.
  const reopenedSupplierIds = new Set(Object.keys(reopenedPlacedOrders).map(Number));
  // New needs the calc found while the placed order is past the supplier's
  // edit cutoff — a fresh order (845c5a92). The placed-supplier filter below
  // used to hide that card on the same plan; it now shows as a new order.
  const lockedOpenPoSupplierIds = new Set(suppliers.filter(s => s.supplier.lockedOpenPo).map(s => s.supplier.id));
  // Pulled kanbans the server still has queued (not ordered, not put back) —
  // their card stays until they're ordered, removed or the card is dismissed.
  const queuedKanbanSupplierIds = new Set(suppliers.filter(s => s.lines.some(l => l.isKanban)).map(s => s.supplier.id));
  /** Does this supplier have an in-progress card on To Order? (#194) */
  const hasPendingCard = (supplierId: number): boolean => showsPendingCard({
    placed: placedSupplierIds.has(supplierId),
    reopened: reopenedSupplierIds.has(supplierId),
    separate: separateOrderSuppliers.has(supplierId),
    lockedOpenPo: lockedOpenPoSupplierIds.has(supplierId),
    queuedKanbans: queuedKanbanSupplierIds.has(supplierId),
  });
  const dptPendingSuppliersAll = suppliers.filter(s => hasPendingCard(s.supplier.id));
  const kanbanOnlyPendingAll = Object.values(kanbanOnlySupplierInfo)
    .filter(s => hasPendingCard(s.id) && !suppliers.some(ds => ds.supplier.id === s.id))
    .map(s => {
      // Hydrate contact details from the supplier directory — the producers
      // of kanbanOnlySupplierInfo only carry id + name, and without this the
      // Email order / WhatsApp buttons never appeared on these cards.
      const dir = supplierDirectory.get(s.id);
      return {
        supplier: {
          id: s.id,
          name: dir?.name ?? s.name,
          contactName: dir?.contactName ?? null,
          email: dir?.email ?? null,
          phone: dir?.phone ?? null,
          orderingPhone: dir?.orderingPhone ?? null,
          website: dir?.website ?? null,
          leadTimeDays: dir?.leadTimeDays,
          cutoffTime: dir?.cutoffTime,
          lockedOpenPo: undefined as SupplierOrder["supplier"]["lockedOpenPo"],
        },
        lines: [] as OrderLine[],
      };
    });
  const allPendingSuppliers = [...dptPendingSuppliersAll, ...kanbanOnlyPendingAll];

  // ONE resolver for the delivery date, reading every pending card plus the
  // supplier directory. Everything on screen and the date actually sent on
  // placing come from here, so they can't disagree.
  const getDeliveryDateForSupplier = (supplierId: number): Date =>
    resolveDeliveryDate(
      supplierId, allPendingSuppliers, supplierDirectory, deliveryDates,
      reopenedPlacedOrders[supplierId]?.expectedDeliveryDate,
    );

  // Moving a supplier's delivery date re-works the surplus of any line with
  // a surplus-by-delivery-day setting (same surplusFor the server used) and
  // its suggested packs from the stock on screen. Other lines are untouched.
  const changeDeliveryDate = (supplierId: number, date: Date) => {
    setDeliveryDates(d => ({ ...d, [supplierId]: date }));
    setEditableLines(prev => {
      const lines = prev[supplierId];
      if (!lines || !lines.some(surplusDependsOnDeliveryDay)) return prev;
      return {
        ...prev,
        [supplierId]: lines.map(l => {
          if (!surplusDependsOnDeliveryDay(l)) return l;
          const next = withDeliverySurplus(l, date);
          return { ...next, editedPacks: suggestedPacks(next, next.editedStock) };
        }),
      };
    });
  };

  const handlePlaceOrder = (supplierId: number, supplierName: string) => {
    const date = getDeliveryDateForSupplier(supplierId);
    setConfirmDialog({
      supplierId,
      supplierName,
      deliveryDate: formatDeliveryDate(date),
      deliveryDateISO: toISODate(date),
    });
  };

  // Another order from this supplier for the chosen day? Placing combines
  // with it unless "Keep separate" is pressed (Graeme, 6 Nov 2026). Not asked
  // when editing an order that's already placed.
  const { data: sameDayCheck } = useQuery<{ order: { id: number; itemCount: number } | null }>({
    queryKey: ["same-day-order", confirmDialog?.supplierId, confirmDialog?.deliveryDateISO],
    enabled: !!confirmDialog && !reopenedPlacedOrders[confirmDialog.supplierId],
    staleTime: 0,
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/orders/purchase-orders/same-day?supplierId=${confirmDialog!.supplierId}&date=${confirmDialog!.deliveryDateISO}`, { credentials: "include" });
      if (!res.ok) return { order: null };
      return res.json();
    },
  });
  const sameDayOrder = confirmDialog && !reopenedPlacedOrders[confirmDialog.supplierId] ? sameDayCheck?.order ?? null : null;
  // The same lines and prices as the card's green pill.
  const confirmTotal = confirmDialog
    ? priceLinesFor(confirmDialog.supplierId, editableLines[confirmDialog.supplierId] || [])
        .filter(l => l.isKanban || l.isManual || !l.belowRequirement)
        .reduce((sum, l) => sum + l.editedPacks * l.costPerPack, 0)
    : 0;

  const confirmPlaceOrder = (keepSeparate = false) => {
    if (!confirmDialog) return;
    // Priced at THIS supplier, so a line moved onto its secondary supplier
    // is saved on the PO at that supplier's price.
    const lines = priceLinesFor(confirmDialog.supplierId, editableLines[confirmDialog.supplierId] || []);
    // Send exactly the date the operator was shown — never re-derive it here.
    placeMutation.mutate({
      supplierId: confirmDialog.supplierId,
      lines,
      deliveryDate: confirmDialog.deliveryDateISO,
      keepSeparate,
    });
  };
  // Operator-dismissed cards drop out of the pending list but stay tracked so
  // a "Show N dismissed" link can restore them. Reopened POs always render
  // even if dismissed — that flow is the user explicitly editing.
  //
  // Sorted by supplier cut-off (Graeme, 2026-10-01): soonest cut-off still
  // ahead today at the top, then suppliers with no deadline today, then those
  // whose cut-off has passed. Ties keep the existing order (calc suppliers
  // A–Z, then kanban-only / manually added). A card editing an already-placed
  // order shows "Ordered ✓" and sorts with the no-deadline group.
  const cutoffInfoFor = (supplierId: number, card?: { cutoffTime?: string }): SupplierCutoffInfo => {
    const dir = supplierDirectory.get(supplierId);
    return {
      cutoffTime: card?.cutoffTime ?? dir?.cutoffTime,
      orderFrequency: dir?.orderFrequency,
      orderDays: dir?.orderDays,
    };
  };
  // An order being edited goes above them all (Graeme, 2 Dec 2026), so
  // it's in view and plainly being edited rather than seeming to vanish.
  const pendingSuppliers = editingFirst(sortByCutoff(
    allPendingSuppliers.filter(s =>
      !dismissedSupplierIds.has(s.supplier.id) || reopenedSupplierIds.has(s.supplier.id)
    ),
    (s): CutoffStatus => reopenedSupplierIds.has(s.supplier.id)
      ? { kind: "none", reason: "no-cutoff", cutoffMinutes: null, orderDays: [] }
      : cutoffStatus(cutoffInfoFor(s.supplier.id, s.supplier), sortNow),
  ), s => s.supplier.id, reopenedPlacedOrders);
  // Bring the order just opened for editing into view (it's at the top of
  // To Order). Waits until its card is drawn — the plan may be switching.
  useEffect(() => {
    if (scrollToSupplierId == null || viewFilter !== "pending") return;
    const el = document.querySelector(`[data-supplier-card="${scrollToSupplierId}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    setScrollToSupplierId(null);
  });
  const dismissedPendingSuppliers = allPendingSuppliers.filter(s =>
    dismissedSupplierIds.has(s.supplier.id) && !reopenedSupplierIds.has(s.supplier.id)
  );
  // Ordered today and not added back by hand yet (#351/#384).
  const pendingCardIds = new Set(pendingSuppliers.map(s => s.supplier.id));
  const orderedTodayWithoutCard = (calculated?.orderedToday ?? []).filter(s => !pendingCardIds.has(s.supplierId));
  const totalPendingItems = pendingSuppliers.reduce((sum, s) => sum + (editableLines[s.supplier.id]?.length ?? 0), 0);
  const totalPlacedForPlan = placedForPlan.length;

  const dismissSupplier = useCallback((supplierId: number, kanbans: "put-back" | "not-today" = "put-back") => {
    // Pulled kanbans on the card go back on the board, as deleting their line
    // does — hiding the card alone left them queued on the server, so they
    // came back every day for a week (AA Labels, Graeme 28 Oct 2026).
    // "Not today" instead keeps them pulled and brings them back tomorrow.
    const cardKanbans = kanbansToPutBack(editableLines[supplierId] ?? []);
    // A kanban that must be ordered today keeps the whole card on screen:
    // hiding the card would quietly leave it unordered (2026-11-19).
    const urgent = (editableLines[supplierId] ?? []).filter(l => l.isKanban && (l.stockLeft?.urgency === "today" || l.stockLeft?.urgency === "now"));
    if (kanbans === "not-today" && urgent.length > 0) {
      toast({
        variant: "destructive",
        title: "Too close to put off — order it today",
        description: `${urgent.map(l => l.ingredientName).join(", ")}: if it's not ordered today, it won't arrive before it runs out. The order stays here.`,
      });
      return;
    }
    // Who dismissed a supplier's order, and when (20 Nov 2026).
    {
      const sup = suppliers.find(x => x.supplier.id === supplierId)?.supplier.name ?? `Supplier ${supplierId}`;
      const n = (editableLines[supplierId] ?? []).length;
      logWarning("supplier_order_dismissed", "dismiss", `${sup}: ${n} line${n === 1 ? "" : "s"}${cardKanbans.length ? ` · kanbans ${kanbans === "not-today" ? "put off until tomorrow" : "put back"}` : ""}`);
    }
    if (kanbans === "not-today") void snoozeKanbans(cardKanbans);
    else for (const ingredientId of cardKanbans) {
      fetch(`${BASE}/api/kanbans/unqueue`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ingredientId }),
      }).catch(() => {});
    }
    setDismissedSupplierIds(prev => {
      const next = new Set(prev);
      next.add(supplierId);
      persistDismissed(next);
      return next;
    });
    // Dismissing a separate second order abandons it — the supplier's
    // placed order stays as it was.
    updateSeparateOrderSuppliers(prev => {
      if (!prev.has(supplierId)) return prev;
      const next = new Set(prev);
      next.delete(supplierId);
      return next;
    });
  }, [persistDismissed, updateSeparateOrderSuppliers, editableLines, suppliers]);
  const restoreSupplier = useCallback((supplierId: number) => {
    setDismissedSupplierIds(prev => {
      if (!prev.has(supplierId)) return prev;
      const next = new Set(prev);
      next.delete(supplierId);
      persistDismissed(next);
      return next;
    });
  }, [persistDismissed]);

  const filteredPickerSuppliers = debouncedAddSupplierSearch.trim()
    ? pickerSuppliers.filter(s => s.name.toLowerCase().includes(debouncedAddSupplierSearch.toLowerCase()))
    : pickerSuppliers;
  const handleAddManualSupplier = (supplier: { id: number; name: string }) => {
    setAddSupplierDialogOpen(false);
    setAddSupplierSearch("");
    // A supplier that already has a placed order asks which order first
    // (#194); otherwise this opens its card exactly as before.
    withOrderTarget(supplier.id, supplier.name, null, () => {
      // Drop the dismiss state if the operator is re-adding a supplier they'd
      // previously dismissed — otherwise the new card wouldn't appear.
      restoreSupplier(supplier.id);
      setKanbanOnlySupplierInfo(prev => ({ ...prev, [supplier.id]: { id: supplier.id, name: supplier.name } }));
      setEditableLines(prev => prev[supplier.id] ? prev : { ...prev, [supplier.id]: [] });
      setExpandedSuppliers(prev => new Set([...prev, supplier.id]));
      // Open the per-supplier "Add item" picker straight away so the operator
      // doesn't land on an empty card with no obvious next step.
      setAddItemDialog({ supplierId: supplier.id, supplierName: supplier.name });
    });
  };

  // ── Two orders from one supplier (fix-queue #194) ─────────────────────
  // Lines for a supplier whose order is already placed used to be forced
  // into that order (and its date). Now the operator picks: add to an
  // existing order, or start a separate one with its own delivery date,
  // confirmation and send.

  /** Run `apply` against the right order for this supplier — straight away
   *  when there's no question to ask, after the operator answers otherwise. */
  const withOrderTarget = (supplierId: number, supplierName: string, what: string | null, apply: () => void) => {
    const target = orderTargetFor(
      hasPendingCard(supplierId),
      openOrdersForSupplier(placedOrders, supplierId, selectedPlanId),
    );
    if (target.kind === "card") { apply(); return; }
    setOrderChoices(q => [
      ...q.filter(c => c.supplierId !== supplierId),
      { supplierId, supplierName, orders: target.orders, what: what ?? "", apply },
    ]);
  };

  /** Open a new, empty-dated order card for a supplier that already has a
   *  placed order on this plan. The placed order is untouched. */
  const startSeparateOrder = (supplierId: number, supplierName: string) => {
    updateSeparateOrderSuppliers(prev => prev.has(supplierId) ? prev : new Set([...prev, supplierId]));
    // Its own delivery date: start from the supplier's lead time, not a date
    // moved for an earlier order this session.
    setDeliveryDates(prev => {
      if (!(supplierId in prev)) return prev;
      const next = { ...prev };
      delete next[supplierId];
      return next;
    });
    restoreSupplier(supplierId);
    if (!suppliers.some(s => s.supplier.id === supplierId)) {
      setKanbanOnlySupplierInfo(prev => ({ ...prev, [supplierId]: { id: supplierId, name: supplierName } }));
    }
    setEditableLines(prev => prev[supplierId] ? prev : { ...prev, [supplierId]: [] });
    setExpandedSuppliers(prev => new Set([...prev, supplierId]));
  };

  const answerOrderChoice = (pick: PurchaseOrder | "separate" | null) => {
    const choice = orderChoices[0];
    setOrderChoices(q => q.slice(1));
    if (!choice || pick === null) return;
    if (pick === "separate") startSeparateOrder(choice.supplierId, choice.supplierName);
    else reopenPlacedOrder(pick);
    choice.apply();
  };

  /** Placed tab → "New separate order": a second order for this supplier. */
  const handleStartSeparateOrder = (order: PurchaseOrder) => {
    const name = order.supplierName ?? `Supplier #${order.supplierId}`;
    startSeparateOrder(order.supplierId, name);
    setViewFilter("pending");
    setAddItemDialog({ supplierId: order.supplierId, supplierName: name });
  };

  const deleteOrderMutation = useMutation({
    mutationFn: async (poId: number) => {
      const res = await fetch(`${BASE}/api/orders/purchase-orders/${poId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Failed to delete order (${res.status})`);
      }
    },
    onSuccess: (_data, poId) => {
      queryClient.invalidateQueries({ queryKey: ["purchase-orders-for-plan"] });
      queryClient.invalidateQueries({ queryKey: ["order-calculate"] });
      // What's on order has changed: the big-week packaging check re-reads
      // straight away, so a warning the order has solved goes (3 Dec 2026).
      queryClient.invalidateQueries({ queryKey: PACKAGING_FORECAST_KEY });
      const supplierId = deleteOrderConfirm?.supplierId;
      if (supplierId != null) {
        // Drop the local edit state for the deleted PO's supplier so the
        // freshly-recalculated lines show up clean.
        setEditableLines(prev => {
          if (!(supplierId in prev)) return prev;
          const next = { ...prev };
          delete next[supplierId];
          return next;
        });
        setReopenedPlacedOrders(prev => {
          if (!prev[supplierId]) return prev;
          const next = { ...prev };
          delete next[supplierId];
          return next;
        });
      }
      toast({ title: "Order deleted", description: `PO #${poId} has been removed.` });
      setDeleteOrderConfirm(null);
    },
    onError: (err) => {
      toast({
        title: "Couldn't delete order",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    },
  });

  // Move a line from one supplier's draft order to another (drag & drop).
  const moveLineToSupplier = useCallback((ingredientId: number, fromSid: number, toSid: number) => {
    if (fromSid === toSid) return;
    setEditableLines(prev => {
      const fromArr = prev[fromSid] ?? [];
      const line = fromArr.find(l => l.ingredientId === ingredientId);
      if (!line) return prev;
      const toArr = prev[toSid] ?? [];
      if (toArr.some(l => l.ingredientId === ingredientId)) {
        // Destination already has this ingredient — just remove the source copy.
        return { ...prev, [fromSid]: fromArr.filter(l => l.ingredientId !== ingredientId) };
      }
      const moved: EditableLine = {
        ...line,
        // isManual keeps the line alive on the destination across calc
        // refetches (see the preservation logic in the merge effect).
        isManual: true,
        // The part number belongs to the old supplier — don't quote it to the new one.
        supplierPartNumber: null,
      };
      return {
        ...prev,
        [fromSid]: fromArr.filter(l => l.ingredientId !== ingredientId),
        [toSid]: [...toArr, moved],
      };
    });
    // Calc-driven lines regenerate under their primary supplier on every
    // refetch, so remember the routing override. Dragging back to the
    // original supplier clears it instead.
    if (ingredientId > 0) {
      const calcSupplierId = calculated?.suppliers.find(so =>
        so.lines.some(l => l.ingredientId === ingredientId)
      )?.supplier.id ?? null;
      setMovedLines(prev => {
        const next = { ...prev };
        if (calcSupplierId != null && calcSupplierId === toSid) delete next[ingredientId];
        else next[ingredientId] = toSid;
        persistMovedLines(next);
        return next;
      });
    }
    setExpandedSuppliers(prev => new Set([...prev, toSid]));
  }, [persistMovedLines, calculated]);

  function handleLineDragStart(event: DragStartEvent) {
    const m = String(event.active.id).match(/^line-(-?\d+)-(-?\d+)$/);
    if (!m) return;
    const sid = Number(m[1]);
    const ing = Number(m[2]);
    const line = (editableLines[sid] ?? []).find(l => l.ingredientId === ing);
    if (line) setActiveDrag({ line, fromSupplierId: sid });
  }

  function handleLineDragEnd(event: DragEndEvent) {
    const drag = activeDrag;
    setActiveDrag(null);
    if (!drag || !event.over) return;
    const overId = String(event.over.id);
    if (!overId.startsWith("supplier-")) return;
    const toSid = Number(overId.slice("supplier-".length));
    if (!Number.isFinite(toSid) || toSid === drag.fromSupplierId) return;
    const toName = allPendingSuppliers.find(x => x.supplier.id === toSid)?.supplier.name ?? "the other supplier";
    moveLineToSupplier(drag.line.ingredientId, drag.fromSupplierId, toSid);
    toast({ title: "Item moved", description: `${drag.line.ingredientName} \u2192 ${toName}` });
  }

  // Minimum order top-up (Graeme, 2026-10-01): the person tapped "Move to
  // <supplier>" on a suggestion. Same move as drag & drop — this order only;
  // the ingredient's normal supplier is NOT changed. Undo puts the original
  // line back exactly as it was (position, part number, routing).
  const moveForMinimum = (sug: TopUpSuggestion, toSid: number, toName: string) => {
    const fromSid = sug.fromSupplierId;
    const fromLines = editableLines[fromSid] ?? [];
    const originalIndex = fromLines.findIndex(l => l.ingredientId === sug.ingredientId);
    const original = fromLines[originalIndex];
    if (!original) return;
    const priorRouting = movedLines[sug.ingredientId];
    moveLineToSupplier(sug.ingredientId, fromSid, toSid);
    const undo = () => {
      setEditableLines(prev => {
        const toArr = (prev[toSid] ?? []).filter(l => l.ingredientId !== sug.ingredientId);
        const fromArr = (prev[fromSid] ?? []).filter(l => l.ingredientId !== sug.ingredientId);
        fromArr.splice(Math.min(originalIndex, fromArr.length), 0, original);
        return { ...prev, [toSid]: toArr, [fromSid]: fromArr };
      });
      setMovedLines(prev => {
        const next = { ...prev };
        if (priorRouting == null) delete next[sug.ingredientId];
        else next[sug.ingredientId] = priorRouting;
        persistMovedLines(next);
        return next;
      });
      setExpandedSuppliers(prev => new Set([...prev, fromSid]));
    };
    toast({
      title: `Moved to ${toName}`,
      description: `${sug.ingredientName} \u00D7${sug.packs} is now on ${toName}'s order instead of ${sug.fromSupplierName}'s — for this order only.`,
      action: <ToastAction altText="Undo" onClick={undo}>Undo</ToastAction>,
    });
  };

  // Every pending card's ORDERABLE lines, priced at that card's supplier —
  // the input to the minimum-order maths. A reopened placed order can't give
  // lines away (the calc merge never pulls lines out of one either).
  const topUpCards: CardForTopUp[] = pendingSuppliers.map(so => ({
    supplierId: so.supplier.id,
    supplierName: so.supplier.name,
    minimumOrderValue: supplierDirectory.get(so.supplier.id)?.minimumOrderValue ?? null,
    lines: (editableLines[so.supplier.id] ?? []).filter(l => l.isKanban || l.isManual || !l.belowRequirement),
    canGiveLines: !reopenedPlacedOrders[so.supplier.id],
  }));

  const estimatedCost = (supplierLines: EditableLine[]) =>
    supplierLines.reduce((sum, l) => sum + l.editedPacks * l.costPerPack, 0);

  const totalEstimatedCost = Object.entries(editableLines).reduce(
    (sum, [sid, lines]) => sum + estimatedCost(priceLinesFor(Number(sid), lines)), 0
  );

  return (
    <DndContext
      sensors={dndSensors}
      collisionDetection={pointerWithin}
      onDragStart={handleLineDragStart}
      onDragEnd={handleLineDragEnd}
      onDragCancel={() => setActiveDrag(null)}
    >
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Orders</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Calculate and place supplier orders based on production plan requirements
          </p>
        </div>

        <select
          value={selectedPlanId ?? ""}
          onChange={e => setSelectedPlanId(Number(e.target.value) || null)}
          className="h-10 px-3 rounded-lg border border-border bg-background text-sm w-full sm:w-auto sm:min-w-[240px]"
          disabled={activePlans.length === 0}
        >
          <option value="">{activePlans.length === 0 ? "No active plans" : "Select plan..."}</option>
          {activePlans.map(p => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.planDate})
            </option>
          ))}
        </select>
      </div>

      {selectedPlan && newerPlan && (
        <NewerPlanBanner key={`${selectedPlan.id}-${newerPlan.id}`} selected={selectedPlan} newer={newerPlan} onSwitch={setSelectedPlanId} />
      )}

      {calculated && (
        <UncoveredIngredientsBanner
          uncovered={calculated.uncoveredIngredients ?? []}
          notOrdered={calculated.notOrderedIngredients ?? []}
          canManage={canManageOrders}
          onChanged={() => queryClient.invalidateQueries({ queryKey: ["order-calculate", selectedPlanId] })}
        />
      )}

      <DespatchPackagingBanner canManage={canManageOrders} />

      {/* A recipe coming onto or off the menu soon: what to think about
          ordering. Shows nothing unless one is due (8 Dec 2026). */}
      <MenuChangeOrdersAdvice canLock={canManageOrders} />
      <QueuedOrdersReminder />

      <WishListToBuy />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-orange-500/10 flex items-center justify-center">
              <Building2 className="w-5 h-5 text-orange-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{pendingSuppliers.length}</p>
              <p className="text-xs text-muted-foreground">Suppliers to order from</p>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center">
              <Package className="w-5 h-5 text-blue-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{totalPendingItems}</p>
              <p className="text-xs text-muted-foreground">Items to order</p>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-green-500/10 flex items-center justify-center">
              <CheckCircle2 className="w-5 h-5 text-green-500" />
            </div>
            <div>
              <p className="text-2xl font-bold">{totalPlacedForPlan}</p>
              <p className="text-xs text-muted-foreground">Placed for this plan</p>
            </div>
          </div>
        </div>
      </div>

      {totalEstimatedCost > 0 && (
        <div className="rounded-xl border border-border bg-card/50 p-3 text-sm text-muted-foreground flex items-center gap-2">
          <ShoppingCart className="w-4 h-4" />
          Estimated total: <span className="font-semibold text-foreground">&pound;{totalEstimatedCost.toFixed(2)}</span>
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <button
          onClick={() => setViewFilter("pending")}
          className={cn(
            "px-4 py-2 rounded-lg text-sm font-medium transition-colors",
            viewFilter === "pending"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
          )}
        >
          <Filter className="w-4 h-4 inline mr-1.5" />
          To Order ({pendingSuppliers.length})
        </button>
        <button
          onClick={() => setViewFilter("placed")}
          className={cn(
            "px-4 py-2 rounded-lg text-sm font-medium transition-colors",
            viewFilter === "placed"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary text-secondary-foreground hover:bg-secondary/80"
          )}
        >
          <CheckCircle2 className="w-4 h-4 inline mr-1.5" />
          Placed for this Plan ({totalPlacedForPlan})
        </button>
        <label
          className="ml-auto flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium bg-secondary/40 hover:bg-secondary/60 cursor-pointer transition-colors"
          title="Show items that are daily stock-checked but have enough stock this round. Useful for verifying stock checks were taken."
        >
          <input
            type="checkbox"
            checked={showNonRequired}
            onChange={e => setShowNonRequired(e.target.checked)}
            className="rounded border-border"
          />
          <span>Show stocked items</span>
        </label>
        <button
          onClick={handleRecalculate}
          disabled={calcLoading}
          className="px-4 py-2 rounded-lg text-sm font-medium transition-colors bg-secondary text-secondary-foreground hover:bg-secondary/80 flex items-center gap-1.5 disabled:opacity-50"
          title="Recalculate orders using latest stock check values"
        >
          <RefreshCw className={cn("w-4 h-4", calcLoading && "animate-spin")} />
          Recalculate
        </button>
        <button
          onClick={() => setScanKanbanOpen(true)}
          className="px-4 py-2 rounded-lg text-sm font-medium transition-colors bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20 border border-amber-500/30 flex items-center gap-1.5"
          title="Scan a kanban card's QR to add it to today's order"
        >
          <ScanLine className="w-4 h-4" />
          Scan kanban
        </button>
        <button
          onClick={() => { setKanbanSearchOpen(true); setKanbanSearch(""); setSelectedKanbanIds(new Set()); setKanbanSupplierOverrides({}); }}
          className="px-4 py-2 rounded-lg text-sm font-medium transition-colors bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20 border border-amber-500/30 flex items-center gap-1.5"
        >
          <LayoutGrid className="w-4 h-4" />
          Add Kanbans
          {addedKanbanIngredientIds.size > 0 && (
            <span className="ml-1 bg-amber-500 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center font-bold">
              {addedKanbanIngredientIds.size}
            </span>
          )}
        </button>
        <button
          onClick={() => { setAddSupplierDialogOpen(true); setAddSupplierSearch(""); }}
          className="px-4 py-2 rounded-lg text-sm font-medium transition-colors bg-primary/10 text-primary hover:bg-primary/20 border border-primary/30 flex items-center gap-1.5"
          title="Manually start an order for a supplier the system didn't suggest"
        >
          <Plus className="w-4 h-4" />
          Add supplier order
        </button>
      </div>

      {calcLoading && (
        <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
          <Loader2 className="w-5 h-5 animate-spin" />
          Calculating order requirements...
        </div>
      )}

      {calcError && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-destructive flex items-center gap-2">
          <AlertCircle className="w-5 h-5" />
          {calcError instanceof Error ? calcError.message : "Failed to calculate orders"}
        </div>
      )}

      {!calcLoading && !selectedPlanId && (
        <div className="rounded-2xl border border-dashed border-border p-12 text-center">
          {activePlans.length === 0 ? (
            <>
              <ShoppingCart className="w-10 h-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium text-muted-foreground">No active production plans</p>
              <p className="text-sm text-muted-foreground mt-1">
                Activate a production plan first — orders can only be placed against active plans.
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">Select an active production plan above to calculate order requirements.</p>
          )}
        </div>
      )}

      {/* Splits saved for another supplier's order day (#248 + #328) show on
          the order lines themselves — where it was split from, and where it
          lands — and are cancellable there. The separate "Splits waiting"
          panel is gone (Graeme, 8 Dec 2026). */}

      {/* Ordered today → no automatic card today (#351/#384). Tapping a
          name is "Add supplier order" for that supplier. */}
      {viewFilter === "pending" && orderedTodayWithoutCard.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          <span>Ordered today:</span>
          {orderedTodayWithoutCard.map((s, i) => (
            <span key={s.supplierId}>
              <button
                type="button"
                onClick={() => handleAddManualSupplier({ id: s.supplierId, name: s.supplierName })}
                className="py-1 font-medium text-foreground underline underline-offset-2 hover:text-primary"
                title={`Add an order for ${s.supplierName}`}
              >
                {s.supplierName}
              </button>
              {" "}({s.orderIds.map(id => `#${id}`).join(", ")}){i < orderedTodayWithoutCard.length - 1 ? "," : ""}
            </span>
          ))}
        </div>
      )}

      {viewFilter === "pending" && !calcLoading && pendingSuppliers.length === 0 && selectedPlanId && (
        <div className="text-center py-12 text-muted-foreground">
          No pending orders. All supplier orders have been placed or no ingredients need ordering.
        </div>
      )}

      {viewFilter === "pending" && pendingSuppliers.map(so => {
        // Priced at THIS supplier (secondary price for moved-in items).
        const allLines = priceLinesFor(so.supplier.id, editableLines[so.supplier.id] || []);
        // Orderable = things that actually go onto a PO. Non-required lines
        // are hidden by default; when shown they're informational only.
        const orderableLines = allLines.filter(l => l.isKanban || l.isManual || !l.belowRequirement);
        const lines = showNonRequired ? allLines : orderableLines;
        // If the toggle is off and every line for this supplier is non-required,
        // skip the supplier card entirely — otherwise you'd see empty cards.
        // Exception: cards the operator explicitly added via "+ Add supplier
        // order" stay visible even while empty, so they can receive
        // dragged-in lines (e.g. to undo a drag that emptied a card).
        if (!showNonRequired && orderableLines.length === 0 && !kanbanOnlySupplierInfo[so.supplier.id]) return null;
        const allChecked = orderableLines.length > 0 && orderableLines.every(l => l.checked);
        const checkedCount = orderableLines.filter(l => l.checked).length;
        const nonRequiredCount = allLines.length - orderableLines.length;
        const expanded = expandedSuppliers.has(so.supplier.id);
        const cost = estimatedCost(orderableLines);
        const reopenedPOId = reopenedPlacedOrders[so.supplier.id]?.id;
        const isReopened = !!reopenedPOId;

        // Minimum order value (Graeme, 2026-10-01). Below it → amber notice
        // plus suggestions to move items across; at/above it → unchanged.
        const minimumOrderValue = supplierDirectory.get(so.supplier.id)?.minimumOrderValue ?? null;
        const minimumState = hasMinimum(minimumOrderValue)
          ? (() => {
              const v = orderValueAtSupplier(orderableLines, so.supplier.id, pricingById);
              return { minimum: minimumOrderValue, value: v, plan: suggestTopUps(so.supplier.id, topUpCards, pricingById) };
            })()
          : null;
        const unconfirmedPriceIds = new Set(minimumState?.value.unconfirmedIngredientIds ?? []);

        // Pre-filled order message links. Email is available on EVERY order
        // with items — a supplier without a saved address opens a blank-To
        // compose with the order text ready, so the operator can look the
        // address up and send rather than being stuck (supplies-only
        // suppliers were the usual victims). WhatsApp-to-number still needs
        // the number saved.
        const orderDeliveryText = formatDeliveryDate(getDeliveryDateForSupplier(so.supplier.id));
        // Set on the supplier's record: the top button is Email order, not
        // the website, and it's the only Email order button on the card.
        const ordersByEmail = supplierDirectory.get(so.supplier.id)?.orderByEmail === true;
        const links = orderableLines.length > 0
          ? orderMessageLinks(so.supplier, orderableLines, orderDeliveryText, messageExtras(so.supplier.id))
          : null;
        const emailHref = links?.email ?? null;
        const whatsAppHref = links?.whatsApp ?? null;
        const whatsAppShareHref = links?.whatsAppShare ?? null;

        return (
          <DroppableSupplierCard key={so.supplier.id} supplierId={so.supplier.id} className={cn(
            "rounded-xl border bg-card overflow-hidden transition-colors scroll-mt-4",
            isReopened ? "border-amber-500 ring-2 ring-amber-500/40" : "border-border"
          )}>
            <button
              onClick={() => toggleSupplier(so.supplier.id)}
              className="w-full flex flex-wrap items-center justify-between gap-x-3 gap-y-2 p-4 hover:bg-secondary/30 transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
                  <Building2 className="w-5 h-5 text-primary" />
                </div>
                <div className="text-left">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold break-words min-w-0">{so.supplier.name}</h3>
                    <OrderTotalPill total={cost} />
                    {isReopened && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                        <RefreshCw className="w-2.5 h-2.5" />
                        Editing placed order #{reopenedPOId} (due {orderDueText(reopenedPlacedOrders[so.supplier.id]?.expectedDeliveryDate)})
                      </span>
                    )}
                    {!isReopened && separateOrderSuppliers.has(so.supplier.id) && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-sky-500/15 text-sky-700 dark:text-sky-400 border border-sky-500/30">
                        <Plus className="w-2.5 h-2.5" />
                        New separate order
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {orderableLines.length} item{orderableLines.length !== 1 ? "s" : ""} &middot;
                    {checkedCount}/{orderableLines.length} checked
                    {showNonRequired && nonRequiredCount > 0 && (
                      <> &middot; {nonRequiredCount} stocked</>
                    )}
                    {minimumState && (
                      <> &middot; {minimumState.plan.gap > 0
                        ? <span className="text-amber-700 dark:text-amber-400 font-medium">under &pound;{minimumState.minimum.toFixed(2)} min</span>
                        : <span className="text-green-700 dark:text-green-400">&pound;{minimumState.minimum.toFixed(2)} min met</span>}</>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                    <Truck className="w-3 h-3 inline shrink-0" />
                    Est. delivery: {orderDeliveryText}
                  </p>
                  <SupplierCutoffBadge
                    info={cutoffInfoFor(so.supplier.id, so.supplier)}
                    deliveryText={orderDeliveryText}
                    ordered={isReopened}
                  />
                  {/* Connected Inventory top-ups on this card: one small
                      button that says why they were added (9 Dec 2026). */}
                  {orderableLines.some(l => l.connectedInventory) && (
                    <div className="mt-1.5">
                      <WhatsThis
                        explainer="connected-inventory"
                        label="Why have these been added?"
                        itemsTitle={`Topped up on this ${so.supplier.name} order`}
                        items={orderableLines.filter(l => l.connectedInventory).map(l => l.ingredientName)}
                      />
                    </div>
                  )}
                  {/* An open PO past its edit cutoff can't take these items —
                      say so plainly, or the team thinks the system forgot
                      about the order that's already on its way. */}
                  {!isReopened && separateOrderSuppliers.has(so.supplier.id) && (
                    <p className="text-xs text-sky-700 dark:text-sky-400 mt-0.5">
                      {openOrdersForSupplier(placedOrders, so.supplier.id, selectedPlanId)
                        .map(o => `Order #${o.id} (due ${orderDueText(o.expectedDeliveryDate)})`)
                        .join(", ") || "The placed order"} stays as it is — this is a second order with its own delivery date.
                    </p>
                  )}
                  {!isReopened && !separateOrderSuppliers.has(so.supplier.id) && !so.supplier.lockedOpenPo
                    && placedSupplierIds.has(so.supplier.id) && queuedKanbanSupplierIds.has(so.supplier.id) && (
                    <p className="text-xs text-sky-700 dark:text-sky-400 mt-0.5">
                      {(() => {
                        const ids = openOrdersForSupplier(placedOrders, so.supplier.id, selectedPlanId).map(o => `#${o.id}`);
                        const which = ids.length > 1 ? `orders ${ids.join(" and ")} were` : ids.length ? `order ${ids[0]} was` : "the order was";
                        return `Kanbans pulled after ${which} placed — they stay here until ordered or removed. Placing this makes a new order.`;
                      })()}
                    </p>
                  )}
                  {so.supplier.lockedOpenPo && !isReopened && !separateOrderSuppliers.has(so.supplier.id) && (
                    <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">
                      Order #{so.supplier.lockedOpenPo.id} (due {so.supplier.lockedOpenPo.expectedDeliveryDate}) is past
                      its {so.supplier.leadTimeDays ?? 1}-day cutoff — this is a new, separate order.
                    </p>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 ml-auto">
                {/* A clear button, not a grey icon (Graeme, 2026-10-01).
                    Green OUTLINE so it can't be mistaken for the solid-green
                    "Mark as Placed" action. */}
                {ordersByEmail && emailHref && (
                  <a
                    href={emailHref}
                    onClick={e => e.stopPropagation()}
                    className="min-h-[44px] px-4 inline-flex items-center gap-2 rounded-lg border-2 border-primary bg-primary/10 text-green-800 dark:text-green-300 text-sm font-semibold hover:bg-primary/20 transition-colors"
                    title={so.supplier.email ? `Draft an order email to ${so.supplier.email}` : "No email saved for this supplier: opens a blank email with the order text"}
                  >
                    <Mail className="w-4 h-4 shrink-0" />
                    {so.supplier.email ? "Email order" : "Email order (no address)"}
                  </a>
                )}
                {so.supplier.website && !ordersByEmail && (
                  <a
                    href={so.supplier.website}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={e => e.stopPropagation()}
                    className="min-h-[44px] px-4 inline-flex items-center gap-2 rounded-lg border-2 border-primary bg-primary/10 text-green-800 dark:text-green-300 text-sm font-semibold hover:bg-primary/20 transition-colors"
                    title={`Open ${so.supplier.name}'s website in a new tab`}
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    Supplier website
                  </a>
                )}
                {!isReopened && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setDismissConfirm({ supplierId: so.supplier.id, supplierName: so.supplier.name }); }}
                    className="p-2 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                    title="Dismiss this draft order — we're not ordering from this supplier today"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
                {expanded ? <ChevronUp className="w-5 h-5 text-muted-foreground" /> : <ChevronDown className="w-5 h-5 text-muted-foreground" />}
              </div>
            </button>
            <SupplierSopBanner supplierId={so.supplier.id} supplierName={so.supplier.name} />

            {minimumState && minimumState.plan.gap > 0 && orderableLines.length > 0 && (
              <MinimumOrderNotice
                supplierName={so.supplier.name}
                minimum={minimumState.minimum}
                value={minimumState.value.value}
                unconfirmedCount={minimumState.value.unconfirmedIngredientIds.length}
                plan={minimumState.plan}
                onMove={sug => moveForMinimum(sug, so.supplier.id, so.supplier.name)}
              />
            )}

            {expanded && (
              <div className="border-t border-border">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-secondary/30">
                        <th className="p-1 w-8"></th>
                        <th className="p-3 text-left w-10"></th>
                        <th className="p-3 text-left font-medium text-muted-foreground">Ingredient</th>
                        <th className="p-3 text-right font-medium text-muted-foreground">In Stock</th>
                        <th className="p-3 text-right font-semibold text-green-600 dark:text-green-400">Order Quantity</th>
                        <th className="p-3 text-center font-medium text-muted-foreground">Packs</th>
                        <th className="p-3 text-right font-medium text-muted-foreground">Pack Size</th>
                        <th className="p-3 text-right font-medium text-muted-foreground">Surplus</th>
                        <th className="p-3 text-right font-medium text-muted-foreground">Required</th>
                        {lines.some(l => l.costPerPack > 0) && (
                          <th className="p-3 text-right font-medium text-muted-foreground">Line Total</th>
                        )}
                        <th className="p-3 w-10"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* Items you'd find with the same search on the
                          supplier's website sit next to each other — red,
                          white and spring onions in a row (Graeme,
                          2026-10-01). No "Search:" heading or icon and no
                          search box in the orders (Graeme, 2026-10-10: just
                          the grouping). Pulled kanbans / manual / misc adds
                          keep their added-at-the-bottom order. */}
                      {orderForSupplierSearch(
                        lines,
                        l => l.ingredientName || l.description || "",
                        l => !!(l.isKanban || l.isManual || l.isMisc),
                      ).map(({ item: line }) => {
                        // Find the real index in the full allLines array so
                        // toggleLineCheck/updatePacks/updateStock continue to
                        // mutate the correct row when the view is filtered.
                        const idx = allLines.findIndex(l => l.ingredientId === line.ingredientId);
                        const isNonOrderable = !!line.belowRequirement && !line.isKanban && !line.isManual;
                        return (
                        <Fragment key={line.ingredientId}>
                        <DraggableLineRow
                          dragId={`line-${so.supplier.id}-${line.ingredientId}`}
                          dragDisabled={isNonOrderable}
                          className={cn(
                            "border-b border-border/50 transition-colors",
                            isNonOrderable ? "opacity-60 bg-secondary/10" :
                            line.checked ? "bg-green-500/5" : "hover:bg-secondary/20"
                          )}
                        >
                          {/* A big tick, and the whole cell around it taps too
                              (Graeme, 13 Nov 2026: the little circle was hard to hit). */}
                          <td
                            className={cn("p-1.5 w-14", !isNonOrderable && "cursor-pointer")}
                            onClick={(e) => { if (e.target === e.currentTarget && !isNonOrderable) toggleLineCheck(so.supplier.id, idx); }}
                          >
                            <Checkbox
                              checked={line.checked}
                              onCheckedChange={() => toggleLineCheck(so.supplier.id, idx)}
                              disabled={isNonOrderable}
                              aria-label={`Tick ${line.ingredientName ?? "this line"}`}
                              className="h-10 w-10 rounded-full border-2 [&_svg]:h-6 [&_svg]:w-6"
                            />
                          </td>
                          <td className="p-3">
                            <div className="font-medium">
                              {line.orderingUrl ? (
                                <a href={line.orderingUrl} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-1">
                                  {line.ingredientName}
                                  <ExternalLink className="w-3 h-3 flex-shrink-0" />
                                </a>
                              ) : line.ingredientName}
                            </div>
                            {line.supplierPartNumber && (
                              <div className="text-xs text-muted-foreground">#{line.supplierPartNumber}</div>
                            )}
                            {line.isKanban && (
                              <span className="flex flex-wrap items-center gap-2 mt-0.5">
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-amber-500/10 text-amber-600">
                                  Kanban
                                </span>
                                {/* "If it's out of stock, can I wait?" (Graeme, 2026-11-19) */}
                                {line.stockLeft && (
                                  <span
                                    title={line.stockLeft.basis === "usage"
                                      ? "From the stock left and what's been used a day over the last 3 months"
                                      : "From the stock left and how fast deliveries have been used over the last 3 months"}
                                    className={cn(
                                      "inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap",
                                      line.stockLeft.days < 7 ? "bg-red-500/15 text-red-700 dark:text-red-300"
                                        : line.stockLeft.days < 14 ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                        : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
                                    )}>
                                    {line.stockLeft.label}
                                  </span>
                                )}
                                {line.stockLeft?.orderBy && line.stockLeft.urgency !== "today" && (
                                  <span className={cn(
                                    "text-xs font-semibold whitespace-nowrap",
                                    line.stockLeft.urgency === "last_chance" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground",
                                  )}>
                                    Order by {format(parseISO(line.stockLeft.orderBy), "EEE d MMM")}
                                    {line.stockLeft.urgency === "last_chance" ? " — last chance to put it off" : ""}
                                  </span>
                                )}
                                {line.stockLeft && (line.stockLeft.urgency === "today" || line.stockLeft.urgency === "now") ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/15 text-red-700 dark:text-red-300 text-xs font-bold whitespace-nowrap">
                                    <AlertTriangle className="w-3.5 h-3.5" />
                                    {line.stockLeft.urgency === "today" ? "Order today — too close to put off" : "Order today — it may run out first"}
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => void snoozeKanbans([line.ingredientId])}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-border bg-background text-xs font-semibold text-foreground hover:bg-secondary transition-colors whitespace-nowrap"
                                    title="Keep it pulled — it comes back tomorrow, every day until it's ordered"
                                  >
                                    <Clock className="w-3.5 h-3.5" /> Not today
                                  </button>
                                )}
                              </span>
                            )}
                            {(line.splitsIn ?? []).map(sp => (
                              <span key={`in-${sp.id}`} className="flex flex-wrap items-center gap-1.5 mt-1">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-sky-500/15 text-sky-700 dark:text-sky-300">
                                  <Scissors className="w-3 h-3" /> {sp.label} — {sp.packs} {packNoun(line.unit, sp.packs, line.packName)}
                                </span>
                                <button
                                  type="button"
                                  disabled={cancelSplit.isPending}
                                  onClick={() => {
                                    if (window.confirm(`Cancel this split? ${sp.packs} ${packNoun(line.unit, sp.packs, line.packName)} of ${line.ingredientName} won't be ordered from ${so.supplier.name}.`)) cancelSplit.mutate(sp.id);
                                  }}
                                  className="text-xs font-medium underline underline-offset-2 text-muted-foreground hover:text-destructive"
                                >
                                  Cancel split
                                </button>
                              </span>
                            ))}
                            {(line.testProduction ?? []).map(tp => (
                              <span key={`test-${tp.productionDate}`} className="flex flex-wrap items-center gap-1.5 mt-1">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-violet-500/15 text-violet-700 dark:text-violet-300">
                                  <FlaskConical className="w-3 h-3" /> Test production {format(parseISO(tp.productionDate), "EEE d MMM")} — {tp.packs} {packNoun(line.unit, tp.packs, line.packName)}
                                </span>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await clearIngredientMark(tp.productionDate, line.ingredientId);
                                      refreshCalc();
                                      queryClient.invalidateQueries({ queryKey: OUTSTANDING_KEY });
                                    } catch (err) {
                                      toast({ title: "Couldn't take it off", description: err instanceof Error ? err.message : "Try again", variant: "destructive" });
                                    }
                                  }}
                                  className="text-xs font-medium underline underline-offset-2 text-muted-foreground hover:text-foreground"
                                >
                                  Not today
                                </button>
                              </span>
                            ))}
                            {line.connectedInventory && (
                              <span
                                className={cn(
                                  "mt-1 flex w-fit items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold",
                                  line.connectedInventory.onHandUnits == null
                                    ? "bg-destructive/10 text-destructive"
                                    : "bg-sky-500/15 text-sky-700 dark:text-sky-300",
                                )}
                                title="Connected Inventory — topped up to the most we hold, in whole cases"
                              >
                                <Refrigerator className="w-3 h-3" /> {connectedInventoryLabel(line.connectedInventory)}
                              </span>
                            )}
                            {line.standingOrder && (
                              <StandingOrderChip
                                ingredientId={line.ingredientId}
                                ingredientName={line.ingredientName}
                                label={line.standingOrder.label}
                                packs={line.standingOrder.packs}
                                unit={line.unit}
                                packName={line.packName}
                                onSkipped={refreshCalc}
                              />
                            )}
                            {(line.splitsAway ?? []).map(sp => (
                              <span key={`away-${sp.id}`} className="flex items-center gap-1 mt-1 text-xs font-medium text-sky-700 dark:text-sky-300">
                                <Scissors className="w-3 h-3" />
                                {sp.packs} {packNoun(line.unit, sp.packs, line.packName)} split to {sp.targetSupplierName}, {splitDateLabel(sp.targetOrderDate)}
                                {sp.status === "placed" ? " (ordered)" : ""}
                                {sp.status === "pending" && (
                                  <button
                                    type="button"
                                    disabled={cancelSplit.isPending}
                                    onClick={() => {
                                      if (window.confirm(`Cancel this split? ${sp.packs} ${packNoun(line.unit, sp.packs, line.packName)} of ${line.ingredientName} won't be ordered from ${sp.targetSupplierName}.`)) cancelSplit.mutate(sp.id);
                                    }}
                                    className="ml-1 underline underline-offset-2 text-muted-foreground hover:text-destructive"
                                  >
                                    Cancel split
                                  </button>
                                )}
                              </span>
                            ))}
                            {unconfirmedPriceIds.has(line.ingredientId) && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-amber-500/10 text-amber-700 dark:text-amber-400 mt-0.5 ml-1"
                                title={`No ${so.supplier.name} price saved for this item — priced at its usual supplier's price. Add it on the ingredient (Price at secondary supplier).`}
                              >
                                Price not confirmed
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-right">
                            <div className="flex flex-col items-end gap-0.5">
                              {/* Same two-step entry as every prep screen (Graeme,
                                  19 Oct 2026): the unit, then one number. Not-counted
                                  kanban items and expected figures show no number
                                  on the button — it would read as a count. */}
                              {/* Kanban items nobody stock-checks get no button at
                                  all — the card drives the order (#336). */}
                              {showsStockCheckButton(line) && (
                                <StockCheckTrigger
                                  compact
                                  recordedLabel={stockBoxStartsBlank(line) ? null : `${formatCount(line.editedStock)} ${line.unit}`}
                                  onClick={() => setStockDialog({ supplierId: so.supplier.id, idx, line })}
                                />
                              )}
                              {(line.stockBasis === "last-check" || line.stockBasis === "expected") && line.expectedStock && !line.stockDirty ? (
                                <OrderLastCheck
                                  expected={line.expectedStock}
                                  unit={line.nativeUnit ?? line.unit}
                                  orderingFromIt={line.stockBasis === "last-check"}
                                />
                              ) : !showsStockCheckButton(line) && !line.stockDirty ? (
                                <span
                                  className="text-[10px] text-muted-foreground"
                                  title={line.isKanban
                                    ? "Kanban item: no stock check needed. The kanban card drives the order. To count it, tick Requires Stock Check on the ingredient."
                                    : "Standing weekly order: no stock check needed. It comes up on its day whatever the stock. To count it, tick Requires Stock Check on the ingredient."}
                                >
                                  {line.isKanban ? "Kanban" : "Weekly order"} — no stock check needed
                                </span>
                              ) : line.lastStockCheckAt ? (() => {
                                const d = new Date(line.lastStockCheckAt);
                                const now = new Date();
                                const isToday = d.toDateString() === now.toDateString();
                                const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
                                const isYesterday = d.toDateString() === yesterday.toDateString();
                                const timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                                const label = isToday ? `Today ${timeStr}` : isYesterday ? `Yesterday ${timeStr}` : `${d.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit" })} ${timeStr}`;
                                return (
                                  <span className={cn("text-[10px] flex items-center gap-0.5", isToday ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400")}>
                                    <Clock className="w-2.5 h-2.5" />
                                    {label}
                                    {line.expectedAtLastCount != null && !line.stockDirty && (
                                      <span
                                        className="text-muted-foreground ml-1"
                                        title="What the app expected when this count was made (last count + deliveries − usage). The order uses your count."
                                      >
                                        · {expectedAtCountLabel(line.expectedAtLastCount)}
                                      </span>
                                    )}
                                  </span>
                                );
                              })() : (
                                <span className="text-[10px] text-red-500 flex items-center gap-0.5">
                                  <AlertCircle className="w-2.5 h-2.5" />
                                  No stock check
                                </span>
                              )}
                              {(line.inboundQty ?? 0) > 0 && (
                                <span
                                  className="text-[10px] text-sky-600 dark:text-sky-400 flex items-center gap-0.5"
                                  title={"Already on order — deducted from the suggested quantity.\n" + (line.inboundDeliveries ?? [])
                                    .map(d => `${inboundQtyLabel(d.qty, d.unit, line.packWeight)} — ${d.date ? new Date(d.date + "T00:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "2-digit" }) : "date TBC"} (PO #${d.poId})`)
                                    .join("\n")}
                                >
                                  <Truck className="w-2.5 h-2.5" />
                                  {(() => {
                                    const first = (line.inboundDeliveries ?? [])[0];
                                    const dateLabel = first?.date
                                      ? (() => {
                                          const d = new Date(first.date + "T00:00:00");
                                          const today = new Date(); today.setHours(0, 0, 0, 0);
                                          const diff = Math.round((d.getTime() - today.getTime()) / 86_400_000);
                                          if (diff === 0) return "today";
                                          if (diff === 1) return "tomorrow";
                                          return d.toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "2-digit" });
                                        })()
                                      : "date TBC";
                                    return `+${inboundQtyLabel(line.inboundQty ?? 0, line.unit, line.packWeight)} due ${dateLabel}`;
                                  })()}
                                </span>
                              )}
                              {(line.prepOutstandingQty ?? 0) > 0 && (
                                <span
                                  className="text-[10px] text-amber-600 dark:text-amber-400 flex items-center gap-0.5"
                                  title={`Today's prep uses ${line.prepOutstandingQty} ${line.unit} of this that was still on the shelf when it was counted — whether it's been prepped since or is still to do — so it's taken off the count and the suggestion covers it.`}
                                >
                                  <Clock className="w-2.5 h-2.5" />
                                  {`−${line.prepOutstandingQty} ${line.unit} for today's prep (since the count)`}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-3 text-right tabular-nums font-bold text-lg text-green-600 dark:text-green-400">
                            {(() => {
                              const qty = orderQtyDisplay(line);
                              return (
                                <>
                                  {qty.primary}
                                  {qty.detail && (
                                    <span className="block text-xs font-medium text-muted-foreground">{qty.detail}</span>
                                  )}
                                  {line.palletSizeMissing && !line.isMisc && (
                                    <a
                                      href={`${BASE}/inventory?tab=ingredients&edit=${line.ingredientId}`}
                                      className="mt-1 flex items-start justify-end gap-1 text-xs font-medium text-amber-700 dark:text-amber-400 underline underline-offset-2 text-right"
                                      title="Ordering by the pallet needs the number of packs on a pallet. Until it's set, each pallet orders just one pack."
                                    >
                                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-px" />
                                      Pallet size not set — set packs per pallet on the item
                                    </a>
                                  )}
                                </>
                              );
                            })()}
                          </td>
                          <td className="p-3 text-center">
                            <input
                              type="number"
                              min={0}
                              value={line.editedPacks === 0 ? "" : line.editedPacks}
                              onChange={e => updatePacks(so.supplier.id, idx, e.target.value === "" ? 0 : parseInt(e.target.value) || 0)}
                              onFocus={e => e.currentTarget.select()}
                              disabled={isNonOrderable}
                              placeholder="0"
                              className="w-16 h-8 rounded border border-border bg-background text-center text-sm tabular-nums disabled:opacity-40"
                            />
                            {line.orderInPallets && (line.palletSize ?? 0) > 0 && (
                              <span className="block text-[11px] text-muted-foreground mt-0.5">{line.palletSize} per pallet</span>
                            )}
                          </td>
                          <td className="p-3 text-right tabular-nums">
                            {packSizeLabel(line)}
                          </td>
                          <td
                            className="p-3 text-right tabular-nums"
                            title={!line.isMisc && line.surplusExplanation
                              ? line.surplusFromDeliveryDay && !(line.extraCoverQty ?? 0)
                                ? `${line.surplusExplanation} — set per delivery day on this ingredient (normally ${line.surplusBasePercent ?? 10}%)`
                                : line.surplusExplanation
                              : undefined}
                          >
                            {line.isMisc ? "—"
                              : line.stockInPacks && line.packWeight > 0
                              ? `${Math.ceil(line.surplusTarget / line.packWeight)} ${packNoun(line.unit, Math.ceil(line.surplusTarget / line.packWeight), line.packName)}`
                              : `${line.surplusTarget.toLocaleString()} ${line.unit}`}
                            {/* Which surplus applied and why — always shown
                                when the delivery day chose it. */}
                            {!line.isMisc && (line.surplusFromDeliveryDay || (line.extraCoverQty ?? 0) > 0) && line.surplusExplanation && (
                              <span className="block text-[11px] font-medium text-primary mt-0.5 whitespace-nowrap">
                                {line.surplusExplanation}
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-right tabular-nums">
                            {line.isMisc ? "—"
                              : line.stockInPacks && line.packWeight > 0
                              ? `${Math.ceil(line.totalRequired / line.packWeight)} ${packNoun(line.unit, Math.ceil(line.totalRequired / line.packWeight), line.packName)}`
                              : `${line.totalRequired.toLocaleString()} ${line.unit}`}
                          </td>
                          {lines.some(l => l.costPerPack > 0) && (
                            <td className="p-3 text-right tabular-nums">
                              {line.costPerPack > 0 ? `\u00A3${lineTotal(line).toFixed(2)}` : "-"}
                              {/* Cost per kilo (or per native unit) \u2014 the number
                                  compared against other suppliers' sites when
                                  deciding where to order (Graeme, 2026-08-27). */}
                              {costPerUnitLabel(line) && (
                                <span className="block text-xs text-muted-foreground">{costPerUnitLabel(line)}</span>
                              )}
                              {palletPriceLabel(line) && (
                                <span className="block text-xs text-muted-foreground">{palletPriceLabel(line)}</span>
                              )}
                              {!line.isMisc && line.ingredientId > 0 && (
                                <PackPriceEditor
                                  ingredientId={line.ingredientId}
                                  supplierId={so.supplier.id}
                                  costPerPack={line.costPerPack}
                                  perLabel={line.packWeight > 0 ? `${packNoun("packs", 1, line.packName)} of ${line.packWeight} ${line.unit}` : (line.unit || "unit")}
                                  onSaved={(price) => updateLinePrice(so.supplier.id, idx, price)}
                                />
                              )}
                            </td>
                          )}
                          <td className="p-3 text-right whitespace-nowrap">
                            {!line.isMisc && line.ingredientId > 0 && !isNonOrderable && line.editedPacks > 0 && (
                              <button
                                type="button"
                                onClick={() => setSplitDialog({ supplierId: so.supplier.id, supplierName: so.supplier.name, line })}
                                className="p-1.5 rounded text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                                title={`Split ${line.ingredientName} with another supplier`}
                                aria-label={`Split ${line.ingredientName} with another supplier`}
                              >
                                <Scissors className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => removeLine(so.supplier.id, line.ingredientId)}
                              className="p-1.5 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                              title={`Remove ${line.ingredientName} from this order`}
                              aria-label={`Remove ${line.ingredientName}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </DraggableLineRow>
                        </Fragment>
                        );
                      })}
                      <tr className="bg-secondary/5">
                        <td colSpan={lines.some(l => l.costPerPack > 0) ? 11 : 10} className="p-2">
                          <button
                            type="button"
                            onClick={() => { setAddItemDialog({ supplierId: so.supplier.id, supplierName: so.supplier.name }); }}
                            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm text-muted-foreground hover:text-foreground hover:bg-secondary/60 border border-dashed border-border hover:border-primary/40 transition-colors"
                          >
                            <Plus className="w-4 h-4" />
                            Add item to this order
                          </button>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* The order's total, big, under its lines — checked while
                    ordering, before Mark as Placed (Graeme, 20 Nov 2026). */}
                <OrderTotalBar lines={orderableLines} />

                <div className="px-4 py-3 border-t border-border bg-secondary/5 flex items-center gap-3 flex-wrap">
                  <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Calendar className="w-3.5 h-3.5" />
                    <span>Delivery date:</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        const current = getDeliveryDateForSupplier(so.supplier.id);
                        const prev = nextBusinessDay(current, -1);
                        const today = new Date();
                        today.setHours(0, 0, 0, 0);
                        if (prev >= today) {
                          changeDeliveryDate(so.supplier.id, prev);
                        }
                      }}
                      className="p-1 rounded hover:bg-secondary transition-colors"
                      title="Previous business day"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <input
                      type="date"
                      value={toISODate(getDeliveryDateForSupplier(so.supplier.id))}
                      min={toISODate(new Date())}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val) {
                          const parts = val.split("-").map(Number);
                          let chosen = new Date(parts[0], parts[1] - 1, parts[2]);
                          const today = new Date();
                          today.setHours(0, 0, 0, 0);
                          if (chosen < today) return;
                          if (chosen.getDay() === 0 || chosen.getDay() === 6) {
                            chosen = nextBusinessDay(chosen, 1);
                          }
                          changeDeliveryDate(so.supplier.id, chosen);
                        }
                      }}
                      className="px-2 py-1 text-sm border border-border rounded-md bg-background w-[140px]"
                    />
                    <button
                      onClick={() => {
                        const current = getDeliveryDateForSupplier(so.supplier.id);
                        const nxt = nextBusinessDay(current, 1);
                        changeDeliveryDate(so.supplier.id, nxt);
                      }}
                      className="p-1 rounded hover:bg-secondary transition-colors"
                      title="Next business day"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {formatDeliveryDate(getDeliveryDateForSupplier(so.supplier.id))}
                  </span>
                </div>

                {/* Wraps when the card is narrow: on a phone the buttons
                    were one long row that the card clipped, hiding Mark as
                    Placed / Update & Save (Graeme, 16 Oct 2026). */}
                <div className="p-4 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-secondary/10">
                  <div className="text-sm text-muted-foreground">
                    {checkedCount === orderableLines.length && orderableLines.length > 0 ? (
                      <span className="text-green-600 font-medium flex items-center gap-1">
                        <Check className="w-4 h-4" /> All items checked
                      </span>
                    ) : (
                      <span>{checkedCount} of {orderableLines.length} items checked</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
                    <button
                      type="button"
                      onClick={() => setNotesFor({ id: so.supplier.id, name: so.supplier.name, notes: supplierDirectory.get(so.supplier.id)?.notes ?? null })}
                      className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 border border-border hover:bg-secondary text-foreground"
                    >
                      <StickyNote className="w-4 h-4" />
                      Supplier notes
                    </button>
                    <SupplierSopAddButton supplierId={so.supplier.id} supplierName={so.supplier.name} />
                    {isReopened && canManageOrders && reopenedPOId && (
                      <button
                        onClick={() => setDeleteOrderConfirm({ poId: reopenedPOId, supplierId: so.supplier.id, supplierName: so.supplier.name })}
                        className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-medium transition-colors border border-destructive/40 text-destructive hover:bg-destructive/10 flex items-center gap-1.5"
                        title="Delete this placed order — for orders placed by mistake (manager / admin only)"
                      >
                        <Trash2 className="w-4 h-4" />
                        Delete order
                      </button>
                    )}
                    {orderableLines.length > 0 && (
                      <button
                        type="button"
                        onClick={() => copyOrderText(so.supplier.id, so.supplier.name, orderableLines, orderDeliveryText)}
                        className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 border border-border hover:bg-secondary text-foreground"
                        title="Copy the order text — paste it into any email or message"
                      >
                        {copiedOrderSupplierId === so.supplier.id ? (
                          <>
                            <Check className="w-4 h-4 text-green-600" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-4 h-4" />
                            Copy order
                          </>
                        )}
                      </button>
                    )}
                    {emailHref && !ordersByEmail && (
                      <a
                        href={emailHref}
                        className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 border border-border hover:bg-secondary text-foreground"
                        title={so.supplier.email
                          ? `Draft an order email to ${so.supplier.email}`
                          : "No email saved for this supplier — opens a blank email with the order text so you can add the address"}
                      >
                        <Mail className="w-4 h-4" />
                        {so.supplier.email ? "Email order" : "Email order (no address)"}
                      </a>
                    )}
                    {whatsAppHref && (
                      <a
                        href={whatsAppHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 border border-green-600/40 text-green-700 dark:text-green-400 hover:bg-green-600/10"
                        title={`Draft a WhatsApp order to ${so.supplier.orderingPhone}`}
                      >
                        <MessageCircle className="w-4 h-4" />
                        WhatsApp
                      </a>
                    )}
                    {whatsAppShareHref && (
                      <a
                        href={whatsAppShareHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 border border-green-600/40 text-green-700 dark:text-green-400 hover:bg-green-600/10"
                        title="Opens WhatsApp — pick the group (or any chat) to send the order to"
                      >
                        <Users className="w-4 h-4" />
                        WhatsApp group
                      </a>
                    )}
                    {(emailHref || whatsAppShareHref) && (
                      <Link
                        href="/inventory/tools/order-email-template"
                        className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-2 text-muted-foreground underline underline-offset-2 hover:text-foreground"
                        title="Change the wording of the email and WhatsApp orders"
                      >
                        <Pencil className="w-4 h-4" />
                        Order wording
                      </Link>
                    )}
                    <button
                      onClick={() => handlePlaceOrder(so.supplier.id, so.supplier.name)}
                      disabled={!allChecked || placeMutation.isPending}
                      className={cn(
                        "w-full sm:w-auto justify-center min-h-[48px] sm:min-h-[44px] px-4 py-2 rounded-lg text-base sm:text-sm font-semibold sm:font-medium transition-colors flex items-center gap-2",
                        allChecked
                          ? "bg-green-600 text-white hover:bg-green-700"
                          : "bg-secondary text-muted-foreground cursor-not-allowed"
                      )}
                    >
                      {placeMutation.isPending ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Truck className="w-4 h-4" />
                      )}
                      {/* "Save", not "Resend": it only updates the order in the
                          planner — nothing goes to the supplier — and "Resend"
                          read as ordering again (Graeme, 3 Dec 2026). */}
                      {isReopened ? "Update & Save" : "Mark as Placed"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </DroppableSupplierCard>
        );
      })}

      {viewFilter === "pending" && dismissedPendingSuppliers.length > 0 && (
        <div className="text-center text-sm text-muted-foreground bg-secondary/20 border border-dashed border-border rounded-xl py-3 px-4">
          <span className="font-medium">{dismissedPendingSuppliers.length}</span> dismissed{" "}
          {dismissedPendingSuppliers.length === 1 ? "order" : "orders"}:
          {" "}
          {dismissedPendingSuppliers.map((s, i) => (
            <span key={s.supplier.id}>
              {i > 0 && ", "}
              <button
                onClick={() => restoreSupplier(s.supplier.id)}
                className="text-primary hover:underline font-medium"
              >
                {s.supplier.name}
              </button>
            </span>
          ))}
          <span className="mx-1">·</span>
          <button
            onClick={() => { dismissedSupplierIds.forEach(id => restoreSupplier(id)); }}
            className="text-primary hover:underline"
          >
            Restore all
          </button>
        </div>
      )}

      {viewFilter === "placed" && (
        <div className="space-y-4">
          {placedForPlan.length === 0 && (
            <div className="text-center py-12 text-muted-foreground">
              No orders placed for this production plan yet.
            </div>
          )}
          {placedForPlan.map(order => {
            // Keyed by ORDER: with two orders from one supplier, editing one
            // mustn't show the other as "being edited" (#194).
            const editState = placedOrderEditState(order, reopenedPlacedOrders, separateOrderSuppliers);
            return (
            <div key={order.id} className="rounded-xl border border-green-500/30 bg-green-500/5 overflow-hidden">
              <div className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-lg bg-green-500/10 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-5 h-5 text-green-600" />
                  </div>
                  <div>
                    <h3 className="font-semibold">{order.supplierName}</h3>
                    <p className="text-xs text-muted-foreground">
                      Placed at {order.placedAt ? new Date(order.placedAt).toLocaleTimeString() : "—"}
                      &middot; {order.lines.length} item{order.lines.length !== 1 ? "s" : ""}
                      &middot; Order #{order.id}
                    </p>
                    <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                      <Truck className="w-3 h-3 inline shrink-0" />
                      {order.noDelivery ? "No delivery — a collection, so it won't go to Deliveries" : <>Due {orderDueText(order.expectedDeliveryDate)}</>}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
                  <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-green-500/20 text-green-700">
                    Placed
                  </span>
                  <button
                    type="button"
                    onClick={() => handleEditPlacedOrder(order)}
                    disabled={editState !== "free"}
                    className="min-h-[44px] px-3 py-1.5 rounded-lg text-sm sm:text-xs font-medium transition-colors border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5"
                    title={editState === "editing"
                      ? "Already being edited in the To Order tab"
                      : editState === "supplier-busy"
                        ? "Another order for this supplier is open on the To Order tab — finish that first"
                        : "Reopen this order so you can add or change items, then save it"}
                  >
                    <RefreshCw className="w-3 h-3" />
                    {editState === "editing" ? "Being edited…" : "Edit order"}
                  </button>
                  {/* A second order from the same supplier, delivered on its
                      own day (fix-queue #194). This order is left alone. */}
                  <button
                    type="button"
                    onClick={() => handleStartSeparateOrder(order)}
                    disabled={editState !== "free"}
                    className="min-h-[44px] px-3 py-1.5 rounded-lg text-sm sm:text-xs font-medium transition-colors border border-border hover:bg-secondary disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5"
                    title={editState === "free"
                      ? "Start a new order for this supplier with its own delivery date — this order stays as it is"
                      : "An order for this supplier is already open on the To Order tab"}
                  >
                    <Plus className="w-3 h-3" />
                    New separate order
                  </button>
                </div>
              </div>

              <div className="border-t border-green-500/20">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-green-500/10 bg-green-500/5">
                      <th className="p-3 text-left font-medium text-muted-foreground">Ingredient</th>
                      <th className="p-3 text-right font-medium text-muted-foreground">Qty Ordered</th>
                      <th className="p-3 text-right font-medium text-muted-foreground">Unit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {order.lines.map(line => (
                      <tr key={line.id} className="border-b border-green-500/10">
                        <td className="p-3 font-medium">
                          {line.orderingUrl ? (
                            <a href={line.orderingUrl} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-1">
                              {line.ingredientName}
                              <ExternalLink className="w-3 h-3 flex-shrink-0" />
                            </a>
                          ) : line.ingredientName}
                        </td>
                        <td className="p-3 text-right tabular-nums">
                          {Number(line.quantityOrdered).toLocaleString()}
                          {line.notes && (
                            <span className="block text-xs text-muted-foreground">{line.notes}</span>
                          )}
                        </td>
                        <td className="p-3 text-right">{line.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            );
          })}
        </div>
      )}

      {/* Which order? (fix-queue #194) — asked when adding to a supplier
          that already has a placed order and no card open. One supplier at
          a time; closing it adds nothing. */}
      <Dialog open={orderChoices.length > 0} onOpenChange={open => { if (!open) answerOrderChoice(null); }}>
        <DialogContent className="max-w-lg w-[95vw] max-h-[92dvh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <Truck className="w-5 h-5 text-primary" />
              {orderChoices[0]?.supplierName} already has an order
            </DialogTitle>
          </DialogHeader>
          {orderChoices[0] && (
            <div className="flex-1 min-h-0 overflow-y-auto space-y-3">
              <p className="text-sm text-muted-foreground">
                {orderChoices[0].what
                  ? <>Where should <span className="font-medium text-foreground">{orderChoices[0].what}</span> go?</>
                  : "Add to the order that's already placed, or start a separate one?"}
              </p>
              {orderChoices[0].orders.map(o => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => answerOrderChoice(o)}
                  className="w-full min-h-[64px] rounded-xl border-2 border-amber-500/40 bg-amber-500/5 hover:bg-amber-500/15 p-4 text-left transition-colors flex items-center gap-3"
                >
                  <RefreshCw className="w-5 h-5 text-amber-600 shrink-0" />
                  <span className="min-w-0">
                    <span className="block font-semibold">Add to order #{o.id} (due {orderDueText(o.expectedDeliveryDate)})</span>
                    <span className="block text-xs text-muted-foreground">
                      {o.lines.length} item{o.lines.length !== 1 ? "s" : ""} already on it · keeps its delivery date · save it after
                    </span>
                  </span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => answerOrderChoice("separate")}
                className="w-full min-h-[64px] rounded-xl border-2 border-sky-500/40 bg-sky-500/5 hover:bg-sky-500/15 p-4 text-left transition-colors flex items-center gap-3"
              >
                <Plus className="w-5 h-5 text-sky-600 shrink-0" />
                <span className="min-w-0">
                  <span className="block font-semibold">Start a separate order</span>
                  <span className="block text-xs text-muted-foreground">
                    Its own delivery date, its own confirmation and its own send to the supplier
                  </span>
                </span>
              </button>
              {orderChoices.length > 1 && (
                <p className="text-xs text-muted-foreground">
                  Then {orderChoices.length - 1} more supplier{orderChoices.length > 2 ? "s" : ""} to ask about.
                </p>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Scan a physical kanban card — one scan queues it for today's order */}
      <Dialog open={scanKanbanOpen} onOpenChange={setScanKanbanOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <ScanLine className="w-5 h-5 text-amber-500" />
              Scan kanban card
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground -mt-2">
            Scan the QR on a kanban card to add that item to today's order.
          </p>
          {scanBusy ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="w-6 h-6 animate-spin mr-2" /> Adding to today's order…
            </div>
          ) : (
            <QrScanner
              active={scanKanbanOpen}
              onScan={async (data: string) => {
                let parsed: { type: string; id: number } | null = null;
                try {
                  const j = JSON.parse(data);
                  if (j.type && j.id) parsed = { type: j.type, id: Number(j.id) };
                } catch {}
                if (!parsed) {
                  const m = data.match(/^(\d+)$/);
                  if (m) parsed = { type: "ingredient", id: Number(m[1]) };
                }
                if (!parsed) {
                  toast({ title: "Unrecognised QR code", description: "This doesn't look like a kanban card.", variant: "destructive" });
                  return;
                }
                setScanBusy(true);
                try {
                  const res = await fetch(`${BASE}/api/kanbans/scan`, {
                    method: "POST",
                    credentials: "include",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(parsed),
                  });
                  const body = await res.json().catch(() => ({}));
                  if (!res.ok) {
                    toast({ title: "Couldn't add kanban", description: body.error ?? "Scan failed.", variant: "destructive" });
                    return;
                  }
                  // Supplier already ordered today: the kanban waits for
                  // tomorrow's card unless they add the supplier back (#351).
                  const orderedTodayAlready = (calculated?.orderedToday ?? []).some(s => s.supplierId === body.supplierId);
                  toast({
                    title: orderedTodayAlready ? "Queued for tomorrow"
                      : body.alreadyQueued ? "Already on today's order" : "Added to today's order",
                    description: orderedTodayAlready
                      ? `${body.ingredientName} — ${body.supplierName ?? "this supplier"} was already ordered today. Tap the name under "Ordered today" to add it now.`
                      : `${body.ingredientName} — ${body.orderQty} ${body.unitLabel}${body.supplierName ? ` from ${body.supplierName}` : ""}`,
                  });
                  queryClient.invalidateQueries({ queryKey: ["order-calculate"] });
                  setScanKanbanOpen(false);
                } finally {
                  setScanBusy(false);
                }
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      {notesFor && <SupplierNotesDialog supplier={notesFor} canEdit={canManageOrders} onClose={() => setNotesFor(null)} />}

      <Dialog open={kanbanSearchOpen} onOpenChange={open => { setKanbanSearchOpen(open); if (!open) { setKanbanSearch(""); setSelectedKanbanIds(new Set()); setKanbanSupplierOverrides({}); } }}>
        <DialogContent className="max-w-4xl w-[95vw] max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <LayoutGrid className="w-5 h-5 text-amber-500" />
              Pulled Kanbans
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 flex-1 flex flex-col min-h-0">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                type="text"
                value={kanbanSearch}
                onChange={e => setKanbanSearch(e.target.value)}
                placeholder="Search by ingredient or supplier…"
                autoFocus
                className="w-full pl-9 pr-4 py-3 rounded-lg border border-border bg-background text-base focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
              {kanbanSearch && (
                <button onClick={() => setKanbanSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Status line — counts on both sides so the operator always knows
                what's staged vs already in the order. */}
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-3">
                {addedKanbanIngredientIds.size > 0 && (
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" />
                    {addedKanbanIngredientIds.size} pulled
                  </span>
                )}
                {selectedKanbanIds.size > 0 && (
                  <span className="text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" />
                    {selectedKanbanIds.size} selected
                  </span>
                )}
              </div>
              <span className="text-muted-foreground">
                Tap a pulled item to un-pull it.
              </span>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1 -mx-1 px-1 min-h-0">
              {filteredKanbanIngredients.length === 0 && (
                <p className="text-center py-8 text-sm text-muted-foreground">
                  {kanbanIngredients.length === 0 ? "No kanban-enabled ingredients found." : "No ingredients to add."}
                </p>
              )}
              {/* Pulled items float to the top so the operator can scan what
                  they've already done and spot mis-pulls quickly. */}
              {[...filteredKanbanIngredients].sort((a, b) => {
                const aAdded = addedKanbanIngredientIds.has(a.ingredientId) ? 0 : a.waitingUntil ? 1 : 2;
                const bAdded = addedKanbanIngredientIds.has(b.ingredientId) ? 0 : b.waitingUntil ? 1 : 2;
                if (aAdded !== bAdded) return aAdded - bAdded;
                return (a.ingredientName ?? "").localeCompare(b.ingredientName ?? "");
              }).map(k => {
                const alreadyAdded = addedKanbanIngredientIds.has(k.ingredientId);
                const isSelected = selectedKanbanIds.has(k.ingredientId);
                const effectiveSupplierId = effectiveSupplierIdFor(k);
                const noSupplier = effectiveSupplierId == null;
                const orderAmt = k.kanbanOrderAmount ?? k.kanbanQuantity ?? null;
                const unitLabel = k.orderUnitLabel ?? (
                  k.kanbanUnit === "pack" ? (orderAmt === 1 ? "pack" : "packs")
                  : k.kanbanUnit === "bottle" ? (orderAmt === 1 ? "bottle" : "bottles")
                  : k.kanbanUnit === "pallet"
                    ? `${orderAmt === 1 ? "pallet" : "pallets"}${(k.palletSize ?? 0) > 0 && orderAmt != null ? ` (${orderAmt * (k.palletSize ?? 0)} packs)` : ""}`
                  : (k.ingredientUnit ?? ""));
                const supplierOptions = supplierOptionsFor(k);
                return (
                  <div
                    key={k.ingredientId}
                    className={cn(
                      "w-full flex items-center gap-3 px-3 py-3 rounded-lg text-base transition-colors border",
                      alreadyAdded
                        ? "bg-emerald-500/10 border-emerald-500/30"
                        : isSelected
                        ? "bg-amber-500/10 border-amber-500/40"
                        : "hover:bg-secondary/60 border-transparent hover:border-border"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (alreadyAdded) handleUnpullKanban(k.ingredientId);
                        else if (!noSupplier) toggleKanbanSelection(k.ingredientId);
                      }}
                      disabled={!alreadyAdded && noSupplier}
                      className={cn(
                        "flex-1 min-w-0 flex items-center gap-3 text-left",
                        !alreadyAdded && noSupplier && "cursor-not-allowed"
                      )}
                    >
                      <div className="shrink-0">
                        {alreadyAdded ? (
                          <div className="w-5 h-5 rounded bg-emerald-500 flex items-center justify-center">
                            <Check className="w-3 h-3 text-white" />
                          </div>
                        ) : (
                          <div className={cn(
                            "w-5 h-5 rounded border-2 flex items-center justify-center transition-colors",
                            isSelected ? "bg-amber-500 border-amber-500" : "border-border"
                          )}>
                            {isSelected && <Check className="w-3 h-3 text-white" />}
                          </div>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">
                          {k.ingredientName ?? "Unknown"}
                          {!alreadyAdded && kanbanWaitingLabel(k.waitingUntil) && (
                            <span className="ml-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 align-middle">
                              <Clock className="w-3 h-3" /> Pulled · {kanbanWaitingLabel(k.waitingUntil)}
                            </span>
                          )}
                        </p>
                        {orderAmt != null && (
                          <p className="text-sm text-muted-foreground truncate">
                            <span className="font-medium text-foreground">{orderAmt} {unitLabel}</span> to order
                          </p>
                        )}
                      </div>
                    </button>
                    {/* "Used in N recipes" — tap to see which (Graeme, 15 Oct
                        2026). Outside the select-row button: its own tap. */}
                    <UsedInLink
                      id={k.ingredientId}
                      name={k.ingredientName ?? "Ingredient"}
                      recipes={k.usedInRecipes ?? 0}
                      subRecipes={k.usedInSubRecipes ?? 0}
                      className="shrink-0 max-w-[11rem] text-right leading-tight"
                    />
                    <select
                      value={effectiveSupplierId ?? ""}
                      onChange={e => {
                        const v = Number(e.target.value);
                        setKanbanSupplierOverrides(prev => ({ ...prev, [k.ingredientId]: v }));
                      }}
                      disabled={alreadyAdded}
                      className={cn(
                        "shrink-0 max-w-[12rem] text-sm rounded-md border border-border bg-background px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary/30",
                        alreadyAdded && "opacity-60 cursor-not-allowed"
                      )}
                    >
                      {effectiveSupplierId == null && (
                        <option value="" disabled>Choose supplier…</option>
                      )}
                      {supplierOptions.map(opt => (
                        <option key={opt.id} value={opt.id}>{opt.label}</option>
                      ))}
                    </select>
                    {alreadyAdded && (
                      <button
                        type="button"
                        onClick={() => handleUnpullKanban(k.ingredientId)}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-background text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 transition-colors"
                        title="Remove this kanban from the order"
                      >
                        <X className="w-3.5 h-3.5" />
                        Un-pull
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="pt-2 border-t border-border flex items-center justify-between flex-shrink-0">
              <span className="text-sm text-muted-foreground">
                Tick the kanbans you&rsquo;ve physically pulled. Already-pulled items show at the top.
              </span>
              <button
                onClick={handleAddSelectedKanbans}
                disabled={selectedKanbanIds.size === 0}
                className={cn(
                  "px-5 py-2.5 rounded-lg text-base font-medium transition-colors",
                  selectedKanbanIds.size > 0
                    ? "bg-primary text-primary-foreground hover:bg-primary/90"
                    : "bg-secondary text-muted-foreground cursor-not-allowed"
                )}
              >
                {selectedKanbanIds.size > 0 ? `Add ${selectedKanbanIds.size} to Order` : "Done"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* "Split with another supplier" (#248 + #328) */}
      {splitDialog && (() => {
        const pricing = pricingById.get(splitDialog.line.ingredientId);
        // The ingredient's other supplier: its secondary when this card is
        // its usual supplier, otherwise its usual supplier.
        const other = pricing
          ? (pricing.supplierId === splitDialog.supplierId ? pricing.secondarySupplierId : pricing.supplierId)
          : null;
        return (
          <OrderSplitDialog
            open
            onClose={() => setSplitDialog(null)}
            line={{
              ingredientId: splitDialog.line.ingredientId,
              ingredientName: splitDialog.line.ingredientName,
              packs: splitDialog.line.editedPacks,
              unit: splitDialog.line.unit,
              packName: splitDialog.line.packName ?? null,
            }}
            fromSupplier={{ id: splitDialog.supplierId, name: splitDialog.supplierName }}
            planId={selectedPlanId}
            suppliers={allSuppliers}
            secondarySupplierId={other ?? null}
            onSplit={split => applySplitLocally(splitDialog.supplierId, split)}
          />
        );
      })()}

      {/* Issue 4: per-supplier Add Item picker */}
      <Dialog
        open={!!addItemDialog}
        onOpenChange={open => { if (!open) { setAddItemDialog(null); setAddItemSearch(""); setMiscForm({ description: "", quantity: "1", unit: "each" }); } }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plus className="w-5 h-5 text-primary" />
              Add item{addItemDialog ? ` to ${addItemDialog.supplierName}` : ""}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">

            {/* Miscellaneous one-off item — collapsed by default so the search
                stays the primary flow; expands on click for the rare case
                where the operator needs to order something without an
                ingredient record (sample, trial, etc.). */}
            <details className="rounded-lg border border-dashed border-border bg-secondary/20 open:border-primary/40 open:bg-primary/5">
              <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium flex items-center gap-2">
                <Plus className="w-4 h-4" />
                Add a miscellaneous item (no ingredient record)
              </summary>
              <div className="px-3 pb-3 pt-1 space-y-2">
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1">Description</label>
                  <input
                    type="text"
                    value={miscForm.description}
                    onChange={e => setMiscForm(f => ({ ...f, description: e.target.value }))}
                    placeholder="e.g. Sample bottle of new chilli sauce"
                    className="w-full px-3 py-2 rounded-md border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs font-medium text-muted-foreground block mb-1">Quantity</label>
                    <input
                      type="number"
                      min="0.01"
                      step="any"
                      value={miscForm.quantity}
                      onChange={e => setMiscForm(f => ({ ...f, quantity: e.target.value }))}
                      className="w-full px-3 py-2 rounded-md border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground block mb-1">Unit</label>
                    <input
                      type="text"
                      value={miscForm.unit}
                      onChange={e => setMiscForm(f => ({ ...f, unit: e.target.value }))}
                      placeholder="each / box / kg"
                      className="w-full px-3 py-2 rounded-md border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleAddMiscItem}
                  disabled={!miscForm.description.trim() || !(Number(miscForm.quantity) > 0)}
                  className="w-full px-3 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Add miscellaneous item to order
                </button>
              </div>
            </details>

            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground pointer-events-none" />
              <input
                type="search"
                value={addItemSearch}
                onChange={e => setAddItemSearch(e.target.value)}
                placeholder="Search this supplier's items…"
                aria-label="Search this supplier's items"
                autoComplete="off"
                className="w-full h-12 pl-10 pr-12 rounded-lg border border-border bg-background text-base focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
              {addItemSearch && (
                <button
                  type="button"
                  onClick={() => setAddItemSearch("")}
                  aria-label="Clear search"
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            <div className="max-h-80 overflow-y-auto space-y-1 -mx-1 px-1">
              {addItemLoading && (
                <p className="text-center py-8 text-sm text-muted-foreground flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading ingredients…
                </p>
              )}
              {!addItemLoading && addItemError && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="font-medium">Couldn't load ingredients</p>
                    <p className="text-xs mt-0.5 font-mono">{addItemError instanceof Error ? addItemError.message : String(addItemError)}</p>
                    <p className="text-xs mt-1">If the API server was just updated, it may need to be restarted.</p>
                  </div>
                </div>
              )}
              {!addItemLoading && !addItemError && filteredAddItemIngredients.length === 0 && (
                <p className="text-center py-8 text-sm text-muted-foreground">
                  {addItemIngredients.length === 0 ? "This supplier has no ingredients assigned." : addItemSearch.trim() ? "No items match your search." : "No ingredients to add."}
                </p>
              )}
              {!addItemLoading && filteredAddItemIngredients.map(ing => {
                const existingLine = addItemDialog
                  ? (editableLines[addItemDialog.supplierId] ?? []).find(l => l.ingredientId === ing.id)
                  : undefined;
                const alreadyOrderable = !!existingLine && (existingLine.isKanban || existingLine.isManual || !existingLine.belowRequirement);
                return (
                  <button
                    key={ing.id}
                    type="button"
                    onClick={() => !alreadyOrderable && handleAddManualItem(ing)}
                    disabled={alreadyOrderable}
                    className={cn(
                      "w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-left transition-colors",
                      alreadyOrderable
                        ? "bg-emerald-500/10 border border-emerald-500/30 cursor-default"
                        : "hover:bg-secondary/60 border border-transparent hover:border-border"
                    )}
                  >
                    <div className="flex-1 min-w-0">
                      <p className="font-medium truncate">{ing.name}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        {Number(ing.packWeight) || 1} {ing.unit ?? "kg"} per pack
                        {Number(ing.costPerPack) > 0 && <> &middot; &pound;{Number(ing.costPerPack).toFixed(2)}/pack</>}
                        {ing.supplierPartNumber && <> &middot; #{ing.supplierPartNumber}</>}
                      </p>
                    </div>
                    {alreadyOrderable && (
                      <span className="shrink-0 text-xs text-emerald-600 dark:text-emerald-400 font-medium">Already on order</span>
                    )}
                    {!alreadyOrderable && (
                      <Plus className="w-4 h-4 text-muted-foreground shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!dismissConfirm} onOpenChange={(open) => !open && setDismissConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Dismiss draft order?</DialogTitle>
          </DialogHeader>
          {dismissConfirm && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Hide the draft order for <span className="font-semibold text-foreground">{dismissConfirm.supplierName}</span>?
                Any items the system suggested won't be placed and the card will disappear from the To-Order list.
              </p>
              {(editableLines[dismissConfirm.supplierId] ?? []).some(l => l.isKanban) && (
                <p className="text-sm font-semibold text-foreground">
                  Pulled kanbans: {(editableLines[dismissConfirm.supplierId] ?? []).filter(l => l.isKanban).map(l => l.ingredientName).join(", ")}.
                  Not today keeps them pulled and brings them back tomorrow. Put back un-pulls them.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                You can bring it back via the "Show dismissed" link at the bottom of the list, or click "+ Add supplier order" to start fresh.
              </p>
              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setDismissConfirm(null)}
                  className="px-4 py-2 rounded-lg text-sm border border-border hover:bg-secondary transition-colors"
                >
                  Cancel
                </button>
                {(editableLines[dismissConfirm.supplierId] ?? []).some(l => l.isKanban) ? (
                  <>
                    <button
                      onClick={() => { dismissSupplier(dismissConfirm.supplierId, "put-back"); setDismissConfirm(null); }}
                      className="px-4 py-2 rounded-lg text-sm bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors"
                    >
                      Dismiss, put kanbans back
                    </button>
                    <button
                      onClick={() => { dismissSupplier(dismissConfirm.supplierId, "not-today"); setDismissConfirm(null); }}
                      className="px-4 py-2 rounded-lg text-sm bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                    >
                      Not today
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => { dismissSupplier(dismissConfirm.supplierId); setDismissConfirm(null); }}
                    className="px-4 py-2 rounded-lg text-sm bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors"
                  >
                    Dismiss
                  </button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={addSupplierDialogOpen} onOpenChange={(open) => { setAddSupplierDialogOpen(open); if (!open) setAddSupplierSearch(""); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add supplier order</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Pick a supplier to start a new draft order. You'll then add items to it via the per-supplier "+ Add item" picker.
            </p>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search suppliers..."
                value={addSupplierSearch}
                onChange={e => setAddSupplierSearch(e.target.value)}
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-border bg-background text-sm"
                autoFocus
              />
            </div>
            <div className="max-h-80 overflow-y-auto border border-border rounded-lg divide-y divide-border">
              {filteredPickerSuppliers.length === 0 ? (
                <div className="text-center text-sm text-muted-foreground py-8">
                  {pickerSuppliers.length === 0 ? "Loading suppliers…" : "No suppliers match that search."}
                </div>
              ) : filteredPickerSuppliers.map(s => {
                const alreadyPending = allPendingSuppliers.some(p => p.supplier.id === s.id);
                return (
                  <button
                    key={s.id}
                    onClick={() => handleAddManualSupplier(s)}
                    className="w-full text-left px-3 py-2.5 text-sm hover:bg-secondary/40 transition-colors flex items-center justify-between gap-2"
                  >
                    <span className="font-medium">{s.name}</span>
                    {alreadyPending && (
                      <span className="text-xs text-muted-foreground">already in pending list</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteOrderConfirm} onOpenChange={(open) => !open && setDeleteOrderConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this order?</DialogTitle>
          </DialogHeader>
          {deleteOrderConfirm && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Permanently delete <span className="font-semibold text-foreground">PO #{deleteOrderConfirm.poId}</span> for{" "}
                <span className="font-semibold text-foreground">{deleteOrderConfirm.supplierName}</span>?
                The order will be removed from the deliveries list. This can't be undone.
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded px-2 py-1.5">
                Use this for orders placed by mistake. Orders that have already been received can't be deleted.
              </p>
              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setDeleteOrderConfirm(null)}
                  className="px-4 py-2 rounded-lg text-sm border border-border hover:bg-secondary transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => deleteOrderMutation.mutate(deleteOrderConfirm.poId)}
                  disabled={deleteOrderMutation.isPending}
                  className="px-4 py-2 rounded-lg text-sm bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors flex items-center gap-2"
                >
                  {deleteOrderMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  Delete order
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmDialog} onOpenChange={() => setConfirmDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm Order Placement</DialogTitle>
          </DialogHeader>
          {confirmDialog && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Are you sure you want to mark the order for <span className="font-semibold text-foreground">{confirmDialog.supplierName}</span> as placed?
              </p>
              {confirmTotal > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-[#7cb342]/50 bg-[#7cb342]/10 px-3 py-2">
                  <span className="text-sm font-semibold">You're placing an order for</span>
                  <OrderTotalPill total={confirmTotal} size="lg" />
                  <span className="basis-full text-xs text-muted-foreground">Does that look right? Check it against the supplier's total.</span>
                </div>
              )}
              <div className="flex items-center gap-2 text-sm bg-secondary/30 rounded-lg px-3 py-2">
                <Truck className="w-4 h-4 text-muted-foreground shrink-0" />
                <span className="text-muted-foreground">Expected delivery:</span>
                <span className="font-medium">{confirmDialog.deliveryDate}</span>
              </div>
              {editableLines[confirmDialog.supplierId] && (
                <div className="rounded-lg border border-border p-3 space-y-1 text-sm max-h-60 overflow-y-auto">
                  {editableLines[confirmDialog.supplierId]
                    .filter(l => l.isKanban || l.isManual || !l.belowRequirement)
                    .map(l => (
                    <div key={l.ingredientId} className="flex justify-between">
                      <span>
                        {l.orderingUrl ? (
                          <a href={l.orderingUrl} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-1">
                            {l.ingredientName}
                            <ExternalLink className="w-3 h-3 flex-shrink-0" />
                          </a>
                        ) : l.ingredientName}
                      </span>
                      <span className="tabular-nums font-medium text-right">
                        {(() => {
                          const qty = orderQtyDisplay(l);
                          const size = packSizeLabel(l);
                          const sub = qty.detail ?? (size !== "—" ? `${l.editedPacks} × ${size}` : null);
                          return (
                            <>
                              {qty.primary}
                              {sub && <span className="block text-xs font-normal text-muted-foreground">{sub}</span>}
                            </>
                          );
                        })()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {sameDayOrder && (
                <p className="text-sm font-medium rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 px-3 py-2">
                  {confirmDialog.supplierName} already has PO #{sameDayOrder.id} ({sameDayOrder.itemCount} {sameDayOrder.itemCount === 1 ? "item" : "items"}) for this day.
                </p>
              )}
              <div className="flex flex-wrap gap-3 justify-end">
                <button
                  onClick={() => setConfirmDialog(null)}
                  className="px-4 py-2 rounded-lg text-sm border border-border hover:bg-secondary transition-colors"
                >
                  Cancel
                </button>
                {sameDayOrder && (
                  <button
                    onClick={() => confirmPlaceOrder(true)}
                    disabled={placeMutation.isPending}
                    className="px-4 py-2 rounded-lg text-sm border border-border hover:bg-secondary transition-colors disabled:opacity-50"
                  >
                    Keep separate
                  </button>
                )}
                <button
                  onClick={() => confirmPlaceOrder()}
                  disabled={placeMutation.isPending}
                  className="px-4 py-2 rounded-lg text-sm bg-green-600 text-white hover:bg-green-700 transition-colors flex items-center gap-2"
                >
                  {placeMutation.isPending ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                  {sameDayOrder ? `Combine with PO #${sameDayOrder.id}` : <>Confirm &amp; Place Order</>}
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      {stockDialog && (() => {
        const { supplierId, idx, line } = stockDialog;
        const ownUnit = line.nativeUnit ?? line.unit;
        // Pack-counted kanban lines keep their stock figure in packs.
        const linePacks = ownUnit !== line.unit;
        return (
          <StockCheckDialog
            ingredient={{ id: line.ingredientId, name: line.ingredientName, unit: ownUnit, packWeight: line.packWeight, stockInPacks: line.stockInPacks }}
            checkDate={londonToday()}
            planNeedNative={line.totalRequired}
            saveNative={async native => {
              const lineQty = linePacks ? (nativeToStockCount(native, "packs", { unit: ownUnit, packWeight: line.packWeight }) ?? native) : native;
              updateStock(supplierId, idx, lineQty);
              await saveStockCheck(line.ingredientId, native);
            }}
            onClose={() => setStockDialog(null)}
          />
        );
      })()}
    </div>
    <DragOverlay dropAnimation={null}>
      {activeDrag && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-xl border-2 border-primary bg-card shadow-xl text-sm font-semibold pointer-events-none">
          <GripVertical className="w-4 h-4 text-muted-foreground" />
          {activeDrag.line.ingredientName}
          <span className="text-xs font-normal text-muted-foreground">drop on a supplier</span>
        </div>
      )}
    </DragOverlay>
    </DndContext>
  );
}
