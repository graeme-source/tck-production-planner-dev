import { TodoMorningReview } from "@/components/todo-morning-review";
import React, { ReactNode, useCallback, useState, useEffect, useRef } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { TeamListsPanelSection } from "@/components/team-lists/team-lists-dashboard";
import { LayoutTeamListDock } from "@/components/team-lists/team-list-dock";
import { useFullTodos, useOpenMyTodos, useTeamListDock } from "@/hooks/use-team-list-dock";
import { motion, AnimatePresence } from "framer-motion";
import { RecordImprovementModal } from "@/components/record-improvement-modal";
import { RecordIssueModal } from "@/components/record-issue-modal";
import { PullKanbanModal } from "@/components/pull-kanban-modal";
import { RecordDefectModal, REPORT_DEFECT_LABEL } from "@/components/record-defect-modal";
import { ReportIncidentModal } from "@/components/report-incident-modal";
import { AddToWishListSheet } from "@/components/wish-list/add-to-wish-list-sheet";
import { WishListAlert } from "@/components/wish-list/wish-list-alert";
import { WISH_LIST_NAME, WISH_LIST_PATH, WISH_LIST_SUBTITLE } from "@/lib/wish-list";
import { SwipePanel } from "@/components/swipe-panel";
import { SwipePanelTourCard, useSwipePanelTour } from "@/components/swipe-panel-tour";
import { useAnyPromptShowing } from "@/lib/prompt-presence";
import { BusinessSwipe, arrivedBySlide } from "@/components/business-swipe";
import { useBusinessPagerActive } from "@/hooks/use-business-nav";
import { MobileHeaderMenu, usePhoneHeader } from "@/components/mobile-header-menu";
import { usePointerKind } from "@/hooks/use-touch-primary";
import { quickActionsHandleStyle } from "@/lib/edge-swipe";
import { useAuth } from "@/contexts/auth-context";
import { usePagePermissions } from "@/hooks/use-page-permissions";
import { useIsRtwManager } from "@/hooks/use-rtw-manager";
import { useFeatureAccess } from "@/hooks/use-feature-access";
import { useFounderArea } from "@/hooks/use-founder-area";
import { FEATURE_REGISTRY, isFounderEmail } from "@workspace/feature-registry";
import { usePageHeaderValue } from "@/contexts/page-header-context";
import { BellOff, 
  LayoutDashboard,
  Briefcase,
  ChefHat,
  Carrot, 
  ClipboardList, 
  CalendarDays, 
  PackageSearch,
  Scale,
  ScanSearch,
  TrendingUp, 
  Truck,
  Building2,
  BarChart2,
  Settings,
  LogOut,
  MapPin,
  Tag,
  Menu,
  X,
  Lightbulb,
  UsersRound,
  ShoppingBag,
  ChevronDown,
  Box,
  ArrowDownCircle,
  ShoppingCart,
  PackageCheck,
  KeyRound,
  User,
  LockKeyhole,
  AlertTriangle,
  FileText,
  Wrench,
  MessagesSquare,
  Scan,
  Gauge,
  Target,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { REPORT_INCIDENT_LABEL } from "@/lib/incident-kinds";
import { UserAvatar } from "@/components/user-avatar";
import { NotificationBell } from "@/components/notification-bell";
import { MessagesButton } from "@/components/messages/messages-button";
import { CurrentUserBadge } from "@/components/current-user-badge";
import { PageSopButton } from "@/components/page-sop-rail";
import { TOP_BAR_ACTIONS_CLASS, TOP_BAR_CLASS } from "@/lib/top-bar-layout";
import { useUnseenImprovementCount } from "@/hooks/use-unseen-improvements";
import { useFixQueueUnread } from "@/components/fix-queue-conversation";
import { LeanWeeklyStrip } from "@/components/lean-weekly-review";
import { NotificationFlash } from "@/components/notification-flash";
import { ImprovementCelebration } from "@/components/improvement-celebration";
import { StandardsSopsDialog } from "@/components/standards-sops-dialog";
import { FoundersAssistant, ASSISTANT_NAME } from "@/components/founders-assistant";
import type { JaneFormRequest } from "@/lib/jane-add";
import { JaneAvatar } from "@/components/jane-avatar";
import { TodoSheet, TodoInterstitial, useMyOpenTodoCount } from "@/components/todo-lists";
import { FixedNoticeInterstitial } from "@/components/fixed-notice-interstitial";
import { TestRequestCard } from "@/components/test-request-card";
import { CalendarX, ClipboardCheck, Gift, ListChecks } from "lucide-react";
import { DptSuggestionPrompt } from "@/components/dpt-suggestion-prompt";
import { AddReceiptModal } from "@/components/add-receipt-modal";
import { AlertOctagon, Receipt, Banknote, BookOpen, BookUser, GraduationCap, ChevronRight, HeartPulse, ListTodo, ScanLine, ShieldAlert } from "lucide-react";
import { StationPinnedContacts, StationContactsButton, StationContactsDialog } from "@/components/contacts/station-contacts";
import { PAGE_STATION_KEYS } from "@/components/contacts/contacts-api";

export type NavItem = { name: string; href: string; icon: React.ComponentType<{ className?: string }> };

export const navItems: NavItem[] = [
  { name: "Dashboard", href: "/", icon: LayoutDashboard },
  { name: "Production Plans", href: "/plans", icon: CalendarDays },
  { name: "Dispatches", href: "/dispatches", icon: Truck },
  // Suppliers moved into Inventory (Graeme, 2026-10-07: a tidier menu).
  // Contacts (2026-10-02): everyone's phone numbers in one place —
  // emergency, carriers, services, and suppliers read from their records.
  { name: "Contacts", href: "/contacts", icon: BookUser },
  { name: "Improvements", href: "/improvements", icon: TrendingUp },
  // Wish List — equipment & things we need; anyone can add and vote
  // (Graeme, 23 Oct 2026). Also in Quick actions.
  { name: WISH_LIST_NAME, href: WISH_LIST_PATH, icon: Gift },
  { name: "Training", href: "/training", icon: GraduationCap },
  { name: "Analytics", href: "/reports", icon: BarChart2 },
];

export const inventorySubItems: NavItem[] = [
  { name: "Ingredients", href: "/inventory?tab=ingredients", icon: Carrot },
  { name: "Supplies", href: "/inventory?tab=supplies", icon: Box },
  { name: "Stock Control", href: "/stock-control", icon: PackageSearch },
  // Expected vs counted stock (running stock, 15 Oct 2026) — managers.
  { name: "Stock Accuracy", href: "/stock-accuracy", icon: Scale },
  // Supplier batches in packs (traceability, 19 Nov 2026) — managers.
  { name: "Traceability", href: "/traceability", icon: ScanSearch },
  { name: "Orders", href: "/orders", icon: ShoppingCart },
  { name: "Deliveries", href: "/deliveries", icon: PackageCheck },
  { name: "Tools", href: "/inventory/tools", icon: Wrench },
  { name: "Suppliers", href: "/suppliers", icon: Building2 },
];

const INVENTORY_PATHS = ["/inventory", "/orders", "/deliveries", "/stock-control", "/stock-accuracy", "/suppliers"];
// Routes that count as "inside Inventory" for the auto-expand logic. Anything
// under /inventory/... (e.g. /inventory/tools, /inventory/tools/label-stock-check)
// should keep the sidebar group expanded.
const isInventoryRoute = (loc: string) =>
  INVENTORY_PATHS.includes(loc) || loc.startsWith("/inventory/");

export const productNavItems: NavItem[] = [
  { name: "Recipes", href: "/recipes", icon: ChefHat },
  { name: "Sub-Recipes", href: "/sub-recipes", icon: ClipboardList },
  { name: "Ingredients", href: "/inventory?tab=ingredients", icon: Carrot },
  // Product Labels hub — pack labels, ingredient decks, nutrition and data
  // health in one place. Replaced the old Product Hub (Graeme, 12 Oct 2026).
  { name: "Product Labels", href: "/labels", icon: Tag },
  { name: "Surveys", href: "/surveys", icon: MessagesSquare },
];

export const bottomNavItems: NavItem[] = [
  { name: "Lean Cave", href: "/lean-cave", icon: Lightbulb },
  // "Access" used to sit here, above Settings, holding per-person feature
  // grants — while Settings already had a "Team & Access" tab holding users,
  // roles and page access. Two entries called Access, and you had to know
  // which held what. Feature grants moved into that tab (Graeme,
  // 2026-09-03), and into each person's Access modal on 2026-09-30; see
  // components/team-access/.
  { name: "Settings", href: "/settings", icon: Settings },
];

// Analytics becomes a group for managers/admins so its analytics pages sit
// under it. KPIs comes first: every KPI, its trend and its targets on one
// page (Graeme, 17 Nov 2026 — it replaced the separate Team efficiency,
// Production KPIs and Defects & waste entries, whose addresses redirect
// there). Anyone may still report a defect or waste from quick actions.
const ANALYTICS_PATHS = ["/analytics/kpis", "/reports", "/analytics/efficiency", "/analytics/production-kpis", "/analytics/defects", "/test-requests", "/warning-log"];
export const analyticsSubItems: NavItem[] = [
  { name: "KPIs", href: "/analytics/kpis", icon: Target },
  // "Reports", not a second "Analytics" inside Analytics (Graeme, 11 Dec 2026).
  { name: "Reports", href: "/reports", icon: BarChart2 },
  { name: "Test requests", href: "/test-requests", icon: ClipboardCheck },
  // Who dismissed a warning, and when (20 Nov 2026) — managers. Wanted but
  // rarely looked at, so it sits at the end of Analytics, not top level
  // (Graeme, 20 Nov 2026).
  { name: "Dismissed warnings", href: "/warning-log", icon: BellOff },
];

const PRODUCT_PATHS = ["/recipes", "/sub-recipes", "/inventory", "/labels", "/surveys"];
const DISPATCH_PATHS = ["/dispatches", "/locations", "/fulfilment", "/fulfilment/apc-check", "/fulfilment/bulk-orders", "/fulfilment/friday-check", "/case-orders"];
// Module-level so the top bar's page name can find these pages too.
const DISPATCH_SUB_ITEMS = [
  { name: "Dispatches", href: "/dispatches", icon: Truck },
  { name: "Order Packing Live", href: "/fulfilment", icon: Scan },
  // APC check: the Friday dispatch check (Saturday deliveries) and the
  // consignment check, as two tabs of one page (Graeme, 27 Nov 2026).
  { name: "APC check", href: "/fulfilment/apc-check", icon: CalendarX },
  // Bulk order changes: move or email many orders at once (Graeme, 9 Dec 2026).
  { name: "Bulk order changes", href: "/fulfilment/bulk-orders", icon: ListChecks },
  { name: "Case Orders", href: "/case-orders", icon: Box },
  { name: "Bin Locations", href: "/locations", icon: MapPin },
];

type AccountButtonUser = { name?: string; role?: string; avatarUrl?: string | null } | null;

export function AccountButton({
  user,
  logout,
  lockStation,
  onNavigate,
}: {
  user: AccountButtonUser;
  logout: () => void;
  lockStation: () => void;
  onNavigate?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Only people who can open the People section get the private-PIN option.
  const canSeePeople = useIsRtwManager();

  useEffect(() => {
    if (!open) return;
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-3 p-3 rounded-xl bg-secondary/30 hover:bg-secondary/50 transition-colors"
      >
        <UserAvatar name={user?.name ?? "?"} avatarUrl={user?.avatarUrl} size="md" />
        <div className="flex flex-col min-w-0 flex-1 text-left">
          <span className="text-sm font-semibold truncate">{user?.name ?? "—"}</span>
          <span className="text-xs text-muted-foreground capitalize">{user?.role ?? ""}</span>
        </div>
        <ChevronDown className={cn("w-4 h-4 text-muted-foreground transition-transform duration-200 flex-shrink-0", open ? "rotate-180" : "")} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.97 }}
            transition={{ duration: 0.15 }}
            className="absolute bottom-full left-0 right-0 mb-2 bg-card border border-border rounded-xl shadow-lg overflow-hidden z-50"
          >
            <Link
              href="/hub"
              onClick={() => { setOpen(false); onNavigate?.(); }}
              className="flex items-center gap-3 px-4 py-3 text-sm text-foreground hover:bg-secondary/50 transition-colors"
            >
              <FileText className="w-4 h-4 text-muted-foreground" />
              My Employee Hub
            </Link>
            <Link
              href="/settings?tab=profile"
              onClick={() => { setOpen(false); onNavigate?.(); }}
              className="flex items-center gap-3 px-4 py-3 text-sm text-foreground hover:bg-secondary/50 transition-colors"
            >
              <User className="w-4 h-4 text-muted-foreground" />
              Profile & Avatar
            </Link>
            <Link
              href="/settings?tab=pin"
              onClick={() => { setOpen(false); onNavigate?.(); }}
              className="flex items-center gap-3 px-4 py-3 text-sm text-foreground hover:bg-secondary/50 transition-colors"
            >
              <KeyRound className="w-4 h-4 text-muted-foreground" />
              Change PIN
            </Link>
            <Link
              href="/account/emergency-contact"
              onClick={() => { setOpen(false); onNavigate?.(); }}
              className="flex items-center gap-3 px-4 py-3 text-sm text-foreground hover:bg-secondary/50 transition-colors"
            >
              <HeartPulse className="w-4 h-4 text-muted-foreground" />
              My emergency contact
            </Link>
            {canSeePeople && (
              <Link
                href="/account/people-pin"
                onClick={() => { setOpen(false); onNavigate?.(); }}
                className="flex items-center gap-3 px-4 py-3 text-sm text-foreground hover:bg-secondary/50 transition-colors"
              >
                <KeyRound className="w-4 h-4 text-muted-foreground" />
                Private PIN for People
              </Link>
            )}
            <div className="border-t border-border" />
            <button
              onClick={() => { setOpen(false); lockStation(); }}
              className="w-full flex items-center gap-3 px-4 py-3 text-sm text-foreground hover:bg-secondary/50 transition-colors"
            >
              <LockKeyhole className="w-4 h-4 text-muted-foreground" />
              Lock station
            </button>
            <div className="border-t border-border" />
            <button
              onClick={() => { setOpen(false); logout(); onNavigate?.(); }}
              className="w-full flex items-center gap-3 px-4 py-3 text-sm text-destructive hover:bg-destructive/10 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              Sign out
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function NavLinks({
  visibleNavItems,
  visibleProductItems,
  visibleInventoryItems,
  location,
  search,
  user,
  onNavigate,
  hideBottomNav = false,
}: {
  visibleNavItems: NavItem[];
  visibleProductItems: NavItem[];
  visibleInventoryItems: NavItem[];
  location: string;
  search: string;
  user: { name?: string; email?: string; role?: string; isBookkeeper?: boolean } | null;
  onNavigate?: () => void;
  /** Accountant (finance-only) users: hide Lean Cave / Settings. */
  hideBottomNav?: boolean;
}) {
  const fullPath = location + (search ? search : "");
  const unseenImprovements = useUnseenImprovementCount();
  // Replies from reporters Graeme hasn't read (21 Oct 2026) — founder only.
  const isFounder = useFounderArea().isFounder;
  const fixQueueUnread = useFixQueueUnread(isFounder).data?.cards ?? 0;
  const isRtwManager = useIsRtwManager();
  const isOnProductPage = PRODUCT_PATHS.includes(location) || location.startsWith("/labels/");
  const isOnDispatchPage = DISPATCH_PATHS.includes(location);
  const isOnInventoryPage = isInventoryRoute(location);
  const isOnAnalyticsPage = ANALYTICS_PATHS.includes(location);
  const [analyticsOpen, setAnalyticsOpen] = useState(isOnAnalyticsPage);
  const [productOpen, setProductOpen] = useState(isOnProductPage);
  const [dispatchOpen, setDispatchOpen] = useState(isOnDispatchPage);
  const [inventoryOpen, setInventoryOpen] = useState(isOnInventoryPage);

  useEffect(() => {
    if (isOnProductPage) setProductOpen(true);
  }, [isOnProductPage]);

  useEffect(() => {
    if (isOnDispatchPage) setDispatchOpen(true);
  }, [isOnDispatchPage]);

  useEffect(() => {
    if (isOnInventoryPage) setInventoryOpen(true);
  }, [isOnInventoryPage]);

  useEffect(() => {
    if (isOnAnalyticsPage) setAnalyticsOpen(true);
  }, [isOnAnalyticsPage]);

  const dispatchSubItems = DISPATCH_SUB_ITEMS;

  function renderNavGroup(
    key: string, label: string, Icon: NavItem["icon"], subItems: NavItem[],
    open: boolean, setOpen: (fn: (o: boolean) => boolean) => void, onGroupPage: boolean,
  ) {
    return (
      <div key={key}>
        <button
          onClick={() => setOpen(o => !o)}
          className={cn(
            "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-200 group",
            onGroupPage ? "text-primary font-semibold" : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
          )}
        >
          <Icon className={cn("w-4 h-4 flex-shrink-0", onGroupPage ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
          <span className="flex-1 text-left">{label}</span>
          <ChevronDown className={cn("w-4 h-4 transition-transform duration-200", open ? "rotate-180" : "", onGroupPage ? "text-primary" : "text-muted-foreground")} />
        </button>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              key={`${key}-group`}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="ml-4 pl-3 border-l border-border/60 space-y-0.5 py-1">
                {subItems.map(sub => {
                  const subActive = location === sub.href;
                  return (
                    <Link
                      key={sub.href}
                      href={sub.href}
                      onClick={onNavigate}
                      className={cn(
                        "flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group relative text-sm",
                        subActive ? "text-primary font-semibold" : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
                      )}
                    >
                      {subActive && (
                        <motion.div
                          layoutId="activeNav"
                          className="absolute inset-0 bg-primary/10 rounded-lg"
                          transition={{ type: "spring", stiffness: 300, damping: 30 }}
                        />
                      )}
                      <sub.icon className={cn("w-4 h-4 relative z-10", subActive ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
                      <span className="relative z-10">{sub.name}</span>
                    </Link>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }

  function renderNavItem(item: NavItem) {
    // The Business stays lit on every one of its tabs.
    const isActive = location === item.href || (item.href.startsWith("/founder/") && location.startsWith("/founder/"))
      || (item.href === "/finance" && location.startsWith("/finance/"));
    const isDispatches = item.href === "/dispatches";

    if (item.href === "/reports" && (user?.role === "admin" || user?.role === "manager")) {
      return renderNavGroup("analytics", item.name, item.icon, analyticsSubItems, analyticsOpen, setAnalyticsOpen, isOnAnalyticsPage);
    }

    if (isDispatches && user?.role === "admin") {
      return (
        <div key={item.name}>
          <button
            onClick={() => setDispatchOpen(o => !o)}
            className={cn(
              "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-200 group",
              isOnDispatchPage
                ? "text-primary font-semibold"
                : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
            )}
          >
            <Truck className={cn("w-4 h-4 flex-shrink-0", isOnDispatchPage ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
            <span className="flex-1 text-left">Dispatches</span>
            <ChevronDown className={cn(
              "w-4 h-4 transition-transform duration-200",
              dispatchOpen ? "rotate-180" : "",
              isOnDispatchPage ? "text-primary" : "text-muted-foreground"
            )} />
          </button>
          <AnimatePresence initial={false}>
            {dispatchOpen && (
              <motion.div
                key="dispatch-group"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="overflow-hidden"
              >
                <div className="ml-4 pl-3 border-l border-border/60 space-y-0.5 py-1">
                  {dispatchSubItems.map(sub => {
                    const subActive = location === sub.href;
                    return (
                      <Link
                        key={sub.name}
                        href={sub.href}
                        onClick={onNavigate}
                        className={cn(
                          "flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group relative text-sm",
                          subActive
                            ? "text-primary font-semibold"
                            : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
                        )}
                      >
                        {subActive && (
                          <motion.div
                            layoutId="activeNav"
                            className="absolute inset-0 bg-primary/10 rounded-lg"
                            transition={{ type: "spring", stiffness: 300, damping: 30 }}
                          />
                        )}
                        <sub.icon className={cn("w-4 h-4 relative z-10", subActive ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
                        <span className="relative z-10">{sub.name}</span>
                      </Link>
                    );
                  })}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      );
    }

    return (
      <Link
        key={item.name}
        href={item.href}
        onClick={onNavigate}
        className={cn(
          "flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-200 group relative",
          isActive
            ? "text-primary font-semibold"
            : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
        )}
      >
        {isActive && (
          <motion.div
            layoutId="activeNav"
            className="absolute inset-0 bg-primary/10 rounded-xl"
            transition={{ type: "spring", stiffness: 300, damping: 30 }}
          />
        )}
        {/* How many improvements this person has never opened. Sits ON the
            icon rather than in the row: inline, it consumed just enough
            width to squeeze "Improvements" down to "Improveme…". Absent
            entirely at zero — a badge that is always there stops meaning
            anything (Graeme, 2026-09-03). */}
        <span className="relative z-10 flex-shrink-0">
          <item.icon className={cn("w-4 h-4", isActive ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
          {item.href === "/improvements" && unseenImprovements > 0 && (
            <span
              className="absolute -top-1.5 -right-2 min-w-[1rem] px-1 rounded-full bg-blue-600 text-white text-[10px] font-bold tabular-nums text-center leading-4 shadow-sm"
              title={`${unseenImprovements} improvement${unseenImprovements === 1 ? "" : "s"} you haven't looked at yet`}
            >
              {unseenImprovements > 99 ? "99+" : unseenImprovements}
            </span>
          )}
          {item.href === "/fix-queue" && fixQueueUnread > 0 && (
            <span
              className="absolute -top-1.5 -right-2 min-w-[1rem] px-1 rounded-full bg-emerald-600 text-white text-[10px] font-bold tabular-nums text-center leading-4 shadow-sm"
              title={`${fixQueueUnread} card${fixQueueUnread === 1 ? "" : "s"} with a reply you haven't read`}
            >
              {fixQueueUnread > 99 ? "99+" : fixQueueUnread}
            </span>
          )}
        </span>
        <span className="relative z-10 truncate">{item.name}</span>
      </Link>
    );
  }

  // Items above the Product section, in list order: The Business (the
  // founder's own entry, prepended only for him) sits at the very top, then
  // Dashboard and Production Plans (Graeme, 2026-09-24 — it was being swept
  // below Product with everything else).
  // The Business's href is the viewer's first allowed tab, so any of them.
  const ABOVE_PRODUCT = new Set(["/founder/numbers", "/founder/sales", "/fix-queue", "/", "/plans"]);
  const beforeProduct = visibleNavItems.filter(i => ABOVE_PRODUCT.has(i.href));
  const afterProduct = visibleNavItems.filter(i => !ABOVE_PRODUCT.has(i.href));
  const beforeInventory = afterProduct.filter(i => i.href === "/suppliers");
  const afterInventory = afterProduct.filter(i => i.href !== "/suppliers");

  return (
    <>
      <nav className="flex-1 px-3 py-3 space-y-0.5 overflow-y-auto">
        {beforeProduct.map(renderNavItem)}

        {visibleProductItems.length > 0 && (
          <div>
            <button
              onClick={() => setProductOpen(o => !o)}
              className={cn(
                "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-200 group",
                isOnProductPage
                  ? "text-primary font-semibold"
                  : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
              )}
            >
              <ShoppingBag className={cn("w-4 h-4 flex-shrink-0", isOnProductPage ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
              <span className="flex-1 text-left">Product</span>
              <ChevronDown className={cn(
                "w-4 h-4 transition-transform duration-200",
                productOpen ? "rotate-180" : "",
                isOnProductPage ? "text-primary" : "text-muted-foreground"
              )} />
            </button>

            <AnimatePresence initial={false}>
              {productOpen && (
                <motion.div
                  key="product-group"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden"
                >
                  <div className="ml-4 pl-3 border-l border-border/60 space-y-0.5 py-1">
                    {visibleProductItems.map(item => {
                      const isActive = item.href.includes("?") ? fullPath === item.href : location === item.href;
                      return (
                        <Link
                          key={item.name}
                          href={item.href}
                          onClick={onNavigate}
                          className={cn(
                            "flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group relative text-sm",
                            isActive
                              ? "text-primary font-semibold"
                              : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
                          )}
                        >
                          {isActive && (
                            <motion.div
                              layoutId="activeNav"
                              className="absolute inset-0 bg-primary/10 rounded-lg"
                              transition={{ type: "spring", stiffness: 300, damping: 30 }}
                            />
                          )}
                          <item.icon className={cn("w-4 h-4 relative z-10", isActive ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
                          <span className="relative z-10">{item.name}</span>
                        </Link>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {beforeInventory.map(renderNavItem)}

        {visibleInventoryItems.length > 0 && (
          <div>
            <button
              onClick={() => setInventoryOpen(o => !o)}
              className={cn(
                "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-200 group",
                isOnInventoryPage
                  ? "text-primary font-semibold"
                  : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
              )}
            >
              <PackageSearch className={cn("w-4 h-4 flex-shrink-0", isOnInventoryPage ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
              <span className="flex-1 text-left">Inventory</span>
              <ChevronDown className={cn(
                "w-4 h-4 transition-transform duration-200",
                inventoryOpen ? "rotate-180" : "",
                isOnInventoryPage ? "text-primary" : "text-muted-foreground"
              )} />
            </button>
            <AnimatePresence initial={false}>
              {inventoryOpen && (
                <motion.div
                  key="inventory-group"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden"
                >
                  <div className="ml-4 pl-3 border-l border-border/60 space-y-0.5 py-1">
                    {visibleInventoryItems.map(sub => {
                      const subActive = sub.href.includes("?") ? fullPath === sub.href : location === sub.href;
                      return (
                        <Link
                          key={sub.name}
                          href={sub.href}
                          onClick={onNavigate}
                          className={cn(
                            "flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group relative text-sm",
                            subActive
                              ? "text-primary font-semibold"
                              : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
                          )}
                        >
                          {subActive && (
                            <motion.div
                              layoutId="activeNav"
                              className="absolute inset-0 bg-primary/10 rounded-lg"
                              transition={{ type: "spring", stiffness: 300, damping: 30 }}
                            />
                          )}
                          <sub.icon className={cn("w-4 h-4 relative z-10", subActive ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
                          <span className="relative z-10">{sub.name}</span>
                        </Link>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {afterInventory.map(renderNavItem)}
      </nav>

      <div className="px-3 pb-2">
        {/* People — staff records front door, rendered ONLY for people with
            People access (per-person switch; server-verified flag). Not a role
            check: ordinary admins/managers don't get the entry at all. It stays
            lit on a person's record (/people/:id) too. */}
        {(hideBottomNav ? [] : (isRtwManager ? [{ name: "People", href: "/people", icon: UsersRound } as NavItem] : [])).concat(hideBottomNav ? [] : bottomNavItems).map((item) => {
          const isActive = location === item.href || (item.href === "/people" && location.startsWith("/people/"));
          return (
            <Link
              key={item.name}
              href={item.href}
              onClick={onNavigate}
              className={cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-200 group relative",
                isActive
                  ? "text-primary font-semibold"
                  : "text-muted-foreground hover:text-foreground hover:bg-secondary/50"
              )}
            >
              {isActive && (
                <motion.div
                  layoutId="activeNavBottom"
                  className="absolute inset-0 bg-primary/10 rounded-xl"
                  transition={{ type: "spring", stiffness: 300, damping: 30 }}
                />
              )}
              <item.icon className={cn("w-4 h-4 flex-shrink-0 relative z-10", isActive ? "text-primary" : "text-muted-foreground group-hover:text-primary")} />
              <span className="relative z-10 truncate">{item.name}</span>
            </Link>
          );
        })}
      </div>
    </>
  );
}

/**
 * What the menu lists for the signed-in person — ONE list for the main
 * sidebar, the phone drawer and the station screens' slide-in menu (Graeme,
 * 2 Dec 2026: The Business and Fix queue were missing from the station
 * menu, which built its own shorter list). Role pages, Finance, feature
 * grants, the accountants' finance-only menu, and the founder's own lines.
 */
export function useMenuItems() {
  const { state } = useAuth();
  const user = state.status === "authenticated" ? state.user : null;
  const { canAccess } = usePagePermissions();
  const { can } = useFeatureAccess();
  const founderArea = useFounderArea();
  const userRole = user?.role ?? "viewer";
  const isManagerOrAdmin = userRole === "admin" || userRole === "manager";

  const visibleNavItems = navItems
    .filter(item => canAccess(userRole, item.href))
    .map(item => {
      // Viewers only see Issue Log on the reports page, so rename the nav item
      if (item.href === "/reports" && !isManagerOrAdmin) {
        return { ...item, name: "Issue Log", icon: AlertTriangle };
      }
      return item;
    });

  // Finance (VAT reconciliation) — admins and flagged accountants only.
  // Server-enforced too; this only controls nav visibility. Accountants
  // (isBookkeeper without admin) get a finance-only sidebar: the production
  // app is noise to them, and they are noise to it.
  const isBookkeeper = Boolean((user as { isBookkeeper?: boolean } | null)?.isBookkeeper);
  const accountantOnly = isBookkeeper && userRole !== "admin";
  // Finance is its own top-level item, straight after Analytics (Graeme,
  // 13 Nov 2026; it sat inside Analytics from 2026-10-07). The founder and
  // the flagged accountants only — the same rule the server enforces on
  // every /api/finance, cash-flow and payroll route (resolveFinanceAccess),
  // so a manager or admin who isn't one of them sees no Finance at all.
  const seesFinance = isFounderEmail(user?.email) || isBookkeeper;
  if (seesFinance) {
    const at = visibleNavItems.findIndex(i => i.href === "/reports");
    visibleNavItems.splice(at >= 0 ? at + 1 : visibleNavItems.length, 0, { name: "Finance", href: "/finance", icon: Banknote });
  }


  const visibleProductItems = productNavItems.filter(item =>
    canAccess(userRole, item.href)
  );

  const visibleInventoryItems = inventorySubItems.filter(item =>
    canAccess(userRole, item.href)
  );

  // Feature grants surface their page for people whose role hides it. This
  // was one hard-coded `if` for APC label printing, so every later grant
  // needed another one; it now walks the registry, and the nav entry (name
  // and icon) is reused from the sidebar's own lists rather than restated.
  const everyNavEntry = [...navItems, ...productNavItems, ...inventorySubItems, ...bottomNavItems];
  for (const feature of FEATURE_REGISTRY) {
    if (feature.kind !== "page" || !feature.page) continue;
    if (!can(feature.key)) continue;
    if (canAccess(userRole, feature.page)) continue;   // already there via role
    if (visibleNavItems.some(i => i.href === feature.page)) continue;
    const entry = everyNavEntry.find(i => i.href === feature.page);
    if (entry) visibleNavItems.push(entry);
  }

  // Accountants see Finance and Deliveries (they reconcile against what
  // physically arrived) and nothing else — the production app is noise to
  // them, and they are noise to it (Graeme, 2026-09-09).
  let navForUser = accountantOnly ? visibleNavItems.filter(i => i.href === "/finance" || i.href === "/deliveries") : visibleNavItems;
  // "The Business" — the founder's own area, top of the menu, above
  // Dashboard (Graeme, 2026-09-11). Email-gated like every founder
  // surface; the /founder pages also guard themselves server-side. This
  // replaces the old "Founder Focus" button on the dashboard header.
  //
  // Since 2026-09-29 it also shows for anyone Graeme has granted Business
  // Numbers or Sales & Marketing (Settings → Team & Access), landing on the
  // first tab they may open — Numbers for Graeme, who reviews the numbers
  // first (2026-09-18). Admin role alone does not show it.
  //
  // Fix queue sits on its own line straight below, founder account only
  // (it was a Business tab until 2026-09-29).
  //
  // Always in the menu, touch screen or not, and in the station screens'
  // menu too (Graeme, 2 Dec 2026: "I should be able to see them all the time
  // when this menu is visible"). On a touch screen the founder's left swipe
  // into The Business still works as well (components/business-swipe.tsx).
  if (founderArea.home) {
    const founderItems: NavItem[] = [{ name: "The Business", href: founderArea.home, icon: Briefcase }];
    if (founderArea.isFounder) founderItems.push({ name: "Fix queue", href: "/fix-queue", icon: Wrench });
    navForUser = [...founderItems, ...navForUser];
  }
  const productForUser = accountantOnly ? [] : visibleProductItems;
  const inventoryForUser = accountantOnly ? [] : visibleInventoryItems;
  return { navForUser, productForUser, inventoryForUser, accountantOnly, userRole, isManagerOrAdmin };
}

export function Layout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const search = useSearch();
  // Every page change starts at the top — the container otherwise keeps the
  // previous page's scroll position, which is how an improvement opened
  // half-way down the screen (Graeme, 2026-09-07).
  const mainScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mainScrollRef.current?.scrollTo({ top: 0 });
  }, [location]);
  const { state, logout, lockStation } = useAuth();
  const user = state.status === "authenticated" ? state.user : null;
  const { canAccess } = usePagePermissions();
  const { can } = useFeatureAccess();
  const founderArea = useFounderArea();
  const pointerKind = usePointerKind();
  const [mobileOpen, setMobileOpen] = useState(false);
  // Collapsible sidebar on tablet/desktop too — the hamburger in the top bar
  // is always visible, so getting it back is one obvious tap. Choice sticks
  // across sessions.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem("tck-sidebar-collapsed") === "1",
  );
  function handleMenuButton() {
    if (window.matchMedia("(min-width: 768px)").matches) {
      setSidebarCollapsed(c => {
        localStorage.setItem("tck-sidebar-collapsed", c ? "0" : "1");
        return !c;
      });
    } else {
      setMobileOpen(true);
    }
  }
  // SOPs dialog state lives at the Layout root (rather than inside TopBar)
  // because the header has backdrop-blur, which creates a stacking context
  // that traps any fixed-position child's z-index inside it. Rendering the
  // dialog as a sibling of <main> keeps it above everything.
  const [sopsOpen, setSopsOpen] = useState(false);
  // Dock state now lives inside QuickActionsDock so station pages (which
  // render outside Layout) can mount the same thing.

  const { navForUser, productForUser, inventoryForUser, accountantOnly, userRole } = useMenuItems();

  // DISPATCH_SUB_ITEMS included so Order Packing Live, Case Orders etc. name
  // themselves — without them the top bar (and its "Show me how" SOPs)
  // labelled the packing page "Dashboard" (Graeme, 2026-09-28).
  const allNavItems = [...navItems, ...productNavItems, ...inventorySubItems, ...DISPATCH_SUB_ITEMS, ...bottomNavItems, { name: "Finance", href: "/finance", icon: Banknote }];
  const currentPageName = location === "/fix-queue"
    ? "Fix queue"
    : location.startsWith("/founder/")
      ? "The Business"
    : location === "/test-boxes" || location.startsWith("/test-boxes/")
      ? "Test boxes"
    : location === "/locations"
    ? "Bin Locations"
    : location === "/inventory"
      ? "Inventory"
      : location.startsWith("/training/")
        ? "Training"
      : (allNavItems.find(n => n.href.split("?")[0] === location)?.name || "Dashboard");

  return (
    <div className="flex h-screen bg-background text-foreground overflow-hidden">

      {/* ── Desktop sidebar (md+, collapsible via the top-bar hamburger) ── */}
      <aside className={`w-52 lg:w-60 xl:w-64 flex-shrink-0 border-r border-border bg-card/50 backdrop-blur-md flex-col hidden relative z-10 ${sidebarCollapsed ? "" : "md:flex"}`}>
        <div className="px-4 py-4 flex items-center gap-2.5">
          <div className="flex-shrink-0 w-9 h-9 rounded-xl bg-primary flex items-center justify-center shadow-lg shadow-primary/20 p-1.5">
            <img
              src={`${import.meta.env.BASE_URL}tck-logo-short-cream.png`}
              alt="TCK"
              className="w-full h-full object-contain"
            />
          </div>
          <div className="flex flex-col min-w-0">
            <span className="font-display font-bold text-sm leading-tight tracking-tight text-foreground truncate">The Calzone Kitchen</span>
            <span className="text-xs text-muted-foreground truncate">Production Planner</span>
          </div>
        </div>

        <NavLinks
          visibleNavItems={navForUser}
          visibleProductItems={productForUser}
          visibleInventoryItems={inventoryForUser}
          hideBottomNav={accountantOnly}
          location={location}
          search={search}
          user={user}
        />

        <div className="p-3 border-t border-border">
          <AccountButton user={user} logout={logout} lockStation={lockStation} />
        </div>
      </aside>

      {/* ── Mobile drawer overlay ───────────────────────────────────────── */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              key="backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 z-40 bg-black/50 md:hidden"
              onClick={() => setMobileOpen(false)}
            />

            <motion.div
              key="drawer"
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
              className="fixed inset-y-0 left-0 z-50 w-72 bg-card border-r border-border flex flex-col md:hidden"
            >
              <div className="px-5 py-4 flex items-center justify-between border-b border-border">
                <div className="flex items-center gap-3">
                  <div className="flex-shrink-0 w-9 h-9 rounded-xl bg-primary flex items-center justify-center p-1.5">
                    <img
                      src={`${import.meta.env.BASE_URL}tck-logo-short-cream.png`}
                      alt="TCK"
                      className="w-full h-full object-contain"
                    />
                  </div>
                  <div className="flex flex-col min-w-0">
                    <span className="font-display font-bold text-sm leading-tight">The Calzone Kitchen</span>
                    <span className="text-xs text-muted-foreground">Production Planner</span>
                  </div>
                </div>
                <button
                  onClick={() => setMobileOpen(false)}
                  className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <NavLinks
                visibleNavItems={navForUser}
                visibleProductItems={productForUser}
                visibleInventoryItems={inventoryForUser}
                hideBottomNav={accountantOnly}
                location={location}
                search={search}
                user={user}
                onNavigate={() => setMobileOpen(false)}
              />

              <div className="p-4 border-t border-border">
                <AccountButton user={user} logout={logout} lockStation={lockStation} onNavigate={() => setMobileOpen(false)} />
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ── Main content ────────────────────────────────────────────────── */}
      {/* AI Jane docked on a desktop: the page narrows, it isn't covered. */}
      <main className="flex-1 flex flex-col h-full overflow-hidden relative" style={{ paddingRight: "var(--jane-dock-w, 0px)" }}>
        <TopBar onMenu={handleMenuButton} fallbackTitle={currentPageName} onOpenSops={() => setSopsOpen(true)} showMessages={!accountantOnly} />
        {/* THE app scroll container for sidebar pages. The id is load-bearing:
            lib/scroll.ts and the modal scroll-keeper target it. overscroll-
            contain stops a top-of-page drag chaining into the browser's
            pull-to-refresh (which reloaded mid-shift — Graeme, 2026-09-07). */}
        {/* With a mouse, the right gutter clears the green Quick actions
            tab (44 px) so it never sits on top of a page's controls. */}
        {/* The page and, when open, the team list dock beside it — the page
            narrows to make room, like the left menu (Graeme, 2026-10-20). */}
        <div className="flex-1 flex min-h-0">
        {/* The page's window: a swipe slides the page across inside it and
            the next page in beside it (BusinessSwipe, touch screens only). */}
        <div className="flex-1 min-w-0 flex relative overflow-hidden">
        <div id="app-main-scroll" ref={mainScrollRef} className={cn("flex-1 min-w-0 overflow-y-auto overscroll-contain p-4 md:p-8 pb-[200px] relative", quickActionsHandleStyle(pointerKind) === "tab" && "pr-14 md:pr-14")}>
          {/* Weekly lean lesson reminder — every main page, until completed.
              Not for accountants: they're external, the lean curriculum and
              the rest of the team machinery aren't theirs (Graeme,
              2026-09-09). */}
          {!accountantOnly && (
            <div className="mb-4 empty:hidden">
              <LeanWeeklyStrip />
            </div>
          )}
          {/* A page a swipe slid into place is already there: no fade-in. */}
          <motion.div
            key={location}
            initial={arrivedBySlide(location) ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3 }}
          >
            {children}
          </motion.div>
        </div>
        {/* The founder's swipe into The Business, and paging through its
            tabs (touch screens only; listens to nothing otherwise). */}
        <BusinessSwipe pageRef={mainScrollRef} />
        </div>
        {!accountantOnly && <LayoutTeamListDock />}
        </div>
      </main>

      <StandardsSopsDialog open={sopsOpen} onClose={() => setSopsOpen(false)} currentStationType={null} />
      <NotificationFlash />
      {/* The big positive popup when a teammate finishes an improvement —
          flash banners handle everything else. Not for accountants. */}
      {!accountantOnly && <ImprovementCelebration />}

      {/* Caz is available to every logged-in TEAM user. The founder
          additionally gets recipe-design + memory powers; staff get a
          read-only look-up assistant (enforced server-side, not just
          here). Accountants get neither the dock nor the to-do machinery. */}
      {/* Accountants get the dock too, but only Improvement + Report issue
          (Graeme, 2026-11-03). */}
      <QuickActionsDock accountantOnly={accountantOnly} inLayout />
      {/* Weekly sales-derived DPT refresh — renders nothing except for
          managers/admins in the week it's due. */}
      <DptSuggestionPrompt />
    </div>
  );
}

/**
 * The quick-actions dock: the swipe-out panel from the orange tab (My to-dos,
 * Improvement, Report issue, Report defect / waste, Pull kanban, Ask Caz)
 * with its one-off walkthrough,
 * Caz herself, the to-do sheet and the unacknowledged-task interstitial.
 *
 * Self-contained so it can be mounted BOTH inside Layout and on full-screen
 * pages that render outside it — station screens had no dock at all, which
 * is where the team spends the day (Graeme, 2026-08-28). Deliberately not
 * mounted on the visitor kiosk or print views: the kiosk is handed to
 * members of the public, so app nav must stay unreachable there.
 */
export function QuickActionsDock({ accountantOnly = false, inLayout = false }: {
  /** Finance accountants (isBookkeeper, not admin): just "Improvement" and
   *  "Report issue" — none of the kitchen actions, lists or pop-ups
   *  (Graeme, 2026-11-03). */
  accountantOnly?: boolean;
  /** Rendered by the Layout, so AI Jane can dock beside the page. */
  inLayout?: boolean;
} = {}) {
  const { state } = useAuth();
  const user = state.status === "authenticated" ? state.user : null;
  const [assistantOpen, setAssistantOpen] = useState(false);
  // My to-dos: the docked panel, or the full-screen list on a station screen.
  const openMyTodos = useOpenMyTodos();
  const fullTodos = useFullTodos();
  const { closeFull } = fullTodos;
  useEffect(() => closeFull, [closeFull]);
  const [improvementOpen, setImprovementOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [kanbanOpen, setKanbanOpen] = useState(false);
  const [defectOpen, setDefectOpen] = useState(false);
  const [incidentOpen, setIncidentOpen] = useState(false);
  const [wishOpen, setWishOpen] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);
  // Add receipt or invoice → the Finance Inbox (Graeme, 17 Nov 2026): his by
  // default, and anyone granted it in Team & Access.
  const { can } = useFeatureAccess();
  const canAddReceipt = can("finance.add_receipt");
  const isFounder = user?.email === "graeme@thecalzonekitchen.co.uk";
  // Accident & incident reports are managers and admins only (the
  // /api/incidents router and the HACCP tab are behind the same guard).
  // Everyone can report (Graeme, 2026-11-19) — managers sign it in the diary.
  const canReportIncident = !!user;
  // AI Jane opens these same forms, filled in from the chat (27 Nov 2026).
  // The request object is held as-is so the forms' fill-in runs once, and
  // cleared when the form closes, so the next tap on a Quick action starts
  // empty.
  const [fromJane, setFromJane] = useState<JaneFormRequest | null>(null);
  const janeFill = <K extends JaneFormRequest["kind"]>(kind: K) => (fromJane?.kind === kind ? fromJane : undefined);
  const closeFrom = (close: () => void) => () => { close(); setFromJane(null); };
  const openFromJane = useCallback((req: JaneFormRequest) => {
    setFromJane(req);
    switch (req.kind) {
      case "improvement": setImprovementOpen(true); break;
      case "issue": setIssueOpen(true); break;
      case "incident": setIncidentOpen(true); break;
      case "defect": setDefectOpen(true); break;
      case "wish_list": setWishOpen(true); break;
      case "todo": openMyTodos(); break;
      // The server only offers this with the grant; the modal isn't mounted without it.
      case "receipt": if (canAddReceipt) setReceiptOpen(true); break;
      case "kanban": setKanbanOpen(true); break;
    }
  }, [openMyTodos, canAddReceipt]);

  if (!user) return null;

  if (accountantOnly) {
    return (
      <>
        <QuickActionsPanel
          only={["improvement", "issue"]}
          assistantOpen={false}
          onOpenAssistant={() => {}}
          onOpenTodos={() => {}}
          onOpenImprovement={() => setImprovementOpen(true)}
          onOpenIssue={() => setIssueOpen(true)}
          onOpenKanban={() => {}}
          onOpenDefect={() => {}}
          onOpenWishList={() => {}}
        />
        <RecordImprovementModal open={improvementOpen} onClose={() => setImprovementOpen(false)} />
        <RecordIssueModal open={issueOpen} onClose={() => setIssueOpen(false)} />
      </>
    );
  }

  return (
    <>
      <FoundersAssistant open={assistantOpen} onClose={() => setAssistantOpen(false)} isFounder={isFounder} canDock={inLayout} onOpenForm={openFromJane} />
      <QuickActionsPanel
        assistantOpen={assistantOpen}
        onOpenAssistant={() => setAssistantOpen(true)}
        onOpenTodos={() => openMyTodos()}
        onOpenImprovement={() => setImprovementOpen(true)}
        onOpenIssue={() => setIssueOpen(true)}
        onOpenKanban={() => setKanbanOpen(true)}
        onOpenDefect={() => setDefectOpen(true)}
        onOpenWishList={() => setWishOpen(true)}
        onOpenIncident={canReportIncident ? () => setIncidentOpen(true) : undefined}
        onOpenReceipt={canAddReceipt ? () => setReceiptOpen(true) : undefined}
      />
      {canAddReceipt && <AddReceiptModal open={receiptOpen} onClose={closeFrom(() => setReceiptOpen(false))} />}
      {canReportIncident && <ReportIncidentModal open={incidentOpen} onClose={closeFrom(() => setIncidentOpen(false))} initialText={janeFill("incident")?.text} />}
      <RecordImprovementModal open={improvementOpen} onClose={closeFrom(() => setImprovementOpen(false))} prefill={janeFill("improvement")} />
      <RecordIssueModal open={issueOpen} onClose={closeFrom(() => setIssueOpen(false))} prefill={janeFill("issue")} />
      <PullKanbanModal open={kanbanOpen} onClose={closeFrom(() => setKanbanOpen(false))} initialSearch={janeFill("kanban")?.text} />
      <RecordDefectModal open={defectOpen} onClose={closeFrom(() => setDefectOpen(false))} />
      <AddToWishListSheet open={wishOpen} onClose={closeFrom(() => setWishOpen(false))} prefill={janeFill("wish_list")} />
      {/* "Something's been added to the Wish List" — must-dismiss, founder
          and admins only (the server returns nothing for anyone else). */}
      <WishListAlert />
      <TodoSheet open={fullTodos.open} onClose={closeFull} />
      <TodoInterstitial />
      {/* 8am review of your own to-do list, for anyone who has it on (2026-10-24). */}
      <TodoMorningReview />
      {/* Station messages — must-confirm ones included — lock/banner ONLY on
          the station they were sent to (StationMessagesBanner in
          StationLayout), never app-wide: the app-wide pop-up let a sender
          dismiss a message before the station saw it (Graeme, 2026-09-29).
          Everywhere else they're in the Messages panel (top bar). */}
      <FixedNoticeInterstitial />
      <TestRequestCard />
    </>
  );
}

/** A Quick action other than AI Jane (27 Nov 2026): white, black words, and
 *  its colour as a thick outline and on its icon. Both classes are passed
 *  whole so Tailwind sees them. */
const outlinedTone = (border: string, icon: string) =>
  cn("bg-white text-black border-[3px] shadow-black/10", border, icon);

// The quick actions, in a panel that swipes out from the right (Graeme,
// 2026-10-09 — it was a small stack of pills; 2026-10-10 — swipe left from
// anywhere on the right half, a slim dotted handle instead of the big
// orange tab, and a LONG swipe right, buttons and all, to put it away).
// The X, the dimmed strip and Escape also close it; a tap on the handle
// opens it. ALWAYS starts
// shut: a shared iPad must never greet the next person with it open
// (Graeme, 2026-08-22). The swipe rules: lib/swipe-snap.ts.
function QuickActionsPanel({ only, assistantOpen, onOpenAssistant, onOpenTodos, onOpenImprovement, onOpenIssue, onOpenKanban, onOpenDefect, onOpenWishList, onOpenIncident, onOpenReceipt }: {
  /** Show just these actions (and no team lists) — the accountants' dock. */
  only?: string[];
  assistantOpen: boolean;
  onOpenAssistant: () => void;
  onOpenTodos: () => void;
  onOpenImprovement: () => void;
  onOpenIssue: () => void;
  onOpenKanban: () => void;
  onOpenDefect: () => void;
  onOpenWishList: () => void;
  /** Managers and admins only; absent → no "Report accident / incident" button. */
  onOpenIncident?: () => void;
  /** The "Add receipt or invoice" grant only; absent → no button. */
  onOpenReceipt?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { openDock } = useTeamListDock();
  const openTodoCount = useMyOpenTodoCount();
  const tour = useSwipePanelTour(open);
  const onOpenChange = useCallback((next: boolean) => setOpen(next), []);
  // Swiping it open from the right is off while the PIN lock or a
  // must-answer prompt is up (other pop-ups are caught at the swipe itself).
  const { pinLocked, peoplePinPrompt, peoplePinSetupPrompt } = useAuth();
  const promptShowing = useAnyPromptShowing();
  // On a swipeable Business page a right-to-left swipe turns the page, so
  // the panel opens from its handle only there (28 Nov 2026).
  const businessPaging = useBusinessPagerActive();
  const swipeAllowed = !pinLocked && !peoplePinPrompt && !peoplePinSetupPrompt && !promptShowing && !businessPaging;
  // Choosing an action puts the panel away, then opens the action.
  const run = (action: () => void) => () => { setOpen(false); action(); };
  // Team lists stay off station screens (Graeme, 2026-10-13), even for a
  // person ticked on a list: station iPads are shared and their session is
  // often not the person standing there (2026-10-14: kept hidden).
  const [location] = useLocation();
  const onStation = /\/station\//.test(location);
  const limited = only != null;
  // Report accident / incident (Graeme, 2026-10-13): asks "Is it an
  // accident or an incident?" and starts that report straight away
  // (report-incident-modal.tsx). Managers and admins only — the parent
  // passes onOpenIncident only to them.
  const canReportIncident = !!onOpenIncident;

  // AI Jane first and in full colour: she can open or fill in any of the
  // others (Graeme, 27 Nov 2026). The rest are white with black words and an
  // outline (and icon) in their usual colour, so the colour coding people
  // know stays.
  const actions: Array<{ key: string; label: string; hint: string; icon: typeof ListTodo; tone: string; onClick: () => void; badge?: number; hidden?: boolean; wide?: boolean }> = [
    { key: "assistant", label: `Ask ${ASSISTANT_NAME}`, hint: "Ask anything, or tell her what to report or add", icon: JaneAvatar, tone: "bg-orange-500 text-white shadow-orange-500/30", onClick: run(onOpenAssistant), hidden: assistantOpen, wide: true },
    { key: "todos", label: "My to-dos", hint: "What's on your list", icon: ListTodo, tone: outlinedTone("border-primary", "[&>svg]:text-primary"), onClick: run(onOpenTodos), badge: openTodoCount },
    // Record Improvement replaced Quick Idea (Graeme, 2026-08-28); Record
    // Issue sits beside it — a safety issue is often both.
    { key: "improvement", label: "Improvement", hint: "Before & after photo", icon: Lightbulb, tone: outlinedTone("border-blue-500", "[&>svg]:text-blue-500"), onClick: run(onOpenImprovement) },
    { key: "issue", label: "Report issue", hint: "Something's wrong or unsafe", icon: AlertTriangle, tone: outlinedTone("border-rose-500", "[&>svg]:text-rose-500"), onClick: run(onOpenIssue) },
    { key: "incident", label: REPORT_INCIDENT_LABEL, hint: "Someone hurt, something went wrong, or something found in food", icon: ShieldAlert, tone: outlinedTone("border-red-700", "[&>svg]:text-red-700"), onClick: run(() => onOpenIncident?.()), hidden: !canReportIncident },
    // Defects & waste (2026-10-01, waste 2026-10-09): product that can't go
    // out, or anything binned — from anywhere, never a station button.
    { key: "defect", label: REPORT_DEFECT_LABEL, hint: "Mislabel, binned, left out…", icon: AlertOctagon, tone: outlinedTone("border-amber-600", "[&>svg]:text-amber-600"), onClick: run(onOpenDefect) },
    // Wish List (Graeme, 23 Oct 2026): paste a link to ask for kit.
    { key: "wish-list", label: `Add to ${WISH_LIST_NAME}`, hint: WISH_LIST_SUBTITLE, icon: Gift, tone: outlinedTone("border-pink-500", "[&>svg]:text-pink-500"), onClick: run(onOpenWishList) },
    { key: "receipt", label: "Add receipt or invoice", hint: "Photo straight to the Finance Inbox", icon: Receipt, tone: outlinedTone("border-emerald-600", "[&>svg]:text-emerald-600"), onClick: run(() => onOpenReceipt?.()), hidden: !onOpenReceipt },
    { key: "kanban", label: "Pull kanban", hint: "Scan or pick an item", icon: ScanLine, tone: outlinedTone("border-violet-500", "[&>svg]:text-violet-500"), onClick: run(onOpenKanban) },
  ].map(a => (only && !only.includes(a.key) ? { ...a, hidden: true } : a));

  return (
    <>
      <SwipePanel
        open={open}
        onOpenChange={onOpenChange}
        title="Quick actions"
        tabLabel={limited
          ? "Quick actions — swipe left from the right of the screen (or tap here) to open: Improvement, Report issue"
          : `Quick actions — swipe left from the right of the screen (or tap here) to open: Ask ${ASSISTANT_NAME}, My to-dos, Improvement, Report issue,${canReportIncident ? ` ${REPORT_INCIDENT_LABEL},` : ""} ${REPORT_DEFECT_LABEL}, Add to ${WISH_LIST_NAME}, Pull kanban`}
        highlightTab={tour.active && tour.step === "try"}
        badge={limited ? undefined : openTodoCount}
        edgeSwipeEnabled={swipeAllowed}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {actions.filter(a => !a.hidden).map(a => (
            <button
              key={a.key}
              type="button"
              onClick={a.onClick}
              className={cn("relative min-h-[96px] rounded-3xl px-5 py-4 flex items-center gap-4 text-left shadow-lg active:scale-[0.99] transition-transform", a.wide && "sm:col-span-2", a.tone)}
            >
              <a.icon className="w-9 h-9 shrink-0" />
              <span className="min-w-0">
                <span className="block text-xl font-bold leading-tight">{a.label}</span>
                <span className="block text-sm opacity-90">{a.hint}</span>
              </span>
              {a.badge != null && a.badge > 0 && (
                <span className={cn("ml-auto min-w-[32px] h-8 px-2 rounded-full text-base font-bold flex items-center justify-center tabular-nums", a.key === "assistant" ? "bg-white/25" : "bg-primary text-primary-foreground")}>{a.badge}</span>
              )}
            </button>
          ))}
        </div>
        {/* A list opens in the docked panel, not the full page (Graeme,
            2026-10-20); "All lists" still goes to the page. */}
        {!onStation && !limited && <TeamListsPanelSection onNavigate={() => setOpen(false)} onOpenList={id => { setOpen(false); openDock(id); }} />}
      </SwipePanel>
      <SwipePanelTourCard tour={tour} />
    </>
  );
}

function TopBar({ onMenu, fallbackTitle, onOpenSops, showMessages }: { onMenu: () => void; fallbackTitle: string; onOpenSops: () => void; showMessages: boolean }) {
  const header = usePageHeaderValue();
  const title = header?.title ?? fallbackTitle;
  // Pages that ARE a station's working screen (Order Packing Live is the
  // packing station) carry that station's contacts like a station screen
  // does: pinned numbers always visible, the rest behind Contacts.
  const [location] = useLocation();
  const pageStations = PAGE_STATION_KEYS[location];
  const [contactsOpen, setContactsOpen] = useState(false);
  const phone = usePhoneHeader();

  return (
    <header className={TOP_BAR_CLASS}>
      {/* Always visible: opens the drawer on phones, collapses/restores the
          sidebar on tablet/desktop — one obvious place to get the menu back. */}
      <button
        onClick={onMenu}
        aria-label="Toggle menu"
        title="Toggle menu"
        className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors flex-shrink-0"
      >
        <Menu className="w-5 h-5" />
      </button>
      <h1 className="font-display font-bold text-xl text-foreground tracking-tight truncate min-w-0 flex-1">
        {title}
      </h1>
      {/* On a station's working screen the pinned contact chip takes this
          slot — a number to call beats a subtitle on an iPad-width bar. */}
      {header?.description && !pageStations && (
        <span className="hidden lg:block text-sm text-muted-foreground flex-shrink-0 truncate max-w-xs">
          {header.description}
        </span>
      )}
      {/* This page's own SOPs — "Show me how" plus attach — on every screen,
          keyed by route. fallbackTitle (the nav name) labels it, not the
          header title: pages like packing retitle per order, and an SOP
          created here should be named for the PAGE, not order #133647. */}
      {pageStations && contactsOpen && (
        <StationContactsDialog stationKeys={pageStations} stationLabel={fallbackTitle} onClose={() => setContactsOpen(false)} />
      )}
      {phone ? (
        <>
          {/* Phone: the page's own action stays on the bar; everything else
              (SOPs, + SOP, name pill, Messages, the bell, station contacts)
              folds into one menu at the top right (Graeme, 2026-10-10). */}
          {header?.action && (
            <div className="flex-shrink-0">
              {header.action}
            </div>
          )}
          <MobileHeaderMenu
            pageLabel={fallbackTitle}
            onOpenSops={onOpenSops}
            showMessages={showMessages}
            stationKeys={pageStations ? [...pageStations] : null}
            onOpenContacts={() => setContactsOpen(true)}
          />
        </>
      ) : (
        <>
          {pageStations && (
            <>
              <StationPinnedContacts stationKeys={pageStations} />
              <StationContactsButton onClick={() => setContactsOpen(true)} />
            </>
          )}
          <PageSopButton pageLabel={fallbackTitle} />
          <CurrentUserBadge />
          <button
            onClick={onOpenSops}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border border-border text-muted-foreground hover:text-foreground hover:bg-secondary/60 transition-colors flex-shrink-0"
            title="Standards & SOPs"
          >
            <BookOpen className="w-4 h-4" />
            <span className="hidden sm:inline">SOPs</span>
          </button>
          {/* Team messages — the same button, in the same place, on every page
              (station screens put it in the same spot of their own bar). On a
              page that IS a station's screen (Order Packing Live) it shows that
              station's messages too. Not for external accountants. */}
          {showMessages && <MessagesButton at={pageStations ?? []} />}
          <NotificationBell />
          {/* The page's own buttons drop to a second row rather than run
              off the edge (#359) — see lib/top-bar-layout.ts. */}
          {header?.action && (
            <div className={TOP_BAR_ACTIONS_CLASS}>
              {header.action}
            </div>
          )}
        </>
      )}
    </header>
  );
}
