/** Small shared pieces of the campaign builder's forms (11 Dec 2026). */
import type { ReactNode } from "react";
import type { CampaignAudience } from "@workspace/marketing-calendar";
import { cn } from "@/lib/utils";

export const INPUT = "w-full px-3 py-2.5 rounded-xl border border-border bg-background text-base focus:outline-none focus:border-primary disabled:opacity-60";
export const BTN = "min-h-11 px-3.5 rounded-xl border border-border text-sm font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-secondary/60 disabled:opacity-50";
export const BTN_PRIMARY = "min-h-11 px-4 rounded-xl bg-primary text-primary-foreground text-sm font-bold inline-flex items-center justify-center gap-1.5 hover:opacity-90 disabled:opacity-50";

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <span className="block text-sm font-semibold">{label}{hint && <span className="font-normal text-muted-foreground"> — {hint}</span>}</span>
      {children}
    </div>
  );
}

export const pill = (on: boolean) => cn(
  "min-h-11 px-3.5 rounded-full border text-sm font-semibold transition-colors",
  on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground hover:bg-secondary/50",
);

/** Tap audiences in or out. An id not in the settings list still shows, so nothing is hidden. */
export function AudienceChips({ audiences, value, onChange, tone, disabled }: {
  audiences: CampaignAudience[]; value: string[]; onChange: (next: string[]) => void; tone: "in" | "out"; disabled?: boolean;
}) {
  const all = [...audiences, ...value.filter(id => !audiences.some(a => a.id === id)).map(id => ({ id, name: `${id} (not in the list)` }))];
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map(a => {
        const on = value.includes(a.id);
        return (
          <button key={a.id} type="button" disabled={disabled} aria-pressed={on}
            onClick={() => onChange(on ? value.filter(v => v !== a.id) : [...value, a.id])}
            className={cn("min-h-10 px-3 rounded-full border text-sm font-semibold transition-colors disabled:opacity-60",
              on ? (tone === "in" ? "border-emerald-600 bg-emerald-600 text-white" : "border-rose-600 bg-rose-600 text-white")
                : "border-border bg-background text-muted-foreground hover:bg-secondary/50")}>
            {a.name}
          </button>
        );
      })}
    </div>
  );
}
