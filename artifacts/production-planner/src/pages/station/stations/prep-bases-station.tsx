import { formatBatches } from "../shared/format-batches";
import { PrepScoreLive } from "@/components/prep-kpi-card";
import { prepTinTileLabel, recipeNameWithTinSize } from "../shared/prep-tin-labels";
import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { toGrams, formatPrepWeight, packsToOpen, exactBatchMultiplier, formatBatchMultiplier } from "@workspace/units";
import {
  useListSubRecipes,
  useGetSubRecipe,
} from "@workspace/api-client-react";
import type { ProductionPlanDetail, SubRecipe } from "@workspace/api-client-react";
import {
  Loader2, CheckCircle2, Layers, Square, ArrowLeft, Beaker, Search,
  FlaskConical, ChevronRight, Minus, Plus, PackageSearch, Pencil, RotateCcw, Check, BookOpen,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { SopChips, useSopViewer, type SopLink } from "@/components/sop-link-chips";
import type { SopPlace } from "@/components/sop-detach";
import type { SopAmount, SopAmountsContext } from "@/lib/sop-amounts";
import { format } from "date-fns";
import { useSearch } from "wouter";
import { cn } from "@/lib/utils";
import { toast } from "@/hooks/use-toast";
import { BreakTracker } from "../shared/break-tracker";
import { PrepDateBanner, PrepDraftBanner, useNextActivePlan, fmtPrepQty, toastDraftBlocked } from "../shared/prep-helpers";
import { prepTargetOf } from "../shared/stock-check-alarm";
import type { NextActivePlan } from "../shared/prep-helpers";
import { MixExtraNote } from "../shared/mix-extra-note";
import { usePrepPresence, alsoViewingNames, othersViewing } from "../shared/prep-presence";
import { PrepSectionTabs, PrepStockCheckTabBody, usePrepStockTabOpen } from "../shared/prep-section-tabs";
import { SubRecipeReplenishModal, type ReplenishTarget } from "./sub-recipe-replenish-modal";
import { PrintIngredientLabelButton } from "@/components/print-ingredient-label-button";
import { TracedLabelStep, useTracedLabels } from "@/components/traced-packs-button";
import { tickWaitsForLabel } from "@/lib/traced-label";
import { SubRecipePotLabels, useSubRecipesWithLabels } from "@/components/sub-recipe-pot-labels";
import { StationStockChecks } from "../shared/station-stock-checks";
import { useMainPrepData, prepRowSopAmounts } from "./main-prep-station";
import type { MainPrepIngredient, LinkedItem } from "./main-prep-station";
import { NumberInput } from "@/components/ui/number-input";
import { basesProgress, isBaseSubRecipe, isBasesSauceLine, progressPct, showPrepRow, tasksLine } from "@/lib/prep-progress";
import { usePrepSessionCapture, type PrepSessionStation } from "@/hooks/use-prep-session-capture";
import { londonToday } from "@/lib/hours-worked-view";
import { applyLineOrder } from "@/lib/line-order";
import { LineOrderEditor, LineOrderLockButton, useSubRecipeLineOrder } from "@/components/sub-recipe-line-order";
import { browserStore, clearProgress, loadProgress, progressKey, saveProgress } from "@/lib/sub-recipe-progress";

interface SubRecipePlanRequirement {
  subRecipeId: number;
  subRecipeName: string;
  yield: number;
  yieldUnit: string;
  shelfLifeDays: number | null;
  isBase?: boolean | null;
  totalRequired: number;
  /** How much of totalRequired is recipes' Mix +g, in yieldUnit. */
  mixExtraQty?: number;
  ingredients: Array<{
    id: number;
    ingredientId: number;
    ingredientName: string;
    unit: string;
    quantity: number;
    packWeight?: number | null;
  }>;
  subRecipeComponents: Array<{
    id: number;
    componentSubRecipeId: number;
    componentSubRecipeName: string;
    componentYieldUnit: string;
    quantity: number;
  }>;
}

// The prep room weighs everything: grams (whole) / kg, never litres
// (@workspace/units formatPrepWeight — Graeme, 2026-09-29).
function fmtScaledQty(qty: number, unit: string, batches: number): string {
  return formatPrepWeight(qty * batches, unit);
}

/** The make-checklist's lines (ingredients, then sub-recipe components) —
 *  one list feeding both the checklist and the SOP's amounts, so the SOP can
 *  never show a different number from the row being ticked. */
function scaledChecklistItems(
  ingredients: SubRecipePlanRequirement["ingredients"],
  subRecipeComponents: SubRecipePlanRequirement["subRecipeComponents"],
) {
  return [
    ...ingredients.map(i => ({ key: `ing-${i.id}`, label: i.ingredientName, qty: i.quantity, unit: i.unit, isComponent: false, packWeight: i.packWeight ?? null, componentSubRecipeId: null as number | null })),
    ...subRecipeComponents.map(c => ({ key: `comp-${c.id}`, label: c.componentSubRecipeName, qty: c.quantity, unit: c.componentYieldUnit, isComponent: true, packWeight: null as number | null, componentSubRecipeId: c.componentSubRecipeId as number | null })),
  ];
}

/** Amounts for an SOP opened while making `batches` mixes (issue #340). */
function makeFlowSopAmounts(sr: SubRecipePlanRequirement, batches: number, title: string): SopAmountsContext | undefined {
  const amounts: SopAmount[] = scaledChecklistItems(sr.ingredients, sr.subRecipeComponents)
    .map(item => ({ name: item.label, amountText: fmtScaledQty(item.qty, item.unit, batches) }));
  return amounts.length > 0 && batches > 0 ? { title, amounts } : undefined;
}

function ScaledIngredientChecklist({
  subRecipeId,
  ingredients,
  subRecipeComponents,
  batches,
  checked,
  onToggle,
  onReplenishComponent,
}: {
  /** Whose lines these are — turns on the saved line order and, for a
   *  manager, the small "Reorder" lock (migration 0435). */
  subRecipeId?: number | null;
  ingredients: SubRecipePlanRequirement["ingredients"];
  subRecipeComponents: SubRecipePlanRequirement["subRecipeComponents"];
  batches: number;
  checked: Set<string>;
  onToggle: (key: string) => void;
  /** When set, component rows (sub-recipes inside this sub-recipe) carry a
   *  "Make" affordance that opens the replenish modal for that component
   *  without leaving the checklist. */
  onReplenishComponent?: (subRecipeId: number, name: string, required?: { qty: number; unit: string }) => void;
}) {
  const unorderedItems = scaledChecklistItems(ingredients, subRecipeComponents);
  // The order the lines go into the recipe, set once by a manager and kept
  // from then on (Graeme, 11 Dec 2026).
  const lineOrder = useSubRecipeLineOrder(subRecipeId, unorderedItems.map(i => i.key));
  const [reordering, setReordering] = useState(false);
  const allItems = applyLineOrder(unorderedItems, lineOrder.order);

  if (allItems.length === 0) {
    return <p className="text-base text-muted-foreground italic py-4 text-center">No ingredients defined for this sub-recipe.</p>;
  }

  const lockButton = lineOrder.canReorder && allItems.length > 1 && (
    <div className="flex justify-end">
      <LineOrderLockButton unlocked={reordering} onToggle={() => setReordering(r => !r)} />
    </div>
  );

  if (reordering && lineOrder.canReorder) {
    return (
      <div className="space-y-2">
        {lockButton}
        <LineOrderEditor
          lines={allItems.map(item => ({ key: item.key, label: item.label, detail: fmtScaledQty(item.qty, item.unit, batches) }))}
          save={lineOrder.save}
        />
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {lockButton}
      {allItems.map(item => {
        const isDone = checked.has(item.key);
        return (
          <button
            key={item.key}
            onClick={() => onToggle(item.key)}
            className={cn(
              "w-full flex items-center gap-4 px-5 py-4 rounded-xl border-2 text-left transition-all active:scale-[0.99]",
              isDone
                ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/20"
                : item.isComponent
                  ? "border-dashed border-primary/40 bg-primary/5 hover:bg-primary/10"
                  : "border-border bg-background hover:bg-secondary/30"
            )}
          >
            {isDone
              ? <CheckCircle2 className="w-6 h-6 text-emerald-500 flex-shrink-0" />
              : item.isComponent
                ? <Layers className="w-6 h-6 text-primary/70 flex-shrink-0" />
                : <Square className="w-6 h-6 text-muted-foreground/40 flex-shrink-0" />
            }
            <span className={cn("flex-1 font-medium text-base", isDone && "line-through text-muted-foreground")}>
              {item.label}
              {/* A sub-recipe inside this sub-recipe: offer to make IT without
                  leaving this checklist. span-with-role because this row is
                  already a <button> and buttons can't nest. */}
              {item.isComponent && item.componentSubRecipeId != null && onReplenishComponent && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={e => { e.stopPropagation(); onReplenishComponent(item.componentSubRecipeId!, item.label, { qty: item.qty * batches, unit: item.unit }); }}
                  onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.stopPropagation(); e.preventDefault(); onReplenishComponent(item.componentSubRecipeId!, item.label, { qty: item.qty * batches, unit: item.unit }); } }}
                  className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-primary/40 text-primary text-xs font-semibold hover:bg-primary/10 align-middle"
                >
                  Make
                </span>
              )}
            </span>
            <div className="text-right flex-shrink-0">
              {item.packWeight && item.packWeight > 0 && (() => {
                // Amount and pack size are both in the ingredient's own unit
                // (kg, l, g) — packsToOpen compares like with like. Converting
                // the amount to grams first read 3.714 kg of mayo from a 10 kg
                // tub as "372 packs" (2026-09-29).
                const packs = packsToOpen(item.qty * batches, item.packWeight);
                if (packs == null) return null;
                return (
                  <span className={cn("text-sm tabular-nums block", isDone ? "text-emerald-600/70 dark:text-emerald-400/70" : "text-muted-foreground")}>
                    {packs} {packs === 1 ? "pack" : "packs"}
                  </span>
                );
              })()}
              <span className={cn("text-xl font-bold tabular-nums", isDone ? "text-emerald-600 dark:text-emerald-400" : "text-foreground")}>
                {fmtScaledQty(item.qty, item.unit, batches)}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

type SubReplenishMode = "plan" | "standalone";

interface SubReplenishState {
  phase: "pick" | "stock_check" | "batch_pick" | "checklist" | "done";
  sr: SubRecipePlanRequirement | null;
  /** "exact" = exactly today's need (requiredAmount ÷ yield, unrounded). */
  batchMultiplier: 1 | 2 | 3 | 4 | "custom" | "exact";
  customBatches: number;
  stockOnHand: string;
  batches: number;
  checked: Set<string>;
  /** The checklist came back from ticks saved earlier on this iPad (#378). */
  resumed?: boolean;
}

export function SubRecipeMakeFlow({
  mode,
  planRequirements,
  allSubRecipes,
  onClose,
  onDone,
  completedIds,
  onToggleDone,
  sopLinksBySubRecipe,
  onOpenSop,
  sopQueryKey,
  initialSubRecipeId,
  requiredAmount,
  onReplenishComponent,
  timing,
}: {
  mode: SubReplenishMode;
  planRequirements: SubRecipePlanRequirement[];
  allSubRecipes: SubRecipe[];
  onClose?: () => void;
  onDone?: (subRecipeId: number, batches: number) => void;
  /** Jump straight into making this sub-recipe (skips the pick list). The
   *  entry point for the replenish modal — a rub clicked on a prep row
   *  shouldn't make anyone search a list they already know the answer to. */
  initialSubRecipeId?: number;
  /** What the prep screen says is needed today ("8.32 kg"), when opened from
   *  a prep row: offers — and starts on — "Exactly today's need", the
   *  multiplier that makes exactly that (Graeme, 2026-11-03). */
  requiredAmount?: { qty: number; unit: string };
  /** Passed through to the checklist: lets component rows open a replenish
   *  modal for the component sub-recipe. */
  onReplenishComponent?: (subRecipeId: number, name: string, required?: { qty: number; unit: string }) => void;
  /** Sub-recipes already marked complete for this plan (plan mode only). */
  completedIds?: Set<number>;
  /** Direct tick on a pick-list row — mark done/undone without running the
   *  flow, for when the base was assessed (or made) off-screen. */
  onToggleDone?: (subRecipeId: number) => void;
  /** Optional SOP wiring: when the host page supplies these, each pick-list
   *  row carries its "Show me how" button + attach affordance. */
  sopLinksBySubRecipe?: Record<number, SopLink[]>;
  /** Third argument: the day's amounts for the row (issue #340). */
  onOpenSop?: (sopId: number, where?: SopPlace, amounts?: SopAmountsContext) => void;
  sopQueryKey?: unknown[];
  /** The plan the host screen is prepping for — making a sub-recipe here is
   *  timed in the background (the founder-only prep times report). Omit = untimed. */
  timing?: { planId: number | null | undefined; station: PrepSessionStation };
}) {
  const [search, setSearch] = useState("");
  const [state, setState] = useState<SubReplenishState>({
    phase: "pick",
    sr: null,
    batchMultiplier: 1,
    customBatches: 1,
    stockOnHand: "",
    batches: 1,
    checked: new Set(),
  });

  // Prep timing: from picking a sub-recipe to "Mark Complete". Back to the
  // list, "nothing required" or closing the popup ends it without a time.
  const sessionTiming = usePrepSessionCapture({
    planId: timing?.planId ?? null,
    station: timing?.station ?? "prep_bases",
    enabled: !!timing,
  });
  const makingId = state.sr && (state.phase === "stock_check" || state.phase === "batch_pick" || state.phase === "checklist")
    ? state.sr.subRecipeId
    : null;
  useEffect(() => {
    sessionTiming.focus(makingId != null ? [{ subRecipeId: makingId }] : []);
  }, [sessionTiming, makingId]);

  // Part-made progress is remembered on this iPad for the day (issue #378):
  // a sign-out on a break or a reload used to wipe every tick.
  const progressKeyFor = (subRecipeId: number) => progressKey(timing?.planId, londonToday(), subRecipeId);

  const selectSr = (sr: SubRecipePlanRequirement) => {
    setLoadedDetail(null);
    const saved = loadProgress(browserStore(), progressKeyFor(sr.subRecipeId));
    if (saved) {
      setState(s => ({
        ...s, phase: "checklist", sr,
        batches: saved.batches, batchMultiplier: saved.batchMultiplier, customBatches: saved.customBatches,
        stockOnHand: saved.stockOnHand, checked: new Set(saved.checked), resumed: true,
      }));
      return;
    }
    if (mode === "plan") {
      setState(s => ({ ...s, phase: "stock_check", sr }));
    } else {
      // Opened from a prep row with today's amount: start on "exactly that".
      const startExact = requiredAmount != null && sr.subRecipeId === initialSubRecipeId;
      setState(s => ({ ...s, phase: "batch_pick", sr, batchMultiplier: startExact ? "exact" : 1, customBatches: 1 }));
    }
  };

  const resolveStandaloneSr = (sr: SubRecipe): SubRecipePlanRequirement => ({
    subRecipeId: sr.id,
    subRecipeName: sr.name,
    yield: Number(sr.yield),
    yieldUnit: sr.yieldUnit,
    shelfLifeDays: null,
    totalRequired: 0,
    ingredients: [],
    subRecipeComponents: [],
  });

  // Pre-select the requested sub-recipe once the list has landed. Fires once:
  // navigating back to the pick list afterwards (to make something else) must
  // not snap back to the original selection. No isBase filter here — the
  // caller named a specific sub-recipe, so it gets that one, base or not.
  const initialApplied = useRef(false);
  useEffect(() => {
    if (initialSubRecipeId == null || initialApplied.current) return;
    const found = allSubRecipes.find(s => s.id === initialSubRecipeId);
    if (!found) return;
    initialApplied.current = true;
    selectSr(resolveStandaloneSr(found));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allSubRecipes, initialSubRecipeId]);

  const [loadedDetail, setLoadedDetail] = useState<SubRecipePlanRequirement | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  useEffect(() => {
    if (!state.sr || state.phase === "pick") return;
    if (state.sr.ingredients.length > 0 || state.sr.subRecipeComponents.length > 0) {
      setLoadedDetail(state.sr);
      return;
    }
    setLoadingDetail(true);
    fetch(`/api/sub-recipes/${state.sr.subRecipeId}`, { credentials: "include" })
      .then(r => r.json())
      .then((d: {
        id: number; name: string; yield: number; yieldUnit: string; shelfLifeDays: number | null;
        ingredients: Array<{ id: number; ingredientId: number; ingredientName: string; unit: string; quantity: number; packWeight?: number | null }>;
        subRecipeComponents: Array<{ id: number; componentSubRecipeId: number; componentSubRecipeName: string; componentYieldUnit: string; quantity: number }>;
      }) => {
        setLoadedDetail({
          subRecipeId: d.id,
          subRecipeName: d.name,
          yield: Number(d.yield),
          yieldUnit: d.yieldUnit,
          shelfLifeDays: d.shelfLifeDays,
          totalRequired: state.sr?.totalRequired ?? 0,
          ingredients: (d.ingredients ?? []).map(i => ({ id: i.id, ingredientId: i.ingredientId, ingredientName: i.ingredientName ?? "", unit: i.unit ?? "kg", quantity: Number(i.quantity), packWeight: i.packWeight ? Number(i.packWeight) : null })),
          subRecipeComponents: (d.subRecipeComponents ?? []).map(c => ({ id: c.id, componentSubRecipeId: c.componentSubRecipeId, componentSubRecipeName: c.componentSubRecipeName ?? "", componentYieldUnit: c.componentYieldUnit ?? "kg", quantity: Number(c.quantity) })),
        });
        setLoadingDetail(false);
      })
      .catch((err) => { console.warn("[PrepBases] Detail fetch failed:", err); setLoadingDetail(false); });
  }, [state.sr, state.phase]);

  const sr = loadedDetail ?? state.sr;
  const yieldPerBatch = sr?.yield ?? 1;
  // Only for the sub-recipe the prep row named — a component picked later
  // from inside the flow has no "today's need" of its own.
  const exactMultiplier = requiredAmount && sr && sr.subRecipeId === initialSubRecipeId
    ? exactBatchMultiplier(requiredAmount.qty, requiredAmount.unit, sr.yield, sr.yieldUnit)
    : null;
  const effectiveBatches = state.batchMultiplier === "custom" ? state.customBatches
    : state.batchMultiplier === "exact" ? (exactMultiplier ?? 1)
    : state.batchMultiplier;
  const totalYield = yieldPerBatch * effectiveBatches;

  const netNeeded = (() => {
    if (mode !== "plan" || !sr) return null;
    const stock = parseFloat(state.stockOnHand);
    if (isNaN(stock)) return null;
    return Math.max(0, sr.totalRequired - stock);
  })();

  const autoBatches = (() => {
    if (netNeeded == null || yieldPerBatch <= 0) return null;
    return Math.ceil(netNeeded / yieldPerBatch);
  })();

  // "Show me how" while making it, carrying the exact amounts on the
  // checklist (issue #340). Fetches its own links so the replenish popup —
  // which has no host SOP wiring — gets it too; the viewer renders inside
  // this flow so it stacks above that popup.
  const checklistSrId = state.phase === "checklist" ? state.sr?.subRecipeId ?? null : null;
  const checklistSopKey = ["sop-links-sub-recipes", String(checklistSrId ?? "")];
  const { data: checklistSopLinks } = useQuery<Record<number, SopLink[]>>({
    queryKey: checklistSopKey,
    queryFn: async () => {
      const res = await fetch(`/api/standards/links/for-sub-recipes?ids=${checklistSrId}&station=prep_bases`, { credentials: "include" });
      return res.ok ? res.json() : {};
    },
    enabled: checklistSrId != null,
  });
  const flowSopViewer = useSopViewer("prep_bases");

  const checkedCount = state.checked.size;
  const totalItems = (sr?.ingredients?.length ?? 0) + (sr?.subRecipeComponents?.length ?? 0);

  const startChecklist = () => {
    if (mode === "plan") {
      const batches = autoBatches ?? 1;
      setState(s => ({ ...s, phase: "checklist", batches, checked: new Set(), resumed: false }));
    } else {
      setState(s => ({ ...s, phase: "checklist", batches: effectiveBatches, checked: new Set(), resumed: false }));
    }
  };

  const checklistKey = state.phase === "checklist" && state.sr ? progressKeyFor(state.sr.subRecipeId) : null;
  useEffect(() => {
    if (!checklistKey) return;
    saveProgress(browserStore(), checklistKey, {
      batches: state.batches,
      batchMultiplier: state.batchMultiplier,
      customBatches: state.customBatches,
      stockOnHand: state.stockOnHand,
      checked: Array.from(state.checked),
    });
  }, [checklistKey, state.batches, state.batchMultiplier, state.customBatches, state.stockOnHand, state.checked]);

  const startAgain = () => {
    if (!state.sr) return;
    clearProgress(browserStore(), progressKeyFor(state.sr.subRecipeId));
    setState(s => ({
      ...s, phase: mode === "plan" ? "stock_check" : "batch_pick",
      stockOnHand: "", batchMultiplier: 1, customBatches: 1, checked: new Set(), resumed: false,
    }));
  };

  const toggleItem = (key: string) => {
    setState(s => {
      const next = new Set(s.checked);
      if (next.has(key)) next.delete(key); else next.add(key);
      return { ...s, checked: next };
    });
  };

  const filteredList = mode === "plan"
    ? planRequirements
        .filter(r => r.isBase !== false)
        .filter(r => r.subRecipeName.toLowerCase().includes(search.toLowerCase()))
    : allSubRecipes
        .filter(r => !r.isBase)
        .filter(r => r.name.toLowerCase().includes(search.toLowerCase()))
        .map(resolveStandaloneSr);

  const labelledSubRecipes = useSubRecipesWithLabels();

  const back = () => {
    setLoadedDetail(null);
    setState(s => ({ ...s, phase: "pick", sr: null, stockOnHand: "", batchMultiplier: 1, customBatches: 1, checked: new Set(), resumed: false }));
  };

  if (state.phase === "done") {
    // A sub-recipe we sell as it is (TCK Garlic Mayo) prints its pot labels here.
    const potLabelled = !!sr && state.batches > 0 && !!labelledSubRecipes.data?.has(sr.subRecipeId);
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-6">
        <div className="w-16 h-16 rounded-2xl bg-emerald-500/20 flex items-center justify-center">
          <CheckCircle2 className="w-10 h-10 text-emerald-500" />
        </div>
        <div className="text-center">
          <h3 className="font-bold text-2xl">{sr?.subRecipeName} Complete!</h3>
          <p className="text-muted-foreground mt-1">
            {state.batches === 0
              ? "Existing stock covered today's requirement — nothing made."
              : `${state.batches} mix${state.batches !== 1 ? "es" : ""} made · ${formatPrepWeight(yieldPerBatch * state.batches, sr?.yieldUnit)} ready`}
          </p>
        </div>
        {potLabelled && sr && <SubRecipePotLabels subRecipeId={sr.subRecipeId} madeGrams={toGrams(yieldPerBatch * state.batches, sr.yieldUnit)} />}
        <div className="flex gap-3">
          <button onClick={back} className="px-6 py-3 rounded-xl border border-border hover:bg-secondary/60 font-medium transition-colors">
            Make Another
          </button>
          {onClose && (
            <button onClick={onClose} className="px-6 py-3 rounded-xl bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors">
              Done
            </button>
          )}
        </div>
      </div>
    );
  }

  if (state.phase === "checklist") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <button onClick={back} className="p-2 rounded-lg hover:bg-secondary/60 transition-colors">
            <ArrowLeft className="w-5 h-5 text-muted-foreground" />
          </button>
          <div className="flex-1">
            <h3 className="font-bold text-xl">{sr?.subRecipeName}</h3>
            <p className="text-base text-muted-foreground">
              {state.batches} mix{state.batches !== 1 ? "es" : ""} · Total yield: {formatPrepWeight(yieldPerBatch * state.batches, sr?.yieldUnit)}
            </p>
            {state.resumed && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
                <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium">Carried on from earlier</span>
                <button onClick={startAgain} className="min-h-[44px] px-3 rounded-lg border border-border hover:bg-secondary/60 font-medium">
                  Start again
                </button>
              </div>
            )}
            {sr && (
              <div className="mt-1.5">
                <SopChips
                  links={checklistSopLinks?.[sr.subRecipeId] ?? []}
                  onOpen={(id, where) => flowSopViewer.open(id, where, makeFlowSopAmounts(
                    sr,
                    state.batches,
                    `For today: ${state.batches} mix${state.batches !== 1 ? "es" : ""} of ${sr.subRecipeName} · ${formatPrepWeight(yieldPerBatch * state.batches, sr.yieldUnit)}`,
                  ))}
                  attach={{ targetType: "sub_recipe", a: sr.subRecipeId, text: "prep_bases", label: sr.subRecipeName, station: "prep_bases" }}
                  queryKeysToInvalidate={[checklistSopKey, ...(sopQueryKey ? [sopQueryKey] : [])]}
                />
              </div>
            )}
          </div>
          <div className={cn(
            "px-3 py-1.5 rounded-xl text-base font-semibold",
            checkedCount === totalItems && totalItems > 0
              ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
              : "bg-secondary/50 text-muted-foreground"
          )}>
            {checkedCount}/{totalItems} done
          </div>
        </div>

        {loadingDetail ? (
          <div className="py-12 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
        ) : (
          <>
            <ScaledIngredientChecklist
              subRecipeId={sr?.subRecipeId}
              ingredients={sr?.ingredients ?? []}
              subRecipeComponents={sr?.subRecipeComponents ?? []}
              batches={state.batches}
              checked={state.checked}
              onToggle={toggleItem}
              onReplenishComponent={onReplenishComponent}
            />

            {flowSopViewer.dialog}
            {checkedCount === totalItems && totalItems > 0 && (
              <button
                onClick={() => {
                  if (state.sr) {
                    onDone?.(state.sr.subRecipeId, state.batches);
                    clearProgress(browserStore(), progressKeyFor(state.sr.subRecipeId));
                    sessionTiming.made({
                      subRecipeId: state.sr.subRecipeId,
                      batches: state.batches,
                      quantity: yieldPerBatch * state.batches,
                      unit: sr?.yieldUnit ?? null,
                    });
                  }
                  setState(s => ({ ...s, phase: "done" }));
                }}
                className="w-full py-4 mt-4 rounded-2xl bg-emerald-500 text-white font-bold text-base hover:bg-emerald-600 transition-colors flex items-center justify-center gap-2"
              >
                <CheckCircle2 className="w-5 h-5" />
                Mark Complete
              </button>
            )}
          </>
        )}
      </div>
    );
  }

  if (state.phase === "stock_check" && sr) {
    const stock = parseFloat(state.stockOnHand);
    const stockValid = !isNaN(stock) && stock >= 0;
    const net = stockValid ? Math.max(0, sr.totalRequired - stock) : null;
    const batchCount = (net != null && yieldPerBatch > 0) ? Math.ceil(net / yieldPerBatch) : null;
    return (
      <div className="space-y-5">
        <div className="flex items-center gap-3">
          <button onClick={back} className="p-2 rounded-lg hover:bg-secondary/60 transition-colors">
            <ArrowLeft className="w-5 h-5 text-muted-foreground" />
          </button>
          <div>
            <h3 className="font-bold text-xl">{sr.subRecipeName}</h3>
            <p className="text-base text-muted-foreground">Stock check before production</p>
          </div>
        </div>

        <div className="bg-card border border-border rounded-2xl p-5 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="bg-secondary/30 rounded-xl px-4 py-3">
              <p className="text-sm text-muted-foreground mb-1">Required by plan</p>
              <p className="text-2xl font-bold tabular-nums">{formatPrepWeight(sr.totalRequired, sr.yieldUnit)}</p>
              <MixExtraNote qty={sr.mixExtraQty} unit={sr.yieldUnit} className="mt-1" />
            </div>
            <div className="bg-secondary/30 rounded-xl px-4 py-3">
              <p className="text-sm text-muted-foreground mb-1">Yield per mix</p>
              <p className="text-2xl font-bold tabular-nums">{formatPrepWeight(yieldPerBatch, sr.yieldUnit)}</p>
            </div>
          </div>

          <div>
            <label className="text-base font-semibold block mb-2">How much is currently in stock?</label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                step={0.1}
                value={state.stockOnHand}
                onChange={e => setState(s => ({ ...s, stockOnHand: e.target.value }))}
                placeholder={`0.00`}
                autoFocus
                className="flex-1 px-4 py-3 border-2 border-border rounded-xl text-lg font-mono focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
              />
              <span className="text-base font-medium text-muted-foreground">{sr.yieldUnit}</span>
            </div>
          </div>

          {stockValid && net != null && (
            <div className="space-y-2">
              <div className={cn(
                "rounded-xl px-4 py-3 flex items-center justify-between",
                net === 0 ? "bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800"
                  : "bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800"
              )}>
                <span className="text-base font-medium">Net needed</span>
                <span className="text-xl font-bold tabular-nums">{formatPrepWeight(net, sr.yieldUnit)}</span>
              </div>
              {batchCount !== null && (
                <div className={cn(
                  "rounded-xl px-4 py-4 flex items-center justify-between",
                  batchCount === 0
                    ? "bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800"
                    : "bg-primary/10 border border-primary/30"
                )}>
                  <div>
                    <p className="text-base font-medium text-muted-foreground">Mixes to make</p>
                    <p className="text-sm text-muted-foreground mt-0.5">⌈{net.toFixed(3)} ÷ {yieldPerBatch.toFixed(3)}⌉ = {batchCount}</p>
                  </div>
                  <span className="text-4xl font-bold tabular-nums text-primary">{batchCount}</span>
                </div>
              )}
            </div>
          )}

          {stockValid && batchCount !== null && batchCount === 0 ? (
            // Stock already covers requirement — give the operator an
            // explicit "nothing to make, tick this off" path so the prep
            // item lists this sub-recipe as complete instead of leaving
            // it sitting in limbo. Records 0 batches via onDone(), same
            // as a normal completion, then jumps to the done screen.
            <button
              onClick={() => {
                if (state.sr) {
                  onDone?.(state.sr.subRecipeId, 0);
                  clearProgress(browserStore(), progressKeyFor(state.sr.subRecipeId));
                }
                setState(s => ({ ...s, phase: "done", batches: 0 }));
              }}
              className="w-full py-4 rounded-2xl bg-emerald-500 text-white font-bold text-base hover:bg-emerald-600 transition-colors flex items-center justify-center gap-2"
            >
              <CheckCircle2 className="w-5 h-5" />
              Mark complete — nothing required
            </button>
          ) : (
            <button
              disabled={!stockValid || batchCount == null || batchCount <= 0}
              onClick={startChecklist}
              className="w-full py-4 rounded-2xl bg-primary text-primary-foreground font-bold text-base hover:bg-primary/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              <Beaker className="w-5 h-5" />
              Start Making {batchCount != null && batchCount > 0 ? `${batchCount} Mix${batchCount !== 1 ? "es" : ""}` : ""}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (state.phase === "batch_pick" && sr) {
    return (
      <div className="space-y-5">
        <div className="flex items-center gap-3">
          <button onClick={back} className="p-2 rounded-lg hover:bg-secondary/60 transition-colors">
            <ArrowLeft className="w-5 h-5 text-muted-foreground" />
          </button>
          <div>
            <h3 className="font-bold text-xl">{sr.subRecipeName}</h3>
            <p className="text-base text-muted-foreground">Choose how many mixes to make</p>
          </div>
        </div>

        <div className="bg-card border border-border rounded-2xl p-5 space-y-4">
          <div className="bg-secondary/30 rounded-xl px-4 py-3">
            <p className="text-sm text-muted-foreground mb-1">Yield per mix</p>
            <p className="text-xl font-bold tabular-nums">{formatPrepWeight(yieldPerBatch, sr.yieldUnit)}</p>
          </div>

          <div>
            <p className="text-base font-semibold mb-3">Number of mixes</p>
            <div className="flex items-center gap-2 flex-wrap">
              {exactMultiplier != null && (
                <button
                  onClick={() => setState(s => ({ ...s, batchMultiplier: "exact" }))}
                  className={cn(
                    "px-5 py-3 rounded-xl text-base font-bold border-2 transition-all text-left leading-tight",
                    state.batchMultiplier === "exact"
                      ? "bg-primary text-primary-foreground border-primary"
                      : "border-primary/50 text-primary hover:bg-primary/10"
                  )}
                >
                  Exactly today's need
                  <span className="block text-sm font-semibold opacity-90">
                    {formatPrepWeight(requiredAmount!.qty, requiredAmount!.unit)} · {formatBatchMultiplier(exactMultiplier)}
                  </span>
                </button>
              )}
              {([1, 2, 3, 4] as const).map(m => (
                <button
                  key={m}
                  onClick={() => setState(s => ({ ...s, batchMultiplier: m }))}
                  className={cn(
                    "px-5 py-3 rounded-xl text-base font-bold border-2 transition-all",
                    state.batchMultiplier === m
                      ? "bg-primary text-primary-foreground border-primary"
                      : "border-border hover:bg-secondary/60"
                  )}
                >
                  {m}×
                </button>
              ))}
              <button
                onClick={() => setState(s => ({ ...s, batchMultiplier: "custom" }))}
                className={cn(
                  "px-5 py-3 rounded-xl text-base font-bold border-2 transition-all",
                  state.batchMultiplier === "custom"
                    ? "bg-primary text-primary-foreground border-primary"
                    : "border-border hover:bg-secondary/60"
                )}
              >
                Custom
              </button>
            </div>

            {state.batchMultiplier === "custom" && (
              <div className="flex items-center gap-3 mt-3">
                <button
                  onClick={() => setState(s => ({ ...s, customBatches: Math.max(1, s.customBatches - 1) }))}
                  className="w-10 h-10 rounded-xl border-2 border-border flex items-center justify-center hover:bg-secondary/60 transition-colors"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <NumberInput
                  min={1}
                  emptyValue={1}
                  value={state.customBatches}
                  onChange={n => setState(s => ({ ...s, customBatches: Math.max(1, n) }))}
                  className="w-20 text-center px-3 py-2.5 border-2 border-border rounded-xl text-lg font-bold focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
                <button
                  onClick={() => setState(s => ({ ...s, customBatches: s.customBatches + 1 }))}
                  className="w-10 h-10 rounded-xl border-2 border-border flex items-center justify-center hover:bg-secondary/60 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                </button>
                <span className="text-base text-muted-foreground">mixes</span>
              </div>
            )}

            <div className="mt-3 bg-primary/10 rounded-xl px-4 py-2.5">
              <p className="text-base font-semibold text-primary">Total yield: {formatPrepWeight(totalYield, sr.yieldUnit)}</p>
            </div>
          </div>

          <button
            onClick={startChecklist}
            className="w-full py-4 rounded-2xl bg-primary text-primary-foreground font-bold text-base hover:bg-primary/90 transition-colors flex items-center justify-center gap-2"
          >
            <Beaker className="w-5 h-5" />
            {Number.isInteger(effectiveBatches)
              ? <>Start Making {effectiveBatches} Mix{effectiveBatches !== 1 ? "es" : ""}</>
              : <>Start Making {formatPrepWeight(totalYield, sr.yieldUnit)} ({formatBatchMultiplier(effectiveBatches)})</>}
          </button>
        </div>
      </div>
    );
  }

  return (
    // data-tour: the "pick a sub-recipe" list, for walkthroughs (docs/STATION_TUTORIALS.md).
    <div className="space-y-4" data-tour="prep-bases-pick">
      <div className="flex items-center gap-2">
        {onClose && (
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-secondary/60 transition-colors">
            <ArrowLeft className="w-5 h-5 text-muted-foreground" />
          </button>
        )}
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={mode === "plan" ? "Search plan sub-recipes…" : "Search all sub-recipes…"}
            className="w-full pl-9 pr-4 py-2 bg-card border border-border rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>
      </div>

      {filteredList.length === 0 && (
        <div className="text-center py-10 text-muted-foreground">
          <PackageSearch className="w-8 h-8 mx-auto mb-2 opacity-30" />
          <p className="font-medium">No sub-recipes found</p>
          {mode === "plan" && (
            <p className="text-base mt-1">No sub-recipe components are linked to this production plan's recipes.</p>
          )}
        </div>
      )}

      {/* The list shows names and status only. How much to make — and
          marking it done — is inside the opened sub-recipe (stock check →
          mixes → checklist → Mark Complete), so every completion is timed
          from opening it (Graeme, 27 Oct 2026). A done row can still be
          undone here. */}
      <div className="space-y-2">
        {filteredList.map(sr => {
          // Not shown on the row (amounts live inside the opened item), but an
          // SOP opened from the row still gets the day's amounts (issue #340).
          const batchsNeeded = mode === "plan" && sr.totalRequired > 0 && sr.yield > 0
            ? Math.ceil(sr.totalRequired / sr.yield)
            : null;
          const isDone = completedIds?.has(sr.subRecipeId) ?? false;
          return (
            <div
              key={sr.subRecipeId}
              className={cn(
                "w-full flex items-center gap-4 px-5 py-4 rounded-2xl border-2 transition-all",
                isDone
                  ? "border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/20"
                  : "border-border bg-card hover:border-primary/40 hover:bg-primary/5"
              )}
            >
              {mode === "plan" && onToggleDone && isDone && (
                <button
                  onClick={() => onToggleDone(sr.subRecipeId)}
                  aria-label={`Mark ${sr.subRecipeName} not done`}
                  title="Tap to undo"
                  className="flex-shrink-0 p-1 -m-1 rounded-full transition-transform active:scale-90"
                >
                  <CheckCircle2 className="w-8 h-8 text-emerald-500" />
                </button>
              )}
              <button
                onClick={() => selectSr(sr)}
                className="flex-1 flex items-center gap-4 text-left min-w-0 active:scale-[0.99] transition-transform"
              >
                <div className="w-10 h-10 rounded-xl bg-accent/10 flex items-center justify-center flex-shrink-0">
                  <FlaskConical className="w-5 h-5 text-accent" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className={cn("font-semibold text-base truncate", isDone && "line-through text-emerald-700 dark:text-emerald-300")}>
                    {sr.subRecipeName}
                  </p>
                  <p className="text-base text-muted-foreground">
                    {isDone ? "✓ Completed today" : "Tap to open"}
                  </p>
                  {onOpenSop && (
                    <div className="mt-1.5" onClick={e => e.stopPropagation()}>
                      <SopChips
                        links={sopLinksBySubRecipe?.[sr.subRecipeId] ?? []}
                        onOpen={(id, where) => onOpenSop(id, where, batchsNeeded != null && batchsNeeded > 0
                          ? makeFlowSopAmounts(sr, batchsNeeded, `Plan needs ${batchsNeeded} mix${batchsNeeded !== 1 ? "es" : ""} of ${sr.subRecipeName} — before your stock check`)
                          : undefined)}
                        attach={{ targetType: "sub_recipe", a: sr.subRecipeId, text: "prep_bases", label: sr.subRecipeName, station: "prep_bases" }}
                        queryKeysToInvalidate={sopQueryKey ? [sopQueryKey] : []}
                      />
                    </div>
                  )}
                </div>
                <ChevronRight className="w-5 h-5 text-muted-foreground flex-shrink-0" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Bases & Sauces Prep Station
// Left: recipe list overview. Right: focused ingredient detail for selected recipe.
// ──────────────────────────────────────────────────────────────────────────────
interface SubRecipeCompletionRow {
  subRecipeId: number;
  batches: number | null;
  userId: number | null;
  userName: string | null;
  completedAt: string;
}

/** Persisted "base production done" rows for the plan — written by the direct
 *  tick or by finishing the make flow, and what makes the Tomato Base card's
 *  done state survive a page refresh and count toward progress. */
function useSubRecipeCompletions(planId: number) {
  const [rows, setRows] = useState<SubRecipeCompletionRow[]>([]);

  const refetch = useCallback(() => {
    fetch(`/api/production-plans/${planId}/sub-recipe-completions`, { credentials: "include" })
      .then(r => r.json())
      .then((d: { completions?: SubRecipeCompletionRow[] }) => setRows(d.completions ?? []))
      .catch((err) => console.warn("[PrepBases] Sub-recipe completions fetch failed:", err));
  }, [planId]);

  useEffect(() => { refetch(); }, [refetch]);

  return { completions: rows, refetch };
}

function usePlanSubRecipeRequirements(planId: number) {
  const [data, setData] = useState<SubRecipePlanRequirement[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/production-plans/${planId}/sub-recipe-requirements`, { credentials: "include" })
      .then(r => r.json())
      .then((d: { subRecipes?: SubRecipePlanRequirement[] }) => {
        setData(d.subRecipes ?? []);
        setLoading(false);
      })
      .catch((err) => { console.warn("[PrepBases] Sub-recipes fetch failed:", err); setLoading(false); });
  }, [planId]);

  return { subRecipes: data, loading };
}

export function PrepBasesStation({ plan, isOnBreak = false }: { plan: ProductionPlanDetail; isOnBreak?: boolean }) {
  const [selectedItem, setSelectedItem] = useState<"tomato_base" | number>("tomato_base");
  // The screen opens on Tomato Base; only a tap counts as opening a row for
  // "Hide completed" (showPrepRow), so a done Tomato Base hides like the rest.
  const [openedByTap, setOpenedByTap] = useState(false);
  // On by default (Graeme, 13 Nov 2026): open on what is left to do;
  // "Show all" still reveals the finished ones.
  const [hideCompleted, setHideCompleted] = useState(true);
  // A component sub-recipe tapped inside a checklist ("Make") — opens the
  // replenish modal for it without abandoning the base being made.
  const [replenishTarget, setReplenishTarget] = useState<ReplenishTarget | null>(null);
  // ?direct=1 — see main-prep-station for rationale.
  const search = useSearch();
  const isDirect = new URLSearchParams(search).get("direct") === "1";
  // Stock Check is the fourth prep tab (?tab=stock-check) — Graeme, 22 Oct.
  const stockTabOpen = usePrepStockTabOpen();
  const { data: nextPlanData, isLoading: isNextPlanLoading } = useNextActivePlan(isDirect ? undefined : plan.planDate, "prep");
  const nextPlan = isDirect ? null : (nextPlanData as NextActivePlan | null);
  const noFuturePlan = !isDirect && !isNextPlanLoading && nextPlan != null && nextPlan.planId == null;
  const isDraft = !isDirect && nextPlan?.status === "draft";
  const targetPlanId = isDirect
    ? plan.id
    : (noFuturePlan ? plan.id : (nextPlan?.planId ?? plan.id));
  const { subRecipes: planSubRecipes, loading: subRecipesLoading } = usePlanSubRecipeRequirements(targetPlanId);
  // "Also viewing" presence — the same heartbeat and marker as Main Prep (#64).
  const { presenceData, setViewing } = usePrepPresence(targetPlanId);
  // Prep timing, in the background (the founder-only prep times report).
  const timing = usePrepSessionCapture({ planId: targetPlanId, station: "prep_bases", enabled: !isDraft && !noFuturePlan });
  // The opened item's panel — under the list on an upright iPad, so opening
  // an item brings it into view.
  const detailRef = useRef<HTMLDivElement>(null);
  const showOpenedItem = () => requestAnimationFrame(() => {
    const el = detailRef.current;
    if (el && el.getBoundingClientRect().top > window.innerHeight - 120) el.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  useEffect(() => {
    setViewing(typeof selectedItem === "number" ? selectedItem : null);
  }, [selectedItem, setViewing]);
  const { data: allSubRecipesData } = useListSubRecipes();
  const allSubRecipes = (allSubRecipesData ?? []) as SubRecipe[];
  const { completions: subRecipeCompletions, refetch: refetchSubRecipeCompletions } = useSubRecipeCompletions(targetPlanId);
  const completedSubRecipeIds = useMemo(
    () => new Set(subRecipeCompletions.map(c => c.subRecipeId)),
    [subRecipeCompletions]
  );

  // Flow finished (or "nothing required") — persist with the batches made so
  // the done state survives a refresh and counts toward progress.
  const handleSubRecipeDone = async (subRecipeId: number, batches: number) => {
    if (isDraft) { toastDraftBlocked(); return; }
    await fetch(`/api/production-plans/${targetPlanId}/sub-recipe-completions`, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subRecipeId, batches }),
    }).catch(() => toast({ title: "Error", description: "Failed to save completion", variant: "destructive" }));
    refetchSubRecipeCompletions();
  };

  // Direct tick on a pick-list row — done/undone without running the flow.
  const toggleSubRecipeDone = async (subRecipeId: number) => {
    if (isOnBreak) return;
    if (isDraft) { toastDraftBlocked(); return; }
    const isDone = completedSubRecipeIds.has(subRecipeId);
    await fetch(`/api/production-plans/${targetPlanId}/sub-recipe-completions`, {
      method: isDone ? "DELETE" : "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subRecipeId }),
    }).catch(() => toast({ title: "Error", description: "Failed to update completion", variant: "destructive" }));
    refetchSubRecipeCompletions();
  };

  // Tomato Base is "done" when every base sub-recipe in the plan has been completed
  const baseSubRecipes = planSubRecipes.filter(isBaseSubRecipe);
  const tomatoBaseDone = baseSubRecipes.length > 0 && baseSubRecipes.every(r => completedSubRecipeIds.has(r.subRecipeId));
  const { data, loading, refetch } = useMainPrepData(targetPlanId, "prep_bases");

  // "Normal Base" is represented by the top-level Tomato Base item — exclude
  // from sauce list (rule shared with the progress count, lib/prep-progress.ts)
  const ingredients = (data?.ingredients ?? []).filter(isBasesSauceLine);
  const completions = data?.completions ?? [];
  const linkedItems = data?.linkedItems ?? {};

  // SOP links for every sauce ingredient on the board, in one call — the
  // main-prep pattern. Base sub-recipes come from a second endpoint because
  // their ids live in a different table (sub_recipe target type).
  const sopIngredientIds = useMemo(
    () => [...new Set((data?.ingredients ?? []).map(i => i.ingredientId))].sort((a, b) => a - b),
    [data],
  );
  const sopLinksKey = ["sop-links-ingredients", "prep_bases", sopIngredientIds.join(",")];
  const { data: sopLinksByIngredient } = useQuery<Record<number, Array<SopLink & { scope: "ingredient" | "recipe"; recipeId: number | null }>>>({
    queryKey: sopLinksKey,
    queryFn: async () => {
      const res = await fetch(`/api/standards/links/for-ingredients?ids=${sopIngredientIds.join(",")}&station=prep_bases`, { credentials: "include" });
      return res.ok ? res.json() : {};
    },
    enabled: sopIngredientIds.length > 0,
  });
  const subRecipeSopIds = useMemo(
    () => [...new Set(planSubRecipes.map(sr => sr.subRecipeId))].sort((a, b) => a - b),
    [planSubRecipes],
  );
  const subRecipeSopKey = ["sop-links-sub-recipes", subRecipeSopIds.join(",")];
  const { data: sopLinksBySubRecipe } = useQuery<Record<number, SopLink[]>>({
    queryKey: subRecipeSopKey,
    queryFn: async () => {
      const res = await fetch(`/api/standards/links/for-sub-recipes?ids=${subRecipeSopIds.join(",")}&station=prep_bases`, { credentials: "include" });
      return res.ok ? res.json() : {};
    },
    enabled: subRecipeSopIds.length > 0,
  });
  const sopViewer = useSopViewer("prep_bases");

  // Tin count override state
  const [editingTinKey, setEditingTinKey] = useState<string | null>(null);
  const [editTinValue, setEditTinValue] = useState("");
  const [savingTinOverride, setSavingTinOverride] = useState(false);

  const setTinOverride = async (recipeId: number, ingredientId: number, isFillingMix: boolean, tinCount: number | null) => {
    setSavingTinOverride(true);
    try {
      const res = await fetch(`/api/production-plans/${targetPlanId}/prep-tin-override`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipeId, ingredientId, isFillingMix, tinCount }),
      });
      if (!res.ok) throw new Error("Failed to set override");
      setEditingTinKey(null);
      setEditTinValue("");
      refetch();
    } catch (err) {
      toast({ title: "Error", description: "Failed to update tin count", variant: "destructive" });
    } finally {
      setSavingTinOverride(false);
    }
  };

  const isCompleted = (ingredientId: number, recipeId: number, tinNumber: number) =>
    completions.some(c => c.ingredientId === ingredientId && c.recipeId === recipeId && c.tinNumber === tinNumber);

  const getCompletion = (ingredientId: number, recipeId: number, tinNumber: number) =>
    completions.find(c => c.ingredientId === ingredientId && c.recipeId === recipeId && c.tinNumber === tinNumber);

  const ingredientDoneStatus = (ing: MainPrepIngredient) => {
    let totalTinCount = 0;
    let completedTinCount = 0;
    for (const r of ing.recipes) {
      totalTinCount += r.tinCount;
      for (let tn = 1; tn <= r.tinCount; tn++) {
        if (isCompleted(ing.ingredientId, r.recipeId, tn)) completedTinCount++;
      }
    }
    const allTinsDone = totalTinCount > 0 && completedTinCount >= totalTinCount;
    return { allTinsDone, isFullyDone: allTinsDone, totalTinCount, completedTinCount };
  };

  const recipeIngredientStatus = (ing: MainPrepIngredient, recipeId: number) => {
    const recipe = ing.recipes.find(r => r.recipeId === recipeId);
    if (!recipe) return { completedTins: 0, totalTins: 0, allDone: false };
    const totalTins = recipe.tinCount;
    const completedTins = Array.from({ length: totalTins }, (_, i) => i + 1)
      .filter(tn => isCompleted(ing.ingredientId, recipeId, tn)).length;
    return { completedTins, totalTins, allDone: totalTins > 0 && completedTins >= totalTins };
  };

  const getPreppedByInitials = (ingredientId: number, recipeId?: number): { initials: string; fullName: string }[] => {
    const seen = new Set<string>();
    const result: { initials: string; fullName: string }[] = [];
    for (const c of completions) {
      if (c.ingredientId !== ingredientId || !c.userName) continue;
      if (recipeId !== undefined && c.recipeId !== recipeId) continue;
      if (seen.has(c.userName)) continue;
      seen.add(c.userName);
      result.push({
        initials: c.userName.split(" ").map((n: string) => n[0]).join("").toUpperCase().slice(0, 2),
        fullName: c.userName,
      });
    }
    return result;
  };

  const leftGroups = useMemo(() => {
    const map = new Map<number, {
      recipeId: number;
      recipeName: string;
      tinSize: string | null;
      batchesTarget: number;
      items: Array<{ ing: MainPrepIngredient; qtyForRecipe: number }>;
    }>();
    for (const ing of ingredients) {
      for (const r of ing.recipes) {
        if (!map.has(r.recipeId)) {
          map.set(r.recipeId, { recipeId: r.recipeId, recipeName: r.recipeName, tinSize: r.tinSize ?? null, batchesTarget: r.batchesTarget, items: [] });
        }
        map.get(r.recipeId)!.items.push({ ing, qtyForRecipe: r.qtyForRecipe });
      }
    }
    return [...map.values()];
  }, [ingredients]);

  // A traced ingredient's label comes first, for people it's switched on for
  // (Graeme, 2026-11-19). Everyone else ticks as before.
  const traced = useTracedLabels();

  const selectedIngredient = typeof selectedItem === "number"
    ? ingredients.find(i => i.ingredientId === selectedItem) ?? null
    : null;

  // Prep timing (founder-only report, no screen): the sauce on screen is timed while
  // it still has tins to prep. Tomato Base times itself in its make flow.
  const timedSauceId = selectedIngredient && !stockTabOpen && !ingredientDoneStatus(selectedIngredient).allTinsDone
    ? selectedIngredient.ingredientId
    : null;
  useEffect(() => {
    timing.focus(timedSauceId != null ? [{ ingredientId: timedSauceId }] : []);
  }, [timing, timedSauceId]);

  const toggleTin = async (ingredientId: number, recipeId: number, tinNumber: number) => {
    if (isOnBreak) return;
    if (isDraft) { toastDraftBlocked(); return; }
    const existing = getCompletion(ingredientId, recipeId, tinNumber);
    const isSub = !!ingredients.find(i => i.ingredientId === ingredientId)?.isSubRecipe;
    if (!isSub && tickWaitsForLabel({ canPhotograph: traced.can, needed: traced.waitsForLabel(ingredientId), tickingOn: !existing })) {
      toast({ title: "Photo the label first", description: "Get the pack out and photo its label at the top, then tick the tins." });
      return;
    }
    if (existing) {
      const res = await fetch(`/api/production-plans/${targetPlanId}/prep-completions/by-tin`, {
        method: "DELETE", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ingredientId, recipeId, tinNumber }),
      });
      if (res.ok) timing.unticked({ ingredientId });
    } else {
      const res = await fetch(`/api/production-plans/${targetPlanId}/prep-completions`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ingredientId, recipeId, tinNumber }),
      });
      if (res.ok) {
        // Saved — time it against the session open on this sauce (background).
        const ing = ingredients.find(i => i.ingredientId === ingredientId);
        const entry = ing?.recipes.find(r => r.recipeId === recipeId);
        timing.ticked({ ingredientId, recipeId, tinNumber, quantity: entry?.qtyPerTin ?? null, unit: ing?.unit ?? null });
      }
    }
    refetch();
  };

  // Header progress in TASKS — each sauce row and each base sub-recipe is one
  // task; the shared helper the dashboard tile and Prepping For hub use, fed
  // the same responses, so they can never disagree (13 Oct).
  const progress = basesProgress({
    ingredients: data?.ingredients ?? [],
    completions,
    subRecipes: planSubRecipes,
    completedSubRecipeIds,
  });
  const totalUnits = progress.total;
  const overallPct = progressPct(progress);
  const baseUnitsTotal = progress.bases?.total ?? 0;
  const checkDate = nextPlan?.planDate ?? plan.planDate;
  const prepTarget = prepTargetOf(nextPlan, plan);
  const tabs = (
    <PrepSectionTabs
      planId={plan.id}
      current="prep_bases"
      progressPlanId={targetPlanId}
      currentProgress={noFuturePlan ? null : progress}
      checkDate={checkDate}
      prepTarget={prepTarget}
    />
  );

  if (loading || isNextPlanLoading) {
    return <div className="flex items-center justify-center py-20 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading…</div>;
  }

  if (noFuturePlan) {
    return (
      <div className="space-y-4">
        {tabs}
        <div className="bg-card border border-border rounded-xl p-8 text-center">
          <Layers className="w-10 h-10 text-muted-foreground mx-auto mb-3 opacity-50" />
          <h2 className="font-semibold text-lg mb-1">No future production plan</h2>
          <p className="text-muted-foreground text-sm">
            There is no upcoming active production plan to prep for.
            Create and activate a future plan to see prep requirements here.
          </p>
        </div>
      </div>
    );
  }

  if (stockTabOpen) {
    return (
      <div className="space-y-4">
        <PrepDateBanner currentPlanDate={plan.planDate} targetPlanDate={nextPlan?.planDate ?? null} targetPlanName={nextPlan?.planName ?? null} isLoading={false} />
        {tabs}
        <PrepStockCheckTabBody checkDate={checkDate} prepTarget={prepTarget} timingPlanId={isDraft ? null : targetPlanId} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {isDraft && nextPlan?.planId != null && nextPlan?.planDate && (
        <PrepDraftBanner
          planId={nextPlan.planId}
          planDate={nextPlan.planDate}
          planName={nextPlan.planName}
          onActivated={refetch}
        />
      )}
      <PrepDateBanner currentPlanDate={plan.planDate} targetPlanDate={nextPlan?.planDate ?? null} targetPlanName={nextPlan?.planName ?? null} isLoading={false} />
      {/* The prep team's score today so far (Graeme, 1 Dec 2026). */}
      <PrepScoreLive />

      {tabs}
      {sopViewer.dialog}
      {replenishTarget && (
        <SubRecipeReplenishModal
          target={replenishTarget}
          onClose={() => setReplenishTarget(null)}
          timing={isDraft ? undefined : { planId: targetPlanId, station: "prep_bases" }}
        />
      )}

      {/* Stock checks for this station's ingredients — same card as main
          prep, saving to the same per-day record (Graeme, 2026-09-10). */}
      <StationStockChecks
        checkDate={nextPlan?.planDate ?? plan.planDate}
        isDraft={isDraft}
        stationLabel="Bases &amp; Sauces"
        ingredientIds={(data?.ingredients ?? []).filter(i => !i.isSubRecipe).map(i => i.ingredientId)}
      />


      {/* Progress bar — sauce tins plus base sub-recipes (one unit each) */}
      <div className="bg-card border border-border rounded-xl p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-3">
            <Layers className="w-6 h-6 text-yellow-500" />
            <div>
              <h2 className="font-semibold text-base">Bases & Sauces</h2>
              <p className="text-sm text-muted-foreground">
                {totalUnits > 0
                  ? `${tasksLine(progress)} done · ${progress.units.done} of ${progress.units.total} tins`
                    + (baseUnitsTotal > 0 ? ` · ${progress.bases!.done}/${baseUnitsTotal} base${baseUnitsTotal !== 1 ? "s" : ""}` : "")
                  : "Nothing to prep"}
              </p>
            </div>
          </div>
          <span className="text-2xl font-bold font-display">{totalUnits > 0 ? `${overallPct}%` : "—"}</span>
        </div>
        <div className="w-full h-2.5 bg-secondary rounded-full overflow-hidden mb-3">
          <div
            className={cn("h-full rounded-full transition-all", overallPct >= 100 && totalUnits > 0 ? "bg-yellow-500" : "bg-yellow-400")}
            style={{ width: `${totalUnits > 0 ? Math.min(overallPct, 100) : 0}%` }}
          />
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-4">
        {/* LEFT — Tomato Base pinned at top, then sauce ingredients by recipe */}
        <div className="lg:w-80 xl:w-96 flex-shrink-0">
          <div className="bg-card border border-border rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-secondary/30 border-b border-border flex items-center justify-between gap-2">
              <p className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Prep Items</p>
              <button
                type="button"
                onClick={() => setHideCompleted(v => !v)}
                className={cn(
                  "text-xs font-medium px-2 py-1 rounded-md border transition-colors",
                  hideCompleted
                    ? "bg-yellow-500 border-yellow-500 text-white hover:bg-yellow-600"
                    : "border-border text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                )}
              >
                {hideCompleted ? "Show all" : "Hide completed"}
              </button>
            </div>
            <div className="max-h-[calc(100vh-300px)] overflow-y-auto">
              {/* Tomato Base — special pinned item (hidden when done + Hide completed is on) */}
              {showPrepRow({ done: tomatoBaseDone, openedByTap: openedByTap && selectedItem === "tomato_base" }, hideCompleted) && (
              <button
                onClick={() => { setSelectedItem("tomato_base"); setOpenedByTap(true); showOpenedItem(); }}
                className={cn(
                  "w-full flex items-center gap-3 px-4 py-3 text-left transition-colors border-b border-border",
                  tomatoBaseDone
                    ? selectedItem === "tomato_base"
                      ? "bg-emerald-100/80 dark:bg-emerald-900/30 border-l-4 border-l-emerald-500"
                      : "bg-emerald-50/70 dark:bg-emerald-950/20 border-l-4 border-l-emerald-400 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/30"
                    : selectedItem === "tomato_base"
                      ? "bg-primary/10 border-l-4 border-l-primary"
                      : "hover:bg-secondary/40 border-l-4 border-l-transparent",
                )}
              >
                {tomatoBaseDone ? (
                  <CheckCircle2 className="w-5 h-5 flex-shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <FlaskConical className={cn("w-4 h-4 flex-shrink-0", selectedItem === "tomato_base" ? "text-primary" : "text-muted-foreground")} />
                )}
                <div className="min-w-0 flex-1">
                  <p className={cn(
                    "text-base font-semibold",
                    tomatoBaseDone
                      ? "line-through text-emerald-700 dark:text-emerald-300"
                      : selectedItem === "tomato_base" && "text-primary"
                  )}>
                    Tomato Base
                  </p>
                  <p className={cn(
                    "text-sm",
                    tomatoBaseDone ? "text-emerald-600 dark:text-emerald-400 font-medium" : "text-muted-foreground"
                  )}>
                    {tomatoBaseDone ? "✓ Completed today" : "Sub-recipe production"}
                  </p>
                </div>
                {!tomatoBaseDone && <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />}
              </button>
              )}

              {/* Sauce ingredients grouped by recipe */}
              {leftGroups.map((group, gi) => {
                // When "Hide completed" is on, drop fully-done items (keeping the
                // selected one visible) and skip the whole group if nothing's left.
                const visibleItems = hideCompleted
                  ? group.items.filter(({ ing }) => showPrepRow({
                      done: recipeIngredientStatus(ing, group.recipeId).allDone,
                      openedByTap: openedByTap && selectedItem === ing.ingredientId,
                    }, hideCompleted))
                  : group.items;
                if (visibleItems.length === 0) return null;
                return (
                <div key={group.recipeId} className={cn(gi > 0 && "border-t border-border")}>
                  <div className="px-4 py-2 bg-yellow-50/60 dark:bg-yellow-950/20 flex items-center justify-between">
                    <p className="text-sm font-bold uppercase tracking-wider text-yellow-800 dark:text-yellow-300 truncate">
                      {recipeNameWithTinSize(group.recipeName, group.tinSize)}
                    </p>
                    <span className="text-sm text-yellow-600 dark:text-yellow-400 ml-2 whitespace-nowrap">
                      {formatBatches(group.batchesTarget)} batch{group.batchesTarget !== 1 ? "es" : ""}
                    </span>
                  </div>
                  {visibleItems.map(({ ing }) => {
                    const rStatus = recipeIngredientStatus(ing, group.recipeId);
                    const isSelected = selectedItem === ing.ingredientId;
                    const othersHere = othersViewing(presenceData, ing.ingredientId).length > 0;
                    const ingLinkedItems = linkedItems[ing.ingredientId] ?? [];
                    return (
                      <React.Fragment key={`${group.recipeId}-${ing.ingredientId}`}>
                      <button
                        onClick={() => { setSelectedItem(ing.ingredientId); setOpenedByTap(true); showOpenedItem(); }}
                        className={cn(
                          "w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors border-t border-border/30",
                          isSelected
                            ? "bg-yellow-500/10 border-l-4 border-l-yellow-500"
                            : "hover:bg-secondary/40 border-l-4 border-l-transparent",
                          rStatus.allDone && !isSelected && "opacity-60"
                        )}
                      >
                        <div className="flex-shrink-0">
                          {rStatus.allDone ? (
                            <CheckCircle2 className="w-4 h-4 text-yellow-500" />
                          ) : rStatus.totalTins > 0 ? (
                            <div className="relative w-4 h-4">
                              <svg className="w-4 h-4 -rotate-90" viewBox="0 0 16 16">
                                <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" className="text-border" />
                                {rStatus.completedTins > 0 && (
                                  <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2"
                                    className="text-yellow-500"
                                    strokeDasharray={`${(rStatus.completedTins / rStatus.totalTins) * 37.7} 37.7`}
                                  />
                                )}
                              </svg>
                            </div>
                          ) : (
                            <div className="w-4 h-4 rounded-full border-2 border-muted-foreground/30" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className={cn(
                            "text-base font-medium truncate",
                            isSelected && "font-semibold",
                            rStatus.allDone && "line-through text-muted-foreground"
                          )}>
                            {ing.ingredientName}
                            {(sopLinksByIngredient?.[ing.ingredientId] ?? []).some(l => l.scope === "ingredient" || l.recipeId === group.recipeId) && (
                              <BookOpen className="w-4 h-4 inline ml-1.5 mb-0.5 text-primary" aria-label="Has SOP" />
                            )}
                            {othersHere && <span className="ml-1 text-sm text-blue-500" aria-label="Someone else is viewing this">👁</span>}
                          </p>
                          {ing.recipes.length > 1 && (
                            <p className="text-sm text-amber-500">shared</p>
                          )}
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          {/* Status only — tins and weights show once the
                              sauce is opened. */}
                          {rStatus.completedTins > 0 && getPreppedByInitials(ing.ingredientId, group.recipeId).map(({ initials, fullName }) => (
                            <span
                              key={fullName}
                              title={fullName}
                              className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-yellow-500 text-white text-[9px] font-bold leading-none"
                            >
                              {initials}
                            </span>
                          ))}
                        </div>
                      </button>
                      {/* Linked ingredient sub-rows (names only) */}
                      {ingLinkedItems.map((li, liIdx) => (
                        <div
                          key={`linked-${ing.ingredientId}-${liIdx}`}
                          className="flex items-center justify-between pl-10 pr-4 py-1.5 border-t border-border/20 text-sm text-muted-foreground bg-yellow-50/30 dark:bg-yellow-950/10"
                        >
                          <span className="flex items-center gap-2">
                            <span className="text-yellow-500">↳</span>
                            <span>{li.ingredientName}</span>
                          </span>
                        </div>
                      ))}
                      </React.Fragment>
                    );
                  })}
                </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* RIGHT — the opened item: Tomato Base's make flow, or a sauce's
            tins with their amounts and ticks (only here) */}
        <div ref={detailRef} className="flex-1 min-w-0 scroll-mt-4">
          {selectedItem === "tomato_base" ? (
            tomatoBaseDone ? (
              <div className="bg-emerald-50 dark:bg-emerald-950/30 border-2 border-emerald-300 dark:border-emerald-700 rounded-2xl p-6">
                <div className="flex items-start gap-4">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 flex items-center justify-center flex-shrink-0">
                    <CheckCircle2 className="w-7 h-7 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-bold text-xl text-emerald-700 dark:text-emerald-300">Tomato Base — Already Completed</h3>
                    <p className="text-base text-emerald-700/80 dark:text-emerald-300/80 mt-1">
                      All {baseSubRecipes.length} base sub-recipe{baseSubRecipes.length !== 1 ? "s" : ""} for today's plan {baseSubRecipes.length !== 1 ? "have" : "has"} been made. No further action required.
                    </p>
                    <ul className="mt-4 space-y-1.5">
                      {baseSubRecipes.map(sr => (
                        <li key={sr.subRecipeId}>
                          <button
                            onClick={() => toggleSubRecipeDone(sr.subRecipeId)}
                            title="Tap to mark as not done"
                            className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300 rounded-lg px-2 py-1 -mx-2 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/30 transition-colors"
                          >
                            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                            <span className="line-through opacity-80">{sr.subRecipeName}</span>
                            <span className="text-xs opacity-60 ml-1">tap to undo</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-card border border-border rounded-2xl p-5">
                <div className="flex items-center gap-3 mb-4">
                  <FlaskConical className="w-5 h-5 text-primary" />
                  <div>
                    <h3 className="font-semibold">Tomato Base — Sub-Recipe Production</h3>
                    <p className="text-sm text-muted-foreground">Stock check → auto-calculate mixes → ingredient checklist</p>
                  </div>
                </div>
                {subRecipesLoading ? (
                  <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
                ) : (
                  <SubRecipeMakeFlow
                    mode="plan"
                    planRequirements={planSubRecipes}
                    allSubRecipes={allSubRecipes}
                    onDone={handleSubRecipeDone}
                    completedIds={completedSubRecipeIds}
                    onToggleDone={toggleSubRecipeDone}
                    sopLinksBySubRecipe={sopLinksBySubRecipe}
                    onOpenSop={sopViewer.open}
                    sopQueryKey={subRecipeSopKey}
                    onReplenishComponent={(subRecipeId, name, required) => setReplenishTarget({ subRecipeId, name, required })}
                    timing={isDraft ? undefined : { planId: targetPlanId, station: "prep_bases" }}
                  />
                )}
              </div>
            )
          ) : selectedIngredient ? (() => {
            const ing = selectedIngredient;
            const status = ingredientDoneStatus(ing);
            const isShared = ing.recipes.length > 1;
            const alsoViewing = alsoViewingNames(presenceData, ing.ingredientId);
            return (
              <div
                className={cn(
                  "bg-card border-2 rounded-2xl p-5 transition-colors",
                  status.isFullyDone
                    ? "border-yellow-300 dark:border-yellow-700 bg-yellow-50/20 dark:bg-yellow-950/10"
                    : "border-border"
                )}
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      {status.isFullyDone && <CheckCircle2 className="w-5 h-5 text-yellow-500 flex-shrink-0" />}
                      <h3 className={cn(
                        "font-bold text-lg leading-tight",
                        status.isFullyDone && "line-through text-muted-foreground"
                      )}>
                        {ing.ingredientName}
                      </h3>
                    </div>
                    <p className="text-base text-muted-foreground mt-0.5">
                      <span className="font-semibold text-foreground">{fmtPrepQty(ing.totalQty, ing.unit)}</span>
                      {" total · "}{status.completedTinCount}/{status.totalTinCount} tins done
                    </p>
                    <MixExtraNote qty={ing.mixExtraQty} unit={ing.unit} className="mt-0.5" />
                    {isShared && (
                      <p className="text-sm text-amber-600 dark:text-amber-400 mt-1">
                        <span className="font-medium">Shared —</span>
                        {" in: "}{ing.recipes.map(r => r.recipeName).join(", ")}
                      </p>
                    )}
                    {alsoViewing && (
                      <p className="text-sm text-blue-600 dark:text-blue-400 mt-1">
                        👁 <span className="font-medium">{alsoViewing}</span> also viewing this
                      </p>
                    )}
                    <div className="mt-2 flex items-start justify-between gap-2">
                      <SopChips
                        links={sopLinksByIngredient?.[ing.ingredientId] ?? []}
                        onOpen={(id, where) => sopViewer.open(id, where, prepRowSopAmounts(ing, linkedItems[ing.ingredientId]))}
                        attach={[
                          { targetType: "ingredient", a: ing.ingredientId, text: "prep_bases", label: "Everywhere", subject: ing.ingredientName },
                          ...[...new Map(ing.recipes.map(r => [r.recipeId, r.recipeName])).entries()].map(([recipeId, recipeName]) => ({
                            targetType: "recipe_ingredient" as const, a: recipeId, b: ing.ingredientId, text: "prep_bases", label: `Only ${recipeName}`,
                          })),
                        ]}
                        queryKeysToInvalidate={[sopLinksKey]}
                      />
                      {/* One-tap opened-ingredient label — real ingredients
                          only; a sub-recipe row's id isn't an ingredient id. */}
                      {!ing.isSubRecipe && (
                        <PrintIngredientLabelButton ingredientId={ing.ingredientId} itemName={ing.ingredientName} className="flex-shrink-0" />
                      )}
                    </div>
                  </div>
                  {status.totalTinCount > 0 && (
                    <div className="ml-4 flex-shrink-0 text-right">
                      <p className={cn(
                        "text-3xl font-bold font-display tabular-nums",
                        status.isFullyDone ? "text-yellow-600" : "text-foreground"
                      )}>
                        {status.completedTinCount}
                        <span className="text-base text-muted-foreground font-normal">/{status.totalTinCount}</span>
                      </p>
                      <p className="text-sm text-muted-foreground">tins</p>
                    </div>
                  )}
                </div>

                {!ing.isSubRecipe && (
                  <TracedLabelStep ingredientId={ing.ingredientId} ingredientName={ing.ingredientName} station="prep_bases" need={{ qty: ing.totalQty, unit: ing.unit }} />
                )}

                {status.totalTinCount > 1 && (
                  <div className="w-full h-1.5 bg-secondary rounded-full overflow-hidden mb-3">
                    <div
                      className={cn("h-full rounded-full transition-all", status.allTinsDone ? "bg-yellow-500" : "bg-yellow-400")}
                      style={{ width: `${status.totalTinCount > 0 ? Math.min((status.completedTinCount / status.totalTinCount) * 100, 100) : 0}%` }}
                    />
                  </div>
                )}

                {/* Linked ingredients are shown per-tin inside the tin cards below */}

                {ing.recipes.map((recipe, ri) => {
                  const rTins = Array.from({ length: recipe.tinCount }, (_, i) => i + 1);
                  const rDone = rTins.filter(tn => isCompleted(ing.ingredientId, recipe.recipeId, tn)).length;
                  const allRecipeDone = rTins.length > 0 && rDone >= rTins.length;
                  const tinEditKey = `${ing.ingredientId}_${recipe.recipeId}`;
                  const isEditingTins = editingTinKey === tinEditKey;
                  return (
                    <div key={recipe.recipeId} className={cn(ri > 0 && "mt-4")}>
                      <div className={cn(
                        "flex items-center justify-between px-3 py-2 rounded-lg mb-2",
                        allRecipeDone ? "bg-yellow-50 dark:bg-yellow-900/20" : "bg-secondary/40"
                      )}>
                        <div className="flex items-center gap-2 min-w-0">
                          {allRecipeDone && <CheckCircle2 className="w-3.5 h-3.5 text-yellow-500 flex-shrink-0" />}
                          <p className={cn(
                            "text-base font-bold uppercase tracking-wider truncate",
                            allRecipeDone ? "text-yellow-700 dark:text-yellow-300" : "text-yellow-800 dark:text-yellow-300"
                          )}>
                            {recipe.recipeName}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                          <span className="text-sm text-muted-foreground tabular-nums">{fmtPrepQty(recipe.qtyForRecipe, ing.unit)}</span>
                          {isEditingTins ? (
                            <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                              <input
                                type="number"
                                min="1"
                                step="1"
                                autoFocus
                                className="w-12 px-1.5 py-0.5 text-sm text-center border border-primary rounded-md bg-background tabular-nums"
                                value={editTinValue}
                                onChange={e => setEditTinValue(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === "Enter") {
                                    const v = parseInt(editTinValue);
                                    if (v >= 1) setTinOverride(recipe.recipeId, ing.ingredientId, !!recipe.isFillingMix, v);
                                  }
                                  if (e.key === "Escape") { setEditingTinKey(null); setEditTinValue(""); }
                                }}
                              />
                              <button
                                disabled={savingTinOverride}
                                onClick={() => {
                                  const v = parseInt(editTinValue);
                                  if (v >= 1) setTinOverride(recipe.recipeId, ing.ingredientId, !!recipe.isFillingMix, v);
                                }}
                                className="p-1 text-primary hover:bg-primary/10 rounded"
                              >
                                {savingTinOverride ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                onClick={() => { setEditingTinKey(null); setEditTinValue(""); }}
                                className="p-1 text-muted-foreground hover:bg-secondary rounded"
                              >
                                ×
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1">
                              <span className={cn(
                                "text-sm font-semibold tabular-nums",
                                recipe.isOverridden ? "text-blue-600" : (allRecipeDone ? "text-yellow-600" : "text-muted-foreground")
                              )}>
                                {rDone}/{rTins.length}
                              </span>
                              {recipe.isOverridden && (
                                <button
                                  onClick={(e) => { e.stopPropagation(); setTinOverride(recipe.recipeId, ing.ingredientId, !!recipe.isFillingMix, null); }}
                                  className="p-0.5 text-blue-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded"
                                  title="Reset to auto"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                </button>
                              )}
                              <button
                                onClick={(e) => { e.stopPropagation(); setEditingTinKey(tinEditKey); setEditTinValue(String(recipe.tinCount)); }}
                                className="p-0.5 text-muted-foreground hover:text-foreground hover:bg-secondary rounded"
                                title="Edit tin count"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                        {rTins.map(tn => {
                          const done = isCompleted(ing.ingredientId, recipe.recipeId, tn);
                          const completion = getCompletion(ing.ingredientId, recipe.recipeId, tn);
                          return (
                            <button
                              key={tn}
                              onClick={() => toggleTin(ing.ingredientId, recipe.recipeId, tn)}
                              disabled={isOnBreak}
                              className={cn(
                                "relative flex flex-col items-center border-2 rounded-2xl px-3 py-3.5 transition-all active:scale-95",
                                isOnBreak ? "opacity-50 cursor-not-allowed" : "",
                                done
                                  ? "bg-yellow-50 dark:bg-yellow-900/30 border-yellow-400 dark:border-yellow-600 shadow-sm"
                                  : "bg-background border-border hover:border-yellow-400 hover:shadow-md"
                              )}
                            >
                              <div className="flex items-center gap-1.5 mb-1.5">
                                {done ? (
                                  <CheckCircle2 className="w-4 h-4 text-yellow-600" />
                                ) : (
                                  <div className="w-4 h-4 rounded-full border-2 border-muted-foreground/40" />
                                )}
                                <span className="text-base font-bold">{prepTinTileLabel(tn)}</span>
                              </div>
                              <span className={cn("text-xl font-bold tabular-nums", done ? "text-yellow-700 dark:text-yellow-300" : "text-foreground")}>
                                {fmtPrepQty(recipe.qtyPerTin, ing.unit)}
                              </span>
                              {/* Linked ingredient per-tin amount */}
                              {(linkedItems[ing.ingredientId] ?? []).map((li, liIdx) => {
                                const liRecipe = li.recipes?.find(r => r.recipeId === recipe.recipeId);
                                if (!liRecipe) return null;
                                return (
                                  <span key={liIdx} className="text-sm text-yellow-600 dark:text-yellow-400 mt-1 font-medium">
                                    + {fmtPrepQty(liRecipe.qtyPerTin, li.unit)} {li.ingredientName}
                                  </span>
                                );
                              })}
                              {done && completion && (
                                <span className="text-xs text-yellow-600 dark:text-yellow-400 mt-1 leading-tight text-center">
                                  {completion.userName ?? "User"} · {format(new Date(completion.completedAt), "HH:mm")}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })() : (
            <div className="bg-card border-2 border-dashed border-border rounded-2xl p-12 flex flex-col items-center justify-center text-muted-foreground">
              <Layers className="w-12 h-12 mb-3 opacity-40" />
              <p className="font-medium">Select an item from the list</p>
            </div>
          )}
        </div>
      </div>

    </div>
  );
}