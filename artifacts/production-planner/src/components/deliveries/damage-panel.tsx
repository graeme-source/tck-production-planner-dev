/**
 * A problem with some or all of a goods-in line (Graeme, 2026-10-16;
 * reasons added 10 Dec 2026). Objective D.
 *
 * Any received line can be marked: WHY (damaged / broken, short shelf life,
 * or something else), how many (defaults to everything that arrived, in the
 * same unit as the Received box), a note ("2 bags split" — needed for
 * "something else"), the use-by date on them for short shelf life, and
 * whether they are KEPT (we'll use what we can) or REJECTED (taken off
 * what's received — the stock receipt books in only what's kept). The
 * receiver must choose kept or rejected before saving. On save it is
 * recorded and reported to the supplier in the one delivery email, with the
 * photos. Rules: @workspace/goods-in delivery-issues.ts.
 *
 * Short shelf life is here as well as in the automatic warning because the
 * warning only speaks for a WHOLE line under the ingredient's minimum: on
 * 9 Dec 2026 part of a chicken delivery went back for its date and nothing
 * could be sent to the supplier.
 */
import { CalendarClock, Check, HelpCircle, Mail, PackageX, X } from "lucide-react";
import { NumberInput } from "@/components/ui/number-input";
import { damageReasonOf, issueEmailStatusText, type DamageDisposition, type DamageReason } from "@workspace/goods-in";
import { cn } from "@/lib/utils";
import { IssuePhotoStrip } from "./issue-photos";

export interface LineDamage {
  /** In the line's stored unit (like quantityReceived). */
  quantity: number;
  disposition: DamageDisposition | null;
  note: string;
  /** Why: damaged / broken, short shelf life, or something else. */
  reason: DamageReason;
  /** Short shelf life: the use-by date on the affected ones (yyyy-mm-dd). */
  useByDate: string;
}

/** A new, empty problem mark for a line — everything that arrived, reason
 *  damaged until the receiver picks another. */
export function newLineDamage(arrived: number, lineUseBy?: string | null): LineDamage {
  return { quantity: arrived, disposition: null, note: "", reason: "damaged", useByDate: lineUseBy ?? "" };
}

const REASONS: Array<{ key: DamageReason; label: string; Icon: typeof PackageX }> = [
  { key: "damaged", label: "Damaged / broken", Icon: PackageX },
  { key: "short_shelf_life", label: "Short shelf life", Icon: CalendarClock },
  { key: "other", label: "Something else", Icon: HelpCircle },
];

/** The reason in a few words, for headings and saved-report lines. */
export function damageReasonLabel(reason: string | null | undefined): string {
  return REASONS.find(r => r.key === damageReasonOf(reason))!.label;
}

/** How the line's quantity is shown: whole packs for pack-counted
 *  ingredients stored by weight, otherwise the line unit. */
export function damageDisplay(line: { unit: string; stockInPacks?: boolean; packWeight?: number | null }) {
  const inPacks = !!line.stockInPacks && (line.packWeight ?? 0) > 0;
  const isPackUnit = line.unit === "packs" || line.unit === "bottles" || line.unit === "pallets";
  const pw = Number(line.packWeight) || 1;
  const convert = inPacks && !isPackUnit;
  return {
    toDisplay: (n: number) => (convert ? Math.round((n / pw) * 100) / 100 : n),
    fromDisplay: (n: number) => (convert ? n * pw : n),
    unitLabel: convert || inPacks ? "packs" : line.unit,
    step: inPacks ? 1 : 0.5,
  };
}

export function DamagePanel({
  line,
  arrived,
  damage,
  onChange,
}: {
  line: { ingredientName: string; unit: string; stockInPacks?: boolean; packWeight?: number | null; useByDate?: string | null };
  /** What arrived (the Received box). */
  arrived: number;
  damage: LineDamage | null;
  onChange: (d: LineDamage | null) => void;
}) {
  const disp = damageDisplay(line);
  if (!damage) {
    return (
      <button
        type="button"
        onClick={() => onChange(newLineDamage(arrived, line.useByDate))}
        className="min-h-[48px] w-full sm:w-auto px-4 rounded-xl border-2 border-dashed border-orange-500 text-orange-800 dark:text-orange-200 text-base font-bold inline-flex items-center justify-center gap-2 hover:bg-orange-50 dark:hover:bg-orange-950/20"
      >
        <PackageX className="w-5 h-5" /> Problem with it?
      </button>
    );
  }
  const tooMany = damage.quantity > arrived;
  const shelfLife = damage.reason === "short_shelf_life";
  const other = damage.reason === "other";
  const noteMissing = other && !damage.note.trim();
  const dateMissing = shelfLife && !damage.useByDate;
  return (
    <div className="rounded-xl border-4 border-orange-500 bg-orange-50 dark:bg-orange-950/30 p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-lg font-bold text-orange-900 dark:text-orange-100 flex items-center gap-2">
          <PackageX className="w-6 h-6 shrink-0" /> What's wrong with it?
        </p>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="min-h-[44px] px-3 rounded-xl border-2 border-border bg-background text-sm font-semibold inline-flex items-center gap-1"
        >
          <X className="w-4 h-4" /> No problem
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="group" aria-label={`${line.ingredientName}: what is wrong`}>
        {REASONS.map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            aria-pressed={damage.reason === key}
            onClick={() => onChange({ ...damage, reason: key, useByDate: key === "short_shelf_life" ? (damage.useByDate || line.useByDate || "") : damage.useByDate })}
            className={cn(
              "min-h-[52px] rounded-xl border-2 text-base font-bold inline-flex items-center justify-center gap-2 px-3",
              damage.reason === key ? "bg-orange-600 border-orange-600 text-white" : "border-orange-500 bg-background text-orange-900 dark:text-orange-200",
            )}
          >
            <Icon className="w-5 h-5 shrink-0" /> {label}
          </button>
        ))}
      </div>
      <div className={cn("grid grid-cols-1 gap-3", shelfLife ? "sm:grid-cols-[minmax(0,12rem)_minmax(0,12rem)_1fr]" : "sm:grid-cols-[minmax(0,14rem)_1fr]")}>
        <div className="min-w-0">
          <label className="text-base font-semibold text-muted-foreground block mb-1">How many ({disp.unitLabel})</label>
          <NumberInput
            step={disp.step}
            min="0"
            inputMode={disp.step === 1 ? "numeric" : "decimal"}
            value={disp.toDisplay(damage.quantity)}
            onChange={(n) => onChange({ ...damage, quantity: Math.max(0, disp.fromDisplay(n)) })}
            className={cn(
              "w-full px-3 py-2 bg-background border-2 rounded-lg text-xl font-bold tabular-nums focus:outline-none",
              tooMany || !(damage.quantity > 0) ? "border-destructive" : "border-border",
            )}
          />
          {tooMany && <p className="text-sm text-destructive mt-1">More than arrived ({disp.toDisplay(arrived)} {disp.unitLabel}).</p>}
        </div>
        {shelfLife && (
          <div className="min-w-0">
            <label className="text-base font-semibold text-muted-foreground block mb-1">Use-by date on them</label>
            <input
              type="date"
              value={damage.useByDate}
              onChange={(e) => onChange({ ...damage, useByDate: e.target.value })}
              className={cn(
                "w-full px-3 py-2 bg-background border-2 rounded-lg text-lg focus:outline-none focus:ring-2 focus:ring-primary/30",
                dateMissing ? "border-destructive" : "border-border",
              )}
            />
          </div>
        )}
        <div className="min-w-0">
          <label className="text-base font-semibold text-muted-foreground block mb-1">{other ? "What's wrong" : "Note (optional)"}</label>
          <input
            type="text"
            value={damage.note}
            maxLength={300}
            placeholder={shelfLife ? "e.g. too short to use before it goes out of date" : other ? "e.g. wrong product sent" : "e.g. 2 bags split"}
            onChange={(e) => onChange({ ...damage, note: e.target.value })}
            className={cn(
              "w-full px-3 py-2 bg-background border-2 rounded-lg text-lg focus:outline-none focus:ring-2 focus:ring-primary/30",
              noteMissing ? "border-destructive" : "border-border",
            )}
          />
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="group" aria-label={`${line.ingredientName}: keep or reject them`}>
        <button
          type="button"
          aria-pressed={damage.disposition === "kept"}
          onClick={() => onChange({ ...damage, disposition: "kept" })}
          className={cn(
            "min-h-[56px] rounded-xl border-2 text-lg font-bold inline-flex items-center justify-center gap-2 px-3",
            damage.disposition === "kept" ? "bg-amber-500 border-amber-500 text-white" : "border-amber-500 bg-background text-amber-900 dark:text-amber-200",
          )}
        >
          <Check className="w-5 h-5" strokeWidth={3} /> Keep them (we'll use what we can)
        </button>
        <button
          type="button"
          aria-pressed={damage.disposition === "rejected"}
          onClick={() => onChange({ ...damage, disposition: "rejected" })}
          className={cn(
            "min-h-[56px] rounded-xl border-2 text-lg font-bold inline-flex items-center justify-center gap-2 px-3",
            damage.disposition === "rejected" ? "bg-red-600 border-red-600 text-white" : "border-red-600 bg-background text-red-800 dark:text-red-200",
          )}
        >
          <X className="w-5 h-5" strokeWidth={3} /> Reject them (not received)
        </button>
      </div>
      <p className="text-base font-semibold text-orange-900 dark:text-orange-200">
        {damage.disposition === "rejected"
          ? `${disp.toDisplay(Math.min(damage.quantity, arrived))} ${disp.unitLabel} come off what's received — ${disp.toDisplay(Math.max(0, arrived - damage.quantity))} ${disp.unitLabel} go into stock. `
          : damage.disposition === "kept" ? "Kept — all of it goes into stock. " : "Choose keep or reject before saving. "}
        {dateMissing ? "Enter the use-by date on them. " : noteMissing ? "Say what's wrong. " : ""}
        The supplier is emailed with the photos when you save.
      </p>
    </div>
  );
}

/** A problem report already saved for this line — read-only, with whether
 *  the supplier email went. */
export function DamageRecordNote({
  record,
  supplierName,
  unitLabel,
}: {
  record: {
    quantity: number; note: string | null; disposition: string; reportedByName: string | null; reportedAt: string;
    reason?: string | null; useByDate?: string | null;
    emailStatus: string; emailError: string | null; emailedToName: string | null; photoIds?: number[];
  };
  supplierName: string;
  unitLabel: string;
}) {
  const when = new Date(record.reportedAt).toLocaleString("en-GB", {
    timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  });
  const email = issueEmailStatusText(record, supplierName);
  const reason = damageReasonOf(record.reason);
  const useBy = reason === "short_shelf_life" && record.useByDate
    ? new Date(`${record.useByDate.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" })
    : null;
  const what = reason === "damaged" ? "Damaged" : reason === "short_shelf_life" ? `Short shelf life${useBy ? ` (use-by ${useBy})` : ""}` : "Problem";
  return (
    <div className={cn(
      "rounded-lg px-3 py-2 text-sm space-y-2",
      email.ok ? "bg-secondary/60 text-muted-foreground" : "bg-red-100 text-red-900 dark:bg-red-950/40 dark:text-red-200 font-semibold",
    )}>
      <p className="flex items-start gap-2">
        <Mail className="w-4 h-4 shrink-0 mt-0.5" />
        <span className="min-w-0 break-words">
          {what}: {record.quantity} {unitLabel} {record.disposition === "rejected" ? "rejected" : "kept"}
          {record.note ? ` (${record.note})` : ""}{record.reportedByName ? ` — reported by ${record.reportedByName}` : ""}, {when}. {email.text}
        </span>
      </p>
      <IssuePhotoStrip photoIds={record.photoIds ?? []} />
    </div>
  );
}
