/**
 * "Email campaign" — the way into the campaign builder from a phase or a
 * product drop (Graeme, 11 Dec 2026). Pressing it only opens the builder:
 * nothing is written or created until the buttons inside are pressed.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Mail } from "lucide-react";
import { useFounderArea } from "@/hooks/use-founder-area";
import { cn } from "@/lib/utils";
import { CampaignBuilder } from "./campaign-builder";
import { eventForMenuChange } from "./api";

export function CampaignsButton({ eventId, menuChangeId, className }: {
  /** The phase. For a product drop, give its menu change instead. */
  eventId?: number | null; menuChangeId?: number | null; className?: string;
}) {
  const { canSales } = useFounderArea();
  const [open, setOpen] = useState(false);
  const lookup = useQuery({
    enabled: canSales && eventId == null && menuChangeId != null,
    queryKey: ["marketing-campaigns", "event-for-menu-change", menuChangeId],
    queryFn: () => eventForMenuChange(menuChangeId!),
  });
  const id = eventId ?? lookup.data?.eventId ?? null;
  // Sales & Marketing only; and a product drop with no phase on the calendar has nothing to hang a campaign on.
  if (!canSales || id == null) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className={cn("min-h-11 px-4 rounded-xl border-2 border-primary/60 text-primary font-semibold inline-flex items-center gap-2 hover:bg-primary/10", className)}>
        <Mail className="w-4 h-4" /> Email campaign
      </button>
      {open && <CampaignBuilder eventId={id} onClose={() => setOpen(false)} />}
    </>
  );
}
