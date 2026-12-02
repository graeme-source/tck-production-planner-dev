/**
 * Full-fat ingredient / supply edit dialog. Used by both the Inventory
 * page and the Quick-Add affordance on the recipe / sub-recipe edit
 * screens, so anywhere an ingredient can be created the operator gets
 * the *same* set of fields — supplier, category, packaging, stock
 * check, kanban, nutritionals — without having to leave the screen,
 * finish setup elsewhere, and come back.
 *
 * Schema, value-shaping and payload-building helpers all live in
 * lib/ingredient-form.ts so this file is purely UI + wiring.
 */
import { MeatPortioningFields } from "@/components/meat-portioning/meat-portioning-fields";
import { unitsPerPackMismatch } from "@workspace/goods-in";
import { ConnectedInventoryFields } from "@/components/connected-inventory/connected-inventory-fields";
import { useState, useEffect, useMemo, useRef, type ReactNode, type ChangeEvent } from "react";
import { useForm, type UseFormRegister, type UseFormWatch, type UseFormSetValue } from "react-hook-form";
import { detectAllergens, ALLERGEN_DISPLAY, declarationNeedsWrapper, labelNameFor, wrapDeclaration } from "@workspace/allergens";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Carrot, Box, Camera, Images, Sparkles, ShoppingBag, X, Loader2, BookOpenText, Truck, Boxes, CalendarClock, ChefHat, Tag, ExternalLink } from "lucide-react";
import { NewSupplierDialog } from "@/components/suppliers/supplier-form";
import { IngredientArtworkPanel } from "@/components/ingredient-artwork-panel";
import { IngredientPriceHistory } from "@/components/ingredient-price-history";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { formIsDirty } from "@/lib/editor-dirty";
import { useBackToClose } from "@/hooks/use-back-to-close";
import { EditorSection } from "@/components/recipe-editor/editor-shell";
import { INGREDIENT_TABS, tabsFor, ingredientErrorCounts, firstIngredientErrorTab, type IngredientTabId } from "@/lib/ingredient-editor-tabs";

const INGREDIENT_TAB_ICONS: Record<IngredientTabId, typeof Tag> = {
  basics: BookOpenText,
  buying: Truck,
  stock: Boxes,
  shelf: CalendarClock,
  prep: ChefHat,
  label: Tag,
  shop: ShoppingBag,
};
import { cn } from "@/lib/utils";
import { DeliverySurplusField } from "@/components/delivery-surplus-field";
import { StockCheckUnitField } from "@/components/stock-check-unit-field";
import { StandingOrderField } from "@/components/standing-order-field";
import { PackNameField } from "@/components/pack-name-field";
import { StationWarningField } from "@/components/station-warning-field";
import { StorageLocationField } from "@/components/storage-location-field";
import type { Ingredient } from "@workspace/api-client-react";
import { getGetUpfSummaryQueryKey, useListIngredients } from "@workspace/api-client-react";
import { findLikelyDuplicates, duplicateWarning } from "@/lib/ingredient-duplicates";
import {
  ingredientFormSchema,
  emptyIngredientFormDefaults,
  ingredientToFormValues,
  type IngredientFormValues,
} from "@/lib/ingredient-form";
import {
  NUTRITION_FIELDS,
  blankNutritionFields,
  fillBlankNutritionWithZero,
  isNutritionBlank,
  shouldOfferFillBlanks,
  type NutritionField,
} from "@/lib/nutrition-entry";
import { summariseScrape, SCRAPE_FIELD_LABELS, type FieldSource, type ScrapeUpf } from "@/lib/scrape-summary";
import { kanbanAmountWord, kanbanUnitOptions, unitWord } from "@/lib/kanban-unit-options";
import { NoDeliveryField } from "@/components/no-delivery-field";
import { KanbanSingleItemsField, useKanbanItems } from "@/components/kanban-single-items-field";
import { useStockCheckUnits } from "@/pages/station/shared/stock-check-entry";
import { itemsToPacks, kanbanSingleItems, packsToItems, pluralPackName, type KanbanSingleItems } from "@workspace/units";
import {
  UPF_PREVIEW_DEBOUNCE_MS,
  displayedNovaClass,
  previewLabel,
  previewableDeclaration,
  type UpfPreviewResult,
} from "@/lib/upf-preview";

export type IngredientFormMode = "ingredient" | "supply";

export const INGREDIENT_CATEGORIES = [
  { value: "", label: "— No category —" },
  { value: "raw_meat", label: "Raw Meat" },
  { value: "cooked_meat", label: "Cooked Meat" },
  { value: "vegetable", label: "Vegetable" },
  { value: "base", label: "Base (Sauce/Mozzarella)" },
  { value: "sauce", label: "Sauce" },
  { value: "cheese", label: "Cheese" },
  { value: "seasoning", label: "Seasoning/Spice" },
  { value: "pasta", label: "Pasta" },
  { value: "dough", label: "Dough" },
  { value: "packaging", label: "Packaging" },
  { value: "other", label: "Other" },
] as const;

export const SUPPLY_CATEGORIES = [
  { value: "", label: "— No category —" },
  { value: "packaging", label: "Packaging & Containers" },
  { value: "courier", label: "Courier & Shipping" },
  { value: "insulation", label: "Insulation & Cool Packs" },
  { value: "tape_labels", label: "Tape & Labels" },
  { value: "cleaning", label: "Cleaning Supplies" },
  { value: "trays", label: "Trays & Bakeware" },
  { value: "other", label: "Other" },
] as const;

export const UK14_ALLERGENS = [
  { value: "celery", label: "Celery" },
  { value: "cereals_containing_gluten", label: "Wheat" },
  { value: "crustaceans", label: "Crustaceans" },
  { value: "eggs", label: "Eggs" },
  { value: "fish", label: "Fish" },
  { value: "lupin", label: "Lupin" },
  { value: "milk", label: "Milk" },
  { value: "molluscs", label: "Molluscs" },
  { value: "mustard", label: "Mustard" },
  { value: "nuts", label: "Nuts" },
  { value: "peanuts", label: "Peanuts" },
  { value: "sesame", label: "Sesame" },
  { value: "soybeans", label: "Soybeans" },
  { value: "sulphur_dioxide", label: "Sulphur Dioxide" },
] as const;

export function categoryLabel(value: string | null | undefined, isPerishable: boolean): string {
  const cats = isPerishable ? INGREDIENT_CATEGORIES : SUPPLY_CATEGORIES;
  return (cats as readonly { value: string; label: string }[]).find(c => c.value === value)?.label ?? value ?? "—";
}

/** Caller-supplied wrapper around the inventory CRUD. The dialog
 *  just calls `onSave(data, editingItem?.id ?? null)` after Zod
 *  validation — the caller decides whether to fire a create or update
 *  mutation, what the success toast says, etc. */
/** The supplier dropdowns' "＋ New supplier…" entry. */
const NEW_SUPPLIER = "new";

export function IngredientFormDialog({
  open, onClose, editingItem, defaultMode, suppliers, onSave, lockMode, focusDeclaration, declarationNotice,
}: {
  open: boolean;
  onClose: () => void;
  editingItem: Ingredient | null;
  defaultMode: IngredientFormMode;
  suppliers: { id: number; name: string }[];
  onSave: (data: IngredientFormValues, id: number | null) => void;
  /** When true, the ingredient/supply tab toggle is hidden. Used by
   *  Quick-Add where the caller already knows the mode. */
  lockMode?: boolean;
  /** Open with the Label Declaration field showing and focused — used when a
   *  label check's "fix it" button opens this dialog (2026-10-12). */
  focusDeclaration?: boolean;
  /** Shown under the declaration after a save changed it (e.g. "Wrapped
   *  under its name for the label"). */
  declarationNotice?: string | null;
}) {
  const { register, handleSubmit, reset, watch, setValue, formState: { errors } } = useForm<IngredientFormValues>({
    resolver: zodResolver(ingredientFormSchema),
    defaultValues: emptyIngredientFormDefaults(defaultMode),
  });

  const formMode = watch("formMode") ?? defaultMode;
  const isIngredient = formMode === "ingredient";
  const watchedUnit = watch("unit");
  const watchedPackWeight = watch("packWeight");
  const watchedCostPerPack = watch("costPerPack");
  const watchedSecondarySupplierId = Number(watch("secondarySupplierId") ?? 0);
  const secondarySupplierName = suppliers.find(s => s.id === watchedSecondarySupplierId)?.name ?? null;
  // "＋ New supplier…" in either supplier dropdown opens the full supplier
  // form over this one; the new supplier is selected straight away (Graeme,
  // 24 Nov 2026 — no more closing this to add a supplier and coming back).
  const [newSupplierFor, setNewSupplierFor] = useState<"supplierId" | "secondarySupplierId" | null>(null);
  const [addedSuppliers, setAddedSuppliers] = useState<{ id: number; name: string }[]>([]);
  const supplierOptions = useMemo(() => {
    const seen = new Set(suppliers.map(s => s.id));
    return [...suppliers, ...addedSuppliers.filter(s => !seen.has(s.id))];
  }, [suppliers, addedSuppliers]);
  const supplierSelect = (field: "supplierId" | "secondarySupplierId") => {
    const r = register(field);
    return {
      ...r,
      onChange: (e: ChangeEvent<HTMLSelectElement>) => {
        if (e.target.value === NEW_SUPPLIER) {
          // Put the dropdown back on what it was; the pop-up sets the new one.
          e.target.value = String(watch(field) ?? 0);
          setNewSupplierFor(field);
          return Promise.resolve();
        }
        return r.onChange(e);
      },
    };
  };
  const watchedProcessingRatioPct = watch("processingRatioPct");
  const watchedStockCheckEnabled = watch("stockCheckEnabled");
  const watchedStockCheckFrequency = watch("stockCheckFrequency");
  const watchedCategory = watch("category");
  const watchedKanbanEnabled = watch("kanbanEnabled");
  const watchedKanbanUnit = watch("kanbanUnit");
  const watchedKanbanQuantity = watch("kanbanQuantity");
  // Kanban in single items (26 Nov 2026): the trigger is typed in bags, the
  // order amount stays in boxes. Ingredients only.
  const stockUnits = useStockCheckUnits();
  const kanbanPackName = editingItem?.id ? stockUnits.data?.[String(editingItem.id)]?.packName ?? null : null;
  const kanbanItemsSetting = useKanbanItems(formMode === "ingredient" ? editingItem?.id : null);
  const singleItems = kanbanSingleItems({
    kanbanUnit: watchedKanbanUnit,
    kanbanItemName: kanbanItemsSetting.data?.itemName,
    kanbanItemsPerPack: kanbanItemsSetting.data?.perPack,
  });
  const liveCostPerUnit = watchedPackWeight > 0 ? watchedCostPerPack / watchedPackWeight : null;
  const showRawMeatTray = isIngredient && watchedCategory === "raw_meat";

  // What the form opened with, to tell when there are unsaved changes.
  const [baseline, setBaseline] = useState<Record<string, unknown> | null>(null);
  const populateForm = (item: Ingredient | null, mode: IngredientFormMode) => {
    const values = item ? ingredientToFormValues(item, mode) : emptyIngredientFormDefaults(mode);
    reset(values);
    setBaseline(JSON.parse(JSON.stringify(values)) as Record<string, unknown>);
  };

  const [initialized, setInitialized] = useState(false);
  // The open tab (lib/ingredient-editor-tabs). Each opening starts on
  // Basics — or on Label & nutrition when opened to fix a declaration.
  const [tab, setTab] = useState<IngredientTabId>("basics");
  if (open && !initialized) { populateForm(editingItem, defaultMode); setInitialized(true); setTab(focusDeclaration ? "label" : "basics"); }
  if (!open && initialized) { setInitialized(false); }
  // Unsaved-changes guard (Graeme, 24 Nov 2026): X, Cancel, Escape, tapping
  // outside and the Back swipe all ask first — Keep editing / Discard / Save.
  const allValues = watch();
  const dirty = open && baseline != null && formIsDirty(baseline, JSON.parse(JSON.stringify(allValues)) as Record<string, unknown>);
  const [confirmClose, setConfirmClose] = useState(false);
  const requestClose = () => { if (dirty) setConfirmClose(true); else onClose(); };
  useBackToClose(open, requestClose);
  const shownTabs = tabsFor(isIngredient);
  const activeTab: IngredientTabId = shownTabs.includes(tab) ? tab : "basics";
  const tabErrorCounts = ingredientErrorCounts(errors as Record<string, unknown>);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const chooseTab = (t: IngredientTabId) => {
    setTab(t);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  };
  // A refused save opens the first tab with a problem.
  const onInvalid = (errs: Record<string, unknown>) => {
    const t = firstIngredientErrorTab(errs);
    if (t) chooseTab(t);
  };

  const switchMode = (mode: IngredientFormMode) => {
    setValue("formMode", mode);
    setValue("category", "");
  };

  const watchedAllergens = watch("allergens") ?? [];
  const toggleAllergen = (val: string) => {
    const cur = watchedAllergens;
    setValue("allergens", cur.includes(val) ? cur.filter((a: string) => a !== val) : [...cur, val]);
  };

  // The label declaration is the source of truth for allergens: any allergen
  // its text implies is auto-ticked. Add-only, and keyed to the declaration
  // text — unticking a false positive sticks until the text itself changes.
  const watchedDeclaration = watch("labelDeclaration") ?? "";
  const watchedName = watch("name") ?? "";
  // "Mixed Herbs already exists, did you mean that one?" (#326): a warning
  // when adding, never a block. Reuses the cached ingredient list.
  const { data: allIngredients } = useListIngredients();
  const watchedPartNumber = watch("supplierPartNumber") ?? "";
  const duplicateNote = useMemo(() => {
    if (editingItem || !allIngredients) return null;
    return duplicateWarning(findLikelyDuplicates(
      { name: watchedName, supplierPartNumber: watchedPartNumber },
      allIngredients.map(i => ({ id: i.id, name: i.name, supplierPartNumber: i.supplierPartNumber ?? null })),
    ));
  }, [editingItem, allIngredients, watchedName, watchedPartNumber]);
  const detectedCodes = useMemo(() => detectAllergens(watchedDeclaration), [watchedDeclaration]);

  // Opened from a label check's "fix it" button: show the declaration
  // section and put the cursor in the field.
  const declarationReg = register("labelDeclaration");
  const declarationRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (open && focusDeclaration) setTab("label");
  }, [open, focusDeclaration]);
  useEffect(() => {
    if (!(open && focusDeclaration && tab === "label")) return;
    const t = setTimeout(() => {
      declarationRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      declarationRef.current?.focus({ preventScroll: true });
    }, 200);
    return () => clearTimeout(t);
  }, [open, focusDeclaration, tab]);
  // What a save will store when the text is a bare list — the server wraps
  // it under the name with the same shared rule (@workspace/allergens).
  const wrapPreview = watchedDeclaration.trim() && declarationNeedsWrapper(watchedDeclaration)
    ? wrapDeclaration(watchedName, watchedDeclaration).declaration
    : null;
  const singleName = labelNameFor(watchedName);
  const detectedKey = detectedCodes.join(",");
  useEffect(() => {
    if (!open || detectedCodes.length === 0) return;
    const cur: string[] = watch("allergens") ?? [];
    const missing = detectedCodes.filter(c => !cur.includes(c));
    if (missing.length > 0) setValue("allergens", [...cur, ...missing]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detectedKey, open]);

  // ── UPF / NOVA classification ────────────────────────────────────────
  // The class itself is a form field (manual override saves through the
  // normal PUT). Reasoning/markers are display-only — sourced from the
  // ingredient row, or replaced live after an "Analyze with AI" run.
  const queryClient = useQueryClient();
  const [novaAnalyzing, setNovaAnalyzing] = useState(false);
  const [freshNova, setFreshNova] = useState<{ reasoning: string; markers: string[]; confidence: string; source: string } | null>(null);
  if (!open && freshNova) setFreshNova(null);
  const watchedNovaClass = watch("novaClass") ?? null;
  // Live NOVA preview (23 Oct 2026): classify the declaration a moment after
  // the person stops typing — typed, pasted, scraped or AI-filled alike.
  // Nothing is stored; the save classifies server-side (cached, same answer).
  // A chip the person taps (novaTouched) stays their manual override.
  const [novaTouched, setNovaTouched] = useState(false);
  if (!open && novaTouched) setNovaTouched(false);
  const previewDecl = useDebouncedValue(open ? previewableDeclaration(watch("labelDeclaration")) : null, UPF_PREVIEW_DEBOUNCE_MS);
  const upfPreview = useQuery({
    queryKey: ["/api/upf/preview", previewDecl],
    enabled: open && previewDecl != null,
    staleTime: Infinity,
    retry: false,
    queryFn: async (): Promise<UpfPreviewResult | null> => {
      const res = await fetch(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/api/upf/preview`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ labelDeclaration: previewDecl, name: watch("name") ?? "", brand: watch("brand") ?? null, category: watch("category") ?? null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      return (data as { result: UpfPreviewResult | null }).result;
    },
  });
  const novaShown = displayedNovaClass({
    touched: novaTouched,
    formValue: watchedNovaClass,
    storedSource: (editingItem as { novaSource?: string | null } | null)?.novaSource,
    preview: upfPreview.data,
  });
  const item = editingItem as (Ingredient & { novaReasoning?: string | null; novaMarkers?: string[]; novaConfidence?: string | null; novaSource?: string | null }) | null;
  const novaDisplay = freshNova ?? (item?.novaReasoning || item?.novaMarkers?.length
    ? { reasoning: item.novaReasoning ?? "", markers: item.novaMarkers ?? [], confidence: item.novaConfidence ?? "", source: item.novaSource ?? "ai" }
    : null);

  const analyzeNova = async () => {
    if (!editingItem) return;
    setNovaAnalyzing(true);
    try {
      const res = await fetch(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/api/upf/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ ingredientIds: [editingItem.id], force: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(err.error ?? "UPF analysis failed");
      }
      const json = await res.json() as { results?: { ingredientId: number; novaClass: number | null; markers: string[]; reasoning: string; confidence: string }[] };
      const fresh = json.results?.find(r => r.ingredientId === editingItem.id);
      if (fresh) {
        // Keep the form field in sync so saving doesn't write the stale
        // value back as a manual override.
        setValue("novaClass", fresh.novaClass ?? null);
        setFreshNova({ reasoning: fresh.reasoning, markers: fresh.markers, confidence: fresh.confidence, source: "ai" });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/ingredients"] });
      queryClient.invalidateQueries({ queryKey: ["ingredient-cost-history"] });
      queryClient.invalidateQueries({ queryKey: getGetUpfSummaryQueryKey() });
    } catch (e) {
      alert(e instanceof Error ? e.message : "UPF analysis failed");
    } finally {
      setNovaAnalyzing(false);
    }
  };

  const onSubmit = (data: IngredientFormValues) => {
    onSave(data, editingItem?.id ?? null);
  };

  const inputClass = "w-full px-3 py-2 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30";
  const numInputClass = "w-full px-3 py-2 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30";

  // Scrape panel — a product URL fills the form directly (see the URL
  // scrape below); a photo read lists each field with an apply checkbox
  // so nothing overwrites already-typed values without the user OK'ing it.
  const [scrapeError, setScrapeError] = useState<string | null>(null);
  type ScrapedFields = {
    name: string | null;
    brand: string | null;
    packSize: number | null;
    packUnit: string | null;
    costPerPack: number | null;
    supplierPartNumber: string | null;
    ingredients: string | null;
    allergens: string[];
    notes: string | null;
    supplierId: number | null;
    supplierName: string | null;
    energyKj: number | null;
    energyKcal: number | null;
    fat: number | null;
    saturates: number | null;
    carbohydrate: number | null;
    sugars: number | null;
    protein: number | null;
    fibre: number | null;
    salt: number | null;
  };
  const [scraped, setScraped] = useState<ScrapedFields | null>(null);
  const ALL_APPLY_FLAGS: Record<keyof ScrapedFields, boolean> = {
    name: true, brand: true, packSize: true, packUnit: true, costPerPack: true,
    supplierPartNumber: true, ingredients: true, allergens: true, notes: true,
    supplierId: true, supplierName: true,
    energyKj: true, energyKcal: true, fat: true, saturates: true,
    carbohydrate: true, sugars: true, protein: true, fibre: true, salt: true,
  };
  // Photo reads still go through the tick-to-apply review panel.
  const [applyFlags, setApplyFlags] = useState<Record<keyof ScrapedFields, boolean>>({
    ...ALL_APPLY_FLAGS, ingredients: false, notes: false,
  });
  const orderingUrlValue = watch("orderingUrl") ?? "";

  // Match a URL's hostname against the supplier list — "brakes.co.uk"
  // → "Brakes Food Service" — by stripping common TLD parts and
  // matching against the supplier's distinctive name token (longest
  // non-stopword), so generic words like "food" don't cross-match
  // suppliers (Bidfood vs Brakes Food Service).
  const matchSupplierFromUrl = (url: string): { id: number; name: string } | null => {
    const stopwords = new Set([
      "the", "and", "ltd", "limited", "co", "company", "service", "services",
      "food", "foods", "products", "supply", "supplies", "fine", "trading",
    ]);
    const distinctiveToken = (name: string): string | null => {
      const toks = name.toLowerCase().split(/\W+/).filter(t => t && !stopwords.has(t));
      if (toks.length === 0) return null;
      return toks.reduce((a, b) => (b.length > a.length ? b : a));
    };
    try {
      const host = new URL(url).hostname.toLowerCase();
      const hostBase = host
        .replace(/^www\./, "")
        .replace(/\.(co\.uk|com|net|org|io|uk|eu)$/i, "")
        .split(".")[0];
      for (const s of suppliers) {
        const tok = distinctiveToken(s.name);
        if (!tok || tok.length < 3) continue;
        if (hostBase === tok || hostBase.startsWith(tok) || tok.startsWith(hostBase)) {
          return { id: s.id, name: s.name };
        }
      }
    } catch {
      // ignore malformed URL
    }
    return null;
  };

  // URL scrape (23 Oct 2026, objective G): one tap fills every field it
  // found straight into the form — nutrition, declaration, allergens, pack,
  // price — and a summary says what was found and what's still missing. The
  // NOVA preview is shown here; the server works it out again (cached) and
  // stores it when the ingredient is saved.
  type ScrapeUrlResponse = {
    extracted: Omit<ScrapedFields, "supplierId" | "supplierName">;
    sources?: Record<string, FieldSource>;
    upf?: ScrapeUpf | null;
    method?: string;
    warnings?: string[];
  };
  const [scrapeSummary, setScrapeSummary] = useState<(ReturnType<typeof summariseScrape> & { upf: ScrapeUpf | null; warnings: string[] }) | null>(null);
  if (!open && scrapeSummary) setScrapeSummary(null);
  const scrapeMutation = useMutation({
    mutationFn: async (url: string): Promise<ScrapeUrlResponse> => {
      const res = await fetch("/api/ingredients/scrape-url", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      return data as ScrapeUrlResponse;
    },
    onMutate: () => { setScrapeError(null); setScraped(null); setScrapeSummary(null); },
    onSuccess: (data, url) => {
      const supplierMatch = matchSupplierFromUrl(url);
      const full: ScrapedFields = {
        ...data.extracted,
        supplierId: supplierMatch?.id ?? null,
        supplierName: supplierMatch?.name ?? null,
      };
      // Everything found goes straight in; anything not found is left as it was.
      applyScrapedFields(full, ALL_APPLY_FLAGS);
      setScrapeSummary({
        ...summariseScrape(data.sources, data.extracted.allergens ?? [], data.upf),
        upf: data.upf ?? null,
        warnings: data.warnings ?? [],
      });
    },
    onError: (err) => setScrapeError(err instanceof Error ? err.message : String(err)),
  });
  const scrapeLoading = scrapeMutation.isPending;
  const runScrape = () => {
    const url = (orderingUrlValue || "").trim();
    if (!url) { setScrapeError("Paste a product URL above first."); return; }
    scrapeMutation.mutate(url);
  };

  // Photo-of-label scrape — the operator photographs the physical pack
  // (front, back, nutrition close-up) and Claude reads the label. Feeds the
  // SAME `scraped` preview/apply flow as the URL scrape, so the operator
  // reviews and ticks fields exactly as they would after a URL scrape.
  // Separate loading/error state from the URL scrape so a photo failure
  // never reads as a URL failure. A real label photo is authoritative, so
  // (unlike the AI estimate) applying it does NOT set nutritionalsAiEstimated.
  const MAX_LABEL_PHOTOS = 4;
  type LabelPhoto = { id: string; dataUrl: string };
  const [labelPhotos, setLabelPhotos] = useState<LabelPhoto[]>([]);
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [photoScrapeLoading, setPhotoScrapeLoading] = useState(false);
  const [photoScrapeError, setPhotoScrapeError] = useState<string | null>(null);
  const libraryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  if (!open && (labelPhotos.length > 0 || photoScrapeError)) {
    setLabelPhotos([]);
    setPhotoScrapeError(null);
  }

  /** Re-encode a photo to JPEG via canvas, capped at 2000px on the long
   *  edge. This normalises whatever the iPad hands us (HEIC included, as
   *  long as the browser can decode it into an <img>) into a small JPEG so
   *  the upload stays well inside the server's per-image cap. */
  const reencodeLabelPhoto = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const longEdge = Math.max(img.naturalWidth, img.naturalHeight);
          if (!longEdge) throw new Error("Empty image");
          const scale = Math.min(1, 2000 / longEdge);
          const w = Math.max(1, Math.round(img.naturalWidth * scale));
          const h = Math.max(1, Math.round(img.naturalHeight * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Canvas unavailable");
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", 0.85));
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("Could not decode image"));
      };
      img.src = objectUrl;
    });

  const addLabelPhotos = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setPhotoScrapeError(null);
    setPhotoProcessing(true);
    let failed = 0;
    try {
      for (const file of Array.from(files)) {
        try {
          const dataUrl = await reencodeLabelPhoto(file);
          const id = typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
          // Functional update with a hard cap — extra selections are dropped.
          setLabelPhotos(prev => (prev.length >= MAX_LABEL_PHOTOS ? prev : [...prev, { id, dataUrl }]));
        } catch {
          failed += 1;
        }
      }
    } finally {
      setPhotoProcessing(false);
    }
    if (failed > 0) {
      setPhotoScrapeError(
        failed === 1
          ? "Couldn't read one of those photos. Try taking it again with the camera."
          : `Couldn't read ${failed} of those photos. Try taking them again with the camera.`,
      );
    }
  };

  const runPhotoScrape = async () => {
    if (labelPhotos.length === 0) {
      setPhotoScrapeError("Add at least one photo of the label first.");
      return;
    }
    setPhotoScrapeError(null);
    setPhotoScrapeLoading(true);
    setScraped(null);
    try {
      const images = labelPhotos.map(p => ({
        data: p.dataUrl.slice(p.dataUrl.indexOf(",") + 1),
        mediaType: "image/jpeg" as const,
      }));
      const res = await fetch("/api/ingredients/scrape-photo", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      const extracted = data.extracted as Omit<ScrapedFields, "supplierId" | "supplierName">;
      // No URL to match a supplier from — leave supplier unset, like the URL
      // flow does when the hostname doesn't match anyone.
      setScraped({ ...extracted, supplierId: null, supplierName: null });
      setLabelPhotos([]);
    } catch (err) {
      setPhotoScrapeError(err instanceof Error ? err.message : String(err));
    } finally {
      setPhotoScrapeLoading(false);
    }
  };

  // AI-only nutrition estimate. Mirrors the scrape preview pattern but
  // sourced from the ingredient name (+ brand + category) alone, with
  // no supplier URL. Result is per-100g nutritionals and UK14
  // allergens; saving with these applied flips the
  // `nutritionalsAiEstimated` flag so the ✨ chip shows.
  type AiEstimate = {
    energyKj: number | null;
    energyKcal: number | null;
    fat: number | null;
    saturates: number | null;
    carbohydrate: number | null;
    sugars: number | null;
    protein: number | null;
    fibre: number | null;
    salt: number | null;
    allergens: string[];
    confidence: "high" | "medium" | "low";
    notes: string | null;
  };
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiEstimate, setAiEstimate] = useState<AiEstimate | null>(null);
  type AiApplyKey = Exclude<keyof AiEstimate, "confidence" | "notes">;
  const [aiApplyFlags, setAiApplyFlags] = useState<Record<AiApplyKey, boolean>>({
    energyKj: true, energyKcal: true, fat: true, saturates: true,
    carbohydrate: true, sugars: true, protein: true, fibre: true, salt: true,
    allergens: true,
  });

  const runAiEstimate = async () => {
    const nameValue = (watch("name") ?? "").trim();
    if (!nameValue) { setAiError("Set the ingredient name above first."); return; }
    setAiError(null);
    setAiLoading(true);
    setAiEstimate(null);
    try {
      const res = await fetch("/api/ingredients/ai-nutrition", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: nameValue,
          brand: watch("brand") ?? "",
          category: watch("category") ?? "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      setAiEstimate(data.estimate as AiEstimate);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiLoading(false);
    }
  };

  const applyAiEstimate = () => {
    if (!aiEstimate) return;
    const numericKeys: AiApplyKey[] = ["energyKj", "energyKcal", "fat", "saturates", "carbohydrate", "sugars", "protein", "fibre", "salt"];
    let appliedAny = false;
    for (const key of numericKeys) {
      if (aiApplyFlags[key] && aiEstimate[key] != null) {
        setValue(key, aiEstimate[key] as number);
        appliedAny = true;
      }
    }
    if (aiApplyFlags.allergens && aiEstimate.allergens.length > 0) {
      // AI returns canonical UK14 codes already, but union into existing
      // so an operator who'd manually ticked something doesn't lose it.
      const current = new Set(watchedAllergens);
      for (const code of aiEstimate.allergens) current.add(code);
      setValue("allergens", Array.from(current));
      appliedAny = true;
    }
    if (appliedAny) {
      setValue("nutritionalsAiEstimated", true);
    }
    setAiEstimate(null);
  };

  // Any manual edit to a nutritional field clears the AI-estimated flag —
  // operators who type a real supplier value over the estimate shouldn't
  // keep the ✨ "needs verifying" chip. Allergens follow the same rule.
  const clearAiEstimatedFlag = () => {
    if (watch("nutritionalsAiEstimated")) setValue("nutritionalsAiEstimated", false);
  };

  // Blank vs zero (22 Oct 2026): blank boxes are "not set" and stay null; zeros
  // are only filled in by the explicit "Set the blank ones to 0" tap, and only
  // into boxes that are empty.
  const nutritionWatch = watch(NUTRITION_FIELDS.map(f => f.field));
  const nutritionValues = Object.fromEntries(NUTRITION_FIELDS.map((f, i) => [f.field, nutritionWatch[i]])) as Record<NutritionField, unknown>;
  const blankNutrition = blankNutritionFields(nutritionValues);
  const setBlankNutritionToZero = () => {
    for (const [field, zero] of Object.entries(fillBlankNutritionWithZero(nutritionValues))) {
      setValue(field as NutritionField, zero, { shouldDirty: true });
    }
  };

  const applyScraped = () => {
    if (!scraped) return;
    applyScrapedFields(scraped, applyFlags);
    setScraped(null);
  };

  function applyScrapedFields(scraped: ScrapedFields, applyFlags: Record<keyof ScrapedFields, boolean>) {
    if (applyFlags.name && scraped.name) setValue("name", scraped.name);
    if (applyFlags.brand && scraped.brand) setValue("brand", scraped.brand);
    if (applyFlags.packSize && scraped.packSize != null) setValue("packWeight", scraped.packSize);
    if (applyFlags.packUnit && scraped.packUnit) setValue("unit", scraped.packUnit);
    if (applyFlags.costPerPack && scraped.costPerPack != null) setValue("costPerPack", scraped.costPerPack);
    if (applyFlags.supplierPartNumber && scraped.supplierPartNumber) setValue("supplierPartNumber", scraped.supplierPartNumber);
    if (applyFlags.ingredients && scraped.ingredients) {
      setValue("labelDeclaration", scraped.ingredients);
    }
    if (applyFlags.allergens && scraped.allergens.length > 0) {
      // Map free-form allergen names to the UK14 codes the form uses.
      // Anything unmatched stays out — the user can tick it manually.
      const map: Record<string, string> = {
        celery: "celery",
        gluten: "cereals_containing_gluten",
        wheat: "cereals_containing_gluten",
        rye: "cereals_containing_gluten",
        barley: "cereals_containing_gluten",
        oats: "cereals_containing_gluten",
        crustaceans: "crustaceans",
        prawns: "crustaceans",
        eggs: "eggs",
        egg: "eggs",
        fish: "fish",
        lupin: "lupin",
        milk: "milk",
        dairy: "milk",
        molluscs: "molluscs",
        mustard: "mustard",
        "tree nuts": "nuts",
        nuts: "nuts",
        peanuts: "peanuts",
        sesame: "sesame",
        soybeans: "soybeans",
        soya: "soybeans",
        soy: "soybeans",
        "sulphur dioxide": "sulphur_dioxide",
        sulphites: "sulphur_dioxide",
        sulfites: "sulphur_dioxide",
      };
      const current = new Set<string>(watch("allergens") ?? []);
      const codes = new Set<string>(UK14_ALLERGENS.map(x => x.value));
      for (const a of scraped.allergens) {
        const key = a.toLowerCase().trim();
        // The URL scrape already returns UK14 codes; photo reads return names.
        const code = codes.has(key) ? key : map[key];
        if (code) current.add(code);
      }
      setValue("allergens", Array.from(current));
    }
    if (applyFlags.notes && scraped.notes && !(watch("notes") ?? "").includes(scraped.notes)) {
      const existing = watch("notes") ?? "";
      const next = existing ? `${existing}\n${scraped.notes}` : scraped.notes;
      setValue("notes", next);
    }
    if (applyFlags.supplierId && scraped.supplierId != null) {
      setValue("supplierId", scraped.supplierId);
    }
    // Per-100g nutritionals — only set the ones the user left ticked and that
    // actually came back with a value, so a partial nutrition table doesn't
    // wipe fields the operator already typed.
    const nutriKeys = ["energyKj", "energyKcal", "fat", "saturates", "carbohydrate", "sugars", "protein", "fibre", "salt"] as const;
    for (const key of nutriKeys) {
      if (applyFlags[key] && scraped[key] != null) {
        setValue(key, scraped[key]);
      }
    }
  }

  type PreviewRow = { key: keyof ScrapedFields; label: string; display: string };
  const fieldRowsToPreview: PreviewRow[] = scraped
    ? ([
        { key: "supplierId" as const, label: "Supplier", display: scraped.supplierName ?? "—" },
        { key: "name" as const, label: "Name", display: scraped.name ?? "—" },
        { key: "brand" as const, label: "Brand", display: scraped.brand ?? "—" },
        { key: "packSize" as const, label: "Pack size", display: scraped.packSize != null ? String(scraped.packSize) : "—" },
        { key: "packUnit" as const, label: "Unit", display: scraped.packUnit ?? "—" },
        // Coerce rather than calling .toFixed() straight off the payload: the
        // scrape is AI-extracted, so a price can still arrive as "£12.50".
        // The server normalises it now, but a hard crash here blanks the whole
        // page, so don't rely on that alone.
        { key: "costPerPack" as const, label: "Cost per pack", display: Number.isFinite(Number(scraped.costPerPack)) && scraped.costPerPack != null ? `£${Number(scraped.costPerPack).toFixed(2)}` : "—" },
        { key: "supplierPartNumber" as const, label: "Supplier part no.", display: scraped.supplierPartNumber ?? "—" },
        { key: "ingredients" as const, label: "Ingredient declaration", display: scraped.ingredients ?? "—" },
        { key: "allergens" as const, label: "Allergens", display: scraped.allergens.length ? scraped.allergens.join(", ") : "—" },
        { key: "notes" as const, label: "Notes", display: scraped.notes ?? "—" },
        { key: "energyKj" as const, label: "Energy (kJ/100g)", display: scraped.energyKj != null ? String(scraped.energyKj) : "—" },
        { key: "energyKcal" as const, label: "Energy (kcal/100g)", display: scraped.energyKcal != null ? String(scraped.energyKcal) : "—" },
        { key: "fat" as const, label: "Fat (g/100g)", display: scraped.fat != null ? String(scraped.fat) : "—" },
        { key: "saturates" as const, label: "Saturates (g/100g)", display: scraped.saturates != null ? String(scraped.saturates) : "—" },
        { key: "carbohydrate" as const, label: "Carbs (g/100g)", display: scraped.carbohydrate != null ? String(scraped.carbohydrate) : "—" },
        { key: "sugars" as const, label: "Sugars (g/100g)", display: scraped.sugars != null ? String(scraped.sugars) : "—" },
        { key: "protein" as const, label: "Protein (g/100g)", display: scraped.protein != null ? String(scraped.protein) : "—" },
        { key: "fibre" as const, label: "Fibre (g/100g)", display: scraped.fibre != null ? String(scraped.fibre) : "—" },
        { key: "salt" as const, label: "Salt (g/100g)", display: scraped.salt != null ? String(scraped.salt) : "—" },
      ] satisfies PreviewRow[]).filter(r => r.display !== "—")
    : [];

  return (
    <>
    <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
      <AlertDialogContent className="bg-card border-border rounded-2xl z-[260]">
        <AlertDialogHeader>
          <AlertDialogTitle>You have unsaved changes</AlertDialogTitle>
          <AlertDialogDescription>
            Your changes to {watchedName.trim() || (isIngredient ? "this ingredient" : "this supply")} aren't saved yet. What would you like to do?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-col sm:flex-row gap-2">
          <AlertDialogCancel className="sm:mr-auto min-h-11">Keep editing</AlertDialogCancel>
          <button
            type="button"
            onClick={() => { setConfirmClose(false); onClose(); }}
            className="inline-flex min-h-11 items-center justify-center rounded-md text-sm font-medium px-4 py-2 border border-destructive text-destructive hover:bg-destructive/10 transition-colors"
          >
            Discard changes
          </button>
          <AlertDialogAction
            onClick={() => { setConfirmClose(false); (document.getElementById("ingredient-form") as HTMLFormElement | null)?.requestSubmit(); }}
            className="min-h-11 bg-[#7cb342] text-white hover:bg-[#6a9c37]"
          >
            Save changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Dialog open={open} onOpenChange={(v) => { if (!v) requestClose(); }}>
      {/* Tabbed and full width, like the recipe editor (Graeme, 11 Nov 2026):
          the tab bar and the save buttons stay in view, the body scrolls. */}
      <DialogContent className="p-0 gap-0 flex flex-col w-[calc(100vw-1rem)] sm:max-w-[min(96vw,1400px)] h-[92dvh] max-h-[92dvh] overflow-hidden bg-card border-border rounded-2xl z-[200] [&>button:last-child]:p-2 [&>button:last-child]:right-3 [&>button:last-child]:top-3 [&>button:last-child>svg]:h-5 [&>button:last-child>svg]:w-5">
        <DialogHeader className="px-5 sm:px-6 pt-5 pb-0 pr-14 shrink-0 space-y-3 text-left">
          <div className="flex items-center gap-3 flex-wrap">
            <DialogTitle className="font-display text-xl">
              {editingItem ? (watchedName || editingItem.name || "Edit item") : "Add New Item"}
            </DialogTitle>
            {!lockMode && (
              <div className="inline-flex gap-1 p-1 bg-secondary/40 rounded-xl" role="group" aria-label="Kind of item">
                <button
                  type="button"
                  onClick={() => switchMode("ingredient")}
                  title="Perishable food item used in recipes"
                  className={cn("px-3 min-h-9 flex items-center gap-1.5 rounded-lg text-sm font-medium transition-all",
                    formMode === "ingredient" ? "bg-card shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  <Carrot className="w-4 h-4" /> Ingredient
                </button>
                <button
                  type="button"
                  onClick={() => switchMode("supply")}
                  title="Non-perishable packaging, courier materials or supplies"
                  className={cn("px-3 min-h-9 flex items-center gap-1.5 rounded-lg text-sm font-medium transition-all",
                    formMode === "supply" ? "bg-card shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  <Box className="w-4 h-4" /> Supply
                </button>
              </div>
            )}
          </div>
          <div role="tablist" aria-label="Item settings" className="-mx-5 sm:-mx-6 px-5 sm:px-6 pb-3 border-b border-border flex gap-1.5 xl:gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {INGREDIENT_TABS.filter(t => shownTabs.includes(t.id)).map(t => {
              const Icon = INGREDIENT_TAB_ICONS[t.id];
              const isActive = t.id === activeTab;
              const nErr = tabErrorCounts[t.id] ?? 0;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  id={`ingredient-tab-${t.id}`}
                  aria-selected={isActive}
                  aria-controls={`ingredient-panel-${t.id}`}
                  onClick={() => chooseTab(t.id)}
                  title={t.hint}
                  className={cn(
                    "relative shrink-0 lg:flex-1 min-h-12 px-3 xl:px-4 py-2 rounded-xl text-sm xl:text-base font-semibold flex items-center justify-center gap-1.5 xl:gap-2 transition-colors whitespace-nowrap",
                    isActive ? "bg-primary text-primary-foreground shadow-sm" : "bg-secondary/40 text-foreground hover:bg-secondary/70",
                  )}
                >
                  <Icon className="w-4 h-4 xl:w-5 xl:h-5 shrink-0" />
                  <span className="flex flex-col items-start leading-tight">
                    <span>{t.label}</span>
                    <span className={cn("hidden xl:block text-[11px] font-normal", isActive ? "text-primary-foreground/85" : "text-muted-foreground")}>{t.hint}</span>
                  </span>
                  {nErr > 0 && (
                    <span className="min-w-6 h-6 px-1.5 rounded-full bg-destructive text-white text-xs font-bold flex items-center justify-center" aria-label={`${nErr} problem${nErr !== 1 ? "s" : ""} to fix`}>
                      {nErr}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </DialogHeader>

        <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-5" data-testid="ingredient-editor-body">
          {/* Fill from a supplier page or a label photo — open when adding,
              folded away when editing so it isn't in the way. Outside the
              form, so Enter in the URL box doesn't save. */}
          <details hidden={activeTab !== "basics"} open={!editingItem} className="mb-5 rounded-2xl border border-primary/30 bg-primary/5">
            <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold flex items-center gap-2 min-h-11">
              <Sparkles className="w-4 h-4 text-primary" /> Fill in from a supplier page or a label photo
            </summary>
            <div className="px-4 pb-4 [&>div:first-child]:mb-0 [&>div:first-child]:border-0 [&>div:first-child]:bg-transparent [&>div:first-child]:p-0">
        {/* Scrape from URL — the user's first move when adding an
            ingredient from a supplier site. Paste the product URL,
            click Scrape, review the fields Claude extracted, then
            apply. Anything not ticked stays untouched in the form. */}
        <div className="mb-4 rounded-xl border border-primary/30 bg-primary/5 p-4">
          <p className="text-sm font-semibold mb-1">Scrape from supplier page</p>
          <p className="text-xs text-muted-foreground mb-3">
            Paste a product URL (Brakes, Bidfood, supermarkets, anywhere) and we'll fill in the name, pack size, price, nutrition, ingredient declaration and allergens, and work out the UPF (NOVA) class. Check the form, then save.
          </p>
          <div className="flex gap-2">
            <input
              {...register("orderingUrl")}
              type="url"
              placeholder="https://www.brakes.co.uk/..."
              className={cn(inputClass, "flex-1")}
            />
            <button
              type="button"
              onClick={runScrape}
              disabled={scrapeLoading || !orderingUrlValue.trim()}
              className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 disabled:opacity-50 flex items-center gap-1.5 shrink-0"
            >
              {scrapeLoading ? <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" /> : null}
              {scrapeLoading ? "Scraping…" : "Scrape"}
            </button>
          </div>
          {scrapeError && <p className="text-xs text-destructive mt-2">{scrapeError}</p>}
          {scrapeSummary && (
            <div className="mt-3 rounded-lg border border-border bg-background p-3 space-y-2" role="status">
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-semibold">{scrapeSummary.text}</p>
                <button type="button" aria-label="Hide summary" onClick={() => setScrapeSummary(null)} className="text-muted-foreground hover:text-foreground shrink-0">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-muted-foreground">
                Filled into the form below — check it, then save.
                {scrapeSummary.upf?.novaClass != null && " The UPF class is stored with the ingredient when you save."}
              </p>
              {scrapeSummary.missing.length > 0 && (
                <p className="text-xs font-medium text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-md px-2 py-1">
                  Not on the page — fill in by hand if you have it: {scrapeSummary.missing.join(", ")}
                </p>
              )}
              <div className="flex flex-wrap gap-1">
                {Object.entries(scrapeSummary.sources)
                  .filter(([k]) => k !== "packUnit" && SCRAPE_FIELD_LABELS[k])
                  .map(([k, src]) => (
                    <span
                      key={k}
                      className={cn(
                        "px-2 py-0.5 rounded-full text-[11px] font-medium border",
                        src === "parsed" && "bg-primary/10 border-primary/30 text-foreground",
                        src === "ai" && "bg-sky-50 dark:bg-sky-950/30 border-sky-300 dark:border-sky-800 text-sky-900 dark:text-sky-100",
                        src === "missing" && "bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-100",
                      )}
                      title={src === "parsed" ? "Read from the page's product data" : src === "ai" ? "Read by AI — double-check" : "Not found"}
                    >
                      {SCRAPE_FIELD_LABELS[k]}{src === "ai" ? " · AI" : src === "missing" ? " · missing" : ""}
                    </span>
                  ))}
              </div>
              {scrapeSummary.warnings.map(w => <p key={w} className="text-xs text-amber-800 dark:text-amber-200">{w}</p>)}
            </div>
          )}

          {/* Photo of label — the no-URL path. Photograph the pack and the
              same fields land in the same review panel below. */}
          <div className="mt-3 pt-3 border-t border-primary/20">
            <p className="text-xs text-muted-foreground mb-2">
              …or photograph the physical label — front, back and nutrition panel (up to {MAX_LABEL_PHOTOS} photos).
            </p>
            <input
              ref={libraryInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={e => { void addLabelPhotos(e.target.files); e.target.value = ""; }}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={e => { void addLabelPhotos(e.target.files); e.target.value = ""; }}
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => libraryInputRef.current?.click()}
                disabled={photoProcessing || photoScrapeLoading || labelPhotos.length >= MAX_LABEL_PHOTOS}
                className="px-4 py-2.5 rounded-lg border border-border bg-background text-sm font-semibold hover:bg-secondary/40 disabled:opacity-50 flex items-center gap-1.5"
              >
                <Images className="w-4 h-4" /> Library
              </button>
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={photoProcessing || photoScrapeLoading || labelPhotos.length >= MAX_LABEL_PHOTOS}
                className="px-4 py-2.5 rounded-lg border border-border bg-background text-sm font-semibold hover:bg-secondary/40 disabled:opacity-50 flex items-center gap-1.5"
              >
                <Camera className="w-4 h-4" /> Take photo
              </button>
              {labelPhotos.length > 0 && (
                <button
                  type="button"
                  onClick={runPhotoScrape}
                  disabled={photoScrapeLoading || photoProcessing}
                  className="px-4 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 disabled:opacity-50 flex items-center gap-1.5"
                >
                  {photoScrapeLoading ? <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" /> : null}
                  {photoScrapeLoading ? "Reading…" : `Read label (${labelPhotos.length} photo${labelPhotos.length > 1 ? "s" : ""})`}
                </button>
              )}
            </div>
            {labelPhotos.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-2">
                {labelPhotos.map(p => (
                  <div key={p.id} className="relative">
                    <img
                      src={p.dataUrl}
                      alt="Label photo"
                      className="w-16 h-16 object-cover rounded-lg border border-border"
                    />
                    <button
                      type="button"
                      aria-label="Remove photo"
                      onClick={() => setLabelPhotos(prev => prev.filter(x => x.id !== p.id))}
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-foreground text-background flex items-center justify-center shadow"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {photoProcessing && <p className="text-xs text-muted-foreground mt-2">Preparing photos…</p>}
            {photoScrapeError && <p className="text-xs text-destructive mt-2">{photoScrapeError}</p>}
          </div>

          {scraped && (
            <div className="mt-3 rounded-lg border border-border bg-background p-3 space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Review &amp; apply</p>
                <div className="flex items-center gap-3">
                  {fieldRowsToPreview.length > 0 && (
                    <label className="flex items-center gap-1.5 text-xs font-medium cursor-pointer text-muted-foreground hover:text-foreground">
                      <input
                        type="checkbox"
                        checked={fieldRowsToPreview.every(r => applyFlags[r.key])}
                        onChange={e => {
                          const on = e.target.checked;
                          setApplyFlags(prev => {
                            const next = { ...prev };
                            for (const r of fieldRowsToPreview) next[r.key] = on;
                            return next;
                          });
                        }}
                        className="w-3.5 h-3.5 rounded border-border"
                      />
                      {fieldRowsToPreview.every(r => applyFlags[r.key]) ? "Untick all" : "Tick all"}
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={() => setScraped(null)}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    Discard
                  </button>
                </div>
              </div>
              {fieldRowsToPreview.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No fields found on that page. Try a different URL or fill in manually.</p>
              ) : (
                <>
                  <div className="space-y-1.5">
                    {fieldRowsToPreview.map(row => (
                      <label key={row.key} className="flex items-start gap-2 text-xs cursor-pointer hover:bg-secondary/30 rounded px-1.5 py-1">
                        <input
                          type="checkbox"
                          checked={applyFlags[row.key]}
                          onChange={e => setApplyFlags(prev => ({ ...prev, [row.key]: e.target.checked }))}
                          className="mt-0.5 w-3.5 h-3.5 rounded border-border"
                        />
                        <span className="text-muted-foreground w-32 shrink-0">{row.label}</span>
                        <span className="text-foreground flex-1 break-words">{row.display}</span>
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-end pt-1 border-t border-border">
                    <button
                      type="button"
                      onClick={applyScraped}
                      className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
                    >
                      Apply selected
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
            </div>
          </details>

          <form id="ingredient-form" onSubmit={handleSubmit(onSubmit, onInvalid)}>
            <div role="tabpanel" id="ingredient-panel-basics" aria-labelledby="ingredient-tab-basics" hidden={activeTab !== "basics"} className="grid gap-5 lg:grid-cols-2 items-start">
              <EditorSection title="Item">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="text-sm font-medium mb-1 block">Name *</label>
              <input {...register("name")} className={inputClass} placeholder={formMode === "ingredient" ? "e.g. Organic Plain Flour" : "e.g. Courier Box (Large)"} />
              {errors.name && <span className="text-destructive text-xs">{errors.name.message}</span>}
              {duplicateNote && (
                <p className="mt-1 text-sm font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-lg px-2 py-1" role="status">
                  {duplicateNote}
                </p>
              )}
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Unit *</label>
              <select {...register("unit")} className={inputClass}>
                <option value="kg">kg</option>
                <option value="g">g</option>
                <option value="l">L</option>
                <option value="ml">ml</option>
                <option value="pieces">pieces</option>
                {formMode === "supply" && (
                  <>
                    <option value="box">box</option>
                    <option value="bag">bag</option>
                    <option value="tub">tub</option>
                    <option value="each">each</option>
                    <option value="roll">roll</option>
                    <option value="sheet">sheet</option>
                  </>
                )}
              </select>
            </div>
          </div>
          <div>
            <label className="text-sm font-medium mb-1 block">
              {isIngredient ? "Ingredient Category" : "Supply Category"}
            </label>
            <select {...register("category")} className={inputClass}>
              {(isIngredient ? INGREDIENT_CATEGORIES : SUPPLY_CATEGORIES).map(c => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
          </div>
<div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium mb-1 block">Brand</label>
              <input {...register("brand")} className={inputClass} placeholder="e.g. Jiffy" />
            </div>
</div>
              </EditorSection>
              <EditorSection title="Notes">
          <div>
            <label className="text-sm font-medium mb-1 block">Notes</label>
            <textarea {...register("notes")} rows={2} className={cn(inputClass, "resize-none")} placeholder="Any additional notes..." />
          </div>
              </EditorSection>
            </div>
            <div role="tabpanel" id="ingredient-panel-buying" aria-labelledby="ingredient-tab-buying" hidden={activeTab !== "buying"} className="grid gap-5 lg:grid-cols-2 items-start">
              <EditorSection title="Suppliers">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium mb-1 block">Primary Supplier</label>
              <select {...supplierSelect("supplierId")} className={inputClass}>
                <option value="0">— No supplier —</option>
                {supplierOptions.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                <option value={NEW_SUPPLIER}>＋ New supplier…</option>
              </select>
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Secondary Supplier</label>
              <select {...supplierSelect("secondarySupplierId")} className={inputClass}>
                <option value="0">— None —</option>
                {supplierOptions.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                <option value={NEW_SUPPLIER}>＋ New supplier…</option>
              </select>
            </div>
          </div>
          {/* Where it's ordered — the same link as the "Fill in from a
              supplier page" box (folded away when editing, so it looked
              missing; Graeme 24 Nov 2026). */}
          <div>
            <label className="text-sm font-medium mb-1 block" htmlFor="ordering-url-buying">Ordering link</label>
            <div className="flex gap-2">
              <input
                id="ordering-url-buying"
                type="url"
                value={orderingUrlValue}
                onChange={e => setValue("orderingUrl", e.target.value, { shouldDirty: true })}
                placeholder="https://… the page you order it from"
                className={cn(inputClass, "flex-1")}
              />
              {/^https?:\/\//i.test(orderingUrlValue.trim()) && (
                <a href={orderingUrlValue.trim()} target="_blank" rel="noopener noreferrer"
                  className="h-10 px-3 rounded-lg border border-border text-sm font-medium flex items-center gap-1 hover:bg-secondary shrink-0">
                  Open <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          </div>
          {/* Price at the secondary supplier (Graeme, 2026-10-01). Optional —
              the Orders page uses it when this item is moved onto that
              supplier's order to reach their minimum order value. */}
          {watchedSecondarySupplierId > 0 && (
            <div>
              <label className="text-sm font-medium mb-1 block">
                Price at {secondarySupplierName ?? "secondary supplier"} (per pack)
              </label>
              <div className="relative max-w-[200px]">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">£</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  inputMode="decimal"
                  {...register("secondaryCostPerPack")}
                  className={cn(inputClass, "pl-7")}
                  placeholder="Not known"
                />
              </div>
              {errors.secondaryCostPerPack && <span className="text-destructive text-xs">{errors.secondaryCostPerPack.message}</span>}
              <p className="text-xs text-muted-foreground mt-1">
                Optional. Used on the Orders page to cost moving this item onto {secondarySupplierName ?? "the secondary supplier"}&rsquo;s order. Leave blank if you don&rsquo;t know it.
              </p>
            </div>
          )}
              </EditorSection>
              <EditorSection title="Pack & price">
<div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium mb-1 block">Supplier Part No.</label>
              <input {...register("supplierPartNumber")} className={inputClass} placeholder="e.g. JF-BOX-L" />
            </div>
</div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium mb-1 block">Pack size ({watchedUnit || "unit"}) *</label>
              <input type="number" step="0.001" {...register("packWeight")} className={numInputClass} placeholder="e.g. 50" />
              <p className="text-xs text-muted-foreground mt-1">How many {watchedUnit || "units"} in one pack</p>
              {errors.packWeight && <span className="text-destructive text-xs">{errors.packWeight.message}</span>}
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Cost per pack (£, before VAT) *</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm font-medium">£</span>
                <input type="number" step="0.01" {...register("costPerPack")} className="w-full pl-7 pr-3 py-2 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" placeholder="0.00" />
              </div>
              {/* Invoices are checked against this BEFORE VAT (invoice lines are
                  read ex-VAT — lib/finance/invoice-lines-read.ts), so packaging
                  and other VAT-able items go in without VAT (Graeme, 24 Nov 2026). */}
              <p className="text-xs text-muted-foreground mt-1">Without VAT — invoices are checked against the price before VAT.</p>
              {errors.costPerPack && <span className="text-destructive text-xs">{errors.costPerPack.message}</span>}
            </div>
          </div>

          {/* What the pack is called — box, roll, bag (#327). Autosaves on
              its own endpoint, so it needs a saved ingredient. */}
          {editingItem?.id
            ? <PackNameField ingredientId={editingItem.id} />
            : <p className="text-xs text-muted-foreground">Save the ingredient first to name its pack (box, roll, bag…).</p>}

          {/* A safety warning that pops up on Mixing and Building for every
              recipe using this ingredient (#404). Autosaves on its own
              endpoint, so it needs a saved ingredient. */}
          {editingItem?.id && <StationWarningField ingredientId={editingItem.id} />}

          {liveCostPerUnit !== null && (
            <div className="rounded-lg bg-secondary/30 border border-border px-3.5 py-2.5 text-sm flex items-center justify-between">
              <span className="text-muted-foreground">Implied cost per {watchedUnit || "unit"}:</span>
              <span className="font-semibold tabular-nums">£{liveCostPerUnit.toFixed(4)} / {watchedUnit || "unit"}</span>
            </div>
          )}

          <div>
            <label className="text-sm font-medium mb-1 block">Case size <span className="text-xs font-normal text-muted-foreground">(packs per case)</span></label>
            <input type="number" step="1" min="1" {...register("caseSizePacks")} className={cn(numInputClass, "max-w-[160px]")} placeholder="e.g. 12" />
            <p className="text-xs text-muted-foreground mt-1">Leave blank to order in individual packs. When set, the orders page rounds the amount to order up to the nearest whole case (e.g. needing 8 packs with a case of 12 orders 12). Stock check is unaffected.</p>
            {errors.caseSizePacks && <span className="text-destructive text-xs">{String(errors.caseSizePacks.message)}</span>}
          </div>

          {!isIngredient && (
            <div>
              <label className="text-sm font-medium mb-1 block">Pallet Size <span className="text-xs font-normal text-muted-foreground">(packs per pallet)</span></label>
              <input type="number" step="1" min="1" {...register("palletSize")} className={cn(numInputClass, "max-w-[160px]")} placeholder="e.g. 48" />
              <p className="text-xs text-muted-foreground mt-1">How many packs fit on a full pallet. Used for bulk ordering calculations.</p>
              {errors.palletSize && <span className="text-destructive text-xs">{String(errors.palletSize.message)}</span>}
            </div>
          )}
              </EditorSection>
              {/* Artwork sent with the order (Graeme, 24 Nov 2026) — supplies
                  only; saves itself, so it needs a saved item. */}
              {!isIngredient && (
                <EditorSection title="Artwork">
                  {editingItem?.id
                    ? <IngredientArtworkPanel ingredientId={editingItem.id} />
                    : <p className="text-xs text-muted-foreground">Save the supply first to attach its artwork.</p>}
                </EditorSection>
              )}
              {/* Every price this item has had, with dates (Graeme, 2 Dec 2026). */}
              {editingItem?.id && (
                <EditorSection title="Price history">
                  <IngredientPriceHistory ingredientId={editingItem.id} unit={watchedUnit || "unit"} />
                </EditorSection>
              )}
            </div>
            <div role="tabpanel" id="ingredient-panel-stock" aria-labelledby="ingredient-tab-stock" hidden={activeTab !== "stock"} className="grid gap-5 lg:grid-cols-2 items-start">
              <EditorSection title="Stock checks">
          <div className="flex items-center gap-3 py-1">
            <label className="relative inline-flex items-center cursor-pointer">
              <input type="checkbox" {...register("stockCheckEnabled")} className="sr-only peer" />
              <div className="w-9 h-5 bg-gray-300 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-primary/30 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-primary"></div>
            </label>
            <div>
              <span className="text-sm font-medium">Requires Stock Check</span>
              <p className="text-xs text-muted-foreground">Operators must record remaining stock during Main Prep.</p>
            </div>
          </div>

          {watchedStockCheckEnabled && (
            <div className="pl-4 border-l-2 border-primary/20 flex flex-col gap-3">
              <div>
                <label className="text-sm font-medium mb-1 block">Check Frequency</label>
                <select {...register("stockCheckFrequency")} className={inputClass}>
                  <option value="daily">Daily — check every production day</option>
                  <option value="weekly">Weekly — check on a specific day only</option>
                </select>
              </div>
              {watchedStockCheckFrequency === "weekly" && (
                <div>
                  <label className="text-sm font-medium mb-1 block">Check Day</label>
                  <select {...register("stockCheckDay")} className={inputClass}>
                    <option value="">— Select a day —</option>
                    {["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"].map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
              )}
              {/* The unit every stock check asks for (Graeme, 19 Oct) —
                  autosaves on its own endpoint, so it needs a saved ingredient. */}
              {editingItem?.id
                ? <StockCheckUnitField ingredientId={editingItem.id} />
                : <p className="text-xs text-muted-foreground">Save the ingredient first to choose the unit stock checks are recorded in.</p>}
              <div>
                <label className="text-sm font-medium mb-1 block">Surplus % <span className="text-xs font-normal text-muted-foreground">(ordering buffer)</span></label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="1" min="0" {...register("surplusPercent")} className={cn(numInputClass, "pr-8")} placeholder="10" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">%</span>
                </div>
              </div>
              {/* Surplus by delivery day (Graeme, 14 Oct) — autosaves on its
                  own endpoint, so it needs a saved ingredient. */}
              {editingItem?.id
                ? <DeliverySurplusField ingredientId={editingItem.id} normalPercent={watch("surplusPercent")} />
                : <p className="text-xs text-muted-foreground">Save the ingredient first to set a different surplus for each delivery day.</p>}
            </div>
          )}
{isIngredient && (
<>
              <div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" {...register("stockInPacks")} className="w-4 h-4 rounded border-border" />
                  <span className="text-sm font-medium">Count stock in whole packs</span>
                </label>
                <p className="text-xs text-muted-foreground mt-1 ml-6">
                  Stock check, ordering and goods-in count this in whole {watchedUnit === "ml" || watchedUnit === "l" ? "bottles" : "packs"} instead of {watchedUnit || "weight"}. Recipes and prep still use {watchedUnit || "the native unit"}. Requires Pack size.
                </p>
                {errors.stockInPacks && <span className="text-destructive text-xs ml-6 block mt-1">{String(errors.stockInPacks.message)}</span>}
              </div>
</>
)}
              </EditorSection>
              <EditorSection title="Storage & kanban">
          {/* Where it lives — printed on the kanban card (#357). Autosaves
              on its own endpoint, so it needs a saved item. */}
          {editingItem?.id
            ? <StorageLocationField ingredientId={editingItem.id} />
            : <p className="text-xs text-muted-foreground">Save the item first to set its storage location (printed on the kanban card).</p>}

          <div className="flex items-center gap-3 py-1">
            <label className="relative inline-flex items-center cursor-pointer">
              <input type="checkbox" {...register("kanbanEnabled")} className="sr-only peer" />
              <div className="w-9 h-5 bg-gray-300 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-primary/30 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-primary"></div>
            </label>
            <div>
              <span className="text-sm font-medium">Kanban Enabled</span>
              <p className="text-xs text-muted-foreground">Item appears in the kanban reorder system.</p>
            </div>
          </div>

          {watchedKanbanEnabled && (
            <div className="pl-4 border-l-2 border-primary/20 flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-sm font-medium mb-1 block">Kanban Unit</label>
                  <select {...register("kanbanUnit")} className={inputClass}>
                    {kanbanUnitOptions({ unit: watchedUnit, packWeight: watchedPackWeight, current: (baseline?.kanbanUnit as string | undefined), packName: kanbanPackName }).map(o => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                  {watchedKanbanUnit === "weight" && (
                    <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                      Old setting: the card reads this in {unitWord(watchedUnit)} but the Orders page reads it as packs. Pick {unitWord(watchedUnit)} or Packs so they agree.
                    </p>
                  )}
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">Trigger Quantity</label>
                  {singleItems ? (
                    <ItemsTriggerInput
                      items={singleItems}
                      packs={Number(watchedKanbanQuantity) || 0}
                      onPacks={packs => setValue("kanbanQuantity", packs, { shouldDirty: true })}
                      className={numInputClass}
                    />
                  ) : (
                    <AmountWithUnit word={kanbanAmountWord(watchedKanbanUnit, watchedUnit, kanbanPackName)}>
                      <input type="number" step="any" min="0" {...register("kanbanQuantity")} className={numInputClass} placeholder="e.g. 10" />
                    </AmountWithUnit>
                  )}
                  <p className="text-xs text-muted-foreground mt-1">
                    Pull the card when you're down to this many{singleItems ? ` ${pluralPackName(singleItems.name)}` : kanbanAmountWord(watchedKanbanUnit, watchedUnit, kanbanPackName) ? ` ${kanbanAmountWord(watchedKanbanUnit, watchedUnit, kanbanPackName)}` : ""}.
                  </p>
                </div>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Order Amount</label>
                <AmountWithUnit word={kanbanAmountWord(watchedKanbanUnit, watchedUnit, kanbanPackName)} className="max-w-[220px]">
                  <input type="number" step="any" min="0" {...register("kanbanOrderAmount")} className={numInputClass} placeholder="e.g. 50" />
                </AmountWithUnit>
                <p className="text-xs text-muted-foreground mt-1">
                  How much to order when the card is pulled{watchedKanbanUnit === "unit" && Number(watchedPackWeight) > 0 ? ` — rounded up to whole packs of ${Number(watchedPackWeight).toLocaleString("en-GB")} ${unitWord(watchedUnit)}` : ""}.
                </p>
              </div>
              {/* Kanban in single items (26 Nov 2026) — pack kanbans on saved ingredients. */}
              {isIngredient && editingItem?.id && watchedKanbanUnit === "pack" && (
                <KanbanSingleItemsField ingredientId={editingItem.id} packName={kanbanPackName} />
              )}
              {/* Standing weekly order (#348) — autosaves on its own
                  endpoint, so it needs a saved ingredient. */}
              {editingItem?.id
                ? <StandingOrderField ingredientId={editingItem.id} kanbanEnabled />
                : <p className="text-xs text-muted-foreground">Save the item first to have it ordered automatically every week.</p>}
            </div>
          )}
          {/* Kanban switched off but a weekly order still set: keep it visible. */}
          {!watchedKanbanEnabled && editingItem?.id && (
            <StandingOrderField ingredientId={editingItem.id} kanbanEnabled={false} />
          )}
          {/* A collection or service: ordered, never delivered (26 Nov 2026). */}
          {isIngredient && (editingItem?.id
            ? <NoDeliveryField ingredientId={editingItem.id} />
            : <p className="text-xs text-muted-foreground">Save the item first to mark it as a collection with no delivery.</p>)}
              </EditorSection>
            </div>
{isIngredient && (
<>
            <div role="tabpanel" id="ingredient-panel-shelf" aria-labelledby="ingredient-tab-shelf" hidden={activeTab !== "shelf"} className="grid gap-5 lg:grid-cols-2 items-start">
              <EditorSection title="Shelf life">
              <div>
                <label className="text-sm font-medium mb-1 block">Shelf Life <span className="text-xs font-normal text-muted-foreground">(days)</span></label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="1" min="1" {...register("shelfLifeDays")} className={cn(numInputClass, "pr-12")} placeholder="e.g. 7" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">days</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">Auto-calculates use-by dates on deliveries.</p>
              </div>

              <div className="grid grid-cols-2 gap-4 max-w-[360px]">
                <div>
                  <label className="text-sm font-medium mb-1 block">Opened life <span className="text-xs font-normal text-muted-foreground">(days)</span></label>
                  <div className="relative">
                    <input type="number" step="1" min="1" {...register("openedLifeDays")} className={cn(numInputClass, "pr-12")} placeholder="auto" />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">days</span>
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">Defrost life <span className="text-xs font-normal text-muted-foreground">(days)</span></label>
                  <div className="relative">
                    <input type="number" step="1" min="1" {...register("defrostLifeDays")} className={cn(numInputClass, "pr-12")} placeholder="auto" />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">days</span>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground -mt-2 col-span-2">
                  Drive the use-by on printed prep labels: days safe after opening / after defrosting.
                  Empty = the category default set on the Label Printer page.
                </p>
              </div>
              </EditorSection>
              <EditorSection title="Goods-in">
              <div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" {...register("requiresUseByDate")} className="w-4 h-4 rounded border-border" />
                  <span className="text-sm font-medium">Require use-by date at goods-in</span>
                </label>
                <p className="text-xs text-muted-foreground mt-1 ml-6">When on, staff must enter a use-by date for this ingredient when receiving a delivery.</p>
              </div>

              <div>
                <label className="text-sm font-medium mb-1 block">Minimum shelf life on delivery <span className="text-xs font-normal text-muted-foreground">(days)</span></label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="1" min="1" {...register("minDeliveryShelfLifeDays")} className={cn(numInputClass, "pr-12")} placeholder="none" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">days</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  What the supplier promises, counted from the delivery day to the use-by. At goods-in a shorter use-by
                  shows a big red warning, the receiver accepts or rejects it, and the supplier&apos;s account manager is emailed
                  automatically. Empty = no minimum.
                </p>
              </div>
              </EditorSection>
            </div>
</>
)}
{isIngredient && (
<>
            <div role="tabpanel" id="ingredient-panel-prep" aria-labelledby="ingredient-tab-prep" hidden={activeTab !== "prep"} className="grid gap-5 lg:grid-cols-2 items-start">
              <EditorSection title="Prep">
              <div>
                <label className="text-sm font-medium mb-1 block">
                  Processing Ratio <span className="text-xs font-normal text-muted-foreground">(unchopped → chopped / raw → cooked)</span>
                </label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="0.01" min="0" max="100" {...register("processingRatioPct")} className={cn(numInputClass, "pr-8")} placeholder="e.g. 84.70" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">%</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">Leave blank for 100% (no loss). Adjusts sub-recipe yield.</p>
                {errors.processingRatioPct && <span className="text-destructive text-xs">{String(errors.processingRatioPct.message)}</span>}
              </div>

              {watchedProcessingRatioPct != null && watchedProcessingRatioPct < 100 && (
                <div className="pl-4 border-l-2 border-primary/20">
                  <label className="text-sm font-medium mb-1 block">Prep Weighing Point</label>
                  <select {...register("prepWeightMode")} className={cn(numInputClass, "max-w-[280px]")}>
                    <option value="raw">Raw weight (weigh before processing)</option>
                    <option value="processed">Processed weight (weigh after processing)</option>
                  </select>
                  <p className="text-xs text-muted-foreground mt-1">
                    Controls which weight the prep station shows. Use "processed" for ingredients where staff chop/pick then weigh the exact amount (e.g. basil, fresh veg).
                  </p>
                </div>
              )}
              <div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" {...register("prepOneTinPerRecipe")} className="w-4 h-4 rounded border-border" />
                  <span className="text-sm font-medium">One tin per recipe in Main Prep</span>
                </label>
                <p className="text-xs text-muted-foreground mt-1 ml-6">
                  Main Prep weighs this as a single tin for each recipe, however many batches (e.g. Fresh Basil, Rosemary).
                  The Orders page&apos;s &ldquo;still to prep&rdquo; counts the same tins.
                </p>
              </div>

              <div className="bg-secondary/30 rounded-lg px-4 py-3">
                <label className="text-sm font-medium mb-1 block">
                  Prep count per portion
                  <span className="ml-2 text-xs font-normal text-muted-foreground">(optional)</span>
                </label>
                <div className="relative max-w-[160px]">
                  <input
                    type="number"
                    step="1"
                    min="1"
                    {...register("prepCountPerPortion")}
                    className={cn(numInputClass, "pr-14")}
                    placeholder="e.g. 2"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-xs pointer-events-none">pieces</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  When set, the prep station shows this ingredient as a count of pieces (portions × this number) instead of weight — e.g. Pigs &amp; Blankets at 2 per portion for a 24-portion batch renders as &ldquo;48 pieces&rdquo;. Recipe quantity stays in the ingredient&rsquo;s native unit for ordering and stock. Leave blank for normal weight-based prep.
                </p>
                {errors.prepCountPerPortion && <span className="text-destructive text-xs">{String(errors.prepCountPerPortion.message)}</span>}
              </div>
              </EditorSection>
{showRawMeatTray ? (
              <EditorSection title="Raw meat">
            <div className="pl-4 border-l-2 border-primary/20 flex flex-col gap-3">
              <MeatPortioningFields ingredientId={editingItem?.id ?? null} />
              <div>
                <label className="text-sm font-medium mb-1 block">Raw meat per tray or bag <span className="text-xs font-normal text-muted-foreground">(kg, including its rub and sauce)</span></label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="0.1" min="0" {...register("rawMeatTrayCapacityKg")} className={cn(numInputClass, "pr-10")} placeholder="e.g. 10" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">kg</span>
                </div>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Min Cooking Temp <span className="text-xs font-normal text-muted-foreground">(°C)</span></label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="1" min="0" max="300" {...register("minCookingTempC")} className={cn(numInputClass, "pr-10")} placeholder="e.g. 75" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">°C</span>
                </div>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Estimated Cook Time <span className="text-xs font-normal text-muted-foreground">(minutes)</span></label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="1" min="1" {...register("estimatedCookTimeMin")} className={cn(numInputClass, "pr-12")} placeholder="e.g. 45" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">min</span>
                </div>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Estimated Process Time <span className="text-xs font-normal text-muted-foreground">(minutes)</span></label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="1" min="0" {...register("meatProcessMinutes")} className={cn(numInputClass, "pr-12")} placeholder="e.g. 15" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">min</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Time after cooking to process it (pull, shred, cool, portion) before it can go into a build. The app adds it to the cook time for the day schedule&rsquo;s &ldquo;start cooking by&rdquo; time.
                </p>
                {(() => {
                  // Cook + process, as the schedule will use it (Graeme, 2026-09-24).
                  const cook = Number(watch("estimatedCookTimeMin"));
                  const proc = Number(watch("meatProcessMinutes"));
                  const hasCook = Number.isFinite(cook) && cook > 0;
                  const hasProc = Number.isFinite(proc) && proc >= 0 && String(watch("meatProcessMinutes") ?? "") !== "";
                  if (!hasCook && !hasProc) return null;
                  return (
                    <p className="text-sm font-semibold mt-1.5">
                      Goes in {(hasCook ? cook : 0) + (hasProc ? proc : 0)} min before building
                      <span className="font-normal text-muted-foreground"> ({hasCook ? `${cook} cook` : "no cook time"} + {hasProc ? `${proc} process` : "no process time"})</span>
                    </p>
                  );
                })()}
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Oven Temperature <span className="text-xs font-normal text-muted-foreground">(°C)</span></label>
                <div className="relative max-w-[160px]">
                  <input type="number" step="1" min="0" max="500" {...register("ovenTempC")} className={cn(numInputClass, "pr-10")} placeholder="e.g. 180" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm pointer-events-none">°C</span>
                </div>
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">Steam %</label>
                <select {...register("steamPct")} className={cn(inputClass, "max-w-[160px]")}>
                  <option value="">— not set —</option>
                  {[0,10,20,30,40,50,60,70,80,90,100].map(v => <option key={v} value={v}>{v}%</option>)}
                </select>
              </div>
            </div>
              </EditorSection>
) : (
<p className="text-sm text-muted-foreground rounded-2xl border-2 border-dashed border-border px-4 py-6 text-center">Raw meat settings (trays or bags, cooking temperature and times) show here when the category on Basics is Raw meat.</p>
)}
            </div>
</>
)}
{isIngredient && (
<>
            <div role="tabpanel" id="ingredient-panel-label" aria-labelledby="ingredient-tab-label" hidden={activeTab !== "label"} className="grid gap-5 items-start">
              <EditorSection title={<span className="flex items-center gap-2">Nutrition, declaration &amp; allergens{watch("nutritionalsAiEstimated") && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300 border border-purple-200 dark:border-purple-800">
                      <Sparkles className="w-3 h-3" /> AI-estimated
                    </span>
                  )}</span>}>
                  {/* AI estimate panel — name-only Claude estimate of per-100g
                      values and UK14 allergens. Same review/apply pattern as
                      the URL scrape, but only the nutritional fields are
                      offered. Applying sets the nutritionalsAiEstimated flag;
                      any subsequent manual edit clears it. */}
                  <div className="rounded-lg border border-purple-200 dark:border-purple-800 bg-purple-50/50 dark:bg-purple-950/20 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Sparkles className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                        <span className="text-xs font-semibold text-purple-800 dark:text-purple-200">AI estimate from name</span>
                      </div>
                      <button
                        type="button"
                        onClick={runAiEstimate}
                        disabled={aiLoading || !(watch("name") ?? "").trim()}
                        className="px-3 py-1.5 rounded-lg bg-purple-600 text-white text-xs font-semibold hover:bg-purple-700 disabled:opacity-50 flex items-center gap-1.5"
                      >
                        {aiLoading ? <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                        {aiLoading ? "Estimating…" : "AI estimate"}
                      </button>
                    </div>
                    <p className="text-[11px] text-purple-700 dark:text-purple-300">
                      No supplier URL? Get a per-100g estimate from the ingredient name. Verify before printing on packaging — accuracy varies (±5–10% for generics, more for branded or composite items).
                    </p>
                    {aiError && <p className="text-xs text-destructive">{aiError}</p>}
                    {aiEstimate && (
                      <div className="rounded-md border border-purple-200 dark:border-purple-800 bg-background p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Review &amp; apply</span>
                            <span className={cn(
                              "text-[10px] font-medium px-1.5 py-0.5 rounded-full",
                              aiEstimate.confidence === "high" && "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300",
                              aiEstimate.confidence === "medium" && "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300",
                              aiEstimate.confidence === "low" && "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300",
                            )}>
                              {aiEstimate.confidence} confidence
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setAiEstimate(null)}
                            className="text-xs text-muted-foreground hover:text-foreground"
                          >
                            Discard
                          </button>
                        </div>
                        {aiEstimate.notes && (
                          <p className="text-[11px] italic text-muted-foreground">{aiEstimate.notes}</p>
                        )}
                        <div className="space-y-1">
                          {([
                            { key: "energyKj" as const, label: "Energy (kJ/100g)", val: aiEstimate.energyKj },
                            { key: "energyKcal" as const, label: "Energy (kcal/100g)", val: aiEstimate.energyKcal },
                            { key: "fat" as const, label: "Fat (g)", val: aiEstimate.fat },
                            { key: "saturates" as const, label: "Saturates (g)", val: aiEstimate.saturates },
                            { key: "carbohydrate" as const, label: "Carbs (g)", val: aiEstimate.carbohydrate },
                            { key: "sugars" as const, label: "Sugars (g)", val: aiEstimate.sugars },
                            { key: "protein" as const, label: "Protein (g)", val: aiEstimate.protein },
                            { key: "fibre" as const, label: "Fibre (g)", val: aiEstimate.fibre },
                            { key: "salt" as const, label: "Salt (g)", val: aiEstimate.salt },
                            { key: "allergens" as const, label: "Allergens", val: aiEstimate.allergens.length ? aiEstimate.allergens.join(", ") : null },
                          ]).filter(r => r.val != null && r.val !== "").map(row => (
                            <label key={row.key} className="flex items-start gap-2 text-xs cursor-pointer hover:bg-secondary/30 rounded px-1.5 py-1">
                              <input
                                type="checkbox"
                                checked={aiApplyFlags[row.key]}
                                onChange={e => setAiApplyFlags(prev => ({ ...prev, [row.key]: e.target.checked }))}
                                className="mt-0.5 w-3.5 h-3.5 rounded border-border"
                              />
                              <span className="text-muted-foreground w-32 shrink-0">{row.label}</span>
                              <span className="text-foreground flex-1 break-words">{String(row.val)}</span>
                            </label>
                          ))}
                        </div>
                        <div className="flex justify-end pt-1 border-t border-border">
                          <button
                            type="button"
                            onClick={applyAiEstimate}
                            className="px-3 py-1.5 rounded-lg bg-purple-600 text-white text-xs font-semibold hover:bg-purple-700"
                          >
                            Apply selected
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">All values per 100 g as supplied.</p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {NUTRITION_FIELDS.map(({ field, label }) => {
                      // Blank = not entered (saved as null); a typed 0 is a real value.
                      const blank = isNutritionBlank(nutritionValues[field]);
                      return (
                        <div key={field}>
                          <label className="text-xs font-medium mb-1 flex items-center justify-between gap-1">
                            <span>{label}</span>
                            {blank && <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400">Not set</span>}
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            {...register(field, { onChange: clearAiEstimatedFlag })}
                            className={cn(numInputClass, blank && "border-amber-400 dark:border-amber-600 placeholder:text-amber-600/70 placeholder:italic")}
                            placeholder="not set"
                          />
                        </div>
                      );
                    })}
                  </div>
                  {blankNutrition.length > 0 && (
                    <div className="flex flex-wrap items-center gap-3 text-xs text-amber-700 dark:text-amber-300">
                      <span>
                        {blankNutrition.length} of {NUTRITION_FIELDS.length} not set — blank means not entered. If the label says 0, enter 0.
                      </span>
                      {shouldOfferFillBlanks(nutritionValues) && (
                        <button
                          type="button"
                          onClick={setBlankNutritionToZero}
                          className="px-3 py-1.5 rounded-lg border border-amber-400 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40"
                        >
                          Set the blank ones to 0
                        </button>
                      )}
                    </div>
                  )}
                  <div>
                    <label className="text-sm font-medium mb-1 block">Label Declaration</label>
                    <textarea
                      {...declarationReg}
                      ref={el => { declarationReg.ref(el); declarationRef.current = el; }}
                      rows={focusDeclaration ? 4 : 2}
                      className={cn(inputClass, "resize-none", focusDeclaration && "ring-2 ring-primary/40")}
                      placeholder='e.g. "Wheat Flour (Wheat, Calcium Carbonate, Iron, Niacin, Thiamin)"'
                    />
                    <p className="text-xs text-muted-foreground mt-1">How this ingredient appears in the product ingredient deck.</p>
                    {declarationNotice && (
                      <p className="mt-2 rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 dark:border-emerald-800 px-3 py-2 text-sm font-medium text-emerald-800 dark:text-emerald-300">
                        {declarationNotice}
                      </p>
                    )}
                    {wrapPreview && (
                      <p className="mt-2 rounded-lg border border-sky-300 bg-sky-50 dark:bg-sky-950/30 dark:border-sky-800 px-3 py-2 text-sm text-sky-900 dark:text-sky-200">
                        This lists several ingredients without the name they belong to. When you save it's stored as{" "}
                        <b>{wrapPreview}</b> — wrapped under its name for the label.
                      </p>
                    )}
                    {!watchedDeclaration.trim() && isIngredient && (
                      <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 px-3 py-2 space-y-2">
                        <p className="text-sm text-amber-900 dark:text-amber-200">
                          No declaration yet — product labels using this can't be published until it has one.
                        </p>
                        {singleName && (
                          <button
                            type="button"
                            onClick={() => setValue("labelDeclaration", singleName, { shouldDirty: true })}
                            className="min-h-11 px-3 py-2 rounded-lg border-2 border-amber-400 bg-card text-sm font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40"
                          >
                            Use “{singleName}” (single ingredient)
                          </button>
                        )}
                        <p className="text-xs text-amber-800 dark:text-amber-300">
                          Only for something that is one ingredient on its own, like Basil or Salt. Anything bought in with more than one
                          ingredient — grated cheese with anti-caking agent, sauces, cured meats — needs the list from the supplier's spec
                          sheet or the pack, so it's never filled in for you.
                        </p>
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">Allergens (UK14)</label>
                    <div className="flex flex-wrap gap-1.5 mt-1">
                      {UK14_ALLERGENS.map(a => (
                        <button
                          key={a.value}
                          type="button"
                          onClick={() => toggleAllergen(a.value)}
                          className={cn(
                            "px-2.5 py-1 rounded-full text-xs font-medium border transition-colors",
                            watchedAllergens.includes(a.value)
                              ? "bg-red-100 border-red-300 text-red-800 dark:bg-red-900/40 dark:border-red-700 dark:text-red-300"
                              : "bg-secondary/40 border-border text-muted-foreground hover:bg-secondary",
                          )}
                        >
                          {a.label}
                        </button>
                      ))}
                    </div>
                    {detectedCodes.length > 0 && (
                      <p className="text-xs text-muted-foreground mt-1.5">
                        Found in the declaration and ticked automatically:{" "}
                        {detectedCodes.map(c => ALLERGEN_DISPLAY[c] ?? c).join(", ")}.
                      </p>
                    )}
                  </div>

                  {/* UPF / NOVA classification */}
                  <div className="border-t border-border/60 pt-4">
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-sm font-medium block">UPF / NOVA classification</label>
                      {editingItem && (
                        <button
                          type="button"
                          onClick={analyzeNova}
                          disabled={novaAnalyzing}
                          className="text-xs inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border hover:bg-secondary/50 transition-colors disabled:opacity-50"
                          title="Ask AI to (re)classify this ingredient from its name, brand and label declaration"
                        >
                          {novaAnalyzing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                          {novaAnalyzing ? "Analyzing…" : "Analyze with AI"}
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mb-2">
                      NOVA 1 = unprocessed · 2 = culinary ingredient · 3 = processed · 4 = ultra-processed (UPF).
                      Worked out automatically from the label declaration as you type, and stored every time it's saved. Tapping one here saves a manual override the automatic check won't touch.
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {([
                        { value: null, label: "Unclassified" },
                        { value: 1, label: "NOVA 1" },
                        { value: 2, label: "NOVA 2" },
                        { value: 3, label: "NOVA 3" },
                        { value: 4, label: "NOVA 4 — UPF" },
                      ] as { value: number | null; label: string }[]).map(opt => (
                        <button
                          key={String(opt.value)}
                          type="button"
                          onClick={() => { setNovaTouched(true); setValue("novaClass", opt.value, { shouldDirty: true }); }}
                          className={cn(
                            "px-2.5 py-1 rounded-full text-xs font-medium border transition-colors",
                            novaShown.auto && novaShown.value === opt.value && "ring-2 ring-offset-1 ring-offset-card ring-primary/40",
                            novaShown.value === opt.value
                              ? opt.value === 4
                                ? "bg-red-600 text-white border-red-600"
                                : "bg-primary text-primary-foreground border-primary"
                              : "bg-secondary/40 border-border text-muted-foreground hover:bg-secondary",
                          )}
                        >
                          {opt.label}{novaShown.auto && novaShown.value === opt.value ? " · auto" : ""}
                        </button>
                      ))}
                    </div>
                    {previewDecl != null && (
                      <div className="mt-2 text-xs rounded-md border border-border bg-secondary/30 px-2 py-1" role="status" aria-live="polite">
                        {upfPreview.isFetching ? (
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground"><Loader2 className="w-3 h-3 animate-spin" /> Classifying…</span>
                        ) : upfPreview.isError ? (
                          <span className="text-destructive">
                            Couldn't work out the UPF class just now ({upfPreview.error instanceof Error ? upfPreview.error.message : "error"}). It will be tried again when you save.
                          </span>
                        ) : upfPreview.isSuccess ? (
                          <>
                            <span className="font-medium">{previewLabel(upfPreview.data)}</span>
                            {upfPreview.data?.method === "markers" && <span className="text-muted-foreground"> (from the marker scan)</span>}
                            {upfPreview.data?.novaClass != null && (
                              <span className="text-muted-foreground">
                                {novaTouched || item?.novaSource === "manual"
                                  ? ". Your manual pick is kept on save."
                                  : ". Stored with the ingredient when you save."}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-muted-foreground">Waiting for you to finish typing…</span>
                        )}
                      </div>
                    )}
                    {novaDisplay && (
                      <div className="mt-2 text-xs text-muted-foreground space-y-1">
                        {novaDisplay.reasoning && (
                          <p>
                            <span className="font-medium">{novaDisplay.source === "manual" ? "Manual: " : "AI: "}</span>
                            {novaDisplay.reasoning}
                            {novaDisplay.confidence && novaDisplay.source !== "manual" && (
                              <span className="opacity-70"> ({novaDisplay.confidence} confidence)</span>
                            )}
                          </p>
                        )}
                        {novaDisplay.markers.length > 0 && (
                          <p><span className="font-medium">UPF markers:</span> {novaDisplay.markers.join(", ")}</p>
                        )}
                      </div>
                    )}
                  </div>
              </EditorSection>
            </div>
</>
)}
            <div role="tabpanel" id="ingredient-panel-shop" aria-labelledby="ingredient-tab-shop" hidden={activeTab !== "shop"} className="grid gap-5 lg:grid-cols-2 items-start">
              <EditorSection title="Shopify">
          <ShopifyLinkSection watch={watch} setValue={setValue} register={register} inputClass={inputClass} />
              </EditorSection>
              <EditorSection title="Product fridge item">
<ConnectedInventoryFields ingredientId={editingItem?.id ?? null} linked={!!watch("shopifyVariantId")} />
              </EditorSection>
            </div>
          </form>
        </div>

        <div className="shrink-0 border-t border-border px-5 sm:px-6 py-3 flex justify-end gap-3 bg-card">
          <button type="button" onClick={requestClose} className="min-h-11 px-4 py-2 text-sm rounded-xl border border-border hover:bg-secondary/50 transition-colors">Cancel</button>
          <button type="submit" form="ingredient-form" className="min-h-11 px-5 py-2.5 bg-primary text-primary-foreground rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors shadow-sm shadow-primary/20">
            {editingItem ? "Save Changes" : formMode === "ingredient" ? "Add Ingredient" : "Add Supply"}
          </button>
        </div>
        <NewSupplierDialog
          open={newSupplierFor != null}
          onClose={() => setNewSupplierFor(null)}
          zIndexClass="z-[250]"
          onCreated={sup => {
            setAddedSuppliers(a => [...a, sup]);
            const field = newSupplierFor;
            // After the option exists in the list, select it.
            if (field) setTimeout(() => setValue(field, sup.id as never, { shouldDirty: true }), 0);
          }}
        />
      </DialogContent>
    </Dialog>
    </>
  );
}

// ── Shopify inventory link ────────────────────────────────────────────────
// For bought-in retail items (e.g. Cakehead brownies): link the ingredient
// to a Shopify variant and goods-in pushes received stock straight to the
// store — replacing the photo-the-delivery / manual end-of-day upload.
// Same variant-picker pattern as the recipe edit screen.
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface ShopifyVariantOption {
  variantId: string;
  display: string;
  productTitle: string;
  variantTitle: string | null;
}

/** A number box with what it counts written inside it on the right ("pieces",
 *  "packs") — so nobody has to guess whether 500 means grams or packs. */
/** The kanban trigger typed in single items ("15" bags) and kept in packs
 *  (1.5 boxes) — the stored figure every order and stock sum reads. */
function ItemsTriggerInput({ items, packs, onPacks, className }: {
  items: KanbanSingleItems;
  packs: number;
  onPacks: (packs: number) => void;
  className: string;
}) {
  const [text, setText] = useState(() => (packs > 0 ? String(packsToItems(packs, items)) : ""));
  // Follow a change from outside (a reset, the per-pack count edited).
  useEffect(() => {
    if (Math.abs(itemsToPacks(Number(text) || 0, items) - packs) > 0.0001) setText(packs > 0 ? String(packsToItems(packs, items)) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packs, items.perPack]);
  return (
    <AmountWithUnit word={pluralPackName(items.name)}>
      <input
        type="number"
        step="any"
        min="0"
        value={text}
        onChange={e => { setText(e.target.value); onPacks(itemsToPacks(Number(e.target.value) || 0, items)); }}
        className={className}
        placeholder="e.g. 15"
      />
    </AmountWithUnit>
  );
}

function AmountWithUnit({ word, className, children }: { word: string | null; className?: string; children: ReactNode }) {
  return (
    <div className={cn("relative", word && "[&>input]:pr-20", className)}>
      {children}
      {word && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{word}</span>}
    </div>
  );
}

function ShopifyLinkSection({ watch, setValue, register, inputClass }: {
  watch: UseFormWatch<IngredientFormValues>;
  setValue: UseFormSetValue<IngredientFormValues>;
  register: UseFormRegister<IngredientFormValues>;
  inputClass: string;
}) {
  const linkedVariantId = watch("shopifyVariantId");
  const linkedProduct = watch("shopifyProductTitle");
  const linkedVariant = watch("shopifyVariantTitle");
  const unitsMismatch = unitsPerPackMismatch({
    ingredientUnit: watch("unit"), packWeight: watch("packWeight"), unitsPerPack: watch("shopifyUnitsPerPack"),
  });

  const [options, setOptions] = useState<ShopifyVariantOption[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);

  // Load the store's product list once, only when the picker is opened.
  useEffect(() => {
    if (!pickerOpen || options !== null || loading) return;
    setLoading(true);
    fetch(`${BASE}/api/shopify/products`, { credentials: "include" })
      .then(r => (r.ok ? r.json() : []))
      .then((products: Array<{ id: number; title: string; variants: Array<{ id: number; title: string }> }>) => {
        const opts: ShopifyVariantOption[] = [];
        for (const p of products ?? []) {
          for (const v of p.variants ?? []) {
            const hasMultipleVariants = (p.variants?.length ?? 0) > 1;
            const variantTitle = hasMultipleVariants && v.title !== "Default Title" ? v.title : null;
            opts.push({
              variantId: String(v.id),
              productTitle: p.title,
              variantTitle,
              display: variantTitle ? `${p.title} – ${variantTitle}` : p.title,
            });
          }
        }
        setOptions(opts);
      })
      .catch(() => setOptions([]))
      .finally(() => setLoading(false));
  }, [pickerOpen, options, loading]);

  const filtered = (options ?? [])
    .filter(o => o.display.toLowerCase().includes(search.toLowerCase()))
    .slice(0, 20);

  return (
    <div className="border border-border rounded-xl p-3 space-y-2">
      <p className="text-sm font-medium flex items-center gap-1.5">
        <ShoppingBag className="w-4 h-4 text-primary" />
        Shopify inventory link
      </p>
      <p className="text-xs text-muted-foreground">
        For bought-in items sold on the store (e.g. brownies). When a delivery
        is marked received, the received quantity is added to this variant's
        Shopify stock automatically.
      </p>

      {linkedVariantId ? (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary/10 text-primary text-sm font-medium">
            {linkedProduct || `Variant ${linkedVariantId}`}
            {linkedVariant ? ` – ${linkedVariant}` : ""}
            <button
              type="button"
              title="Remove Shopify link"
              onClick={() => {
                setValue("shopifyVariantId", "", { shouldDirty: true });
                setValue("shopifyProductTitle", "", { shouldDirty: true });
                setValue("shopifyVariantTitle", "", { shouldDirty: true });
              }}
              className="hover:text-destructive"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </span>
          <div className="flex items-center gap-2">
            <label className="text-sm text-muted-foreground">Store units per pack received</label>
            <input
              type="number"
              step="any"
              min="0"
              placeholder="1"
              {...register("shopifyUnitsPerPack")}
              className={cn(inputClass, "w-24 text-right")}
            />
          </div>
          {/* Honey Sriracha, 18 Nov 2026: 6 bottles a pack but 1 here, so goods-in
              offered 8 for 8 packs. Say so where it's set. */}
          {unitsMismatch && (
            <p className="text-sm text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-lg px-3 py-2">
              One pack is {unitsMismatch.packHolds} {watch("unit") || "pieces"}, but each pack received adds {unitsMismatch.storeGets} to Shopify.
              If Shopify sells them one at a time, set this to {unitsMismatch.packHolds}.
            </p>
          )}
        </div>
      ) : !pickerOpen ? (
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="text-sm text-primary font-medium hover:underline"
        >
          + Link to a Shopify product
        </button>
      ) : (
        <div className="relative">
          <input
            type="text"
            autoFocus
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={loading ? "Loading store products…" : "Search Shopify products…"}
            className={inputClass}
          />
          {!loading && search && (
            <div className="absolute z-20 mt-1 w-full max-h-56 overflow-y-auto rounded-lg border border-border bg-card shadow-lg">
              {filtered.length === 0 ? (
                <p className="px-3 py-2 text-sm text-muted-foreground">No matching products.</p>
              ) : filtered.map(o => (
                <button
                  key={o.variantId}
                  type="button"
                  onClick={() => {
                    setValue("shopifyVariantId", o.variantId, { shouldDirty: true });
                    setValue("shopifyProductTitle", o.productTitle, { shouldDirty: true });
                    setValue("shopifyVariantTitle", o.variantTitle ?? "", { shouldDirty: true });
                    setPickerOpen(false);
                    setSearch("");
                  }}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-secondary/50"
                >
                  {o.display}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => { setPickerOpen(false); setSearch(""); }}
            className="mt-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
