/**
 * "What's this?" — one small button that opens a short explanation of the
 * feature it sits on (Graeme, 9 Dec 2026: "small but obvious, a single small
 * button in a corner"). The words live in lib/feature-explainers.ts so every
 * explainer reads the same: what it is, why you're seeing it, what to do.
 * Pass `items` to list what the feature added (e.g. the topped-up products).
 */
import { useState } from "react";
import { HelpCircle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { FEATURE_EXPLAINERS, type FeatureExplainerKey } from "@/lib/feature-explainers";

export function WhatsThis({ explainer, label = "What's this?", items, itemsTitle, className }: {
  explainer: FeatureExplainerKey;
  /** The button's words — "What's this?" or e.g. "Why have these been added?" */
  label?: string;
  items?: string[];
  itemsTitle?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const e = FEATURE_EXPLAINERS[explainer];
  return (
    <>
      <button
        type="button"
        onClick={ev => { ev.stopPropagation(); setOpen(true); }}
        className={cn(
          "inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold border",
          "border-violet-300 bg-violet-50 text-violet-800 hover:bg-violet-100",
          "dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200 dark:hover:bg-violet-900/50",
          className,
        )}
      >
        <HelpCircle className="w-3.5 h-3.5" /> {label}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-[520px] max-h-[92dvh] overflow-y-auto bg-card border-border rounded-2xl">
          <DialogHeader>
            <DialogTitle className="pr-8">{e.title}</DialogTitle>
            <DialogDescription className="sr-only">What this feature is and why you're seeing it</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <div>
              <h3 className="font-semibold text-foreground">What it is</h3>
              <p className="mt-0.5 text-muted-foreground">{e.what}</p>
            </div>
            <div>
              <h3 className="font-semibold text-foreground">Why you're seeing it</h3>
              <p className="mt-0.5 text-muted-foreground">{e.why}</p>
            </div>
            {items && items.length > 0 && (
              <div>
                <h3 className="font-semibold text-foreground">{itemsTitle ?? "On this order"}</h3>
                <ul className="mt-0.5 list-disc pl-5 text-muted-foreground">
                  {items.map(i => <li key={i}>{i}</li>)}
                </ul>
              </div>
            )}
            <div className="rounded-xl bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-900 p-3">
              <h3 className="font-semibold text-foreground">What to do</h3>
              <p className="mt-0.5 text-foreground/80">{e.todo}</p>
            </div>
          </div>
          <button type="button" onClick={() => setOpen(false)} className="h-11 rounded-xl bg-primary text-primary-foreground font-semibold">Got it</button>
        </DialogContent>
      </Dialog>
    </>
  );
}
