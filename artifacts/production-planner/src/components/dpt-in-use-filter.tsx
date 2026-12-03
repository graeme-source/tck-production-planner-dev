import { useRef, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { inUseIds } from "@/lib/dpt-in-use";

/**
 * The "In use only" switch above the Default Production Targets table. On by
 * default every time the page loads; rows on 0 are hidden until it's
 * switched off. Returns the rows to show plus the switch to render.
 */
export function useDptInUseFilter<R extends { id: number }>(recipes: readonly R[], packsSold: Readonly<Record<number, number>>) {
  const [inUseOnly, setInUseOnly] = useState(true);
  const kept = useRef<Set<number>>(new Set());
  kept.current = inUseOnly ? inUseIds(recipes.map(r => r.id), packsSold, kept.current) : new Set();
  const shown = inUseOnly ? recipes.filter(r => kept.current.has(r.id)) : recipes;
  const hidden = recipes.length - shown.length;

  const toggle = (
    <label className="flex flex-wrap items-center gap-2 text-sm cursor-pointer select-none">
      <Switch checked={inUseOnly} onCheckedChange={setInUseOnly} aria-label="Show only recipes in use" />
      <span className="font-medium">In use only</span>
      <span className="text-xs text-muted-foreground">
        {inUseOnly
          ? hidden > 0 ? `${hidden} recipe${hidden === 1 ? "" : "s"} on 0 hidden — switch off to see everything` : "Nothing is on 0"
          : "Showing every recipe"}
      </span>
    </label>
  );
  return { shown, toggle, inUseOnly };
}
