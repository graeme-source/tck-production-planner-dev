import { useState, useRef, useEffect, useMemo, useCallback, type ReactNode } from "react";
import { toGrams, costPerKg, formatCostPerKg } from "@workspace/units";
import { Link, useSearch } from "wouter";
import { RecipeCrossSearch } from "@/components/recipe-cross-search";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useListRecipes, useListIngredients, useListSubRecipes, useGetRecipe, useListCategoryDefaults, useGetUpfSummary, getGetRecipeQueryKey, getListRecipesQueryKey, getListIngredientsQueryKey, getGetUpfSummaryQueryKey } from "@workspace/api-client-react";
import type { Recipe, RecipeDetail, RecipeIngredient, RecipeSubRecipe } from "@workspace/api-client-react";
import { UpfChip, UpfPercentPill } from "@/components/upf-badge";
import { useAppMutations } from "@/hooks/use-mutations";
import { useAuth } from "@/contexts/auth-context";
import { PageHeader } from "@/components/page-header";
import { F2fLinksButton } from "@/components/recipes/f2f-links";
import { RecipeF2fSection } from "@/components/recipes/recipe-f2f-section";
import { useRecipeStock } from "@/hooks/use-recipe-stock";
import { inStockCell, shopifyCell, type StockCell } from "@/lib/recipe-stock-cells";
import { SortableTh } from "@/components/sortable-th";
import { RecipeToolsMenu } from "@/components/recipe-tools-menu";
import { Plus, Trash2, ChefHat, FlaskConical, X, Edit2, Loader2, TrendingUp, Package, Wrench, ChevronDown, ChevronRight, BarChart2, Beaker, AlertTriangle, ClipboardList, Copy, Check, QrCode, Filter, Scale, LayoutGrid, Table2, Archive, ArchiveRestore, Rocket } from "lucide-react";
import { useForm, Controller } from "react-hook-form";
import * as z from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { RecipeLabelLink } from "@/components/product-labels/recipe-label-link";
import { DeclarationFixButtons, type DeclarationIssue } from "@/components/declaration-fix";
import { RecipeBarcodes } from "@/components/barcodes/recipe-barcodes";
import { archivedLabel, draftMenuTickNotice, isDraftRecipe, recipeStage, recipeStageCounts, recipesInList, type RecipeStage, type RecipeStatusFilter } from "@/lib/recipe-archive";
import { ArchiveRecipeDialog, MoveToDraftDialog, RecipeArchiveFooter, RecipeDraftBadge, useRecipeArchiveActions } from "@/components/recipe-archive";
import { RecipeQuidPanel } from "@/components/recipe-quid/recipe-quid-panel";
import { RecipeColourFields } from "@/components/recipe-colour-fields";
import { RecipeProductionRoutePanel } from "@/components/recipe-production-route-panel";
import { EditorDialog } from "@/components/recipe-editor/editor-dialog";
import { ShopifyListingFields } from "@/components/recipe-editor/shopify-listing-fields";
import { CreateShopifyProductCard } from "@/components/recipe-editor/shopify-product-create";
import { ShopifyCostCard } from "@/components/recipe-editor/shopify-cost-card";
import { AfterFirstSaveNote, EDITOR_INPUT, EditorField, EditorSection, EditorTick, EditorTotals, NotesField, RecipeEditorShell, useEditorTabs } from "@/components/recipe-editor/editor-shell";
import { LinesTable } from "@/components/recipe-editor/lines-table";
import { useEditorIngredients } from "@/components/recipe-editor/use-editor-ingredients";
import { recipeIngredientLineCost, recipeSubRecipeLineCost } from "@/lib/recipe-line-cost";
import { MarginStrip } from "@/components/recipe-editor/margin-strip";
import { buildRecipeCreatePayload, buildRecipeUpdatePayload } from "@/lib/recipe-editor-payload";
import { RECIPE_FIELD_TABS, type EditorTabId } from "@/lib/recipe-editor-tabs";
import { useFormDirty } from "@/components/recipe-editor/use-form-dirty";
import { RecipeSwatch } from "@/components/recipe-swatch";
import { effectiveSecondary, recipeColourStyle } from "@/lib/recipe-colour-style";
import { recipeQuidKey, withoutQuid } from "@/components/recipe-quid/api";

// Archive fields GET /api/recipes and /api/recipes/:id return (migration
// 0141) that the generated OpenAPI types don't describe yet.
type ArchiveFields = { archivedAt?: string | null; archivedByName?: string | null; isDraft?: boolean; draftedAt?: string | null; draftedByName?: string | null };

const schema = z.object({
  name: z.string().min(1, "Name is required"),
  category: z.string().optional(),
  description: z.string().optional(),
  servings: z.coerce.number().min(0.01, "Must be > 0"),
  servingUnit: z.string().min(1, "Unit is required"),
  notes: z.string().optional(),
  // Blank = sold by weight (migration 0286): the website shows nutrition
  // per 100 g only; everywhere else it counts as 1.
  packSize: z.preprocess(
    v => (v === "" || v == null ? null : Number(v)),
    z.number().min(1, "Must be ≥ 1").nullable(),
  ),
  rrp: z.coerce.number().min(0),
  packagingCost: z.coerce.number().min(0),
  labourCost: z.coerce.number().min(0),
  portionsPerBatch: z.coerce.number().int().min(1, "Must be ≥ 1"),
  targetBuildMinutes: z.preprocess(
    v => (v === "" || v == null ? null : Number(v)),
    z.number().positive().max(60, "Max 60 minutes").nullable().optional()
  ),
  shelfLifeDays: z.coerce.number().int().nonnegative().optional(),
  tinSize: z.string().optional(),
  maxBatchesPerTin: z.preprocess(v => (v === "" || v == null ? null : Number(v)), z.number().int().positive().nullable().optional()),
  sopUrl: z.string().optional(),
  isCoreMenu: z.boolean().optional(),
  isCurrentSpecial: z.boolean().optional(),
  // Saved via the dedicated /recipes/:id/fridge-product endpoint, not the
  // main create/update body (whose validator is OpenAPI-generated).
  isFridgeProduct: z.boolean().optional(),
  color: z.string().optional(),
  // Optional second identity colour (migration 0185). "" = None.
  secondaryColor: z.string().optional(),
  cookingLossPercent: z.preprocess(v => (v === "" || v == null ? null : Number(v)), z.number().min(0).max(50).nullable().optional()),
  builderFillingDeductionGrams: z.preprocess(v => (v === "" || v == null ? 0 : Number(v)), z.number().int().min(0).max(500, "Max 500 g").optional()),
  dietaryCategory: z.preprocess(v => (v === "" ? null : v), z.enum(["meat", "vegetarian"]).nullable().optional()),
  // Per-recipe oven override — blank = bake at the dietary profile's standard.
  ovenTempC: z.preprocess(v => (v === "" || v == null ? null : Number(v)), z.number().int("Whole degrees only").min(50, "Min 50°C").max(450, "Max 450°C").nullable().optional()),
  ovenTimeMinutes: z.preprocess(v => (v === "" || v == null ? null : Number(v)), z.number().min(0.5, "Min 0.5 min").max(60, "Max 60 min").nullable().optional()),
  tags: z.array(z.string()).optional(),
  // New recipes only: start it as a draft (migration 0142). Sent as isDraft
  // on create; never part of the update body.
  startAsDraft: z.boolean().optional(),
  ingredients: z.array(z.object({
    ingredientId: z.coerce.number().min(1, "Select ingredient"),
    quantity: z.coerce.number().min(0.001, "Must be > 0"),
    marinadeForIngredientId: z.preprocess(v => (v === "" || v === "0" || v == null ? null : Number(v)), z.number().nullable().optional()),
    marinadeAddAtCooking: z.boolean().optional(),
    marinadePrepAtMain: z.boolean().optional(),
    includeInFillingMix: z.boolean().optional(),
    isTopping: z.boolean().optional(),
    quid: z.boolean().optional(),
    showInPrep: z.boolean().optional(),
    mixingOverage: z.preprocess(v => (v === "" || v == null ? 0 : Number(v)), z.number().min(0).optional()),
  })),
  subRecipes: z.array(z.object({
    subRecipeId: z.coerce.number().min(1, "Select sub-recipe"),
    quantity: z.coerce.number().min(0.001, "Must be > 0"),
    marinadeForIngredientId: z.preprocess(v => (v === "" || v === "0" || v == null ? null : Number(v)), z.number().nullable().optional()),
    marinadeAddAtCooking: z.boolean().optional(),
    marinadePrepAtMain: z.boolean().optional(),
    includeInFillingMix: z.boolean().optional(),
    isTopping: z.boolean().optional(),
    quid: z.boolean().optional(),
    showInPrep: z.boolean().optional(),
    mixingOverage: z.preprocess(v => (v === "" || v == null ? 0 : Number(v)), z.number().min(0).optional()),
  })),
});

type FormValues = z.infer<typeof schema>;

function fmt(n: number | undefined | null) { return (Number(n) || 0).toFixed(2); }

// Display a per-recipe cooked/raw quantity. These amounts are tiny, so
// kilograms are shown as grams (0.01 kg → "10 g") for readability — fewer
// decimals as the number grows. Any other unit is shown as-is to 2dp.
function fmtQty(n: number | undefined | null, unit: string | undefined | null): string {
  const v = Number(n) || 0;
  if (unit === "kg") {
    const g = v * 1000;
    const decimals = g >= 10 ? 0 : g >= 1 ? 1 : 2;
    return `${g.toFixed(decimals)} g`;
  }
  return `${v.toFixed(2)} ${unit ?? ""}`.trim();
}

/** Chip-style tag editor used inside the recipe form. Suggestions
 *  come from the union of tags already used on other recipes so the
 *  operator doesn't end up with "GF" / "gluten-free" / "GLUTEN FREE"
 *  as three separate tags. Enter/comma to commit, backspace on an
 *  empty input deletes the last chip. */
function TagInput({ value, onChange, suggestions }: {
  value: string[];
  onChange: (next: string[]) => void;
  suggestions: string[];
}) {
  const [draft, setDraft] = useState("");
  const lowerExisting = new Set(value.map(v => v.toLowerCase()));
  const addTag = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (lowerExisting.has(trimmed.toLowerCase())) { setDraft(""); return; }
    onChange([...value, trimmed]);
    setDraft("");
  };
  const removeTag = (i: number) => onChange(value.filter((_, idx) => idx !== i));
  const filteredSuggestions = draft.trim()
    ? suggestions.filter(s => !lowerExisting.has(s.toLowerCase()) && s.toLowerCase().includes(draft.trim().toLowerCase())).slice(0, 8)
    : [];

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 items-center px-2 py-1.5 bg-background border border-border rounded-lg min-h-[40px] focus-within:ring-2 focus-within:ring-primary/30">
        {value.map((tag, i) => (
          <span key={`${tag}-${i}`} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 text-primary text-xs font-medium">
            {tag}
            <button type="button" onClick={() => removeTag(i)} className="hover:text-destructive">
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(draft); }
            else if (e.key === "Backspace" && draft === "" && value.length > 0) { removeTag(value.length - 1); }
          }}
          onBlur={() => { if (draft.trim()) addTag(draft); }}
          placeholder={value.length === 0 ? "Type a tag and press Enter (e.g. gluten-free, summer, kids)" : ""}
          className="flex-1 min-w-[160px] bg-transparent text-sm focus:outline-none"
        />
      </div>
      {filteredSuggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-1.5">
          {filteredSuggestions.map(s => (
            <button
              key={s}
              type="button"
              onClick={() => addTag(s)}
              className="px-2 py-0.5 rounded-full text-xs bg-secondary/60 text-muted-foreground hover:bg-secondary border border-border"
            >
              + {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** What the customer pays per kg: RRP ÷ declared pack weight (Graeme,
 *  28 Oct 2026 — £19.95 for 600 g is £33.25/kg). Null without both. */
function rrpPerKg(r: { rrp?: number | string | null; declaredPackWeightG?: number | null }): number | null {
  return costPerKg(r.rrp, r.declaredPackWeightG, "g");
}

function MarginBadge({ margin }: { margin: number | null | undefined }) {
  if (margin == null) return <span className="text-xs text-muted-foreground italic">No RRP set</span>;
  const label = `${margin.toFixed(1)}%`;
  if (margin >= 80) return (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-green-100 text-green-700">
      <TrendingUp className="w-3 h-3" /> {label}
    </span>
  );
  if (margin >= 75) return (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-700">
      <TrendingUp className="w-3 h-3" /> {label}
    </span>
  );
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-red-100 text-red-700">
      <TrendingUp className="w-3 h-3" /> {label}
    </span>
  );
}

function MarginBar({ margin }: { margin: number | null | undefined }) {
  if (margin == null) return null;
  const pct = Math.max(0, Math.min(100, margin));
  const color = margin >= 80 ? "bg-green-500" : margin >= 75 ? "bg-amber-400" : "bg-red-500";
  return (
    <div className="w-full bg-secondary/40 rounded-full h-1.5 overflow-hidden">
      <div className={`h-full rounded-full transition-all ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

type IngredientOption = {
  id: number;
  name: string;
  unit: string;
  processingRatio: number;
  packWeight: number;
  costPerPack: number;
  category?: string | null;
  supplierName?: string | null;
  novaClass?: number | null;
  novaMarkers?: string[];
};

type SubRecipeOption = {
  id: number;
  name: string;
  yieldUnit: string;
  costPerYieldUnit: number;
};

// Fields the recipes endpoints actually return (see mapRecipe and GET /:id in
// artifacts/api-server/src/routes/recipes.ts) that the generated OpenAPI
// types don't describe yet.
type RecipeExtras = {
  isFridgeProduct?: boolean;
  dietaryCategory?: "meat" | "vegetarian" | null;
  ovenTempC?: number | null;
  ovenTimeSeconds?: number | null;
  cookingLossPercent?: number;
  tags?: string[];
};

type RecipeWithExtras = Recipe & RecipeExtras;

// Per-line flags GET /api/recipes/:id returns on every ingredient and
// sub-recipe row but which are missing from the generated RecipeIngredient /
// RecipeSubRecipe types.
type RecipeLineExtras = {
  marinadeForIngredientId?: number | null;
  marinadeAddAtCooking?: boolean;
  marinadePrepAtMain?: boolean;
  includeInFillingMix?: boolean;
  quid?: boolean;
  isTopping?: boolean;
  showInPrep?: boolean;
  mixingOverage?: number;
};

type RecipeDetailWithExtras = Omit<RecipeDetail, "ingredients" | "subRecipes"> & RecipeExtras & {
  ingredients: (RecipeIngredient & RecipeLineExtras)[];
  subRecipes: (RecipeSubRecipe & RecipeLineExtras & { breakdown?: BreakdownIngredient[] | null })[];
};

function RecipeForm({
  defaultValues,
  onSubmit,
  isPending,
  isEdit,
  ingredients: initialIngredients,
  subRecipes,
  categoryDefaults,
  currentSpecialName,
  thisRecipeIsSpecial,
  onDirtyChange,
  submitRef,
  allTags,
  isDraft = false,
  panels,
  listingFields,
}: {
  /** Edit mode: the recipe is currently a draft (migration 0142). */
  isDraft?: boolean;
  /** Edit mode: the self-saving panels for each tab (QUID, Shopify…). */
  panels?: Partial<Record<EditorTabId, ReactNode>>;
  /** Edit mode: the autosaving Shopify listing description + product photo,
   *  drawn under the recipe description (components/recipe-editor/shopify-listing-fields). */
  listingFields?: ReactNode;
  defaultValues: FormValues;
  onSubmit: (data: FormValues) => void;
  isPending: boolean;
  isEdit: boolean;
  ingredients: IngredientOption[];
  subRecipes: SubRecipeOption[];
  categoryDefaults: { category: string; defaultPackagingCost: number; defaultLabourCost: number }[];
  currentSpecialName?: string | null;
  thisRecipeIsSpecial?: boolean;
  onDirtyChange?: (isDirty: boolean) => void;
  submitRef?: React.MutableRefObject<(() => void) | null>;
  allTags?: string[];
}) {
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues,
  });
  const { register, control, handleSubmit, setValue, watch, formState: { errors } } = form;
  // Unsaved changes = the form differs from what it opened with (edit then
  // undo = clean). Drives the pinned save bar and the close guard.
  const dirty = useFormDirty(watch, defaultValues, [], onDirtyChange);

  // Only admins and managers can edit per-recipe build time targets; everyone
  // else sees the field disabled. The target drives the countdown timer inside
  // the BATCH BUILT button on the building station.
  const { state: recipeFormAuthState } = useAuth();
  const canEditBuildTime =
    recipeFormAuthState.status === "authenticated" &&
    (recipeFormAuthState.user.role === "admin" || recipeFormAuthState.user.role === "manager");

  // Drafts (migration 0142): a draft can't be Core menu or the special.
  // Editing a draft with either ticked → saving puts it on the menu (said
  // plainly above the Save button). Creating: "Start as a draft" is off
  // while either is ticked.
  const wantsCore = watch("isCoreMenu") === true;
  const wantsSpecial = watch("isCurrentSpecial") === true;
  const draftTickNotice = isEdit ? draftMenuTickNotice(isDraft, { isCoreMenu: wantsCore, isCurrentSpecial: wantsSpecial }) : null;
  const createAsDraft = !isEdit && watch("startAsDraft") === true && !wantsCore && !wantsSpecial;

  // The tab bar shared with sub-recipes; a refused save opens the tab with the first error.
  const tabs = useEditorTabs(RECIPE_FIELD_TABS);
  const save = handleSubmit(onSubmit, tabs.onInvalid);
  useEffect(() => {
    if (submitRef) {
      submitRef.current = save;
    }
  }, [submitRef, save]);

  // Ingredient list + "create new ingredient" from the picker (shared with
  // the sub-recipe editor, components/recipe-editor).
  const { options: localIngredients, openQuickAdd, quickAddDialog } = useEditorIngredients<IngredientOption>(
    initialIngredients,
    created => ({ ...created, processingRatio: 1, packWeight: 0, costPerPack: 0 }),
    (index, id) => setValue(`ingredients.${index}.ingredientId`, id, { shouldDirty: true, shouldValidate: true }),
  );
  // Sub-recipe UPF % lookup for the per-row chip in the Sub Recipes section.
  const { data: formUpfSummary } = useGetUpfSummary();
  const formSubUpfById = useMemo(
    () => new Map((formUpfSummary?.subRecipes ?? []).map(s => [s.subRecipeId, s])),
    [formUpfSummary],
  );

  const watchedCategory = watch("category");
  const watchedRrp = watch("rrp");
  const watchedPackaging = watch("packagingCost");
  const watchedLabour = watch("labourCost");
  const watchedServings = watch("servings");
  const watchedIngredients = watch("ingredients");
  const watchedSubRecipes = watch("subRecipes");
  const watchedCookingLoss = watch("cookingLossPercent");
  const watchedPackSize = watch("packSize");

  // Live declared-weight calculator — runs on every keystroke so the user
  // sees portion and pack weight update like a spreadsheet as they edit
  // ingredients, sub-recipes, cooking-loss %, recipe size, or pack size.
  // Quantities are stored in the ingredient's native unit (kg or g);
  // we normalise to grams here.
  //
  // Divisor is `servings` (the recipe's "Output / Recipe Size"), NOT
  // portionsPerBatch. Ingredient quantities in the form are entered for
  // whatever amount the recipe produces — typically 1 portion. portionsPerBatch
  // is a separate production-batching number (how many portions get made in
  // one cook) and has no bearing on the per-portion weight.
  const liveWeights = useMemo(() => {
    let rawG = 0;
    for (const row of watchedIngredients ?? []) {
      if (!row) continue;
      const ing = localIngredients.find(i => i.id === Number(row.ingredientId));
      if (!ing) continue;
      const qty = Number(row.quantity) || 0;
      // @workspace/units handles litres too — this used to count 10 L as 10 g.
      rawG += toGrams(qty, ing.unit);
    }
    for (const row of watchedSubRecipes ?? []) {
      if (!row) continue;
      const sub = subRecipes.find(s => s.id === Number(row.subRecipeId));
      if (!sub) continue;
      const qty = Number(row.quantity) || 0;
      rawG += toGrams(qty, sub.yieldUnit);
    }
    const lossPct = Math.max(0, Math.min(50, Number(watchedCookingLoss ?? 3) || 0));
    const cookedG = rawG * (1 - lossPct / 100);
    const recipeServings = Math.max(0.0001, Number(watchedServings) || 1);
    const portionG = cookedG / recipeServings;
    const ps = Math.max(1, Number(watchedPackSize) || 1);
    const packG = portionG * ps;
    return { rawG, cookedG, portionG, packG, lossPct, servings: recipeServings, ps };
  }, [watchedIngredients, watchedSubRecipes, watchedCookingLoss, watchedServings, watchedPackSize, localIngredients, subRecipes]);

  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");

  const handleCategoryChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const cat = e.target.value;
    if (cat === "__add_new__") {
      setAddingCategory(true);
      return;
    }
    setValue("category", cat);
    const def = categoryDefaults.find(d => d.category.toLowerCase() === cat.toLowerCase());
    if (def) {
      setValue("packSize", (def as Record<string, unknown>).defaultPackSize as number ?? 1);
      setValue("packagingCost", def.defaultPackagingCost);
      setValue("labourCost", def.defaultLabourCost);
    }
  };

  const handleAddCategory = () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    setValue("category", trimmed);
    setAddingCategory(false);
    setNewCategoryName("");
  };


  const overhead = (Number(watchedPackaging) || 0) + (Number(watchedLabour) || 0);
  const rrp = Number(watchedRrp) || 0;

  // Lines a row can be linked to (connected pairs, marinades): any
  // ingredient already in this recipe.
  const linkableIngs = (watchedIngredients ?? [])
    .map(wi => localIngredients.find(i => i.id === Number(wi?.ingredientId)))
    .filter((i): i is IngredientOption => !!i);
  const lineDefaults = { marinadeForIngredientId: null, marinadeAddAtCooking: false, marinadePrepAtMain: false, includeInFillingMix: false, isTopping: false, showInPrep: false, mixingOverage: 0 };

  // Draft → menu: said in the pinned save bar so it's seen from any tab.
  const draftNotice = draftTickNotice ? (
    <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-xl border-2 border-amber-400/70 bg-amber-50 dark:bg-amber-950/30 px-3 py-2" data-testid="draft-menu-tick-notice">
      <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600" />
      <p className="flex-1 text-sm sm:text-base text-amber-950 dark:text-amber-100">{draftTickNotice}</p>
      <button
        type="button"
        onClick={() => {
          setValue("isCoreMenu", false, { shouldDirty: true });
          setValue("isCurrentSpecial", false, { shouldDirty: true });
        }}
        className="min-h-11 rounded-xl border border-border bg-card px-4 text-sm font-medium hover:bg-secondary/60 transition-colors"
      >
        Keep it a draft
      </button>
    </div>
  ) : undefined;

  const err = (m: unknown) => (m ? <span className="text-destructive text-sm">{String(m)}</span> : null);

  return (
    <>
      {quickAddDialog}

      {/* The same tabbed editor as sub-recipes (components/recipe-editor/editor-shell). */}
      <RecipeEditorShell
        tabs={tabs}
        errors={errors}
        fieldTabs={RECIPE_FIELD_TABS}
        onSubmit={save}
        content={{
          ingredients: {
            hint: "The lines and their costs",
            fields: <>
              {/* Declared weights — live, spreadsheet-style: every ingredient
                  + sub-recipe in grams, less cooking loss, ÷ recipe size,
                  × pack size. Shown without saving, for the label. */}
              <EditorTotals
                tiles={[
                  { label: "Total raw", value: liveWeights.rawG > 0 ? `${Math.round(liveWeights.rawG)} g` : "—", sub: "Sum of the lines" },
                  { label: "After cooking", value: liveWeights.cookedG > 0 ? `${Math.round(liveWeights.cookedG)} g` : "—", sub: `−${liveWeights.lossPct}% loss` },
                  { label: "Portion weight", value: liveWeights.portionG > 0 ? `${Math.round(liveWeights.portionG)} g` : "—", sub: liveWeights.servings === 1 ? "1 portion recipe" : `÷ ${liveWeights.servings} portions`, highlight: true },
                  { label: "Pack weight", value: liveWeights.packG > 0 ? `${Math.round(liveWeights.packG)} g` : "—", sub: `× ${liveWeights.ps} portion${liveWeights.ps !== 1 ? "s" : ""}/pack`, highlight: true },
                ]}
                footnote={<span className="inline-flex items-center gap-1"><Scale className="w-3.5 h-3.5" /> Declared weights — live, for labelling. Cooking loss and sizes are on Details.</span>}
              />
              <LinesTable
                form={form}
                productionTicks
                costLabel="per portion"
                qtyNote="cooked qty"
                totalFooter={costPerPortion => (
                  <MarginStrip
                    costPerPortion={costPerPortion}
                    packSize={watchedPackSize}
                    packagingCost={watchedPackaging}
                    labourCost={watchedLabour}
                    rrp={watchedRrp}
                    onRrpChange={v => setValue("rrp", v as unknown as number, { shouldDirty: true })}
                  />
                )}
                ingredients={{
                  name: "ingredients",
                  idField: "ingredientId",
                  options: localIngredients,
                  onQuickAdd: openQuickAdd,
                  newRow: () => ({ ingredientId: 0, quantity: 0, ...lineDefaults }),
                  lineCost: row => recipeIngredientLineCost(row?.quantity, localIngredients.find(i => i.id === Number(row?.ingredientId)), watchedServings),
                  link: {
                    word: "Linked to", addLabel: "+ Link ingredient", targets: row => linkableIngs.filter(i => i.id !== Number(row?.ingredientId)),
                    // Only a line linked to a raw meat is prepped on the Raw
                    // Meat screen, so only that can be moved (migration 0431).
                    prepAtMain: row => linkableIngs.find(i => i.id === Number(row?.marinadeForIngredientId))?.category === "raw_meat",
                  },
                }}
                subRecipes={{
                  name: "subRecipes",
                  idField: "subRecipeId",
                  options: subRecipes,
                  upfById: formSubUpfById,
                  newRow: () => ({ subRecipeId: 0, quantity: 0, ...lineDefaults }),
                  lineCost: row => recipeSubRecipeLineCost(row?.quantity, subRecipes.find(s => s.id === Number(row?.subRecipeId)), watchedServings),
                  link: { word: "Linked to", addLabel: "+ Link ingredient", targets: () => linkableIngs },
                }}
              />
            </>,
          },
          details: {
            hint: "Name, tags, sizes, price, menu",
            fields: <>
              <EditorSection title="Name and description">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <EditorField label="Product name *" className="md:col-span-2" error={err(errors.name?.message)}>
                    <input {...register("name")} className={EDITOR_INPUT} placeholder="e.g. Classic Sourdough Loaf" />
                  </EditorField>
                  <EditorField
                    label="Category"
                    hint={categoryDefaults.length > 0 && watchedCategory && categoryDefaults.find(d => d.category.toLowerCase() === watchedCategory.toLowerCase())
                      ? <span className="text-primary">Defaults applied from category preset.</span> : undefined}
                  >
                    {addingCategory ? (
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={newCategoryName}
                          onChange={e => setNewCategoryName(e.target.value)}
                          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleAddCategory(); } }}
                          placeholder="New category name…"
                          className={cn(EDITOR_INPUT, "flex-1")}
                          autoFocus
                        />
                        <button type="button" onClick={handleAddCategory} className="min-h-11 px-4 bg-primary text-primary-foreground rounded-lg text-sm font-medium">Add</button>
                        <button type="button" onClick={() => setAddingCategory(false)} className="min-h-11 px-4 border border-border rounded-lg text-sm">Cancel</button>
                      </div>
                    ) : (
                      <select
                        {...register("category")}
                        onChange={handleCategoryChange}
                        value={watchedCategory ?? ""}
                        className={EDITOR_INPUT}
                      >
                        <option value="">Select category…</option>
                        {categoryDefaults.map(d => <option key={d.category} value={d.category}>{d.category}</option>)}
                        {/* Show current value if it's not in categoryDefaults (e.g. already saved on recipe) */}
                        {watchedCategory && !categoryDefaults.find(d => d.category === watchedCategory) && (
                          <option value={watchedCategory}>{watchedCategory}</option>
                        )}
                        <option value="__add_new__">+ Add new category…</option>
                      </select>
                    )}
                  </EditorField>
                  <EditorField label="Tags" hint="Free-form labels — drives the search bar & tag filter on the recipes list.">
                    <Controller
                      control={control}
                      name="tags"
                      render={({ field }) => (
                        <TagInput
                          value={field.value ?? []}
                          onChange={(next) => field.onChange(next)}
                          suggestions={allTags ?? []}
                        />
                      )}
                    />
                  </EditorField>
                  <EditorField
                    label="Recipe description — the line under the picture"
                    className="md:col-span-2"
                    hint="A sentence or two: what's in it. Goes to the Shopify product's recipe line under its picture on the collection grid (custom.product_recipe). Saved with Save changes. (A test box also uses it as its products' description.)"
                  >
                    <textarea {...register("description")} className={cn(EDITOR_INPUT, "min-h-[64px] resize-y")} placeholder="e.g. Slow-cooked shredded beef and mushrooms in a rich red wine gravy, with extra mature cheddar." />
                  </EditorField>
                  {listingFields}
                </div>
              </EditorSection>

              <EditorSection title="Size and weight" icon={<Scale className="w-4 h-4 text-primary" />}>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <EditorField label="Output / recipe size *" error={err(errors.servings?.message)}>
                    <div className="flex gap-2">
                      <input type="number" step="0.001" {...register("servings")} className={cn(EDITOR_INPUT, "w-24")} />
                      <input {...register("servingUnit")} className={cn(EDITOR_INPUT, "flex-1 min-w-0")} placeholder="loaf, pack, slice…" />
                    </div>
                  </EditorField>
                  <EditorField label="Pack size (portions)" error={err(errors.packSize?.message)} hint="Blank for products sold by weight — the website then shows nutrition per 100 g only.">
                    <input type="number" step="1" min="1" placeholder="Blank" {...register("packSize")} className={EDITOR_INPUT} />
                  </EditorField>
                  <EditorField label="Shelf life (days)" error={err(errors.shelfLifeDays?.message)} hint="Also sets the use-by printed on its label.">
                    {/* One source of truth (2026-10-27): the label's use-by comes from here. */}
                    <input type="number" step="1" min="0" {...register("shelfLifeDays")} className={EDITOR_INPUT} placeholder="e.g. 3" />
                  </EditorField>
                  <EditorField label="Cooking loss %" hint="Weight lost during cooking (default 3%).">
                    <input type="number" step="0.5" min="0" max="50" {...register("cookingLossPercent")} className={EDITOR_INPUT} placeholder="3" />
                  </EditorField>
                </div>
              </EditorSection>

              <EditorSection title="Pack and pricing" icon={<Package className="w-4 h-4 text-primary" />}>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {([["rrp", "RRP (£)"], ["packagingCost", "Packaging cost (£/pack)"], ["labourCost", "Labour cost (£/pack)"]] as const).map(([field, label]) => (
                    <EditorField key={field} label={label}>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-base">£</span>
                        <input type="number" step="0.01" min="0" {...register(field)} className={cn(EDITOR_INPUT, "pl-7")} placeholder="0.00" />
                      </div>
                    </EditorField>
                  ))}
                </div>
                {rrp > 0 && (
                  <p className="text-sm text-muted-foreground">
                    Pack overhead (packaging + labour): <strong className="text-foreground">£{fmt(overhead)}</strong>.
                    Ingredient costs are worked out from the lines on the Ingredients tab.
                  </p>
                )}
              </EditorSection>

              <EditorSection title="On the menu">
                <div className="space-y-3">
                  <EditorTick id="isCoreMenu" register={register("isCoreMenu")} label="Core menu item" hint="Always shows in Production Fridge stock & calculator." />
                  <EditorTick
                    id="isCurrentSpecial"
                    register={register("isCurrentSpecial")}
                    label="Calzone Club Special"
                    hint={<>
                      "Calzone Club Special" Shopify orders count towards this recipe's sales total.
                      {thisRecipeIsSpecial && <span className="block text-primary font-medium">This recipe is currently the Calzone Club Special.</span>}
                      {!thisRecipeIsSpecial && currentSpecialName && <span className="block text-amber-600 dark:text-amber-400">Currently set to: <strong>{currentSpecialName}</strong>. Enabling this will replace it.</span>}
                      {!thisRecipeIsSpecial && !currentSpecialName && <span className="block">No Calzone Club Special is currently set.</span>}
                    </>}
                  />
                  <EditorTick id="isFridgeProduct" register={register("isFridgeProduct")} label="Fridge product" hint="Wrapped into the production fridge — test calzones etc.; sales appear as chilled-dispatch suggestions on Create Plan. Not for frozen / F2F / clearance lines." />
                  {!isEdit && (
                    <label
                      className={cn(
                        "flex items-start gap-3 rounded-2xl border-2 p-4 cursor-pointer transition-colors",
                        createAsDraft ? "border-amber-400/70 bg-amber-50 dark:bg-amber-950/30" : "border-border",
                        (wantsCore || wantsSpecial) && "opacity-70 cursor-not-allowed",
                      )}
                      data-testid="start-as-draft"
                    >
                      <input
                        type="checkbox"
                        {...register("startAsDraft")}
                        disabled={wantsCore || wantsSpecial}
                        checked={createAsDraft}
                        className="mt-1 w-5 h-5 rounded border-border accent-amber-500"
                      />
                      <span className="flex-1">
                        <span className="text-base font-semibold flex items-center gap-2"><FlaskConical className="w-4 h-4 text-amber-600" /> Start as a draft</span>
                        <span className="block text-sm text-muted-foreground mt-0.5">
                          {wantsCore || wantsSpecial
                            ? "Core menu and Special recipes go straight on the menu — untick them to start this as a draft."
                            : "Kept out of plans, stock and sales while you work on it. You can still cost it, check its deck and label, and trial it in a test box. Put it on the menu when it's ready."}
                        </span>
                      </span>
                    </label>
                  )}
                </div>
              </EditorSection>

              <EditorSection title="Colours">
                <RecipeColourFields
                  color={watch("color") ?? ""}
                  secondaryColor={watch("secondaryColor") ?? ""}
                  registerColor={register("color")}
                  registerSecondary={register("secondaryColor")}
                  onClearColor={() => setValue("color", "", { shouldDirty: true })}
                  onSetSecondary={(v) => setValue("secondaryColor", v, { shouldDirty: true })}
                />
              </EditorSection>

              <NotesField register={register("notes")} />
            </>,
          },
          production: {
            hint: "Batches, building, oven",
            fields: <>
              <EditorSection title="Batches and building">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <EditorField label="Portions per batch *" error={err(errors.portionsPerBatch?.message)}>
                    <input type="number" step="1" min="1" {...register("portionsPerBatch")} className={EDITOR_INPUT} />
                  </EditorField>
                  <EditorField
                    label="Target build time (minutes)"
                    error={err(errors.targetBuildMinutes?.message)}
                    hint={canEditBuildTime ? "Countdown timer inside the BATCH BUILT button. Blank = use global default." : "Admin/manager only"}
                  >
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="60"
                      {...register("targetBuildMinutes")}
                      disabled={!canEditBuildTime}
                      className={cn(EDITOR_INPUT, "disabled:opacity-60 disabled:cursor-not-allowed")}
                      placeholder="e.g. 6 (blank = use default)"
                    />
                  </EditorField>
                  <EditorField
                    label="Builder filling trim (g)"
                    error={err(errors.builderFillingDeductionGrams?.message)}
                    hint="Grams off the filling weight the builders see, per batch. Display only — prep, costing and the printed plan are unchanged."
                  >
                    <input type="number" step="1" min="0" max="500" {...register("builderFillingDeductionGrams")} className={EDITOR_INPUT} placeholder="0" />
                  </EditorField>
                  <EditorField label="Tin size">
                    <input {...register("tinSize")} className={EDITOR_INPUT} placeholder="e.g. 2lb, 4lb…" />
                  </EditorField>
                  <EditorField label="Max batches per tin" error={err(errors.maxBatchesPerTin?.message)}>
                    <input type="number" step="1" min="1" {...register("maxBatchesPerTin")} className={EDITOR_INPUT} placeholder="e.g. 4" />
                  </EditorField>
                </div>
              </EditorSection>

              <EditorSection
                title="Oven"
                description="Only for recipes that bake differently from the meat / vegetarian standard (e.g. 200°C for 6 minutes). When set, the building station shows a big amber “oven change” reminder on this recipe."
              >
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <EditorField label="Dietary category" hint="Drives the oven-defaults overlay shown on the first batch built.">
                    <select {...register("dietaryCategory")} className={EDITOR_INPUT}>
                      <option value="">— not set —</option>
                      <option value="meat">Meat</option>
                      <option value="vegetarian">Vegetarian</option>
                    </select>
                  </EditorField>
                  <EditorField label="Oven temperature override (°C)" error={err(errors.ovenTempC?.message)}>
                    <input type="number" step="1" min="50" max="450" {...register("ovenTempC")} className={EDITOR_INPUT} placeholder="blank = profile standard" />
                  </EditorField>
                  <EditorField label="Oven time override (minutes)" error={err(errors.ovenTimeMinutes?.message)}>
                    <input type="number" step="0.25" min="0.5" max="60" {...register("ovenTimeMinutes")} className={EDITOR_INPUT} placeholder="blank = profile standard" />
                  </EditorField>
                </div>
              </EditorSection>

              <EditorSection title="Method">
                <EditorField label="SOP URL">
                  <input type="url" {...register("sopUrl")} className={EDITOR_INPUT} placeholder="https://…" />
                </EditorField>
              </EditorSection>
            </>,
            panels: panels?.production,
          },
          label: {
            hint: "Deck, QUID, nutrition",
            panels: panels?.label ?? (!isEdit
              ? <AfterFirstSaveNote>The ingredient deck, QUID percentages, nutrition and pack label are worked out from the saved recipe — they appear here once it's created.</AfterFirstSaveNote>
              : undefined),
          },
          more: {
            hint: "Shopify, barcodes, archive",
            panels: panels?.more ?? (!isEdit
              ? <AfterFirstSaveNote>Shopify links, barcodes and archiving are available once the recipe is created.</AfterFirstSaveNote>
              : undefined),
          },
        }}
        save={{
          mode: isEdit ? "edit" : "create",
          dirty,
          saving: isPending,
          label: isEdit ? (draftTickNotice ? "Save and put on the menu" : "Save changes") : createAsDraft ? "Create draft" : "Create recipe",
          onSave: () => { void save(); },
          notice: draftNotice,
        }}
      />
    </>
  );
}

interface ShopifyVariantOption {
  variantId: string;
  productTitle: string;
  variantTitle: string | null;
  display: string;
}

interface ShopifyMapping {
  id?: number;
  shopify_variant_id: string;
  shopify_product_title: string | null;
  shopify_variant_title: string | null;
  wonky_variant_id: string | null;
  wonky_product_title: string | null;
  wonky_variant_title: string | null;
}

function EditRecipeDialog({
  id, open, onOpenChange, ingredients, subRecipes, categoryDefaults, allTags, onArchive, onMoveToDraft,
}: {
  id: number; open: boolean; onOpenChange: (v: boolean) => void;
  ingredients: IngredientOption[];
  subRecipes: SubRecipeOption[];
  categoryDefaults: { category: string; defaultPackagingCost: number; defaultLabourCost: number }[];
  allTags?: string[];
  onArchive?: (recipe: { id: number; name: string }) => void;
  onMoveToDraft?: (recipe: { id: number; name: string }) => void;
}) {
  const { state: authState } = useAuth();
  const canEditShopify = authState.status === "authenticated" &&
    (authState.user.role === "admin" || authState.user.role === "manager");

  const queryClient = useQueryClient();
  const { data: detailData, isLoading, isFetching } = useGetRecipe(id, { query: { queryKey: getGetRecipeQueryKey(id), enabled: open } });
  // The detail endpoint returns more fields than the generated OpenAPI type
  // describes — widen once here (see RecipeDetailWithExtras).
  const detail = detailData as RecipeDetailWithExtras | undefined;
  const { data: allRecipes } = useListRecipes({ query: { queryKey: getListRecipesQueryKey(), enabled: open } });
  const { updateRecipe } = useAppMutations();

  const [formIsDirty, setFormIsDirty] = useState(false);
  const submitRef = useRef<(() => void) | null>(null);

  // Shopify link state — multiple variants per recipe
  const [shopifyMappings, setShopifyMappings] = useState<ShopifyMapping[]>([]);
  const [shopifyVariants, setShopifyVariants] = useState<ShopifyVariantOption[]>([]);
  const [shopifyLoading, setShopifyLoading] = useState(false);
  const [shopifyProductsLoading, setShopifyProductsLoading] = useState(false);
  const [shopifySaving, setShopifySaving] = useState(false);
  const [shopifySearch, setShopifySearch] = useState("");
  const [selectedVariant, setSelectedVariant] = useState<ShopifyVariantOption | null>(null);
  const [shopifyError, setShopifyError] = useState<string | null>(null);
  const [shopifyAdding, setShopifyAdding] = useState(false);
  const [shopifyEditing, setShopifyEditing] = useState(false);

  // Current mappings (now returns array). Also re-run after "Create Shopify
  // product" links the new 2 Pack to this recipe.
  const loadShopifyMappings = useCallback(() => {
    setShopifyLoading(true);
    fetch(`/api/recipes/${id}/shopify-mapping`, { credentials: "include" })
      .then(r => r.ok ? r.json() : [])
      .then((data: ShopifyMapping[] | ShopifyMapping | null) => {
        // Handle both array (new) and single object (legacy) responses
        if (Array.isArray(data)) setShopifyMappings(data);
        else if (data) setShopifyMappings([data]);
        else setShopifyMappings([]);
      })
      .catch(() => setShopifyMappings([]))
      .finally(() => setShopifyLoading(false));
  }, [id]);

  useEffect(() => {
    if (!open) return;
    loadShopifyMappings();

    // Load Shopify products for picker
    setShopifyProductsLoading(true);
    fetch("/api/shopify/products", { credentials: "include" })
      .then(r => r.ok ? r.json() : [])
      .then((products: Array<{ id: number; title: string; variants: Array<{ id: number; title: string; sku: string }> }>) => {
        const opts: ShopifyVariantOption[] = [];
        for (const p of products) {
          for (const v of p.variants) {
            const hasMultipleVariants = p.variants.length > 1;
            const variantTitle = hasMultipleVariants && v.title !== "Default Title" ? v.title : null;
            opts.push({
              variantId: String(v.id),
              productTitle: p.title,
              variantTitle,
              display: variantTitle ? `${p.title} – ${variantTitle}` : p.title,
            });
          }
        }
        setShopifyVariants(opts);
      })
      .catch(() => {})
      .finally(() => setShopifyProductsLoading(false));
  }, [open, id, loadShopifyMappings]);

  async function addShopifyMapping() {
    if (!selectedVariant) return;
    setShopifySaving(true);
    setShopifyError(null);
    try {
      const res = await fetch(`/api/recipes/${id}/shopify-mapping`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopifyVariantId: selectedVariant.variantId,
          shopifyProductTitle: selectedVariant.productTitle,
          shopifyVariantTitle: selectedVariant.variantTitle,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed to save");
      const saved = await res.json() as ShopifyMapping[];
      setShopifyMappings(Array.isArray(saved) ? saved : [saved]);
      setSelectedVariant(null);
      setShopifySearch("");
      setShopifyAdding(false);
    } catch (err) {
      setShopifyError(err instanceof Error ? err.message : "Failed to save mapping");
    } finally {
      setShopifySaving(false);
    }
  }

  async function removeShopifyVariant(variantId: string) {
    setShopifySaving(true);
    setShopifyError(null);
    try {
      await fetch(`/api/recipes/${id}/shopify-mapping/${variantId}`, { method: "DELETE", credentials: "include" });
      setShopifyMappings(prev => prev.filter(m => m.shopify_variant_id !== variantId));
    } catch (err) {
      setShopifyError(err instanceof Error ? err.message : "Failed to remove mapping");
    } finally {
      setShopifySaving(false);
    }
  }

  const specialRecipe = allRecipes?.find((r) => r.isCurrentSpecial);
  const currentSpecialName = specialRecipe ? specialRecipe.name : null;
  const thisRecipeIsSpecial = detail?.isCurrentSpecial ?? false;

  // Closing (after the unsaved-changes question, if any — EditorDialog).
  function handleClose() {
    setShopifyEditing(false);
    setFormIsDirty(false);
    onOpenChange(false);
  }

  if (!open) return null;

  const defaultValues: FormValues = detail
    ? {
        name: detail.name,
        category: detail.category ?? "",
        description: detail.description ?? "",
        servings: Number(detail.servings),
        servingUnit: detail.servingUnit,
        notes: detail.notes ?? "",
        packSize: (detail as { packSizeSet?: boolean }).packSizeSet === false ? null : Number(detail.packSize) || 1,
        rrp: Number(detail.rrp) || 0,
        packagingCost: Number(detail.packagingCost) || 0,
        labourCost: Number(detail.labourCost) || 0,
        portionsPerBatch: Number(detail.portionsPerBatch) || 10,
        targetBuildMinutes: detail.targetBuildSeconds != null
          ? Math.round((Number(detail.targetBuildSeconds) / 60) * 10) / 10
          : null,
        shelfLifeDays: detail.shelfLifeDays != null ? Number(detail.shelfLifeDays) : undefined,
        tinSize: detail.tinSize ?? "",
        maxBatchesPerTin: detail.maxBatchesPerTin != null ? Number(detail.maxBatchesPerTin) : null,
        sopUrl: detail.sopUrl ?? "",
        isCoreMenu: detail.isCoreMenu ?? false,
        isCurrentSpecial: detail.isCurrentSpecial ?? false,
        isFridgeProduct: detail.isFridgeProduct === true,
        color: detail.color ?? "",
        secondaryColor: (detail as { secondaryColor?: string | null }).secondaryColor ?? "",
        cookingLossPercent: detail.cookingLossPercent != null ? Number(detail.cookingLossPercent) : 3,
        builderFillingDeductionGrams: Number(detail.builderFillingDeductionGrams ?? 0),
        dietaryCategory: detail.dietaryCategory ?? null,
        ovenTempC: detail.ovenTempC ?? null,
        ovenTimeMinutes: detail.ovenTimeSeconds != null ? Number(detail.ovenTimeSeconds) / 60 : null,
        tags: Array.isArray(detail.tags) ? detail.tags : [],
        ingredients: (detail.ingredients ?? []).map(i => ({ ingredientId: i.ingredientId, quantity: Number(i.quantity), marinadeForIngredientId: i.marinadeForIngredientId ?? null, marinadeAddAtCooking: i.marinadeAddAtCooking === true, marinadePrepAtMain: i.marinadePrepAtMain === true, includeInFillingMix: i.includeInFillingMix ?? false, isTopping: i.isTopping === true, quid: i.quid === true, showInPrep: i.showInPrep === true, mixingOverage: Number(i.mixingOverage ?? 0) })),
        subRecipes: (detail.subRecipes ?? []).map(s => ({ subRecipeId: s.subRecipeId, quantity: Number(s.quantity), marinadeForIngredientId: s.marinadeForIngredientId ?? null, marinadeAddAtCooking: s.marinadeAddAtCooking === true, includeInFillingMix: s.includeInFillingMix ?? false, isTopping: s.isTopping === true, quid: s.quid === true, showInPrep: s.showInPrep === true, mixingOverage: Number(s.mixingOverage ?? 0) })),
      }
    : { name: "", category: "", description: "", servings: 1, servingUnit: "portion", notes: "", packSize: 1, rrp: 0, packagingCost: 0, labourCost: 0, portionsPerBatch: 10, targetBuildMinutes: null, shelfLifeDays: undefined, tinSize: "", maxBatchesPerTin: null, sopUrl: "", isCoreMenu: false, isCurrentSpecial: false, isFridgeProduct: false, color: "", secondaryColor: "", cookingLossPercent: 3, builderFillingDeductionGrams: 0, dietaryCategory: null, ovenTempC: null, ovenTimeMinutes: null, tags: [], ingredients: [], subRecipes: [] };

  return (
    <EditorDialog fullHeight
      open={open}
      onClose={handleClose}
      dirty={formIsDirty}
      onSaveRequest={() => submitRef.current?.()}
      entityLabel="recipe"
      title={
        <>
          {/* Named, like the sub-recipe editor's title. */}
          {detail ? `Edit Recipe · ${detail.name}` : "Edit Recipe"}
          {isDraftRecipe(detail as ArchiveFields | undefined) && <RecipeDraftBadge className="text-sm font-sans" />}
          {(detail as ArchiveFields | undefined)?.archivedAt && (
            <span className="text-sm font-sans font-medium rounded-full bg-secondary text-muted-foreground px-3 py-1">
              {archivedLabel((detail as ArchiveFields).archivedAt, (detail as ArchiveFields).archivedByName)}
            </span>
          )}
        </>
      }
    >
          {(isLoading || isFetching) ? (
            <div className="py-12 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
          ) : (
              <RecipeForm
                key={`${id}-${detail?.ingredients?.length}`}
                defaultValues={defaultValues}
                isEdit
                isPending={updateRecipe.isPending}
                ingredients={ingredients}
                subRecipes={subRecipes}
                categoryDefaults={categoryDefaults}
                currentSpecialName={currentSpecialName}
                thisRecipeIsSpecial={thisRecipeIsSpecial}
                onDirtyChange={setFormIsDirty}
                submitRef={submitRef}
                allTags={allTags}
                isDraft={isDraftRecipe(detail as ArchiveFields | undefined)}
                listingFields={<ShopifyListingFields recipeId={id} canEdit={canEditShopify} />}
                onSubmit={(data) => {
                  // isFridgeProduct rides its own endpoint; a draft with Core
                  // menu / Special ticked is published (lib/recipe-editor-payload).
                  const { body, isFridgeProduct } = buildRecipeUpdatePayload(data, { isDraft: isDraftRecipe(detail as ArchiveFields | undefined) });
                  const payload = body as unknown as typeof data;
                  const fridgeWrite = fetch(`/api/recipes/${id}/fridge-product`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({ isFridgeProduct }),
                  }).catch(() => {});
                  updateRecipe.mutate({ id, data: payload }, { onSuccess: () => { fridgeWrite.finally(() => { queryClient.invalidateQueries({ queryKey: [`/api/recipes/${id}`] }); queryClient.invalidateQueries({ queryKey: ["/api/recipes"] }); queryClient.invalidateQueries({ queryKey: recipeQuidKey(id) }); }); onOpenChange(false); } });
                }}
                // The self-saving panels, each on its tab (components/recipe-editor/editor-shell).
                panels={{
                  production: <>
              {/* Production route (skip ovens, freezer, Shopify on wrap, KPIs, capacity) */}
              <RecipeProductionRoutePanel recipeId={id} portionsPerBatch={detail?.portionsPerBatch} packSize={(detail as { packSize?: number | string } | undefined)?.packSize} />
                  </>,
                  label: <>
              {/* Percentages on the label — automatic QUID, its own autosave */}
              <RecipeQuidPanel recipeId={id} />
              {/* Live ingredient deck — reflects the currently SAVED recipe.
                  Unsaved ingredient edits show after you Save and reopen. */}
              <div className="mt-4 border-t border-border pt-4">
                <div className="flex items-center gap-2 mb-1">
                  <ClipboardList className="w-4 h-4 text-[#7cb342]" />
                  <h4 className="text-sm font-semibold">Ingredient Deck</h4>
                </div>
                <p className="text-xs text-muted-foreground mb-2">Generated from the saved recipe. Save and reopen to see edits reflected.</p>
                <RecipeIngredientDeckPanel id={id} active={open && !isLoading && !isFetching} refreshKey={detail?.ingredients?.length} />
                <RecipeLabelLink recipeId={id} active={open && !isLoading && !isFetching} />
              </div>
              <RecipeNutritionSection id={id} active={open && !isLoading && !isFetching} refreshKey={JSON.stringify([detail?.ingredients?.map(i => [i.ingredientId, i.quantity]), detail?.subRecipes?.map(r => [r.subRecipeId, r.quantity]), detail?.servings, detail?.packSize])} />
                  </>,
                  more: <>
              {/* "Create Shopify product" — preview, then a draft in Shopify linked to this recipe */}
              <CreateShopifyProductCard recipeId={id} canEdit={canEditShopify} unsavedChanges={formIsDirty} onLinked={loadShopifyMappings} />
              {/* Shopify's cost per item from the recipe (1 Dec 2026). */}
              <ShopifyCostCard recipeId={id} canEdit={canEditShopify} />
              {/* Shopify Inventory Link */}
              <div className="mt-4 border-t border-border pt-4">
                <div className="flex items-center gap-2 mb-3">
                  <svg className="w-4 h-4 text-[#96bf48]" viewBox="0 0 24 24" fill="currentColor"><path d="M20.924 7.625a1.523 1.523 0 0 0-1.238-1.044l-1.822-.187-.88-2.062A1.5 1.5 0 0 0 15.6 3.5H8.4a1.5 1.5 0 0 0-1.384.832l-.88 2.062-1.822.187A1.523 1.523 0 0 0 3.076 7.625L2 17.5A1.5 1.5 0 0 0 3.5 19h17a1.5 1.5 0 0 0 1.5-1.5zM12 16a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm0-6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg>
                  <h4 className="text-sm font-semibold">Shopify Inventory Link</h4>
                  {shopifyLoading && <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />}
                </div>

                {/* Mapped variants list */}
                {shopifyMappings.length > 0 && (
                  <div className="space-y-1.5">
                    {shopifyMappings.map(m => (
                      <div key={m.shopify_variant_id} className="flex items-center gap-2 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg px-3 py-2">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">
                            {m.shopify_product_title ?? "Shopify product"}
                            {m.shopify_variant_title && (
                              <span className="text-emerald-700 dark:text-emerald-300 font-normal"> – {m.shopify_variant_title}</span>
                            )}
                          </p>
                        </div>
                        {canEditShopify && (
                          <button
                            type="button"
                            onClick={() => removeShopifyVariant(m.shopify_variant_id)}
                            disabled={shopifySaving}
                            className="text-xs text-destructive hover:text-destructive/80 flex-shrink-0 disabled:opacity-50"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Add variant picker */}
                {canEditShopify && (
                  shopifyAdding ? (
                    <div className="space-y-2 mt-2">
                      {shopifyProductsLoading ? (
                        <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
                          <Loader2 className="w-3 h-3 animate-spin" /> Loading Shopify products…
                        </div>
                      ) : (
                        <>
                          <div className="relative">
                            <input
                              type="text"
                              placeholder="Search Shopify products…"
                              value={shopifySearch}
                              onChange={e => setShopifySearch(e.target.value)}
                              className="w-full px-3 py-2 text-sm bg-background border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/30"
                              autoFocus
                            />
                            {shopifySearch && (
                              <div className="absolute top-full left-0 right-0 z-10 bg-card border border-border rounded-lg shadow-lg mt-1 max-h-48 overflow-y-auto">
                                {shopifyVariants
                                  .filter(v => v.display.toLowerCase().includes(shopifySearch.toLowerCase()))
                                  .filter(v => !shopifyMappings.some(m => m.shopify_variant_id === v.variantId))
                                  .slice(0, 20)
                                  .map(v => (
                                    <button
                                      key={v.variantId}
                                      type="button"
                                      onClick={() => { setSelectedVariant(v); setShopifySearch(""); }}
                                      className="w-full text-left px-3 py-2 text-sm hover:bg-secondary/50 transition-colors"
                                    >
                                      {v.display}
                                    </button>
                                  ))}
                              </div>
                            )}
                          </div>
                          {selectedVariant && (
                            <div className="flex items-center gap-2 p-2 bg-secondary/30 rounded-lg text-sm">
                              <span className="flex-1 font-medium truncate">{selectedVariant.display}</span>
                              <button type="button" onClick={() => setSelectedVariant(null)} className="text-muted-foreground hover:text-foreground">
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={addShopifyMapping}
                              disabled={!selectedVariant || shopifySaving}
                              className="flex-1 py-1.5 px-3 rounded-lg bg-[#96bf48] text-white text-xs font-medium hover:bg-[#7da33c] transition-colors disabled:opacity-40 flex items-center justify-center gap-1"
                            >
                              {shopifySaving ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                              Add
                            </button>
                            <button
                              type="button"
                              onClick={() => { setShopifyAdding(false); setSelectedVariant(null); setShopifySearch(""); }}
                              className="py-1.5 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground transition-colors"
                            >
                              Cancel
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShopifyAdding(true)}
                      className="mt-2 text-xs text-[#96bf48] hover:text-[#7da33c] font-medium transition-colors"
                    >
                      + Add Shopify variant
                    </button>
                  )
                )}

                {shopifyMappings.length === 0 && !canEditShopify && !shopifyAdding && (
                  <p className="text-xs text-muted-foreground italic">No Shopify products linked.</p>
                )}
                {shopifyError && <p className="text-xs text-destructive mt-1">{shopifyError}</p>}
              </div>
              {/* F2F (frozen) product: link or create it here too (25 Nov 2026). */}
              {open && <RecipeF2fSection recipeId={id} recipeName={detail?.name ?? ""} canEdit={canEditShopify} />}
              {/* Barcodes per linked listing — components/barcodes. */}
              <RecipeBarcodes recipeId={id} active={open} canEdit={canEditShopify} />
              {canEditShopify && detail && (
                <RecipeArchiveFooter
                  recipe={{ id, name: detail.name, archivedAt: (detail as ArchiveFields).archivedAt ?? null, archivedByName: (detail as ArchiveFields).archivedByName ?? null, isDraft: (detail as ArchiveFields).isDraft === true }}
                  onArchive={() => onArchive?.({ id, name: detail.name })}
                  onMoveToDraft={onMoveToDraft ? () => onMoveToDraft({ id, name: detail.name }) : undefined}
                />
              )}
                  </>,
                }}
              />
          )}
    </EditorDialog>
  );
}

// ── Cost Breakdown Dialog ─────────────────────────────────────────────────────

type BreakdownIngredient = {
  ingredientId?: number | null;
  ingredientName: string | null;
  unit: string | null;
  quantity: number;
  costPerUnit: number;
  allocatedCostBatch: number;
  allocatedCostPortion: number;
};

type BreakdownSubRecipe = {
  subRecipeId: number | null;
  subRecipeName: string | null;
  quantity: number;
  unit: string | null;
  subYield: number;
  subCostPerUnit: number;
  lineCostPortion: number;
  breakdown: BreakdownIngredient[];
};

type BreakdownRawIngredient = {
  ingredientId?: number | null;
  ingredientName: string | null;
  unit: string | null;
  quantity: number;
  rawQuantity: number;
  processingRatio: number;
  costPerUnit: number;
  lineCostPortion: number;
};

/** ingredientId → {novaClass, novaMarkers} lookup used to put UPF chips on
 *  breakdown rows. Built from the already-cached ingredients list. */
type NovaLookup = Map<number, { novaClass: number | null; novaMarkers: string[] }>;

function SubRecipeBreakdownRow({ sub, servingUnit, novaById, subUpf }: {
  sub: BreakdownSubRecipe;
  servingUnit: string;
  novaById?: NovaLookup;
  subUpf?: { upfPercent?: number | null; upfIngredients: { name: string }[]; unclassifiedIngredients: string[] };
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className="bg-accent/5 border-t border-border/40">
        <td className="pl-4 pr-2 py-2.5">
          <span className="inline-flex items-center gap-1.5">
            <button
              onClick={() => setOpen(v => !v)}
              className="flex items-center gap-1.5 font-medium text-accent hover:text-accent/80 transition-colors text-sm"
            >
              {open ? <ChevronDown className="w-3.5 h-3.5 flex-shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 flex-shrink-0" />}
              {sub.subRecipeName ?? "—"}
            </button>
            {subUpf != null && (subUpf.upfPercent ?? 0) > 0 && (
              <UpfPercentPill
                percent={subUpf.upfPercent}
                unclassifiedCount={subUpf.unclassifiedIngredients.length}
                upfNames={subUpf.upfIngredients.map(u => u.name)}
              />
            )}
          </span>
        </td>
        <td className="px-2 py-2.5 text-xs text-muted-foreground text-right">
          {fmtQty(sub.quantity, sub.unit)}
        </td>
        <td className="px-2 py-2.5 text-xs text-muted-foreground text-right">
          £{fmt(sub.subCostPerUnit)}/{sub.unit}
        </td>
        <td className="px-2 py-2.5 text-right font-semibold text-sm">
          £{fmt(sub.lineCostPortion)}
          <span className="text-xs font-normal text-muted-foreground">/{servingUnit}</span>
        </td>
      </tr>
      {open && sub.breakdown.map((b, i) => (
        <tr key={i} className="bg-accent/5">
          <td className="pl-10 pr-2 py-1.5 text-xs text-muted-foreground flex items-center gap-1">
            <span className="text-accent/40 mr-1">└</span>{b.ingredientName ?? "—"}
            {b.ingredientId != null && (
              <UpfChip
                novaClass={novaById?.get(b.ingredientId)?.novaClass}
                markers={novaById?.get(b.ingredientId)?.novaMarkers}
                className="ml-1"
              />
            )}
          </td>
          <td className="px-2 py-1.5 text-xs text-muted-foreground text-right">
            {fmtQty(b.quantity, b.unit)}
          </td>
          <td className="px-2 py-1.5 text-xs text-muted-foreground text-right">
            £{fmt(b.costPerUnit)}/{b.unit}
          </td>
          <td className="px-2 py-1.5 text-right text-xs text-muted-foreground">
            £{fmt(b.allocatedCostPortion)}
            <span className="text-muted-foreground/60">/{servingUnit}</span>
          </td>
        </tr>
      ))}
    </>
  );
}

function RecipeCostBreakdownDialog({ id, open, onOpenChange }: { id: number; open: boolean; onOpenChange: (v: boolean) => void }) {
  const { data: detailData, isLoading } = useGetRecipe(id, { query: { queryKey: getGetRecipeQueryKey(id), enabled: open } });
  // Widen to the shape the endpoint actually returns (typed breakdown rows).
  const detail = detailData as RecipeDetailWithExtras | undefined;
  const { data: allIngredients } = useListIngredients({ query: { queryKey: getListIngredientsQueryKey(), enabled: open } });
  const { data: upfSummary } = useGetUpfSummary({ query: { queryKey: getGetUpfSummaryQueryKey(), enabled: open } });

  const novaById: NovaLookup = useMemo(
    () => new Map((allIngredients ?? []).map(i => [i.id, { novaClass: i.novaClass ?? null, novaMarkers: i.novaMarkers ?? [] }])),
    [allIngredients],
  );
  const subUpfById = useMemo(
    () => new Map((upfSummary?.subRecipes ?? []).map(s => [s.subRecipeId, s])),
    [upfSummary],
  );
  const recipeUpf = upfSummary?.recipes.find(r => r.recipeId === id);

  const servings = Number(detail?.servings ?? 1);
  const servingUnit = detail?.servingUnit ?? "portion";
  const rawIngredients: BreakdownRawIngredient[] = (detail?.ingredients ?? []).map(i => ({
    ingredientId: (i as { ingredientId?: number }).ingredientId ?? null,
    ingredientName: i.ingredientName,
    unit: i.unit,
    quantity: i.quantity,
    rawQuantity: i.rawQuantity ?? i.quantity,
    processingRatio: i.processingRatio ?? 1,
    costPerUnit: i.costPerUnit ?? 0,
    lineCostPortion: i.lineCostPortion ?? 0,
  }));
  const subRecipes: BreakdownSubRecipe[] = (detail?.subRecipes ?? []).map(s => ({
    subRecipeId: s.subRecipeId,
    subRecipeName: s.subRecipeName,
    quantity: s.quantity,
    unit: s.unit,
    subYield: s.subYield ?? 0,
    subCostPerUnit: s.subCostPerUnit ?? 0,
    lineCostPortion: s.lineCostPortion ?? 0,
    breakdown: s.breakdown ?? [],
  }));

  const totalRaw = rawIngredients.reduce((a, r) => a + r.lineCostPortion, 0);
  const totalSub = subRecipes.reduce((a, s) => a + s.lineCostPortion, 0);
  const totalPerPortion = totalRaw + totalSub;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[680px] bg-card border-border rounded-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display text-xl flex items-center gap-2">
            <BarChart2 className="w-5 h-5 text-primary" />
            Cost Breakdown — {detail?.name ?? "…"}
          </DialogTitle>
          {detail && (
            <p className="text-sm text-muted-foreground mt-0.5 flex items-center gap-2 flex-wrap">
              <span>Batch: {servings} {servingUnit} · All costs shown per {servingUnit}</span>
              {recipeUpf && (
                <UpfPercentPill
                  percent={recipeUpf.upfPercent}
                  unclassifiedCount={recipeUpf.unclassifiedIngredients.length}
                  upfNames={recipeUpf.upfIngredients.map(u => u.name)}
                />
              )}
            </p>
          )}
        </DialogHeader>

        {isLoading ? (
          <div className="py-12 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-4 mt-2">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-secondary/40 text-xs text-muted-foreground">
                  <th className="px-4 py-2 text-left font-medium">Ingredient / Prep item</th>
                  <th className="px-2 py-2 text-right font-medium">Cooked qty</th>
                  <th className="px-2 py-2 text-right font-medium">Cost / unit</th>
                  <th className="px-2 py-2 text-right font-medium">Per {servingUnit}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/30">
                {/* Ingredients */}
                {rawIngredients.map((r, i) => (
                  <tr key={i} className="hover:bg-secondary/10">
                    <td className="pl-4 pr-2 py-2.5 font-medium text-sm">
                      <span className="inline-flex items-center gap-1.5">
                        {r.ingredientName ?? "—"}
                        {r.ingredientId != null && (
                          <UpfChip
                            novaClass={novaById.get(r.ingredientId)?.novaClass}
                            markers={novaById.get(r.ingredientId)?.novaMarkers}
                          />
                        )}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 text-right">
                      <span className="text-xs text-muted-foreground">{fmtQty(r.quantity, r.unit)}</span>
                      {r.processingRatio < 1 && (
                        <span className="block text-xs text-muted-foreground/60">{fmtQty(r.rawQuantity, r.unit)} raw</span>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-xs text-muted-foreground text-right">£{fmt(r.costPerUnit)}/{r.unit}</td>
                    <td className="px-2 py-2.5 text-right font-semibold">
                      £{fmt(r.lineCostPortion)}
                      <span className="text-xs font-normal text-muted-foreground">/{servingUnit}</span>
                    </td>
                  </tr>
                ))}

                {/* Sub-recipes */}
                {subRecipes.map((s, i) => (
                  <SubRecipeBreakdownRow
                    key={i}
                    sub={s}
                    servingUnit={servingUnit}
                    novaById={novaById}
                    subUpf={s.subRecipeId != null ? subUpfById.get(s.subRecipeId) : undefined}
                  />
                ))}

                {/* Total row */}
                <tr className="border-t-2 border-border bg-secondary/20">
                  <td colSpan={3} className="px-4 py-3 font-bold">Raw material cost</td>
                  <td className="px-2 py-3 text-right font-bold text-primary">
                    £{fmt(totalPerPortion)}/{servingUnit}
                  </td>
                </tr>

                {/* Packaging + labour if set */}
                {(Number(detail?.packagingCost) > 0 || Number(detail?.labourCost) > 0) && <>
                  {Number(detail?.packagingCost) > 0 && (
                    <tr className="bg-secondary/10">
                      <td colSpan={3} className="px-4 py-2 text-sm text-muted-foreground flex items-center gap-2">
                        <Package className="w-3.5 h-3.5 inline mr-1" /> Packaging (per pack of {detail?.packSize} {servingUnit})
                      </td>
                      <td className="px-2 py-2 text-right text-sm">£{fmt(Number(detail?.packagingCost))}/pack</td>
                    </tr>
                  )}
                  {Number(detail?.labourCost) > 0 && (
                    <tr className="bg-secondary/10">
                      <td colSpan={3} className="px-4 py-2 text-sm text-muted-foreground">
                        <Wrench className="w-3.5 h-3.5 inline mr-1" /> Labour (per pack)
                      </td>
                      <td className="px-2 py-2 text-right text-sm">£{fmt(Number(detail?.labourCost))}/pack</td>
                    </tr>
                  )}
                  <tr className="bg-secondary/20">
                    <td colSpan={3} className="px-4 py-2.5 font-bold text-sm">Total pack cost</td>
                    <td className="px-2 py-2.5 text-right font-bold">£{fmt(Number(detail?.totalPackCost))}/pack</td>
                  </tr>
                  {Number(detail?.rrp) > 0 && (
                    <tr className="bg-secondary/10">
                      <td colSpan={3} className="px-4 py-2 text-sm font-medium">
                        Gross margin at £{fmt(Number(detail?.rrp))} RRP
                      </td>
                      <td className="px-2 py-2 text-right">
                        <MarginBadge margin={detail?.grossMargin} />
                      </td>
                    </tr>
                  )}
                </>}
              </tbody>
            </table>

            {/* Live ingredient deck — what's in it, as it appears on the label */}
            <div className="border-t border-border pt-4">
              <div className="flex items-center gap-2 mb-1">
                <ClipboardList className="w-4 h-4 text-[#7cb342]" />
                <h4 className="text-sm font-semibold">Ingredient Deck</h4>
              </div>
              <RecipeIngredientDeckPanel id={id} active={open && !isLoading} />
              <RecipeLabelLink recipeId={id} active={open && !isLoading} />
            </div>
            <RecipeNutritionSection id={id} active={open && !isLoading} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Recipe Card & List ────────────────────────────────────────────────────────

type RecipeItem = {
  id: number; name: string; description?: string | null; category?: string | null;
  servings: number; servingUnit: string;
  packSize: number; rrp: number; packagingCost: number; labourCost: number;
  portionsPerBatch: number;
  rawMaterialCostPerBatch: number; costPerPortion: number; packIngredientCost: number;
  totalPackCost: number; grossMargin: number | null;
  isCoreMenu?: boolean;
  /** Label's declared pack weight and total pack cost per kg (GET /recipes). */
  declaredPackWeightG?: number | null; costPerKg?: number | null;
};

interface NutritionalsData {
  totalRawWeightG: number;
  cookingLossPercent: number;
  cookedWeightG: number;
  portionsPerBatch: number;
  servings: number;
  /** Pack size blank (sold by weight): per 100 g only — the portion and
   *  pack weights and the per-portion column come back null. */
  per100gOnly?: boolean;
  portionWeightG: number | null;
  packSize: number;
  declaredPackWeightG: number | null;
  per100g: Record<string, number | null>;
  perPortion: Record<string, number | null> | null;
  completeness: {
    totalIngredients: number;
    missingNutritionals: string[];
    missingDeclarations: string[];
    missingDeclarationDetail?: { ingredientId: number; name: string }[];
    isComplete: boolean;
  };
}

interface DeckData {
  ingredients: { ingredientId: number; name: string; declaration: string; percentage: number; allergens: string[] }[];
  deckText: string;
  allergens: string[];
  mayContainStatement: string | null;
  missingDeclarations: string[];
  missingDeclarationDetail?: { ingredientId: number; name: string }[];
  unwrappedDeclarations?: string[];
  declarationIssues?: DeclarationIssue[];
  isComplete: boolean;
}

const BASE_URL = import.meta.env.BASE_URL.replace(/\/$/, "");

/** The recipe's nutrition panel — weights, per 100g / per portion table and
 *  completeness warning. Shown in the beaker pop-up, the cost breakdown and
 *  at the foot of Edit Recipe, like an ingredient's own nutrition (Graeme,
 *  2026-10-01: "I can't see nutritional values for my top-level recipes").
 *  Reflects the SAVED recipe; refreshKey refetches after a save. */
function RecipeNutritionPanel({ id, active = true, refreshKey }: { id: number; active?: boolean; refreshKey?: number | string }) {
  const { data, isLoading, error } = useQuery<NutritionalsData>({
    queryKey: ["recipe-nutritionals", id, refreshKey ?? null],
    queryFn: async () => {
      const r = await fetch(`${BASE_URL}/api/recipes/${id}/nutritionals`, { credentials: "include" });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error ?? "Couldn't work out the nutrition");
      return d;
    },
    enabled: active,
    staleTime: 30_000,
  });

  const nutrientLabels: Record<string, string> = {
    energyKj: "Energy (kJ)", energyKcal: "Energy (kcal)", fat: "Fat", saturates: "  of which saturates",
    carbohydrate: "Carbohydrate", sugars: "  of which sugars", protein: "Protein", fibre: "Fibre", salt: "Salt",
  };

  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-destructive text-sm py-4">{error instanceof Error ? error.message : String(error)}</p>;
  if (!data) return null;
  const perPortion = data.perPortion;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
        <div className="bg-secondary/30 rounded-lg p-3 text-center">
          <p className="text-xs text-muted-foreground">Raw Weight</p>
          <p className="font-bold">{data.totalRawWeightG}g</p>
        </div>
        <div className="bg-secondary/30 rounded-lg p-3 text-center">
          <p className="text-xs text-muted-foreground">Cooked Weight</p>
          <p className="font-bold">{data.cookedWeightG}g</p>
          <p className="text-[10px] text-muted-foreground">(-{data.cookingLossPercent}% loss)</p>
        </div>
        {perPortion && data.portionWeightG != null ? <>
        <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200/60 dark:border-emerald-800/40 rounded-lg p-3 text-center">
          <p className="text-xs text-emerald-800 dark:text-emerald-300">Portion Weight</p>
          <p className="font-bold text-emerald-900 dark:text-emerald-100">{data.portionWeightG}g</p>
          <p className="text-[10px] text-emerald-700/70 dark:text-emerald-400/70">{data.servings === 1 ? "1 portion recipe" : `÷ ${data.servings} portions`}</p>
        </div>
        <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200/60 dark:border-emerald-800/40 rounded-lg p-3 text-center">
          <p className="text-xs text-emerald-800 dark:text-emerald-300">Pack Weight</p>
          <p className="font-bold text-emerald-900 dark:text-emerald-100">{data.declaredPackWeightG}g</p>
          <p className="text-[10px] text-emerald-700/70 dark:text-emerald-400/70">× {data.packSize} portion{data.packSize !== 1 ? "s" : ""}/pack</p>
        </div>
        </> : (
          <div className="col-span-2 bg-secondary/30 rounded-lg p-3 text-sm text-muted-foreground flex items-center">
            No pack size set (sold by weight), so nutrition is per 100 g only — on the website too.
          </div>
        )}
      </div>

      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className="text-left py-1.5 font-semibold">Nutrient</th>
            <th className="text-right py-1.5 font-semibold">Per 100g</th>
            {perPortion && <th className="text-right py-1.5 font-semibold">Per portion ({data.portionWeightG}g)</th>}
          </tr>
        </thead>
        <tbody>
          {Object.entries(nutrientLabels).map(([key, label]) => (
            <tr key={key} className="border-b border-border/50">
              <td className={`py-1.5 ${label.startsWith("  ") ? "pl-4 text-muted-foreground text-xs" : "font-medium"}`}>{label.trim()}</td>
              <td className="text-right py-1.5">{data.per100g[key] != null ? data.per100g[key] : "—"}{data.per100g[key] != null && (key.startsWith("energy") ? "" : "g")}</td>
              {perPortion && <td className="text-right py-1.5">{perPortion[key] != null ? perPortion[key] : "—"}{perPortion[key] != null && (key.startsWith("energy") ? "" : "g")}</td>}
            </tr>
          ))}
        </tbody>
      </table>

      {!data.completeness.isComplete && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 space-y-1">
          <p className="text-sm font-medium text-amber-800 dark:text-amber-200 flex items-center gap-1"><AlertTriangle className="w-4 h-4" /> Incomplete data — the figures above are understated</p>
          {data.completeness.missingNutritionals.length > 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-300">Missing nutritionals: {data.completeness.missingNutritionals.join(", ")}</p>
          )}
          {data.completeness.missingDeclarations.length > 0 && !data.completeness.missingDeclarationDetail?.length && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Missing label declarations: {data.completeness.missingDeclarations.join(", ")}
            </p>
          )}
          {(data.completeness.missingDeclarationDetail?.length ?? 0) > 0 && (
            <DeclarationFixButtons
              className="text-xs text-amber-800 dark:text-amber-200"
              issues={(data.completeness.missingDeclarationDetail ?? []).map(d => ({ kind: "missing" as const, ingredientId: d.ingredientId, name: d.name }))}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** Section wrapper used inside the cost breakdown and Edit Recipe. */
function RecipeNutritionSection({ id, active, refreshKey }: { id: number; active: boolean; refreshKey?: number | string }) {
  return (
    <div className="mt-4 border-t border-border pt-4">
      <div className="flex items-center gap-2 mb-1">
        <Beaker className="w-4 h-4 text-[#7cb342]" />
        <h4 className="text-sm font-semibold">Nutritional Information</h4>
      </div>
      <p className="text-xs text-muted-foreground mb-3">Worked out from every ingredient, including those inside sub-recipes. Reflects the saved recipe.</p>
      <RecipeNutritionPanel id={id} active={active} refreshKey={refreshKey} />
    </div>
  );
}

function RecipeNutritionalsDialog({ id, open, onOpenChange }: { id: number; open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px] bg-card border-border rounded-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display text-xl flex items-center gap-2"><Beaker className="w-5 h-5" /> Nutritional Information</DialogTitle>
        </DialogHeader>
        <div className="mt-2"><RecipeNutritionPanel id={id} active={open} /></div>
      </DialogContent>
    </Dialog>
  );
}

// Shared deck renderer — fetches the live-generated ingredient deck for a
// recipe and renders it. Used standalone inside the edit + cost-breakdown
// views and wrapped by RecipeIngredientDeckDialog for the card pop-out.
// `active` gates the fetch (so it doesn't run while a parent dialog is shut);
// bump `refreshKey` to force a re-fetch (e.g. after a save).
function RecipeIngredientDeckPanel({ id, active = true, refreshKey }: { id: number; active?: boolean; refreshKey?: number | string }) {
  const [copied, setCopied] = useState<null | "plain" | "label">(null);
  // React Query (was fetch-in-effect) so fixing a declaration from the
  // buttons below re-runs the deck without a reload (2026-10-12).
  const { data, isLoading: loading, error: queryError } = useQuery<DeckData>({
    queryKey: ["recipe-ingredient-deck", id, refreshKey ?? null],
    queryFn: async () => {
      const r = await fetch(`${BASE_URL}/api/recipes/${id}/ingredient-deck`, { credentials: "include" });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error ?? "Couldn't build the ingredient deck");
      return d;
    },
    enabled: active,
    staleTime: 0,
  });
  const error = queryError ? (queryError instanceof Error ? queryError.message : String(queryError)) : null;

  const copyDeck = () => {
    if (!data) return;
    const plain = data.deckText.replace(/\*\*/g, "");
    navigator.clipboard.writeText(plain);
    setCopied("plain");
    setTimeout(() => setCopied(null), 2000);
  };

  // Label Live (the back-label printing software) renders <b> tags, so this
  // variant keeps the allergen emphasis: the server marks every allergen as
  // **X** in deckText, which goes onto the clipboard as <b>X</b>. Mirrors
  // the same button on the Product Labels ingredient deck tab.
  const copyForLabelLive = () => {
    if (!data) return;
    const tagged = data.deckText.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
    navigator.clipboard.writeText(tagged);
    setCopied("label");
    setTimeout(() => setCopied(null), 2000);
  };

  if (loading) return <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-destructive text-sm py-4">{error}</p>;
  if (!data) return null;

  return (
    <div className="space-y-4 mt-2">
      <div className="bg-secondary/20 rounded-lg p-4 border border-border">
        <p className="text-sm leading-relaxed" dangerouslySetInnerHTML={{
          __html: data.deckText.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        }} />
        <div className="mt-2 flex items-center gap-4">
          <button type="button" onClick={copyDeck} className="text-xs text-primary hover:underline flex items-center gap-1">
            {copied === "plain" ? <><Check className="w-3 h-3" /> Copied!</> : <><Copy className="w-3 h-3" /> Copy to clipboard</>}
          </button>
          <button type="button" onClick={copyForLabelLive} className="text-xs text-primary hover:underline flex items-center gap-1" title="Copies the deck with <b> tags around allergens, ready to paste into Label Live">
            {copied === "label" ? <><Check className="w-3 h-3" /> Copied!</> : <><Copy className="w-3 h-3" /> Copy for Label Live</>}
          </button>
        </div>
      </div>

      {data.allergens.length > 0 && (
        <div>
          <p className="text-sm font-semibold mb-1">Allergens Present</p>
          <div className="flex flex-wrap gap-1.5">
            {data.allergens.map(a => (
              <span key={a} className="px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300">{a}</span>
            ))}
          </div>
        </div>
      )}

      {data.mayContainStatement && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3">
          <p className="text-xs font-medium text-amber-800 dark:text-amber-200">{data.mayContainStatement}</p>
        </div>
      )}

      <div>
        <p className="text-sm font-semibold mb-1">Breakdown by Weight</p>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className="text-left py-1">Ingredient</th>
              <th className="text-right py-1">%</th>
              <th className="text-right py-1">Allergens</th>
            </tr>
          </thead>
          <tbody>
            {data.ingredients.map((ing, idx) => (
              <tr key={idx} className="border-b border-border/30">
                <td className="py-1">{ing.name}</td>
                <td className="text-right py-1 font-medium">{ing.percentage}%</td>
                <td className="text-right py-1 text-xs">{ing.allergens.length > 0 ? ing.allergens.join(", ") : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!data.isComplete && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 space-y-1">
          <p className="text-sm font-medium text-amber-800 dark:text-amber-200 flex items-center gap-1"><AlertTriangle className="w-4 h-4" /> Declarations to fix before this can go on a label</p>
          {data.declarationIssues
            ? <DeclarationFixButtons issues={data.declarationIssues} className="text-xs text-amber-800 dark:text-amber-200" />
            : <p className="text-xs text-amber-700 dark:text-amber-300">{[...data.missingDeclarations, ...(data.unwrappedDeclarations ?? [])].join(", ")}</p>}
        </div>
      )}
    </div>
  );
}

function RecipeIngredientDeckDialog({ id, open, onOpenChange }: { id: number; open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px] bg-card border-border rounded-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display text-xl flex items-center gap-2"><ClipboardList className="w-5 h-5" /> Ingredient Deck</DialogTitle>
        </DialogHeader>
        <RecipeIngredientDeckPanel id={id} active={open} />
      </DialogContent>
    </Dialog>
  );
}

type RecipeUpfInfo = {
  upfPercent?: number | null;
  upfIngredients: { name: string }[];
  unclassifiedIngredients: string[];
};

/** Draft / Archived marker beside a recipe's name in the one Recipes table
 *  and on its card (Graeme, 1 Dec 2026). On the menu shows nothing. */
function RecipeStagePill({ stage, className = "" }: { stage: RecipeStage; className?: string }) {
  if (stage === "draft") return <RecipeDraftBadge className={className} />;
  if (stage === "archived") {
    return (
      <span className={cn("inline-flex items-center gap-1 shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-muted-foreground", className)}>
        <Archive className="w-3 h-3" /> Archived
      </span>
    );
  }
  return null;
}

function RecipeCard({ recipe, upf, stage = "active", onEdit, onDelete, onBreakdown, onDuplicate, onArchive, onMoveToDraft }: { recipe: RecipeItem; upf?: RecipeUpfInfo; stage?: RecipeStage; onEdit: () => void; onDelete: () => void; onBreakdown: () => void; onDuplicate: () => void; onArchive?: () => void; onMoveToDraft?: () => void }) {
  const margin = recipe.grossMargin;
  const recipeColor = (recipe as any).color as string | null;
  // Optional second colour (migration 0185): a split strip along the card's
  // top edge and an underline on the name. None set → card as before.
  const recipeSecondary = effectiveSecondary(recipeColor, (recipe as { secondaryColor?: string | null }).secondaryColor);
  const [nutritionalsOpen, setNutritionalsOpen] = useState(false);
  const [deckOpen, setDeckOpen] = useState(false);
  const [kanbanCreating, setKanbanCreating] = useState(false);

  const borderStyle: React.CSSProperties = recipeColor
    ? { borderColor: recipeColor + "60" }
    : {};
  const topStyle: React.CSSProperties = recipeColor
    ? { backgroundColor: recipeColor + "14" }
    : {};
  const fallbackBorder = recipeColor ? "" : "border-border";
  const fallbackBg = recipeColor ? "" : "bg-secondary/10";

  return (
    <div className={`rounded-2xl border-2 ${fallbackBorder} bg-card overflow-hidden flex flex-col group hover:shadow-md transition-all`} style={borderStyle}>
      {recipeSecondary && <div className="h-1.5 shrink-0" style={recipeColourStyle(recipeColor, recipeSecondary, "strip")} aria-hidden />}
      <div className={`${fallbackBg} flex flex-col justify-between px-5 pt-4 pb-3 gap-2`} style={topStyle}>
        <div className="min-w-0">
          <p className="font-semibold text-base leading-tight truncate" style={recipeColor ? recipeColourStyle(recipeColor, recipeSecondary, "text") : undefined}>{recipe.name}</p>
          {recipe.category && <p className="text-xs font-semibold uppercase tracking-wider mt-0.5" style={recipeColor ? { color: recipeColor + "cc" } : { color: "var(--muted-foreground)" }}>{recipe.category}</p>}
          {stage !== "active" && <RecipeStagePill stage={stage} className="mt-1.5" />}
        </div>
        <div className="flex items-center justify-end">
          <div className="flex items-center gap-1">
            <button onClick={() => setNutritionalsOpen(true)} className="w-7 h-7 rounded-full bg-background/90 backdrop-blur text-muted-foreground flex items-center justify-center hover:text-[#7cb342] transition-colors shadow-sm" title="Nutritionals"><Beaker className="w-3 h-3" /></button>
            <button onClick={() => setDeckOpen(true)} className="w-7 h-7 rounded-full bg-background/90 backdrop-blur text-muted-foreground flex items-center justify-center hover:text-[#7cb342] transition-colors shadow-sm" title="Ingredient Deck"><ClipboardList className="w-3 h-3" /></button>
            <button onClick={onBreakdown} className="w-7 h-7 rounded-full bg-background/90 backdrop-blur flex items-center justify-center hover:text-white transition-colors shadow-sm" style={recipeColor ? { color: recipeColor } : undefined} title="Cost Breakdown"><BarChart2 className="w-3 h-3" /></button>
            <button onClick={onEdit} className="w-7 h-7 rounded-full bg-background/90 backdrop-blur text-muted-foreground flex items-center justify-center hover:text-foreground transition-colors shadow-sm" title="Edit"><Edit2 className="w-3 h-3" /></button>
            <button onClick={onDuplicate} className="w-7 h-7 rounded-full bg-background/90 backdrop-blur text-muted-foreground flex items-center justify-center hover:text-foreground transition-colors shadow-sm" title="Duplicate"><Copy className="w-3 h-3" /></button>
            <button
              disabled={kanbanCreating}
              onClick={async () => {
                setKanbanCreating(true);
                try {
                  const res = await fetch(`/api/recipes/${recipe.id}/create-kanban`, { method: "POST", credentials: "include" });
                  if (res.status === 409) { alert("A kanban already exists for this recipe."); return; }
                  if (!res.ok) throw new Error("Failed");
                  alert("Kanban created with QR code!");
                } catch { alert("Failed to create kanban."); }
                finally { setKanbanCreating(false); }
              }}
              className="w-7 h-7 rounded-full bg-background/90 backdrop-blur text-muted-foreground flex items-center justify-center hover:text-primary transition-colors shadow-sm"
              title="Create Kanban"
            >
              {kanbanCreating ? <Loader2 className="w-3 h-3 animate-spin" /> : <QrCode className="w-3 h-3" />}
            </button>
            {onMoveToDraft && (
              <button onClick={onMoveToDraft} className="w-7 h-7 rounded-full bg-background/90 backdrop-blur text-muted-foreground flex items-center justify-center hover:text-amber-600 transition-colors shadow-sm" title="Move to drafts (stop offering it, keep everything)" aria-label={`Move ${recipe.name} to drafts`}><FlaskConical className="w-3 h-3" /></button>
            )}
            {onArchive && (
              <button onClick={onArchive} className="w-7 h-7 rounded-full bg-background/90 backdrop-blur text-muted-foreground flex items-center justify-center hover:text-foreground transition-colors shadow-sm" title="Archive (hide, keep everything)" aria-label={`Archive ${recipe.name}`}><Archive className="w-3 h-3" /></button>
            )}
            <button onClick={onDelete} className="w-7 h-7 rounded-full bg-background/90 backdrop-blur text-destructive flex items-center justify-center hover:bg-destructive hover:text-white transition-colors shadow-sm" title="Delete"><Trash2 className="w-3 h-3" /></button>
          </div>
        </div>
      </div>

      <div className="p-4 flex flex-col flex-1 gap-3">
        {recipe.description && <p className="text-xs text-muted-foreground line-clamp-2">{recipe.description}</p>}

        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
          <div className="text-muted-foreground">Recipe size</div>
          <div className="text-right font-medium">{recipe.servings} {recipe.servingUnit}</div>

          <div className="text-muted-foreground">Batch size</div>
          <div className="text-right font-medium">{recipe.portionsPerBatch} portions</div>

          <div className="text-muted-foreground">Pack of</div>
          <div className="text-right font-medium">{recipe.packSize} {recipe.servingUnit}</div>

          <div className="text-muted-foreground">Ingredients/pack</div>
          <div className="text-right font-medium">£{fmt(recipe.packIngredientCost)}</div>

          <div className="text-muted-foreground">Packaging</div>
          <div className="text-right font-medium">£{fmt(recipe.packagingCost)}</div>

          <div className="text-muted-foreground flex items-center gap-1"><Wrench className="w-3 h-3" /> Labour</div>
          <div className="text-right font-medium">£{fmt(recipe.labourCost)}</div>

          <div className="pt-1 font-semibold" style={recipeColor ? { borderTopColor: recipeColor + "40", borderTopWidth: "1px" } : { borderTopColor: "var(--border)", borderTopWidth: "1px" }}>Total pack cost</div>
          <div className="pt-1 text-right font-bold" style={recipeColor ? { borderTopColor: recipeColor + "40", borderTopWidth: "1px", color: recipeColor } : { borderTopColor: "var(--border)", borderTopWidth: "1px" }}>£{fmt(recipe.totalPackCost)}</div>

          <div className="text-muted-foreground">Cost per kg{recipe.declaredPackWeightG ? ` (${recipe.declaredPackWeightG} g pack)` : ""}</div>
          <div className="text-right font-medium">{formatCostPerKg(recipe.costPerKg)}</div>

          {recipe.rrp > 0 && (
            <>
              <div className="text-muted-foreground">RRP</div>
              <div className="text-right font-medium">£{fmt(recipe.rrp)}</div>
              <div className="text-muted-foreground">RRP per kg</div>
              <div className="text-right font-medium">{formatCostPerKg(rrpPerKg(recipe))}</div>
              <div className="text-muted-foreground">Gross profit</div>
              <div className={`text-right font-semibold ${margin != null && margin >= 80 ? "text-green-600" : margin != null && margin >= 75 ? "text-amber-600" : "text-red-600"}`}>
                £{fmt(recipe.rrp - recipe.totalPackCost)}
              </div>
            </>
          )}
        </div>

        {recipe.rrp === 0 && (
          <p className="text-xs text-muted-foreground italic text-center">Set an RRP to see margin</p>
        )}

        <div className="flex justify-between items-center mt-auto pt-1">
          {upf ? (
            <UpfPercentPill
              percent={upf.upfPercent}
              unclassifiedCount={upf.unclassifiedIngredients.length}
              upfNames={upf.upfIngredients.map(u => u.name)}
            />
          ) : <span />}
          <MarginBadge margin={margin} />
        </div>
      </div>
      <RecipeNutritionalsDialog id={recipe.id} open={nutritionalsOpen} onOpenChange={setNutritionalsOpen} />
      <RecipeIngredientDeckDialog id={recipe.id} open={deckOpen} onOpenChange={setDeckOpen} />
    </div>
  );
}

export default function Recipes() {
  const { data: recipes, isLoading } = useListRecipes();
  const { data: ingredients } = useListIngredients();
  const { data: subRecipesData } = useListSubRecipes();
  const { data: categoryDefaultsData } = useListCategoryDefaults();
  const { data: upfSummary } = useGetUpfSummary();
  const { createRecipe, deleteRecipe } = useAppMutations();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const { state: recipesAuth } = useAuth();
  const canManageRecipes = recipesAuth.status === "authenticated" && (recipesAuth.user.role === "admin" || recipesAuth.user.role === "manager");
  // New / duplicate editor: unsaved-changes state and its save trigger.
  const [addDirty, setAddDirty] = useState(false);
  const addSubmitRef = useRef<(() => void) | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [breakdownId, setBreakdownId] = useState<number | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<number | null>(null);
  const [duplicateDefaults, setDuplicateDefaults] = useState<FormValues | null>(null);
  // Lifecycle (migrations 0141, 0142): ONE table with drafts and menu
  // recipes together and a status filter (Graeme, 1 Dec 2026 — a draft
  // couldn't be found from the search bar or a tag while it lived on its own
  // tab). Archived recipes stay out unless "Show archived" is on.
  // /recipes?view=drafts (or archived) still opens filtered. The moves are
  // for managers and admins only.
  const [status, setStatus] = useState<RecipeStatusFilter>("all");
  const [showArchived, setShowArchived] = useState(false);
  const { publish, restore, publishWithToast, restoreWithToast } = useRecipeArchiveActions();
  const [archiving, setArchiving] = useState<{ id: number; name: string } | null>(null);
  const [drafting, setDrafting] = useState<{ id: number; name: string } | null>(null);
  const { state: pageAuthState } = useAuth();
  const canArchive = pageAuthState.status === "authenticated" &&
    (pageAuthState.user.role === "admin" || pageAuthState.user.role === "manager");

  // Deep link: /recipes?edit=<id> opens that recipe's edit form once the list
  // loads — the schedule's "No build time set" flags link here (2026-09-25).
  // Consumed once so closing the form doesn't bounce it back open.
  const queryClient = useQueryClient();
  const searchStr = useSearch();
  const editParamConsumedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!recipes || editParamConsumedRef.current === searchStr) return;
    const editId = Number(new URLSearchParams(searchStr).get("edit"));
    if (!Number.isInteger(editId) || editId <= 0) return;
    editParamConsumedRef.current = searchStr;
    if (recipes.some(r => r.id === editId)) setEditingId(editId);
  }, [recipes, searchStr]);
  // Deep link: /recipes?view=drafts (or archived, menu) opens filtered — the
  // test-box page links to Drafts.
  useEffect(() => {
    const v = new URLSearchParams(searchStr).get("view");
    if (v === "drafts") setStatus("draft");
    else if (v === "menu") setStatus("active");
    else if (v === "archived") { setShowArchived(true); setStatus("archived"); }
  }, [searchStr]);

  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebouncedValue(searchQuery);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [coreMenuOnly, setCoreMenuOnly] = useState(false);
  const [viewMode, setViewMode] = useState<"cards" | "table">("table");
  type SortKey = "name" | "category" | "fridge" | "shopify" | "rrp" | "packCost" | "rrpKg" | "grossProfit" | "gpm" | "upf";
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const { data: duplicateDetailData } = useGetRecipe(duplicatingId!, { query: { queryKey: getGetRecipeQueryKey(duplicatingId!), enabled: duplicatingId !== null } });
  // Widen to the shape the endpoint actually returns (see RecipeDetailWithExtras).
  const duplicateDetail = duplicateDetailData as RecipeDetailWithExtras | undefined;

  // Union of every tag currently in use across recipes — drives both
  // the filter pill row and the autocomplete suggestions inside the
  // recipe form's TagInput.
  const allTags = (() => {
    const seen = new Map<string, string>();
    for (const r of recipes ?? []) {
      const tags = (r as RecipeWithExtras).tags ?? [];
      for (const t of tags) {
        const key = t.toLowerCase();
        if (!seen.has(key)) seen.set(key, t);
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  })();

  useEffect(() => {
    if (duplicatingId !== null && duplicateDetail && duplicateDetail.id === duplicatingId) {
      const vals: FormValues = {
        name: `Copy of ${duplicateDetail.name}`,
        category: duplicateDetail.category ?? "",
        description: duplicateDetail.description ?? "",
        servings: Number(duplicateDetail.servings),
        servingUnit: duplicateDetail.servingUnit,
        notes: duplicateDetail.notes ?? "",
        packSize: (duplicateDetail as { packSizeSet?: boolean }).packSizeSet === false ? null : Number(duplicateDetail.packSize) || 1,
        rrp: Number(duplicateDetail.rrp) || 0,
        packagingCost: Number(duplicateDetail.packagingCost) || 0,
        labourCost: Number(duplicateDetail.labourCost) || 0,
        portionsPerBatch: Number(duplicateDetail.portionsPerBatch) || 10,
        targetBuildMinutes: duplicateDetail.targetBuildSeconds != null
          ? Math.round((Number(duplicateDetail.targetBuildSeconds) / 60) * 10) / 10
          : null,
        shelfLifeDays: duplicateDetail.shelfLifeDays != null ? Number(duplicateDetail.shelfLifeDays) : undefined,
        tinSize: duplicateDetail.tinSize ?? "",
        maxBatchesPerTin: duplicateDetail.maxBatchesPerTin != null ? Number(duplicateDetail.maxBatchesPerTin) : null,
        sopUrl: duplicateDetail.sopUrl ?? "",
        isCoreMenu: duplicateDetail.isCoreMenu ?? false,
        isCurrentSpecial: false,
        isFridgeProduct: duplicateDetail.isFridgeProduct === true,
        color: duplicateDetail.color ?? "",
        secondaryColor: (duplicateDetail as { secondaryColor?: string | null }).secondaryColor ?? "",
        cookingLossPercent: duplicateDetail.cookingLossPercent != null ? Number(duplicateDetail.cookingLossPercent) : 3,
        builderFillingDeductionGrams: Number(duplicateDetail.builderFillingDeductionGrams ?? 0),
        dietaryCategory: duplicateDetail.dietaryCategory ?? null,
        ovenTempC: duplicateDetail.ovenTempC ?? null,
        ovenTimeMinutes: duplicateDetail.ovenTimeSeconds != null ? Number(duplicateDetail.ovenTimeSeconds) / 60 : null,
        tags: Array.isArray(duplicateDetail.tags) ? duplicateDetail.tags : [],
        ingredients: (duplicateDetail.ingredients ?? []).map(i => ({ ingredientId: i.ingredientId, quantity: Number(i.quantity), marinadeForIngredientId: i.marinadeForIngredientId ?? null, marinadeAddAtCooking: i.marinadeAddAtCooking === true, marinadePrepAtMain: i.marinadePrepAtMain === true, includeInFillingMix: i.includeInFillingMix ?? false, isTopping: i.isTopping === true, quid: i.quid === true, showInPrep: i.showInPrep === true, mixingOverage: Number(i.mixingOverage ?? 0) })),
        subRecipes: (duplicateDetail.subRecipes ?? []).map(s => ({ subRecipeId: s.subRecipeId, quantity: Number(s.quantity), marinadeForIngredientId: s.marinadeForIngredientId ?? null, marinadeAddAtCooking: s.marinadeAddAtCooking === true, includeInFillingMix: s.includeInFillingMix ?? false, isTopping: s.isTopping === true, quid: s.quid === true, showInPrep: s.showInPrep === true, mixingOverage: Number(s.mixingOverage ?? 0) })),
      };
      setDuplicateDefaults(vals);
      setIsAddOpen(true);
      setDuplicatingId(null);
    }
  }, [duplicatingId, duplicateDetail]);

  const ingredientList: IngredientOption[] = (ingredients ?? []).map(i => ({
    id: i.id,
    name: i.name,
    unit: i.unit,
    processingRatio: Number(i.processingRatio) || 1,
    packWeight: Number(i.packWeight) || 0,
    costPerPack: Number(i.costPerPack) || 0,
    category: i.category ?? null,
    supplierName: (i as unknown as { supplierName?: string | null }).supplierName ?? null,
    novaClass: i.novaClass ?? null,
    novaMarkers: i.novaMarkers ?? [],
  }));
  const subRecipeList: SubRecipeOption[] = (subRecipesData ?? []).map(s => ({
    id: s.id,
    name: s.name,
    yieldUnit: s.yieldUnit,
    costPerYieldUnit: Number(s.costPerYieldUnit) || 0,
  }));
  const catDefaults = (categoryDefaultsData ?? []).map(d => ({
    category: d.category,
    defaultPackagingCost: d.defaultPackagingCost,
    defaultLabourCost: d.defaultLabourCost,
  }));

  const addDefaults: FormValues = {
    name: "", category: "", description: "", servings: 1, servingUnit: "portion", notes: "",
    packSize: 1, rrp: 0, packagingCost: 0, labourCost: 0, portionsPerBatch: 10, targetBuildMinutes: null, shelfLifeDays: undefined,
    tinSize: "", maxBatchesPerTin: null, sopUrl: "", isCoreMenu: false, isCurrentSpecial: false, isFridgeProduct: false, color: "", secondaryColor: "", cookingLossPercent: 3, builderFillingDeductionGrams: 0, dietaryCategory: null, ovenTempC: null, ovenTimeMinutes: null, tags: [],
    // New recipes start as drafts (Graeme's order: draft → menu → archive).
    startAsDraft: true,
    ingredients: [], subRecipes: [],
  };

  // Shared filter for both card and table views: drafts and menu recipes
  // together (archived only when shown), then status, category, core menu,
  // search and tags — all AND together.
  const stageCounts = recipeStageCounts(recipes as Array<{ id: number } & ArchiveFields> | undefined);
  const filteredRecipes = recipesInList(recipes as Array<NonNullable<typeof recipes>[number] & ArchiveFields> | undefined, status, showArchived).filter(r => {
    if (coreMenuOnly && !(r as RecipeItem).isCoreMenu) return false;
    if (categoryFilter !== "all" && r.category !== categoryFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      if (!r.name.toLowerCase().includes(q)) return false;
    }
    if (selectedTags.length > 0) {
      const rTags = (r as RecipeWithExtras).tags ?? [];
      const rLower = new Set(rTags.map(t => t.toLowerCase()));
      for (const sel of selectedTags) if (!rLower.has(sel.toLowerCase())) return false;
    }
    return true;
  });
  const stageOf = (r: unknown) => recipeStage(r as ArchiveFields);

  const recipeUpfById = useMemo(
    () => new Map((upfSummary?.recipes ?? []).map(r => [r.recipeId, r])),
    [upfSummary],
  );

  // Table sort. Recipes with no RRP set (no margin) sort to the bottom on
  // the money columns regardless of direction's natural ordering.
  // Fridge + Shopify stock columns (Graeme, 25 Nov 2026) — table view only.
  const stock = useRecipeStock(viewMode === "table");
  const stockCells = (id: number): { fridge: StockCell; shopify: StockCell } => {
    const row = stock.data?.byRecipe.get(id);
    return { fridge: inStockCell(row, stock.data?.shopifyRead ?? false), shopify: shopifyCell(row?.listings, stock.data?.shopifyRead ?? false) };
  };
  const sortValue = (r: RecipeItem, key: SortKey): number | string => {
    const rrp = Number(r.rrp) || 0;
    switch (key) {
      case "name": return r.name.toLowerCase();
      case "category": return (r.category ?? "").toLowerCase();
      case "fridge": return stockCells(r.id).fridge.sortValue ?? Number.NEGATIVE_INFINITY;
      case "shopify": return stockCells(r.id).shopify.sortValue ?? Number.NEGATIVE_INFINITY;
      case "rrp": return rrp;
      case "packCost": return Number(r.totalPackCost) || 0;
      case "rrpKg": return rrpPerKg(r) ?? Number.NEGATIVE_INFINITY;
      case "grossProfit": return rrp > 0 ? rrp - (Number(r.totalPackCost) || 0) : Number.NEGATIVE_INFINITY;
      case "gpm": return r.grossMargin == null ? Number.NEGATIVE_INFINITY : Number(r.grossMargin);
      case "upf": {
        const pct = recipeUpfById.get(r.id)?.upfPercent;
        return pct == null ? Number.NEGATIVE_INFINITY : pct;
      }
    }
  };
  const sortedRecipes = [...filteredRecipes].sort((a, b) => {
    const av = sortValue(a as RecipeItem, sortKey);
    const bv = sortValue(b as RecipeItem, sortKey);
    const cmp = (typeof av === "string" || typeof bv === "string")
      ? String(av).localeCompare(String(bv))
      : av - bv;
    return sortDir === "asc" ? cmp : -cmp;
  });
  const toggleSort = (key: SortKey) => {
    if (sortKey === key) { setSortDir(d => (d === "asc" ? "desc" : "asc")); }
    else { setSortKey(key); setSortDir(key === "name" || key === "category" ? "asc" : "desc"); }
  };
  // Sortable <th> (shared with Product Labels and People). Numeric columns
  // right-align and default to descending.
  const sortTh = (label: string, key: SortKey, align: "left" | "right" = "left", sub?: string) => (
    <SortableTh label={label} sub={sub} sortKey={key} activeKey={sortKey} dir={sortDir} onSort={toggleSort} align={align} />
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Final Product Recipes"
        description="Master recipes with full cost and margin calculations for your finished goods."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {/* Timing check, prep oven timings and website nutrition — the
                now-and-then tools, one button instead of three panels
                (Graeme, 28 Oct 2026). */}
            <RecipeToolsMenu onEditRecipe={setEditingId} />
            {/* F2F (frozen) product per core recipe — flags missing ones (25 Nov 2026). */}
            {canManageRecipes && <F2fLinksButton />}
            <button onClick={() => setIsAddOpen(true)} className="px-5 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium shadow-md shadow-primary/20 flex items-center gap-2 hover:bg-primary/90 transition-colors">
              <Plus className="w-5 h-5" /> Create Recipe
            </button>
          </div>
        }
      />


      {/* Status filter (Graeme, 1 Dec 2026): one table, drafts and menu
          recipes together; archived only on "Show archived". Nothing is
          deleted in any move. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex flex-wrap rounded-xl border border-border bg-card p-1 gap-1" role="group" aria-label="Status">
          {([
            { key: "all", label: "All", count: stageCounts.active + stageCounts.draft + (showArchived ? stageCounts.archived : 0), icon: null },
            { key: "active", label: "On the menu", count: stageCounts.active, icon: null },
            { key: "draft", label: "Drafts", count: stageCounts.draft, icon: <FlaskConical className="w-4 h-4" /> },
            ...(showArchived ? [{ key: "archived", label: "Archived", count: stageCounts.archived, icon: <Archive className="w-4 h-4" /> }] : []),
          ] as Array<{ key: RecipeStatusFilter; label: string; count: number; icon: React.ReactNode }>).map(t => (
            <button
              key={t.key}
              type="button"
              aria-pressed={status === t.key}
              onClick={() => setStatus(t.key)}
              className={cn("min-h-11 px-3 sm:px-4 py-1 rounded-lg text-sm sm:text-base font-medium leading-tight transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap", status === t.key ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {t.icon}{t.label} ({t.count})
            </button>
          ))}
        </div>
        {stageCounts.archived > 0 && (
          <button
            type="button"
            aria-pressed={showArchived}
            onClick={() => {
              const next = !showArchived;
              setShowArchived(next);
              if (!next && status === "archived") setStatus("all");
            }}
            className={cn("min-h-11 px-3 sm:px-4 rounded-xl border text-sm sm:text-base font-medium inline-flex items-center gap-1.5 transition-colors",
              showArchived ? "bg-secondary text-foreground border-border" : "bg-card text-muted-foreground border-border hover:text-foreground")}
          >
            <Archive className="w-4 h-4" /> {showArchived ? "Hide archived" : `Show archived (${stageCounts.archived})`}
          </button>
        )}
      </div>

      {/* Margin legend + view switch + category filter */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-green-500 inline-block" /> ≥80% — Great</span>
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-amber-400 inline-block" /> 75–79% — OK</span>
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-red-500 inline-block" /> &lt;75% — Review</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-border overflow-hidden mr-1">
            <button
              type="button"
              onClick={() => setViewMode("cards")}
              className={cn("px-2.5 py-1.5 flex items-center", viewMode === "cards" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground")}
              title="Card view"
              aria-pressed={viewMode === "cards"}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={cn("px-2.5 py-1.5 flex items-center border-l border-border", viewMode === "table" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground")}
              title="Table view"
              aria-pressed={viewMode === "table"}
            >
              <Table2 className="w-4 h-4" />
            </button>
          </div>
          <Filter className="w-4 h-4 text-muted-foreground" />
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="text-sm border border-border rounded-lg px-3 py-1.5 bg-card text-foreground"
          >
            <option value="all">All Categories</option>
            {[...new Set((recipes ?? []).map(r => r.category).filter((c): c is string => !!c))].sort().map(cat => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setCoreMenuOnly(v => !v)}
            aria-pressed={coreMenuOnly}
            className={cn(
              "text-sm rounded-lg px-3 py-1.5 border font-medium transition-colors",
              coreMenuOnly
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-card text-muted-foreground border-border hover:text-foreground hover:border-primary/50"
            )}
            title="Show only core menu items"
          >
            Core menu only
          </button>
        </div>
      </div>

      {/* Search + tag filter — both AND together with the category dropdown above. */}
      <div className="space-y-2">
        <div className="relative max-w-md">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search recipes by name…"
            className="w-full px-3 py-2 pr-8 bg-card border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              title="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        {allTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground mr-1">Tags:</span>
            {allTags.map(tag => {
              const active = selectedTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTags(active
                    ? selectedTags.filter(t => t !== tag)
                    : [...selectedTags, tag]
                  )}
                  className={cn(
                    "px-2.5 py-0.5 rounded-full text-xs font-medium border transition-colors",
                    active
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-card text-muted-foreground border-border hover:border-primary/50 hover:text-foreground"
                  )}
                >
                  {tag}
                </button>
              );
            })}
            {selectedTags.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedTags([])}
                className="text-xs text-muted-foreground hover:text-foreground underline-offset-2 hover:underline ml-1"
              >
                Clear
              </button>
            )}
          </div>
        )}
      </div>

      {/* Add dialog */}
      <EditorDialog fullHeight
        open={isAddOpen}
        onClose={() => { setIsAddOpen(false); setDuplicateDefaults(null); setAddDirty(false); }}
        dirty={addDirty}
        onSaveRequest={() => addSubmitRef.current?.()}
        entityLabel="recipe"
        title={duplicateDefaults ? "Duplicate Final Product" : "New Final Product"}
      >
          <RecipeForm
            key={duplicateDefaults ? "duplicate" : "new"}
            onDirtyChange={setAddDirty}
            submitRef={addSubmitRef}
            defaultValues={duplicateDefaults ?? addDefaults}
            isEdit={false}
            isPending={createRecipe.isPending}
            ingredients={ingredientList}
            subRecipes={subRecipeList}
            categoryDefaults={catDefaults}
            allTags={allTags}
            onSubmit={(data) => {
              // isFridgeProduct rides its own endpoint; drafts only when asked
              // and not on the menu (lib/recipe-editor-payload).
              const { body, isDraft, isFridgeProduct } = buildRecipeCreatePayload(data);
              const payload = body as unknown as typeof data;
              createRecipe.mutate({ data: payload }, {
                onSuccess: (created) => {
                  // Make sure the new recipe is in view.
                  if (status !== "all" && status !== (isDraft ? "draft" : "active")) setStatus("all");
                  const newId = (created as { id?: number } | undefined)?.id;
                  if (isFridgeProduct === true && newId) {
                    fetch(`/api/recipes/${newId}/fridge-product`, {
                      method: "PUT",
                      headers: { "Content-Type": "application/json" },
                      credentials: "include",
                      body: JSON.stringify({ isFridgeProduct: true }),
                    }).catch(() => {});
                  }
                  setIsAddOpen(false); setDuplicateDefaults(null); setAddDirty(false);
                },
              });
            }}
          />
      </EditorDialog>

      {/* Cost breakdown dialog */}
      {breakdownId !== null && (
        <RecipeCostBreakdownDialog
          id={breakdownId}
          open={breakdownId !== null}
          onOpenChange={(v) => { if (!v) setBreakdownId(null); }}
        />
      )}

      {/* Edit dialog */}
      {editingId !== null && (
        <EditRecipeDialog
          id={editingId}
          open={editingId !== null}
          onOpenChange={(v) => {
            if (v) return;
            setEditingId(null);
            // A build time may have been set in the form — refresh the Timing data card.
            queryClient.invalidateQueries({ queryKey: ["timing-health"] });
          }}
          ingredients={ingredientList}
          subRecipes={subRecipeList}
          categoryDefaults={catDefaults}
          allTags={allTags}
          onArchive={setArchiving}
          onMoveToDraft={canArchive ? setDrafting : undefined}
        />
      )}

      <ArchiveRecipeDialog
        recipe={archiving}
        onClose={() => setArchiving(null)}
        onArchived={() => setEditingId(null)}
      />
      <MoveToDraftDialog
        recipe={drafting}
        onClose={() => setDrafting(null)}
        onMoved={() => setEditingId(null)}
      />

      {isLoading && <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>}

      {!isLoading && recipes?.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <ChefHat className="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No recipes yet</p>
          <p className="text-sm mt-1">Create your first product recipe above.</p>
        </div>
      )}

      {viewMode === "cards" ? (
        filteredRecipes.length === 0 ? (
          <p className="py-8 text-center text-muted-foreground text-sm">No recipes match your filters.</p>
        ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredRecipes.map((recipe) => (
            <RecipeCard
              key={recipe.id}
              recipe={recipe as RecipeItem}
              stage={stageOf(recipe)}
              upf={recipeUpfById.get(recipe.id)}
              onEdit={() => setEditingId(recipe.id)}
              onDelete={() => { if (confirm(`Delete "${recipe.name}"?`)) deleteRecipe.mutate({ id: recipe.id }); }}
              onBreakdown={() => setBreakdownId(recipe.id)}
              onDuplicate={() => setDuplicatingId(recipe.id)}
              onArchive={canArchive && stageOf(recipe) !== "archived" ? () => setArchiving({ id: recipe.id, name: recipe.name }) : undefined}
              onMoveToDraft={canArchive && stageOf(recipe) === "active" ? () => setDrafting({ id: recipe.id, name: recipe.name }) : undefined}
            />
          ))}
        </div>
        )
      ) : (
        <div className="overflow-x-auto glass-panel rounded-2xl">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                {sortTh("Recipe", "name")}
                {/* Category column hidden at Graeme's request (25 Nov 2026);
                    the two stock columns sit here instead. */}
                {sortTh("In stock", "fridge", "right", "What we've got in stock")}
                {sortTh("Available to sell on Shopify", "shopify", "right")}
                {sortTh("RRP", "rrp", "right")}
                {sortTh("Total pack cost", "packCost", "right")}
                {sortTh("RRP/kg", "rrpKg", "right")}
                {sortTh("Gross profit", "grossProfit", "right")}
                {sortTh("GP margin", "gpm", "right")}
                {sortTh("UPF", "upf", "right")}
                <th className={canArchive ? "w-28" : "w-10"} />
              </tr>
            </thead>
            <tbody>
              {sortedRecipes.map((r0) => {
                const r = r0 as RecipeItem;
                const rrp = Number(r.rrp) || 0;
                const hasRrp = rrp > 0;
                const gp = rrp - (Number(r.totalPackCost) || 0);
                const m = r.grossMargin;
                const mColor = m == null ? "text-muted-foreground" : m >= 80 ? "text-green-600" : m >= 75 ? "text-amber-600" : "text-red-600";
                const color = (r as Record<string, unknown>).color as string | undefined;
                const secondColor = (r as Record<string, unknown>).secondaryColor as string | null | undefined;
                const stage = stageOf(r);
                return (
                  <tr
                    key={r.id}
                    onClick={() => setEditingId(r.id)}
                    className={cn("border-b border-border/50 hover:bg-secondary/40 cursor-pointer", stage === "archived" && "bg-muted/40 text-muted-foreground")}
                  >
                    <td className="py-2.5 px-3 font-medium min-w-[13rem]">
                      <span className="inline-flex items-center gap-2 flex-wrap">
                        {color && <RecipeSwatch color={color} secondaryColor={secondColor ?? null} className={cn("w-2.5 h-2.5 rounded-full flex-shrink-0", stage === "archived" && "grayscale")} />}
                        {r.name}
                        {stage !== "active" && <RecipeStagePill stage={stage} />}
                      </span>
                    </td>
                    {(() => {
                      const sc = stockCells(r.id);
                      const tone = (c: StockCell) => c.tone === "warn" ? "text-red-600 font-semibold" : c.tone === "low" ? "text-amber-600 font-semibold" : c.tone === "muted" ? "text-muted-foreground" : "font-semibold";
                      return (
                        <>
                          <td className={cn("py-2.5 px-3 text-right tabular-nums whitespace-nowrap", tone(sc.fridge))} title={sc.fridge.title}>
                            {stock.isLoading ? <span className="text-muted-foreground">…</span> : <>{sc.fridge.text}{sc.fridge.place && <span className="ml-1.5 text-[10px] font-medium uppercase tracking-wide text-sky-600">{sc.fridge.place}</span>}</>}
                          </td>
                          <td className={cn("py-2.5 px-3 text-right tabular-nums whitespace-nowrap", tone(sc.shopify))} title={sc.shopify.title}>
                            {stock.isLoading ? <span className="text-muted-foreground">…</span> : sc.shopify.text}
                          </td>
                        </>
                      );
                    })()}
                    <td className="py-2.5 px-3 text-right tabular-nums">{hasRrp ? `£${fmt(rrp)}` : "—"}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums">£{fmt(r.totalPackCost)}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums" title={r.declaredPackWeightG ? `RRP ÷ ${r.declaredPackWeightG} g declared pack weight — what the customer pays per kg` : "No declared pack weight"}>{formatCostPerKg(rrpPerKg(r))}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{hasRrp ? `£${fmt(gp)}` : "—"}</td>
                    <td className={cn("py-2.5 px-3 text-right tabular-nums font-semibold", mColor)}>{m == null ? "—" : `${m.toFixed(1)}%`}</td>
                    <td className="py-2.5 px-3 text-right">
                      {(() => {
                        const upf = recipeUpfById.get(r.id);
                        return (
                          <UpfPercentPill
                            percent={upf?.upfPercent}
                            unclassifiedCount={upf?.unclassifiedIngredients.length ?? 0}
                            upfNames={upf?.upfIngredients.map(u => u.name)}
                          />
                        );
                      })()}
                    </td>
                    <td className="py-2.5 px-2 text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => setBreakdownId(r.id)}
                        title="Cost breakdown"
                        className="text-muted-foreground hover:text-foreground p-1"
                      >
                        <BarChart2 className="w-4 h-4" />
                      </button>
                      {canArchive && stage === "active" && (
                        <button
                          type="button"
                          onClick={() => setDrafting({ id: r.id, name: r.name })}
                          title="Move to drafts (stop offering it, keep everything)"
                          aria-label={`Move ${r.name} to drafts`}
                          className="text-muted-foreground hover:text-amber-600 p-1 ml-1"
                        >
                          <FlaskConical className="w-4 h-4" />
                        </button>
                      )}
                      {canArchive && stage === "draft" && (
                        <button
                          type="button"
                          disabled={publish.isPending && publish.variables === r.id}
                          onClick={() => void publishWithToast({ id: r.id, name: r.name })}
                          title="Put on the menu"
                          aria-label={`Put ${r.name} on the menu`}
                          className="text-muted-foreground hover:text-primary p-1 ml-1 disabled:opacity-50"
                        >
                          {publish.isPending && publish.variables === r.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Rocket className="w-4 h-4" />}
                        </button>
                      )}
                      {canArchive && stage === "archived" && (
                        <button
                          type="button"
                          disabled={restore.isPending && restore.variables === r.id}
                          onClick={() => void restoreWithToast({ id: r.id, name: r.name })}
                          title={(r as ArchiveFields).isDraft ? "Restore to drafts" : "Restore"}
                          aria-label={`Restore ${r.name}`}
                          className="text-muted-foreground hover:text-primary p-1 ml-1 disabled:opacity-50"
                        >
                          {restore.isPending && restore.variables === r.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArchiveRestore className="w-4 h-4" />}
                        </button>
                      )}
                      {canArchive && stage !== "archived" && (
                        <button
                          type="button"
                          onClick={() => setArchiving({ id: r.id, name: r.name })}
                          title="Archive (hide, keep everything)"
                          aria-label={`Archive ${r.name}`}
                          className="text-muted-foreground hover:text-foreground p-1 ml-1"
                        >
                          <Archive className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {sortedRecipes.length === 0 && (
                <tr><td colSpan={10} className="py-8 text-center text-muted-foreground text-sm">No recipes match your filters.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {/* The same search, run over sub-recipes — only while searching. */}
      <RecipeCrossSearch show="sub-recipes" query={debouncedSearchQuery} />
    </div>
  );
}
