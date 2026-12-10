import React from "react";
import { Switch, Route, Router as WouterRouter, Redirect, useLocation, useSearch } from "wouter";
import { useFounderArea } from "@/hooks/use-founder-area";
import { QueryClient, QueryClientProvider, MutationCache, QueryCache } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/contexts/auth-context";
import { usePagePermissions } from "@/hooks/use-page-permissions";
import { useFeatureAccess } from "@/hooks/use-feature-access";
import { featureForPage } from "@workspace/feature-registry";
import { Layout } from "@/components/layout";
import { PinSetupModal } from "@/components/pin-setup-modal";
import { AppErrorBoundary } from "@/components/error-boundary";
import { NetworkStatusBanner } from "@/components/network-status-banner";
import { StagingEnvBanner } from "@/components/staging-env-banner";
import { PullToRefresh } from "@/components/pull-to-refresh";
import Dashboard from "@/pages/dashboard";
import TeamListsPage from "@/pages/team-lists";
import WishListPage from "@/pages/wish-list";
import StationChangesPage from "@/pages/station-changes";
import MeetingPage from "@/pages/meeting";
import VisitorCheckIn from "@/pages/visitor-check-in";
import PackReport from "@/pages/pack-report";
import ShortOnThePack from "@/pages/short-on-the-pack";
import EndOfDayMeeting from "@/pages/end-of-day";
import LabelLiveTest from "@/pages/label-live-test";
import Ingredients from "@/pages/ingredients";
import Inventory from "@/pages/inventory";
import ToolsPage from "@/pages/tools";
import OrderEmailTemplatePage from "@/pages/order-email-template";
import LabelPrinterPage from "@/pages/label-printer";
import LabelStockCheck from "@/pages/label-stock-check";
import SubRecipes from "@/pages/sub-recipes";
import Recipes from "@/pages/recipes";
import ProductLabelsPage from "@/pages/product-labels";
import BarcodesPage from "@/pages/barcodes";
import ProductLabelSettingsPage from "@/pages/product-label-settings";
import ProductLabelRecipePage from "@/pages/product-label-recipe";
import QuidWordsPage from "@/pages/quid-words";
import ProductionPlans from "@/pages/production-plans";
import QueuedProductionPage from "@/pages/queued-production";
import StationPage from "@/pages/station";
import Stock from "@/pages/stock";
import Sales from "@/pages/sales";
import Dispatches from "@/pages/dispatches";
import CaseOrders from "@/pages/case-orders";
import Suppliers from "@/pages/suppliers";
import ContactsPage from "@/pages/contacts";
import FinancePage from "@/pages/finance";
import Supplies from "@/pages/supplies";
import Settings from "@/pages/settings";
import LeanCave from "@/pages/lean-cave";
import FillingReportPage from "@/pages/filling-report";
import LeanStart from "@/pages/lean-start";
import ReturnToWorkPage from "@/pages/return-to-work";
import PeoplePinPage from "@/pages/people-pin";
import MyEmergencyContactPage from "@/pages/my-emergency-contact";
import PeopleSection from "@/pages/people";
import Reports from "@/pages/reports";
import KpisPage from "@/pages/kpis";
import { legacyKpiHref } from "@/lib/kpis-page";
import Improvements from "@/pages/improvements";
import EmployeeHub from "@/pages/employee-hub";
import Fulfilment from "@/pages/fulfilment";
import ApcChecks from "@/pages/apc-checks";
import BulkOrderChanges from "@/pages/bulk-order-changes";
import Locations from "@/pages/locations";
import Orders from "@/pages/orders";
import Deliveries from "@/pages/deliveries";
import FounderView from "@/pages/founder";
import FounderPnL from "@/pages/founder-pnl";
import FounderOrders from "@/pages/founder-orders";
import FounderFocus from "@/pages/founder-focus";
import FounderSales from "@/pages/founder-sales";
import FounderAbTests from "@/pages/founder-ab-tests";
import FounderFloor from "@/pages/founder-floor";
import FounderAds from "@/pages/founder-ads";
import FounderLiveOffers from "@/pages/founder-live-offers";
import FounderBundleBuilder from "@/pages/founder-bundle-builder";
import FounderBonus from "@/pages/founder-bonus";
import FounderInvestorReport from "@/pages/founder-investor-report";
import TestBoxesPage from "@/pages/test-boxes";
import FounderContracts from "@/pages/founder-contracts";
import FounderFixQueue from "@/pages/founder-fix-queue";
import TestRequestsPage from "@/pages/test-requests";
import DocumentViewer from "@/pages/document-viewer";
import StockControl from "@/pages/stock-control";
import StockAccuracy from "@/pages/stock-accuracy";
import Traceability from "@/pages/traceability";
import WarningLog from "@/pages/warning-log";
import Surveys from "@/pages/surveys";
import TrainingMatrix from "@/pages/training-matrix";
import { stationTrainingPath } from "@/lib/training-sections";
import LeanCurriculum from "@/pages/lean-curriculum";
import ScanPage from "@/pages/scan";
import Onboarding from "@/pages/onboarding";
import NotFound from "@/pages/not-found";
import FireActionNoticePrint from "@/pages/print/fire-action-notice";
import FireSafetyEquipmentAuditPrint from "@/pages/print/fire-safety-equipment-audit";
import RecipePnLReport from "@/pages/print/recipe-pnl";
import SopStepsPrint from "@/pages/print/sop-steps";
import Login from "@/pages/login";
import AcceptInvite from "@/pages/accept-invite";
import ForgotPassword from "@/pages/forgot-password";
import ResetPassword from "@/pages/reset-password";
import { Loader2 } from "lucide-react";
import { PinLockOverlay } from "@/components/pin-lock-overlay";
import { PeoplePinOverlay } from "@/components/people-pin-overlay";
import { PeoplePinSetupCard } from "@/components/people-pin-setup-card";
import { EmergencyContactPrompt } from "@/components/emergency-contacts/emergency-contact-prompt";
import { DailyCheckin } from "@/components/daily-checkin";
import { PasswordResetGate } from "@/components/password-reset-gate";
import { LeanReviewPage } from "@/components/lean-weekly-review";
import { toast } from "@/hooks/use-toast";

function isApiError(error: unknown): error is { status: number; message: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as Record<string, unknown>).status === "number"
  );
}

function shouldRetry(failureCount: number, error: unknown): boolean {
  if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      if (isApiError(error) && error.status === 401) return;
      console.error("[QueryCache] Query error:", error);
    },
  }),
  mutationCache: new MutationCache({
    onError: (error) => {
      if (isApiError(error) && error.status === 401) return;
      console.error("[MutationCache] Mutation error:", error);
    },
  }),
  defaultOptions: {
    queries: {
      retry: shouldRetry,
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: "always",
    },
    mutations: {
      retry: false,
    },
  },
});

const PUBLIC_PATHS = ["/accept-invite", "/forgot-password", "/reset-password"];

function ProtectedRoute({ component: Component, pageKey }: { component: React.ComponentType; pageKey: string }) {
  const { state } = useAuth();
  const { canAccess } = usePagePermissions();
  const { can } = useFeatureAccess();
  const role = state.status === "authenticated" ? state.user.role : "viewer";
  // Role first (the general level), then a grant for this one page. The
  // page → feature map used to be hand-written here AND on the server; it now
  // comes off the registry, so a new page is one entry, not two edits.
  const feature = featureForPage(pageKey);
  if (!canAccess(role, pageKey) && !(feature && can(feature.key))) return <Redirect to="/" />;
  return <Component />;
}

// Accountants (isBookkeeper, non-admin) land on Finance — the rest of the
// planner is production noise to them.
function HomeRoute() {
  const { state } = useAuth();
  const u = state.status === "authenticated" ? (state.user as { role?: string; isBookkeeper?: boolean }) : null;
  if (u && u.role !== "admin" && u.isBookkeeper) return <Redirect to="/finance" />;
  return <Dashboard />;
}

// /founder → the first Business tab this person may open, or home if none.
function FounderHome() {
  const { ready, home } = useFounderArea();
  if (!ready) return null;
  return <Redirect to={home ?? "/"} />;
}

// For moved pages: send old links to the new address, keeping ?query.
/** An old KPI address → Analytics → KPIs (17 Nov 2026), keeping its query. */
function LegacyKpiRedirect({ path }: { path: string }) {
  const search = useSearch();
  return <Redirect to={legacyKpiHref(path, search) ?? "/analytics/kpis"} replace />;
}

/** Analytics; its old Production KPIs / Packing Speed tabs now open the KPIs page. */
function ReportsRoute() {
  const search = useSearch();
  const kpis = legacyKpiHref("/reports", search);
  if (kpis) return <Redirect to={kpis} replace />;
  return <ProtectedRoute component={Reports} pageKey="/reports" />;
}

function RedirectKeepingQuery({ to }: { to: string }) {
  const search = useSearch();
  return <Redirect to={search ? `${to}?${search}` : to} replace />;
}

function Router() {
  return (
    <Switch>
      {/* Station pages — full-screen, no sidebar layout */}
      <Route path="/plans/:planId/station/:stationType" component={StationPage} />

      {/* Morning Meeting — full-screen slideshow */}
      <Route path="/meeting" component={MeetingPage} />

      {/* Visitor check-in — full-screen kiosk, no sidebar. The iPad gets
          handed to a visitor, so the app nav must not be reachable. */}
      <Route path="/visitor-check-in" component={VisitorCheckIn} />
      {/* Where a QR scanned by a phone's own camera app lands. */}
      <Route path="/scan" component={ScanPage} />
      <Route path="/scan/:type/:id" component={ScanPage} />

      {/* Print / resource pages — full-screen, no sidebar, print-optimised */}
      <Route path="/print/fire-action-notice" component={FireActionNoticePrint} />
      <Route path="/print/fire-safety-equipment-audit" component={FireSafetyEquipmentAuditPrint} />
      <Route path="/print/recipe-pnl" component={RecipePnLReport} />
      <Route path="/print/sop/:id" component={SopStepsPrint} />

      {/* All other pages with sidebar layout */}
      <Route>
        {() => (
          <Layout>
            <Switch>
              <Route path="/" component={HomeRoute} />
              <Route path="/pack-report" component={PackReport} />
              <Route path="/short-on-the-pack" component={ShortOnThePack} />
              <Route path="/end-of-day" component={EndOfDayMeeting} />
              <Route path="/label-live-test" component={LabelLiveTest} />
              <Route path="/inventory" component={Inventory} />
              <Route path="/inventory/tools" component={ToolsPage} />
              <Route path="/inventory/tools/order-email-template" component={OrderEmailTemplatePage} />
              <Route path="/inventory/tools/label-printer" component={LabelPrinterPage} />
              <Route path="/inventory/tools/label-stock-check" component={LabelStockCheck} />
              <Route path="/ingredients">{() => <Redirect to="/inventory?tab=ingredients" />}</Route>
              <Route path="/sub-recipes" component={SubRecipes} />
              <Route path="/recipes" component={Recipes} />
              {/* Product labels (Stage 1 — proofs, live versions; no printing yet) */}
              <Route path="/labels" component={ProductLabelsPage} />
              <Route path="/labels/settings" component={ProductLabelSettingsPage} />
              <Route path="/labels/quid" component={QuidWordsPage} />
              <Route path="/labels/:id" component={ProductLabelRecipePage} />
              {/* Barcodes: set in the app, the scanner's source of truth */}
              <Route path="/barcodes" component={BarcodesPage} />
              <Route path="/plans" component={ProductionPlans} />
              <Route path="/plans/queued" component={QueuedProductionPage} />
              <Route path="/improvements" component={Improvements} />
              <Route path="/stock" component={Stock} />
              <Route path="/sales">{() => <ProtectedRoute component={Sales} pageKey="/sales" />}</Route>
              <Route path="/dispatches" component={Dispatches} />
              <Route path="/case-orders" component={CaseOrders} />
              <Route path="/suppliers" component={Suppliers} />
              <Route path="/contacts" component={ContactsPage} />
              {/* Team lists — shared recurring routines (Graeme, 2026-10-13). Admins + the
                  people ticked on each list; server-enforced. Reached from the dashboard card and quick actions. */}
              <Route path="/lists" component={TeamListsPage} />
              <Route path="/lists/:id" component={TeamListsPage} />
              {/* Wish List — equipment & things we need (Graeme, 23 Oct 2026). Everyone signed in. */}
              <Route path="/wish-list" component={WishListPage} />
              {/* Station changes — tag System Updates by station and attach walkthroughs
                  (27 Oct 2026). System Updates managers; the API enforces it. */}
              <Route path="/station-changes" component={StationChangesPage} />
              <Route path="/finance/cash-flow" component={FinancePage} />
              <Route path="/finance/payroll" component={FinancePage} />
              <Route path="/finance/pnl" component={FinancePage} />
              <Route path="/finance/deliveries" component={FinancePage} />
              <Route path="/finance/inbox" component={FinancePage} />
              <Route path="/finance/invoices" component={FinancePage} />
              <Route path="/finance" component={FinancePage} />
              <Route path="/supplies">{() => <Redirect to="/inventory?tab=supplies" />}</Route>
              <Route path="/orders" component={Orders} />
              <Route path="/fulfilment">{() => <ProtectedRoute component={Fulfilment} pageKey="/fulfilment" />}</Route>
              {/* Orders that went out on an old or cancelled APC booking (incident
                  #136845). Courier managers; the API enforces the same. */}
              {/* One "APC check" page, two tabs: Saturday deliveries (the
                  Friday dispatch check) and Consignments (27 Nov 2026). The
                  old Friday check link opens the Saturday tab. */}
              <Route path="/fulfilment/apc-check">{() => <ProtectedRoute component={ApcChecks} pageKey="/fulfilment" />}</Route>
              <Route path="/fulfilment/bulk-orders">{() => <ProtectedRoute component={BulkOrderChanges} pageKey="/fulfilment" />}</Route>
              <Route path="/fulfilment/friday-check">{() => <Redirect to="/fulfilment/apc-check?tab=saturday" />}</Route>
              <Route path="/locations">{() => <ProtectedRoute component={Locations} pageKey="/locations" />}</Route>
              {/* Kanban board retired — kanban config lives on the ingredient
                  edit form, and scanning a card queues it for today's order
                  (orders page / quick-report scanner). */}
              <Route path="/kanbans">{() => <Redirect to="/orders" />}</Route>
              <Route path="/deliveries" component={Deliveries} />
              <Route path="/stock-control" component={StockControl} />
              {/* Expected vs counted stock — managers only (API enforces it too). */}
              <Route path="/stock-accuracy">{() => <ProtectedRoute component={StockAccuracy} pageKey="/stock-accuracy" />}</Route>
              <Route path="/traceability">{() => <ProtectedRoute component={Traceability} pageKey="/traceability" />}</Route>
              <Route path="/warning-log">{() => <ProtectedRoute component={WarningLog} pageKey="/warning-log" />}</Route>
              {/* Product Hub retired 12 Oct 2026 — its decks, nutrition and
                  data health now live in Product Labels (?tab=health kept). */}
              <Route path="/product-hub">{() => <RedirectKeepingQuery to="/labels" />}</Route>
              <Route path="/surveys">{() => <ProtectedRoute component={Surveys} pageKey="/surveys" />}</Route>
              {/* The Business — a site within a site; FounderNav (shared tab
                  strip) covers the side-trips. /founder lands on the first tab
                  the viewer may open: Numbers for Graeme (he wants the numbers
                  first, 2026-09-18), Numbers or Sales & Marketing for someone
                  he has granted them to (2026-09-29). Each page guards itself
                  and sends anyone else to a tab they can open. */}
              <Route path="/founder" component={FounderHome} />
              <Route path="/founder/numbers" component={FounderView} />
              {/* Orders (28 Nov 2026): the Every order table, left of Numbers —
                  a tab on touch screens only; same door as Numbers. */}
              <Route path="/founder/orders" component={FounderOrders} />
              <Route path="/founder/pnl" component={FounderPnL} />
              <Route path="/founder/focus" component={FounderFocus} />
              <Route path="/founder/sales" component={FounderSales} />
              <Route path="/founder/ab-tests" component={FounderAbTests} />
              <Route path="/founder/floor" component={FounderFloor} />
              <Route path="/founder/ads" component={FounderAds} />
              <Route path="/founder/live-offers" component={FounderLiveOffers} />
              <Route path="/founder/bundle-builder" component={FounderBundleBuilder} />
              <Route path="/founder/bonus" component={FounderBonus} />
              <Route path="/founder/investor-report" component={FounderInvestorReport} />
              {/* Contracts moved into People, Fix queue to its own sidebar line
                  (2026-09-29). Old links keep working, query string and all
                  (?fromUploaded= pre-fills a new contract). */}
              <Route path="/founder/contracts">{() => <RedirectKeepingQuery to="/people/contracts" />}</Route>
              <Route path="/founder/fix-queue">{() => <RedirectKeepingQuery to="/fix-queue" />}</Route>
              <Route path="/fix-queue" component={FounderFixQueue} />
              {/* Test boxes — reached from Sales & Marketing; same access. */}
              <Route path="/test-boxes" component={TestBoxesPage} />
              <Route path="/test-boxes/:id" component={TestBoxesPage} />
              <Route path="/reports">{() => <ReportsRoute />}</Route>
              {/* Every KPI in one place (Graeme, 17 Nov 2026). Team efficiency
                  (managers/admins, server-enforced) and Defects & waste
                  (anyone signed in may record) are tabs on it; the old
                  addresses land on the matching tab. */}
              <Route path="/analytics/kpis" component={KpisPage} />
              <Route path="/analytics/efficiency">{() => <LegacyKpiRedirect path="/analytics/efficiency" />}</Route>
              <Route path="/analytics/defects">{() => <LegacyKpiRedirect path="/analytics/defects" />}</Route>
              <Route path="/analytics/production-kpis">{() => <LegacyKpiRedirect path="/analytics/production-kpis" />}</Route>
              {/* Forced testing (Graeme, 2026-10-10). Managers/admins; server-enforced. */}
              <Route path="/test-requests" component={TestRequestsPage} />
              {/* Training is for everyone: station matrices are self-service;
                  the stored matrices inside are manager-only (lib/training-sections). */}
              <Route path="/training">{() => <ProtectedRoute component={TrainingMatrix} pageKey="/training" />}</Route>
              <Route path="/training/stations/:station">{() => <ProtectedRoute component={TrainingMatrix} pageKey="/training" />}</Route>
              {/* Station training used to be its own page — keep old links working. */}
              <Route path="/station-training">{() => <Redirect to={stationTrainingPath()} />}</Route>
              <Route path="/station-training/:station">{(p: { station: string }) => <Redirect to={stationTrainingPath(p.station)} />}</Route>
              <Route path="/lean-curriculum">{() => <ProtectedRoute component={LeanCurriculum} pageKey="/lean-curriculum" />}</Route>
              <Route path="/lean-cave" component={LeanCave} />
              {/* Weekly leftover-filling report — opens from the Monday to-do; the API is manager/admin only. */}
              <Route path="/filling-report" component={FillingReportPage} />
              <Route path="/lean-review" component={LeanReviewPage} />
              <Route path="/lean-start" component={LeanStart} />
              <Route path="/return-to-work" component={ReturnToWorkPage} />
              <Route path="/account/people-pin" component={PeoplePinPage} />
              <Route path="/account/emergency-contact" component={MyEmergencyContactPage} />
              {/* People: the list, and each person's record. Same component on
                  both so the People PIN gate stays mounted between them. */}
              <Route path="/people" component={PeopleSection} />
              {/* Employment contracts & starter forms — founder/HR only (the
                  page and every /api/contracts route check the account). Must
                  come before /people/:userId. */}
              <Route path="/people/contracts" component={FounderContracts} />
              <Route path="/people/:userId/review" component={PeopleSection} />
              <Route path="/people/:userId" component={PeopleSection} />
              <Route path="/hub" component={EmployeeHub} />
              <Route path="/documents/:id" component={DocumentViewer} />
              <Route path="/settings" component={Settings} />
              <Route component={NotFound} />
            </Switch>
          </Layout>
        )}
      </Route>
    </Switch>
  );
}

function AuthGate() {
  const { state, pinLocked, peoplePinPrompt, peoplePinSetupPrompt, refreshUser } = useAuth();
  const [location] = useLocation();

  const isPublicPath = PUBLIC_PATHS.some(p => location.startsWith(p));

  if (isPublicPath) {
    return (
      <Switch>
        <Route path="/accept-invite" component={AcceptInvite} />
        <Route path="/forgot-password" component={ForgotPassword} />
        <Route path="/reset-password" component={ResetPassword} />
      </Switch>
    );
  }

  if (state.status === "loading") {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary/50" />
      </div>
    );
  }

  if (state.status === "unauthenticated") {
    return <Login />;
  }

  const user = state.user;
  // Order: set password (accept-invite) → set PIN → onboarding form → app.
  if (!user.hasPin) {
    return (
      <PinSetupModal
        user={user}
        required
        onClose={() => {}}
        onComplete={async () => {
          await refreshUser();
        }}
      />
    );
  }

  if (user.onboardingRequired && !user.onboardingCompletedAt) {
    return <Onboarding onComplete={async () => { await refreshUser(); }} />;
  }

  return (
    <>
      <PasswordResetGate />
      <Router />
      {pinLocked && <PinLockOverlay />}
      {!pinLocked && peoplePinPrompt && <PeoplePinOverlay />}
      {!pinLocked && peoplePinSetupPrompt && <PeoplePinSetupCard />}
      {/* The daily improvement check-in — first sign-in of each London day,
          after the PIN pad and People prompts, before every other pop-up
          (they wait on its "daily-checkin" prompt key). */}
      <DailyCheckin />
      {/* "Add your emergency contact" — at sign-in only, never over the PIN pad
          or the People prompts; "Not now" lasts until the next sign-in. */}
      <EmergencyContactPrompt />
    </>
  );
}

function App() {
  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <AuthProvider>
            <StagingEnvBanner />
            <NetworkStatusBanner />
            <PullToRefresh />
            <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
              <AuthGate />
            </WouterRouter>
          </AuthProvider>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}

export default App;
