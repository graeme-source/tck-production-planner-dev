// Founder P&L (/founder/pnl). Objective I (finance & reporting).
//
// Since 18 Nov 2026 the page is QuickBooks first: the real Profit and Loss
// by Month, then the profit tracker (predicted P&L from our costings, every
// order costed), predicted vs QuickBooks, and the tracker's prices and
// grouping. Orders sold vs dispatched sits under the QuickBooks months. The old Shopify-only estimate (VAT-inclusive revenue, no
// courier, a typed £30,000 overhead) and its overheads list were removed at
// Graeme's request; the /api/pnl routes behind them are left in place.
import { Redirect } from "wouter";
import { useFounderArea } from "@/hooks/use-founder-area";
import { PageHeader } from "@/components/page-header";
import { FounderNav } from "@/components/founder-nav";
import { PnlByMonthCard } from "@/components/founder/pnl-by-month-card";
import { SoldVsDispatchedCard } from "@/components/finance/sold-vs-dispatched-card";
import { ProfitTrackerCard } from "@/components/founder/profit-tracker-card";
import { PredictedVsActual, TrackerSetup } from "@/components/founder/tracker-calibration";

/**
 * The P&L itself, without a page round it — the same on The Business and as
 * Finance → P&L (Graeme, 7 Dec 2026: "exactly the same page accessible from
 * the finance page ... so my accounting team can look at it as well"). The
 * accountants read it; only the founder changes the tracker's prices and
 * grouping (the server refuses anyone else).
 */
export function PnlPanels({ canEdit }: { canEdit: boolean }) {
  return (
    <>
      <PnlByMonthCard />
      <SoldVsDispatchedCard />
      <ProfitTrackerCard />
      <PredictedVsActual />
      {canEdit ? <TrackerSetup /> : (
        <fieldset disabled className="min-w-0 space-y-2">
          <p className="text-sm font-semibold text-muted-foreground">Only Graeme can change the tracker's prices and grouping below.</p>
          <TrackerSetup />
        </fieldset>
      )}
    </>
  );
}

export default function FounderPnL() {
  // Founder only — not grantable. A Business grantee who types the URL
  // lands on a tab they can open instead of a page of 403s.
  const { ready, isFounder, home } = useFounderArea();
  if (!ready) return null;
  if (!isFounder) return <Redirect to={home ?? "/"} />;
  return (
    <div className="space-y-6">
      <FounderNav />
      <PageHeader title="P&L" description="QuickBooks month by month, and what our costings say we're making now" />
      <PnlPanels canEdit />
    </div>
  );
}
