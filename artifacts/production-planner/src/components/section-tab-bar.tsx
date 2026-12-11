// The full-width tab row Finance uses — one floating card, a line between
// each tab, the active one filled — as a component, so Reports has the same
// (Graeme, 11 Dec 2026: "change the submenu in the reports page to this
// structure and styling that we've got in the finance page"). Objective I.
//
// Tabs share the width equally. When there are too many to fit (a phone, or
// Reports' eight), the row scrolls sideways instead of crushing the labels.
import type { ComponentType } from "react";
import { cn } from "@/lib/utils";

export interface SectionTab<K extends string> {
  key: K;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

export function SectionTabBar<K extends string>({ tabs, active, onSelect, label }: {
  tabs: ReadonlyArray<SectionTab<K>>;
  active: K;
  onSelect: (key: K) => void;
  /** What the row is, for screen readers ("Reports"). */
  label: string;
}) {
  return (
    <nav className="@container flex rounded-2xl border border-border bg-card shadow-sm overflow-x-auto divide-x divide-border" aria-label={label}>
      {tabs.map(t => {
        const on = t.key === active;
        return (
          <button key={t.key} type="button" onClick={() => onSelect(t.key)} aria-current={on ? "page" : undefined}
            className={cn("flex-1 basis-0 min-w-[7.5rem] min-h-14 flex items-center justify-center gap-2 px-3 text-sm @5xl:text-base font-semibold transition-colors whitespace-nowrap",
              on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-secondary/60")}>
            <t.icon className="hidden @3xl:block w-5 h-5 flex-shrink-0" />
            <span>{t.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
