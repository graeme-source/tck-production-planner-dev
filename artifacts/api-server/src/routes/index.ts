import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import healthRouter from "./health";
import authRouter from "./auth";
import storageRouter from "./storage";
import ingredientsRouter from "./ingredients";
import publicDateLockedProductsRouter from "./public-date-locked-products";
import ingredientDeclarationsRouter from "./ingredient-declarations";
import ingredientDeliverySurplusRouter from "./ingredient-delivery-surplus";
import subRecipesRouter from "./sub-recipes";
import subRecipeLineOrderRouter from "./sub-recipe-line-order";
import subRecipeLabelUsageRouter from "./sub-recipe-label-usage";
import subRecipePrepTimeRouter from "./sub-recipe-prep-time";
import userToursRouter from "./user-tours";
import testRequestsRouter from "./test-requests";
import recipesRouter from "./recipes";
import recipeArchiveRouter from "./recipe-archive";
import recipeShopifyProductRouter from "./recipe-shopify-product";
import recipeColoursRouter from "./recipe-colours";
import recipeProductionRouteRouter from "./recipe-production-route";
import recipeQuidRouter from "./recipe-quid";
import productionPlansRouter from "./production-plans";
import stationBreakNotesRouter from "./station-break-notes";
import buildingTablesRouter from "./building-tables";
import buildingTargetFinishRouter from "./building-target-finish";
import doughMixProgressRouter from "./dough-mix-progress";
import dptSettingsRouter from "./dpt-settings";
import dptSchedulesRouter from "./dpt-schedules";
import timingStandardsRouter from "./timing-standards";
import timingHealthRouter from "./timing-health";
import stockCheckHistoryRouter from "./stock-check-history";
import stockCheckUnitsRouter from "./stock-check-units";
import stockCheckExpectedRouter from "./stock-check-expected";
import stockCheckUseByRouter from "./stock-check-use-by";
import stockAccuracyRouter from "./stock-accuracy";
import traceabilityRouter from "./traceability";
import teamEfficiencyRouter from "./team-efficiency";
import finishTimesRouter from "./finish-times";
import prepTimesRouter from "./prep-times";
import dptCalculatorRouter from "./dpt-calculator";
import stockRouter from "./stock";
import stockItemsRouter from "./stock-items";
import stockGatingRouter from "./stock-gating";
import salesRouter from "./sales";
import dispatchesRouter from "./dispatches";
import suppliersRouter from "./suppliers";
import supplierPaymentRouter from "./supplier-payment";
import usersRouter from "./users";
import categoryDefaultsRouter from "./category-defaults";
import shopifyRouter from "./shopify";
import pagePermissionsRouter from "./page-permissions";
import appSettingsRouter from "./app-settings";
import reportsRouter from "./reports";
import runRateDayRouter from "./run-rate-day";
import improvementKpiCreditRouter from "./improvement-kpi-credit";
import fulfilmentRouter from "./fulfilment";
import fulfilAttemptsRouter from "./fulfil-attempts";
import chargebackHoldsRouter from "./chargeback-holds";
import cancelledOrderLabelsRouter from "./cancelled-order-labels";
import fulfilmentAvailabilityRouter from "./fulfilment-availability";
import apcBookingIssuesRouter from "./apc-booking-issues";
import apcConsignmentCheckRouter from "./apc-consignment-check";
import apcDuplicateConsignmentsRouter from "./apc-duplicate-consignments";
import fridayDispatchCheckRouter from "./friday-dispatch-check";
import apcTrackingHealthRouter from "./apc-tracking-health";
import dptSuggestionsRouter from "./dpt-suggestions";
import temperatureRecordsRouter from "./temperature-records";
import ovenEventsRouter from "./oven-events";
import invitesRouter from "./invites";
import storageLocationsRouter from "./storage-locations";
import stockTransfersRouter from "./stock-transfers";
import dptIngredientRequirementsRouter from "./dpt-ingredient-requirements";
import kanbansRouter from "./kanbans";
import kanbanCardsRouter from "./kanban-cards";
import ordersRouter from "./orders";
import supplierPricingRouter from "./supplier-pricing";
import orderSplitsRouter from "./order-splits";
import standingOrdersRouter from "./standing-orders";
import deliveriesRouter from "./deliveries";
import goodsInInvoiceRouter from "./goods-in-invoice";
import unexpectedDeliveriesRouter from "./unexpected-deliveries";
import shortDeliveryReportsRouter from "./short-delivery-reports";
import stockControlRouter from "./stock-control";
import eightPackStockRouter from "./eight-pack-stock";
import founderPanelsRouter from "./founder-panels";
import improvementsRouter from "./improvements";
import improvementThreadRouter from "./improvement-thread";
import improvementReclassifyRouter from "./improvement-reclassify";
import improvementCreditWeightRouter from "./improvement-credit-weight";
import dailyCheckinRouter from "./daily-checkin";
import andonRouter from "./andon";
import issueCheckRouter from "./issue-check";
import reportChatRouter from "./report-chat";
import qrRouter from "./qr";
import pnlRouter from "./pnl";
import pnlQboRouter from "./pnl-qbo";
import profitTrackerRouter from "./profit-tracker";
import pnlSoldVsDispatchedRouter from "./pnl-sold-vs-dispatched";
import checklistsRouter from "./checklists";
import improvementPromptRouter from "./improvement-prompt";
import checklistReadingsRouter from "./checklist-readings";
import cookChillRouter from "./cook-chill";
import curiosityRouter from "./curiosity";
import notificationsRouter from "./notifications";
import employeesRouter from "./employees";
import returnToWorkRouter from "./return-to-work";
import stationMessagesRouter from "./station-messages";
import messagesRouter from "./messages";
import contactsRouter from "./contacts";
import teamListsRouter from "./team-lists";
import apcPostcodeOverridesRouter from "./apc-postcode-overrides";
import staffEmergencyContactsRouter from "./staff-emergency-contacts";
import employeeReviewsRouter from "./employee-reviews";
import peopleRouter from "./people";
import { requirePeopleUnlock } from "../middleware/people-unlock";
import { requireFreshPinForAttributingWrites } from "../middleware/pin-enforce";
import friedChickenRouter from "./fried-chicken";
import riskAssessmentsRouter from "./risk-assessments";
import complianceActionsRouter from "./compliance-actions";
import standardsRouter from "./standards";
import aiRouter from "./ai";
import recipeDesignerRouter from "./recipe-designer";
import morningMeetingsRouter from "./morning-meetings";
import gratitudeLibraryRouter from "./gratitude-library";
import menuChangesRouter from "./menu-changes";
import meetingRemindersRouter from "./meeting-reminders";
import wishListRouter from "./wish-list";
import endOfDayRouter from "./end-of-day";
import shiftCloseDownRouter from "./shift-close-down";
import recipeF2fRouter from "./recipe-f2f";
import recipeStockRouter from "./recipe-stock";
import ingredientStockRouter from "./ingredient-stock";
import variantCostsRouter from "./variant-costs";
import qualityRejectsRouter from "./quality-rejects";
import prepCompletionsRouter from "./prep-completions";
import wrappingStorageUndoRouter from "./wrapping-storage-undo";
import wrappingFreezerRouter from "./wrapping-freezer";
import shopifyWrapPushesRouter from "./shopify-wrap-pushes";
import f2fFreezerRouter from "./f2f-freezer";
import wonkyToFreezerRouter from "./wonky-to-freezer";
import closingFridgeFreezeRouter from "./closing-fridge-freeze";
import buildingEditRouter from "./building-edit";
import extraPacksRouter from "./extra-packs";
import fillingReportRouter from "./filling-report";
import defectsRouter from "./defects";
import slowMeatRouter, { slowMeatPlanGuard } from "./slow-meat";
import liveScheduleRouter from "./live-schedule";
import meatTimingRouter from "./meat-timing";
import probeReadingsRouter, { probeBridgeRouter } from "./probe-readings";
import planMarginRouter from "./plan-margin";
import factoryForecastRouter from "./factory-forecast";
import weekEndStockRouter from "./week-end-stock";
import leanReviewsRouter from "./lean-reviews";
import leanCurriculumRouter from "./lean-curriculum";
import leanVideosRouter from "./lean-videos";
import ingredientArtworkRouter from "./ingredient-artwork";
import ingredientScrapeRouter from "./ingredient-scrape";
import upfRouter from "./upf";
import liveOffersRouter from "./live-offers";
import staffBonusRouter from "./staff-bonus";
import investorReportsRouter from "./investor-reports";
import formsRouter from "./forms";
import systemUpdatesRouter from "./system-updates";
import stationChangesRouter from "./station-changes";
import labelStockRouter from "./label-stock";
import printJobsRouter from "./print-jobs";
import { backLabelBridgeRouter, backLabelJobsRouter } from "./back-label-jobs";
import { isPrintBridgePath } from "../lib/print-bridge-paths";
import prepLinkedCompletionsRouter from "./prep-linked-completions";
import prepSessionsRouter from "./prep-sessions";
import planMoveRouter from "./plan-move";
import planMergeRouter from "./plan-merge";
import dictationRouter from "./dictation";
import icePacksRouter from "./ice-packs";
import wholesaleBagsRouter from "./wholesale-bags";
import bundlesRouter from "./bundles";
import trainingRouter from "./training";
import trainingAcknowledgeRouter from "./training-acknowledge";
import stationTrainingRouter from "./station-training";
import incidentsRouter from "./incidents";
import onboardingRouter from "./onboarding";
import goveeRouter from "./govee";
import visitorsRouter from "./visitors";
import collectionsRouter from "./collections";
import recipeCollectionsRouter from "./recipe-collections";
import queuedProductionRouter from "./queued-production";
import caseOrdersRouter from "./case-orders";
import founderFocusRouter from "./founder-focus";
import founderAdSpendRouter from "./founder-ad-spend";
import metaAdsRouter from "./meta-ads";
import klaviyoEmailRevenueRouter from "./klaviyo-email-revenue";
import todosRouter from "./todos";
import todoSubtasksRouter from "./todo-subtasks";
import smartAddRouter from "./smart-add";
import founderSalesRouter from "./founder-sales";
import abTestsRouter from "./ab-tests";
import salesDriversRouter from "./sales-drivers";
import revenueTargetsRouter from "./revenue-targets";
import marketingCalendarRouter from "./marketing-calendar";
import marketingApprovalsRouter from "./marketing-approvals";
import marketingCampaignsRouter from "./marketing-campaigns";
import marketingOffersRouter from "./marketing-offers";
import marketingReasonsRouter from "./marketing-reasons";
import testBoxesRouter from "./test-boxes";
import testBoxShopifyRouter from "./test-box-shopify";
import testBoxProductionRouter from "./test-box-production";
import founderNumbersRouter from "./founder-numbers";
import adEfficiencyRouter from "./ad-efficiency";
import numbersBenchmarksRouter from "./numbers-benchmarks";
import productionKpisRouter from "./production-kpis";
import prepKpiRouter from "./prep-kpi";
import dispatchCutoffRouter from "./dispatch-cutoff";
import undatedOrdersRouter from "./undated-orders";
import bulkOrderChangesRouter from "./bulk-order-changes";
import uncoveredIngredientsRouter from "./uncovered-ingredients";
import despatchPackagingRouter from "./despatch-packaging";
import warningLogRouter from "./warning-log";
import ingredientStationWarningsRouter from "./ingredient-station-warnings";
import fixQueueChatRouter from "./fix-queue-chat";
import googleAdsIngestRouter from "./google-ads-ingest";
import googleAdsLinkRouter from "./google-ads-link";
import surveysRouter from "./surveys";
import financeRouter from "./finance";
import financeUploadUndoRouter from "./finance-upload-undo";
import financeInvoicesRouter from "./finance-invoices";
import financeCategoriesRouter from "./finance-categories";
import financeDeliveriesRouter from "./finance-deliveries";
import priceReviewsRouter from "./price-reviews";
import cashFlowRouter from "./cash-flow";
import payrollRouter from "./payroll";
import featuresRouter from "./features";
import contractsRouter from "./contracts";
import uploadedContractsRouter from "./uploaded-contracts";
import starterFormsRouter from "./starter-forms";
import starterPayrollRouter from "./starter-payroll";
import issuePipelineMachineRouter from "./issue-pipeline-machine";
import issuePipelineRouter from "./issue-pipeline";
import peopleAccessRouter from "./people-access";
import personDocumentsRouter from "./person-documents";
import peopleReviewsRouter from "./people-reviews";
import peoplePerformanceRouter from "./people-performance";
import peopleLettersMineRouter from "./people-letters-mine";
import { requireHubUnlock } from "../middleware/hub-unlock";
import productLabelsRouter from "./product-labels";
import productLabelPrintRouter from "./product-label-print";
import productFrontLabelRouter from "./product-front-label";
import dessertLabelsRouter from "./dessert-labels";
import subRecipeLabelsRouter from "./sub-recipe-labels";
import productLabelHistoryRouter from "./product-label-history";
import barcodesRouter from "./barcodes";
import { runBackup } from "../lib/backup";

const router: IRouter = Router();

// Public routes — no auth required
router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/auth", invitesRouter);
router.use(storageRouter);
// Issue pipeline MACHINE API — the scheduled Claude Code session has no
// session cookie, so it mounts here, above the session guard. It is NOT
// public: the router's own first middleware demands the ISSUE_PIPELINE_TOKEN
// bearer on every path (503 when the env var is unset).
router.use("/issue-pipeline/machine", issuePipelineMachineRouter);
// Google Ads daily spend IN, from a Google Ads Script (no cookie). NOT
// public: the router demands the founder-made key (sha256-checked against
// ad_spend_ingest_links) on every request, and rate-limits itself.
router.use("/ad-spend/google-ads", googleAdsIngestRouter);
// Print bridge (headless script on the printer's computer, no cookie): only
// its poll + ack paths mount here; NOT public — those routes demand the
// PRINT_BRIDGE_TOKEN bearer (503 when unset). Operator routes under
// /print-jobs fall through to the guarded mount further down.
router.use("/print-jobs", (req: Request, res: Response, next: NextFunction) =>
  isPrintBridgePath(req.path) ? printJobsRouter(req, res, next) : next());
// Back-label runs (routes/back-label-jobs.ts): the wrapping PC's bridge
// claims a run, fetches each label and reports after every one. NOT public
// — every path demands the PRINT_BRIDGE_TOKEN bearer (503 when unset).
router.use("/print-jobs/back-labels/bridge", backLabelBridgeRouter);
// Temperature-probe bridge (no cookie): POST /probe-readings only. NOT
// public — demands the PROBE_BRIDGE_TOKEN bearer (503 when unset). The
// managers' probe assignments sit behind the session guard further down.
router.use("/probe-readings", (req: Request, res: Response, next: NextFunction) =>
  req.method === "POST" && (req.path === "/" || req.path === "") ? probeBridgeRouter(req, res, next) : next());

// Website assistant (cs-agent, no cookie): the date-locked product list.
// NOT public — demands the CS_AGENT_SHARED_SECRET key (503 when unset).
router.use("/public/date-locked-products", publicDateLockedProductsRouter);

// Auth guard for all routes below
router.use((req: Request, res: Response, next: NextFunction) => {
  if (!req.session.userId) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }
  next();
});

// Daily PIN lock, server side: writes that put a person's name on work
// (batches, table claims, checklist ticks, HACCP logs, packing/wrapping
// records…) are refused with 423 PIN_REQUIRED once the session's PIN is due
// (4am UTC / 10pm London). The list and rules: lib/pin-enforce.ts.
router.use(requireFreshPinForAttributingWrites);

// Admin-only middleware
async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.session.userRole === "admin") {
    next();
    return;
  }
  if (req.session.userId && !req.session.userRole) {
    const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, req.session.userId));
    if (user) {
      req.session.userRole = user.role as "admin" | "manager" | "viewer";
      if (user.role === "admin") { next(); return; }
    }
  }
  res.status(403).json({ error: "Admin access required" });
}

async function requireAdminOrManager(req: Request, res: Response, next: NextFunction) {
  if (req.session.userRole === "admin" || req.session.userRole === "manager") {
    next();
    return;
  }
  if (req.session.userId && !req.session.userRole) {
    const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, req.session.userId));
    if (user) {
      req.session.userRole = user.role as "admin" | "manager" | "viewer";
      if (user.role === "admin" || user.role === "manager") { next(); return; }
    }
  }
  res.status(403).json({ error: "Manager access required" });
}

// Protected routes
router.use("/users", usersRouter);
router.use("/todos", todosRouter);
router.use("/todo-subtasks", todoSubtasksRouter);
router.use("/smart-add", smartAddRouter);
router.use("/test-requests", testRequestsRouter);
router.use("/onboarding", onboardingRouter);
router.use("/category-defaults", categoryDefaultsRouter);
router.use("/suppliers", supplierPaymentRouter);
router.use("/suppliers", suppliersRouter);
// Admin dry-run tidy of unwrapped label declarations — before the main
// ingredients router so its POST path is matched here.
router.use("/ingredients", ingredientDeclarationsRouter);
// Surplus by delivery day (GET/PUT /:id/surplus-by-delivery-day).
router.use("/ingredients", ingredientDeliverySurplusRouter);
router.use("/ingredients", ingredientsRouter);
router.use("/ingredients", ingredientScrapeRouter);
router.use("/upf", upfRouter);
router.use("/live-offers", liveOffersRouter);
// Founder-only, behind his private PIN (routes/staff-bonus.ts).
router.use("/staff-bonus", staffBonusRouter);
// The Business → Investor report, founder only (routes/investor-reports.ts).
router.use("/investor-reports", investorReportsRouter);
// Standard prep time (autosaved on its own) — before the main router so its
// /:id/standard-prep-minutes paths are matched here.
router.use("/sub-recipes", subRecipePrepTimeRouter);
router.use("/sub-recipes", subRecipeLabelUsageRouter);
// Line order (reorder from the make checklist or the editor, migration 0435).
router.use("/sub-recipes", subRecipeLineOrderRouter);
router.use("/sub-recipes", subRecipesRouter);
// Identity colours (primary + optional secondary, migration 0185) — before
// the main router so /colours is not taken for a recipe id.
router.use("/recipes", recipeColoursRouter);
// Production route flags (skip ovens, freezer, Shopify on wrap, KPIs,
// capacity) — before the main router so /production-routes isn't an id.
router.use("/recipes", recipeProductionRouteRouter);
router.use("/recipes", recipeArchiveRouter);
// "Create Shopify product" from a recipe: listing description (+ AI draft),
// product photo, preview + create (lib/recipe-shopify-product-run.ts).
router.use("/recipes", recipeShopifyProductRouter);
// Automatic QUID: /recipes/:id/quid, /quid-terms, /quid-backfill.
router.use(recipeQuidRouter);
router.use("/recipes", recipesRouter);
router.use("/recipe-collections", recipeCollectionsRouter);
router.use("/queued-production", queuedProductionRouter);
// Wonky + dog bin counters on plan items. Mounted BEFORE the frozen
// production-plans router so its paths (including the wonky ones moved out
// of it) are answered here.
router.use("/production-plans", qualityRejectsRouter);
// A prep tick (POST /:id/prep-completions) — moved out of the frozen router
// 2026-10-27; also records the tick for prep timing (flag-and-allow).
router.use("/production-plans", prepCompletionsRouter);
// Taking wrapped packs back out of the fridge/freezer (the wrapping undo) —
// moved out of the frozen router 2026-10-08; refuses unconfirmed requests.
router.use("/production-plans", wrappingStorageUndoRouter);
// Packs into the Product Freezer (stock + change log + wrap-to-Shopify) —
// moved out of the frozen router 2026-10-16.
router.use("/production-plans", wrappingFreezerRouter);
// The Wonky Rack → Product Freezer transfer (+ F2F stock in Shopify when
// switched on) — moved out of the frozen router 2026-11-25.
router.use("/production-plans", wonkyToFreezerRouter);
// Wrap-to-Shopify ledger: per-plan status, retry, pinned location.
router.use(shopifyWrapPushesRouter);
// Freezer moves → F2F stock in Shopify: switch, confirm preview, failed
// pushes + Retry (25 Nov 2026; roles checked inside).
router.use(f2fFreezerRouter);
// Building station "Edit production numbers" (batches + extra packs for one
// recipe, staged and saved in one transaction) — ahead of the frozen router.
router.use("/production-plans", buildingEditRouter);
// Extra packs + / − (building lines and the ovens) — moved out of the
// frozen router 2026-10-09; picks a building line when the ovens tap.
router.use("/production-plans", extraPacksRouter);
// Weekly leftover-filling report (Graeme, 10 Dec 2026).
router.use(fillingReportRouter);
// Slow-meat tray limit check on plan create/save — also ahead of the frozen
// router, so no new code goes in production-plans.ts.
router.use("/production-plans", slowMeatPlanGuard);
router.use("/slow-meat", slowMeatRouter);
// The day schedule re-planned from the builders' real progress (Mixing
// station timeline) — ahead of the frozen router, read-only.
router.use("/production-plans", liveScheduleRouter);
// Self-correcting prep-oven timings: learned vs configured, log, revert.
router.use("/meat-timing", meatTimingRouter);
// Which temperature probe is on which recipe on which plan (managers).
router.use("/probe-readings", probeReadingsRouter);
// Production safety margin (orders + 2/4 packs) — settings for the plan screens.
router.use("/plan-margin", planMarginRouter);
// Predicted factory number after a plan (late orders + thresholds) — the upper limit.
router.use("/factory-forecast", factoryForecastRouter);
// End-of-week factory number for the Dispatch Orders panel (16 Oct 2026).
router.use("/week-end-stock", weekEndStockRouter);
router.use("/production-plans", productionPlansRouter);
// Optional note on a station break ("Anything to note?", Fix queue #61).
router.use("/station-breaks", stationBreakNotesRouter);
// Who is actually on each building table (last batch recorder + who opened
// it) — read-only, feeds the dashboard chooser and the building lock.
router.use("/building-tables", buildingTablesRouter);
// Builders' target finish time at 20 batches/hour — read-only, both tables.
router.use("/building-target-finish", buildingTargetFinishRouter);
// Dough Prep per-mix ingredient ticks + "Mix N complete", saved per plan
// (the plan the dough is for) so reloads and other iPads agree.
router.use("/dough-mix-progress", doughMixProgressRouter);
router.use("/dpt-settings", requireAdminOrManager, dptSettingsRouter);
// Scheduled DPT rules — "orders + N batches" from a date (2026-10-26).
router.use("/dpt-schedules", requireAdminOrManager, dptSchedulesRouter);
router.use("/timing-standards", timingStandardsRouter);
// Missing/stale schedule timing inputs + suggestions (manager/admin, read-only).
router.use("/timing-health", timingHealthRouter);
// Recent stock counts per ingredient — the "are you sure?" check on every
// stock-check entry (read-only).
router.use("/stock-check-history", stockCheckHistoryRouter);
// The unit each item is stock-checked in (GET all; PUT /:id managers).
router.use("/stock-check-units", stockCheckUnitsRouter);
// Expected count for the stock-check "Are you sure?" (#327).
router.use("/stock-check-expected", stockCheckExpectedRouter);
// Use-by date on a stock check (#165).
router.use("/stock-check-use-by", stockCheckUseByRouter);
// Running ("expected") stock vs real counts — managers only, never shown at
// stations or on count screens (docs/RUNNING_STOCK.md).
router.use("/stock-accuracy", stockAccuracyRouter);
// Pack label photos at the stations + the managers' batch lookup (19 Nov 2026).
router.use("/traceability", traceabilityRouter);
router.use("/team-efficiency", teamEfficiencyRouter);
router.use("/finish-times", finishTimesRouter);
// Prep times and batch profit after line + prep labour — a founder-only
// read endpoint, no screen (checked inside).
router.use("/prep-times", prepTimesRouter);
router.use("/dpt-calculator", dptCalculatorRouter);
router.use("/stock-entries", stockRouter);
router.use("/eight-pack-stock", eightPackStockRouter);
router.use("/stock-items", stockItemsRouter);
router.use("/stock-gating", stockGatingRouter);
router.use("/sales-entries", salesRouter);
router.use("/dispatch-orders", dispatchesRouter);
router.use("/shopify", shopifyRouter);
router.use("/page-permissions", pagePermissionsRouter);
router.use("/app-settings", appSettingsRouter);
router.use("/reports", reportsRouter);
// The run rate through one day in 15-minute steps (26 Nov 2026).
router.use("/run-rate-day", runRateDayRouter);
// Improvement time on the KPIs — minutes per improvement (27 Nov 2026).
router.use("/improvement-kpi-credit", improvementKpiCreditRouter);
router.use("/fulfilment", fulfilmentRouter);
router.use("/fulfilment", fulfilAttemptsRouter);
router.use("/fulfilment", fulfilmentAvailabilityRouter);
router.use("/fulfilment", apcBookingIssuesRouter);
router.use("/fulfilment", apcConsignmentCheckRouter);
router.use("/fulfilment", apcDuplicateConsignmentsRouter);
router.use("/fulfilment", fridayDispatchCheckRouter);
router.use("/fulfilment", apcTrackingHealthRouter);
router.use("/fulfilment", chargebackHoldsRouter);
router.use("/fulfilment", cancelledOrderLabelsRouter);
// Barcodes: set in the app, our table is the source of truth for scanning
// (Shopify only read). lib/barcode-store.ts.
router.use("/barcodes", barcodesRouter);
router.use("/dpt-suggestions", dptSuggestionsRouter);
router.use("/temperature-records", temperatureRecordsRouter);
router.use("/oven-events", ovenEventsRouter);
router.use("/storage-locations", storageLocationsRouter);
router.use("/stock-transfers", stockTransfersRouter);
router.use("/dpt-ingredient-requirements", dptIngredientRequirementsRouter);
router.use("/kanbans", kanbansRouter);
// Printable kanban cards — one A5 fold sheet per card, as a PDF.
router.use("/kanban-cards", kanbanCardsRouter);
router.use("/orders", ordersRouter);
// Primary + secondary supplier pack prices — minimum-order top-ups on Orders.
router.use("/supplier-pricing", supplierPricingRouter);
// "Split with another supplier" on an Orders line (#248 + #328).
router.use("/order-splits", orderSplitsRouter);
// Standing weekly orders — "Automatically order every Friday" (#348).
router.use("/standing-orders", standingOrdersRouter);
// Unexpected deliveries first: the deliveries router's GET /:id would
// otherwise read "unexpected" as a purchase-order id.
router.use("/deliveries/unexpected", unexpectedDeliveriesRouter);
// Short-delivery report settings — before /deliveries for the same reason.
router.use("/deliveries/short-reports", shortDeliveryReportsRouter);
// The invoice photographed at goods-in (/:id/invoice-photo, /:id/invoice-check).
router.use("/deliveries", goodsInInvoiceRouter);
router.use("/deliveries", deliveriesRouter);
// Collections — goods leaving the unit. Same audience as deliveries: anyone
// on the floor may be the one who meets the driver.
router.use("/collections", collectionsRouter);
// Case orders — planning is manager/admin, but the freezer-bag counting
// endpoint inside is used from the wrapping station by whoever is on it, so
// the router is mounted for all logged-in users and does not gate reads.
router.use("/case-orders", caseOrdersRouter);
router.use("/stock-control", stockControlRouter);
router.use("/founder-panels", founderPanelsRouter);
// Finance / VAT reconciliation — access gated inside the router (admin or
// isBookkeeper); mailbox settings admin-only at the route layer.
// Finance → Invoices library (2026-11-03); same access as Finance, checked inside.
router.use("/finance/invoices", financeInvoicesRouter);
router.use("/finance/categories", financeCategoriesRouter);
router.use("/finance/deliveries", financeDeliveriesRouter);
router.use("/price-reviews", priceReviewsRouter);
router.use("/finance/upload-undo", financeUploadUndoRouter);
router.use("/finance", financeRouter);
// Finance → Cash flow (2026-10-26); same access as Finance, checked inside.
router.use("/cash-flow", cashFlowRouter);
// Finance → Payroll (2026-10-26); same access as Finance, checked inside.
router.use("/payroll", payrollRouter);
// Feature grants (cherry-picked access, optional SOP-training gate).
router.use("/features", featuresRouter);
// Customer surveys — admin builds/reads them here; the public submission API
// is a separate unauthenticated router mounted directly in app.ts.
router.use("/surveys", requireAdmin, surveysRouter);
// Ad spend is the Numbers page's (founder + founder.numbers grantees) and
// must be mounted before founder-focus, whose whole router is founder-only.
router.use("/founder-focus/ad-spend", founderAdSpendRouter);
router.use("/founder-focus", founderFocusRouter);
// Meta Marketing API ad-spend sync — status + manual refresh for the
// Numbers page. Founder-gated inside the router; a no-op until the
// META_ADS_TOKEN / META_AD_ACCOUNT_ID env vars exist.
router.use("/meta-ads", metaAdsRouter);
router.use("/klaviyo-email-revenue", klaviyoEmailRevenueRouter);
// Old contracts filed on a person's record (uploaded PDF / photo): HR-records
// accounts + the employee themself only, guarded inside. Mounted BEFORE
// /contracts so "/uploaded" never reaches that router's "/:id".
router.use("/contracts/uploaded", uploadedContractsRouter);
// Employment contracts: founder-only surfaces guard themselves per-route
// inside the router; /mine and /:id are owner-scoped there too.
router.use("/contracts", contractsRouter);
// Starter forms: owner-scoped + HR-records access, guarded inside the router.
router.use("/starter-forms", starterFormsRouter);
// New-starter payroll paperwork → the accountant (2026-10-27); guarded inside.
router.use("/starter-payroll", starterPayrollRouter);
router.use("/founder-sales", founderSalesRouter);
// Business → Website A/B tests: Sales & Marketing access (routes/ab-tests.ts).
router.use("/ab-tests", abTestsRouter);
router.use("/sales-drivers", salesDriversRouter);
// Monthly revenue targets (minimum + per-month stretch): read by founder.numbers
// and founder.sales grantees, changed by the founder only — guarded inside.
router.use("/revenue-targets", revenueTargetsRouter);
// Marketing calendar (Sales & Marketing page): founder + "founder.sales"
// grantees, guarded inside the router.
// Phases + Klaviyo emails (2026-10-20). Planned emails, the offer cycle and
// notes/to-dos on the calendar are retired; their tables stay in the database.
// Approvals of Klaviyo emails: see founder.sales; approve = "marketing.approve_emails".
router.use("/marketing-calendar/approvals", marketingApprovalsRouter);
// Campaign builder (11 Dec 2026): plan + write a phase's emails, Klaviyo drafts only.
router.use("/marketing-calendar/campaigns", marketingCampaignsRouter);
// The offer library (same access, guarded inside the router).
router.use("/marketing-calendar/offers", marketingOffersRouter);
// Reasons to Buy (18 Nov 2026): same access as the calendar.
router.use("/marketing-calendar/reasons", marketingReasonsRouter);
router.use("/marketing-calendar", marketingCalendarRouter);
// Test-box scheduling (same access as Sales & Marketing, guarded inside).
// /:id/shopify/* — draft Shopify products for a box (guarded inside; writes
// also need manager/admin and go through the Shopify write guard).
router.use("/test-boxes", testBoxShopifyRouter);
router.use("/test-boxes", testBoxProductionRouter);
router.use("/test-boxes", testBoxesRouter);
// Numbers page trend graphs — founder account only, gated inside the router.
router.use("/founder-numbers", founderNumbersRouter);
// At a Glance ROAS card targets (Numbers): read by founder.numbers grantees,
// changed by the founder only — guarded inside.
router.use("/ad-efficiency", adEfficiencyRouter);
// Numbers panel benchmarks: read by founder.numbers grantees, changed by the
// founder only — guarded inside.
router.use("/numbers-benchmarks", numbersBenchmarksRouter);
// Production KPIs (packing, wrapping): read by every station, changed by the
// founder only — guarded inside.
router.use("/production-kpis", productionKpisRouter);
// The prep KPI: earned prep hours ÷ paid prep hours (1 Dec 2026).
router.use("/prep-kpi", prepKpiRouter);
// The 2:16 order check alert, on the packing and wrapping screens.
router.use("/dispatch-cutoff", dispatchCutoffRouter);
// Orders with no delivery date — the managers' dashboard warning (23 Nov 2026).
router.use("/undated-orders", requireAdminOrManager, undatedOrdersRouter);
router.use("/bulk-order-changes", requireAdminOrManager, bulkOrderChangesRouter);
// The orders page's "no kanban, no stock check" warning: its actions (23 Nov 2026).
router.use("/uncovered-ingredients", requireAdminOrManager, uncoveredIngredientsRouter);
// Big-week packaging check on the orders page (2 Dec 2026).
router.use("/despatch-packaging", requireAdminOrManager, despatchPackagingRouter);
// Who dismissed an operational warning, and when (20 Nov 2026).
router.use("/warning-log", warningLogRouter);
router.use("/ingredient-station-warnings", ingredientStationWarningsRouter);
// Live chat with Claude on a Fix queue card — founder only (20 Nov 2026).
router.use("/fix-queue-chat", fixQueueChatRouter);
// The Google Ads script link — make / turn off its key, see what it last
// sent. Founder only (requireFounder inside).
router.use("/google-ads-link", googleAdsLinkRouter);
// ×2 / ×3 credits on an improvement — founder only, guarded per route.
router.use("/improvements", improvementCreditWeightRouter);
// Comments & photos on an improvement — the timeline (27 Oct 2026).
router.use("/improvements", improvementThreadRouter);
// Change an idea to an improvement and sort its photos — managers only,
// guarded per route (27 Oct 2026).
router.use("/improvements", improvementReclassifyRouter);
router.use("/improvements", improvementsRouter);
// The first-of-the-day improvement check-in card (the signed-in person only).
router.use("/daily-checkin", dailyCheckinRouter);
router.use("/andon", andonRouter);
// AI Jane checks an app report before it's filed (2026-11-04).
router.use("/issue-check", issueCheckRouter);
// AI Jane talks an app report or idea through before it's filed (19 Nov 2026).
router.use("/report-chat", reportChatRouter);
// Issue pipeline people side: Graeme's Fix queue (founder-gated per route)
// and each reporter's own "your report has been fixed" notices.
router.use("/issue-pipeline", issuePipelineRouter);
router.use("/qr", qrRouter);
router.use("/pnl", pnlRouter);
// QuickBooks Profit and Loss by Month on the founder P&L page (founder only).
router.use("/pnl-qbo", pnlQboRouter);
// The profit tracker: predicted P&L, every order costed, vs QuickBooks (founder only).
router.use("/pnl-tracker", profitTrackerRouter);
// Orders sold vs dispatched on the founder P&L page (founder only).
router.use("/pnl-sold-vs-dispatched", pnlSoldVsDispatchedRouter);
// The closing fridge check's "freeze these packs" (+ F2F stock in Shopify
// when switched on) — moved out of checklists.ts 2026-11-25, mounted ahead.
router.use("/checklists", closingFridgeFreezeRouter);
router.use("/checklists", checklistsRouter);
// "Have you made an improvement today?" — the optional last closing-checklist
// item (signed-in person only; uptake is manager-guarded in the file).
router.use("/improvement-prompt", improvementPromptRouter);
// Readings on checklist items (scale calibration etc., issues #87/#169).
router.use("/checklist-readings", checklistReadingsRouter);
// Cook-and-chill records for cooked sub-recipes (issue #244).
router.use("/cook-chill", cookChillRouter);
// Curiosity Time waste-spotting walks — every team member does these from
// the station checklist; the route file guards its own settings endpoints.
router.use("/curiosity", curiosityRouter);
router.use("/notifications", notificationsRouter);
router.use("/employees", employeesRouter);
// Return-to-work forms: private (colleague + named RTW managers), guarded
// per-route inside via middleware/rtw-access.ts.
router.use("/return-to-work", returnToWorkRouter);
// Old station-message endpoints: a shim over team messages for screens
// still running yesterday's app (routes/station-messages.ts).
router.use("/station-messages", stationMessagesRouter);
// Team messages — the WhatsApp-style chat (stations, people, Everyone,
// replies, @mentions). Signed-in only; who sees what is enforced inside.
router.use("/messages", messagesRouter);
// Contacts directory: anyone signed in reads; managers/admins edit (guarded
// inside routes/contacts.ts).
router.use("/contacts", contactsRouter);
// Team lists — shared recurring routines (Production Planner, Scheduling
// Manager…) any manager can open and tick. Managers/admins only; per-list
// members enforced inside (routes/team-lists.ts).
router.use("/team-lists", teamListsRouter);
// What APC customer service said about a postcode restriction: anyone
// signed in records (the packer makes the call); clearing is guarded inside.
router.use("/apc-postcode-overrides", apcPostcodeOverridesRouter);
// Staff emergency contacts: your own for everyone; colleagues' for
// managers/admins (every reveal logged); the People record's copy behind
// People access + private PIN. Guarded per route inside.
router.use("/staff-emergency-contacts", staffEmergencyContactsRouter);
// People section: anyone with People access must have SET their private
// PIN (428 until they do) and unlocked People with it recently (423)
// (middleware/people-unlock.ts); everyone else passes straight through to
// their own record. Read-only since migration 0178: GET /me, the reviews
// shared with you (reviews themselves are written via /people-reviews).
router.use("/employee-reviews", requireHubUnlock, employeeReviewsRouter);
// People — the list and each person's record (routes/people.ts): People
// access only (403 otherwise, checked inside), private PIN set + unlocked.
router.use("/people", requirePeopleUnlock, peopleRouter);
// Documents on a person's record (routes/person-documents.ts). The People
// side sits behind requirePeopleUnlock + People access INSIDE the router,
// after /mine — the employee's own shared documents, which must never ask
// for the People PIN. Founder-only documents are re-checked per request.
router.use("/person-documents", personDocumentsRouter);
// The employment record — classified entries + letters (routes/people-reviews.ts):
// private People PIN set + unlocked, founder or People access checked inside,
// never your own record; every read and write audited.
router.use("/people-reviews", requirePeopleUnlock, peopleReviewsRouter);
// Performance pay review reports (routes/people-performance.ts): same guard
// as the employment record — People PIN unlocked, People access checked
// inside, never your own record, every view audited.
router.use("/people-performance", requirePeopleUnlock, peoplePerformanceRouter);
// Letters sent to ME (routes/people-letters-mine.ts): session only, not
// behind the People PIN — the employee reads and acknowledges their own.
router.use("/people-letters", requireHubUnlock, peopleLettersMineRouter);
// Who has People access — the founder's per-person switch in Settings →
// Team & Access. Admin read, founder-only write, guarded inside the router.
router.use("/people-access", peopleAccessRouter);
// Product labels Stage 1 — template, per-recipe settings, live versions.
// Reads for anyone signed in; writes manager/admin (guarded inside).
router.use("/product-labels", productLabelsRouter);
// Label history — every published version, its proof and an archive PDF. Read-only, anyone signed in.
router.use("/product-labels", productLabelHistoryRouter);
// Back-label printing (PDF from the live label) — founder feature, guarded inside.
router.use("/product-label-print", productLabelPrintRouter);
// Front name labels (102 x 25 mm, issue 331): name only, same PDF print path. Anyone signed in.
router.use("/product-front-label", productFrontLabelRouter);
router.use("/dessert-labels", dessertLabelsRouter);
router.use("/sub-recipe-labels", subRecipeLabelsRouter);
router.use("/fried-chicken", friedChickenRouter);
router.use("/risk-assessments", riskAssessmentsRouter);
router.use("/compliance-actions", complianceActionsRouter);
router.use("/standards", standardsRouter);
router.use("/ai", aiRouter);
router.use("/morning-meetings", morningMeetingsRouter);
// A person's own gratitude-slide photo library — owner only (inside).
router.use("/gratitude-library", gratitudeLibraryRouter);
router.use("/menu-changes", menuChangesRouter);
// Standing meeting reminders (migration 0250): read for anyone signed in,
// add/remove manager/admin (guarded inside).
router.use("/meeting-reminders", meetingRemindersRouter);
// Wish List — equipment & things we need (Graeme, 23 Oct 2026). Anyone signed in.
router.use("/wish-list", wishListRouter);
router.use("/end-of-day", endOfDayRouter);
// "Close down the packing and wrapping shift" — anyone signed in (24 Nov 2026).
router.use("/shift-close-down", shiftCloseDownRouter);
// F2F (frozen) product link per recipe — managers and admins (25 Nov 2026).
router.use("/recipe-f2f", recipeF2fRouter);
// Fridge + Shopify stock columns on the Recipes table (25 Nov 2026).
router.use("/recipe-stock", recipeStockRouter);
router.use("/ingredient-stock", ingredientStockRouter);
// Give a Shopify product with no cost a cost, from Order Analysis — managers and admins (25 Nov 2026).
router.use("/variant-costs", variantCostsRouter);
// Defects: anyone signed in may record one; edits, deletes and the type list
// are guarded inside the router (routes/defects.ts).
router.use("/defects", defectsRouter);
// One-off walkthroughs, per signed-in person (routes/user-tours.ts).
router.use("/user-tours", userToursRouter);
// Per-user, so NOT behind the manager guard — every team member completes
// their own weekly lesson review (route file guards each endpoint).
router.use("/lean-reviews", leanReviewsRouter);
// Designing the curriculum is a manager-and-above job — the whole planner
// (backlog, plan order, lesson writing, locking a week in) sits behind the
// same guard as the training matrix it keeps in step with.
router.use("/lean-curriculum", requireAdminOrManager, leanCurriculumRouter);
router.use("/lean-videos", leanVideosRouter);
// Artwork files kept against an item (print-ready PDFs sent with orders).
router.use("/ingredient-artwork", requireAdminOrManager, ingredientArtworkRouter);
router.use("/forms", formsRouter);
router.use("/system-updates", systemUpdatesRouter);
// "What's changed in this station?" — System Updates tagged by area, with
// walkthroughs and per-person seen marks. Anyone signed in reads; editing
// is guarded inside (routes/station-changes.ts).
router.use("/station-changes", stationChangesRouter);
router.use("/label-stock", labelStockRouter);
// Back labels sent to the wrapping printer one label at a time (before the
// /print-jobs mount so its paths are matched first).
router.use("/print-jobs/back-labels", backLabelJobsRouter);
// Prep-room label printing. Open to all logged-in staff — anyone opening a
// bag of chicken prints the label; the bridge endpoints inside carry their
// own token auth.
router.use("/print-jobs", printJobsRouter);
router.use("/prep-linked-completions", prepLinkedCompletionsRouter);
// Prep sessions — when a prep item is opened, completed and closed, written
// in the background by the prep screens (the founder-only /prep-times report reads them).
// Any signed-in station user; open/complete sit in the daily PIN lock.
router.use("/prep-sessions", prepSessionsRouter);
router.use("/plan-move", planMoveRouter);
// One plan per day: a new calzone plan merges into the day's fried-chicken /
// mac-cheese-only plan instead of making a second one (2026-10-28).
router.use("/plan-merge", planMergeRouter);
router.use("/dictation", dictationRouter);
router.use("/ice-packs", icePacksRouter);
router.use("/wholesale-bags", requireAdminOrManager, wholesaleBagsRouter);
router.use("/bundles", requireAdminOrManager, bundlesRouter);
router.use("/training", requireAdminOrManager, trainingRouter);
// Accident & incident diary. Anyone signed in can dictate a report and work
// on their own; the diary, signing and unlocking are manager-only, checked
// route by route in routes/incidents.ts.
router.use("/incidents", incidentsRouter);
// Self-service "I've read and understood" from the document viewer — every
// colleague confirms their own reading, so no manager guard; the router
// scopes everything to the session user.
router.use("/training-ack", trainingAcknowledgeRouter);
// Station SOP training — every colleague reviews the SOPs on the front of
// the stations they work, from the station gate or the matrix. Writes are
// scoped to the session user; the kill switch inside is admin-only.
router.use("/station-training", stationTrainingRouter);
router.use("/govee", goveeRouter);
// Visitor book. Open to all logged-in staff — anyone on the floor may be the
// one who greets a visitor and hands them the iPad.
router.use("/visitors", visitorsRouter);

// Caz assistant. Open to ALL logged-in staff — the route itself gives each
// user only the read tools their role permits, and reserves recipe-design /
// memory writes for the founder (was mounted behind requireFounder before Caz
// opened up; the founder gate now lives inside the route per-capability).
router.use("/recipe-designer", recipeDesignerRouter);

router.post("/backup/trigger", requireAdmin, (_req: Request, res: Response) => {
  res.json({ status: "started", message: "Backup triggered" });
  runBackup().catch((err) => {
    console.error("[backup] Manual trigger failed:", err instanceof Error ? err.message : String(err));
  });
});

export default router;
