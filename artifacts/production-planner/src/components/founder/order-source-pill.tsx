/**
 * The Source pill on Numbers → Every order (Graeme, 9 Dec 2026): an OUTLINED
 * pill in the channel's brand colour, so the filled order-type pill beside
 * it stays the one that stands out. " ad" is added when it was paid for —
 * Google search and Google ad are different things. Subscription renewals
 * show nothing (their REC pill says it); hover says the rest. Objective I.
 */
import type { OrderSource } from "./profit-tracker-api";

const BASE = "inline-block rounded-full border-[1.5px] px-1.5 py-px text-[11px] font-semibold leading-4 whitespace-nowrap bg-background";

// Google's four colours on its letters: the obvious way to say Google
// without a second blue next to Meta's.
const GOOGLE_LETTERS: Array<[string, string]> = [["G", "#4285F4"], ["o", "#EA4335"], ["o", "#FBBC05"], ["g", "#4285F4"], ["l", "#34A853"], ["e", "#EA4335"]];

export function OrderSourcePill({ source }: { source: OrderSource | undefined }) {
  if (!source) return null;
  const ad = source.paid ? " ad" : "";
  switch (source.channel) {
    case "chatgpt":
      return <span title={source.title} className={BASE} style={{ borderColor: "#10A37F", color: "#10A37F" }}>Chat{ad}</span>;
    case "meta":
      return <span title={source.title} className={BASE} style={{ borderColor: "#0866FF", color: "#0866FF" }}>Meta{ad}</span>;
    case "google":
      return (
        <span title={source.title} className={BASE} style={{ borderColor: "#4285F4" }}>
          {GOOGLE_LETTERS.map(([l, c], i) => <span key={i} style={{ color: c }}>{l}</span>)}
          {ad && <span style={{ color: "#4285F4" }}>{ad}</span>}
        </span>
      );
    case "email":
      // Klaviyo's charcoal reads as grey; amber says "email" at a glance.
      return <span title={source.title} className={BASE} style={{ borderColor: "#D97706", color: "#D97706" }}>Email</span>;
    case "direct":
      return <span title={source.title} className={`${BASE} border-dashed border-muted-foreground/60 text-muted-foreground`}>Direct</span>;
    case "other":
      return <span title={source.title} className={`${BASE} border-muted-foreground/60 text-muted-foreground`}>Other{ad}</span>;
    case "manual":
      return <span title={source.title} className={`${BASE} border-muted-foreground/40 text-muted-foreground/80`}>Manual</span>;
    case "unknown":
      return <span title={source.title} className="text-xs text-muted-foreground/60">?</span>;
    case "subscription":
    default:
      return null;
  }
}
