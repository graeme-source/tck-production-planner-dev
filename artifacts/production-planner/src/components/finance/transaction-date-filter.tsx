/**
 * Date pop-out for Finance → Outstanding transactions: "All dates", then the
 * app's standard periods and a custom From/To (components/period-picker.tsx,
 * the one picker). Graeme, 1 Dec 2026. Objective I.
 */
import { useState } from "react";
import { CalendarDays, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PeriodPicker, type PeriodChoice } from "@/components/period-picker";
import { londonDayString } from "@/lib/roas";
import {
  ALL_DATES, pickerWindow, rangeForPreset, txnRangeLabel, type TxnDateRange,
} from "@/lib/finance-date-filter";

export function TransactionDateFilter({ value, onChange }: { value: TxnDateRange; onChange: (r: TxnDateRange) => void }) {
  const [open, setOpen] = useState(false);
  const now = new Date();
  const todayStr = londonDayString(now);
  const win = pickerWindow(value, now);
  const all = value.choice === "all";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant={all ? "outline" : "default"} aria-label="Filter by date">
          <CalendarDays className="h-4 w-4 mr-1" />
          {txnRangeLabel(value, now)}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={16}
        className="w-[min(92vw,44rem)] max-h-[80dvh] overflow-y-auto p-4"
      >
        <div className="flex items-center justify-between mb-3">
          <div className="font-semibold">Transaction dates</div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close"
            className="h-9 w-9 -mr-2 rounded-md flex items-center justify-center text-muted-foreground hover:bg-secondary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <PeriodPicker
          // "All dates" is our own button, so no standard one lights up for it.
          periodId={(all ? "none" : value.choice) as PeriodChoice}
          note={all ? "All dates showing until you pick" : undefined}
          period={win}
          todayStr={todayStr}
          extras={[{ key: "all", label: "All dates", active: all, onClick: () => { onChange(ALL_DATES); setOpen(false); } }]}
          onPreset={(id) => { onChange(rangeForPreset(id)); setOpen(false); }}
          onDate={(field, v) => {
            const base = { from: win.from, to: win.to };
            onChange({ choice: "custom", ...base, [field]: v });
          }}
        />
        <div className="flex justify-end mt-3">
          <Button variant="secondary" onClick={() => setOpen(false)}>Done</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
