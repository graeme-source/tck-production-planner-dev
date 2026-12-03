// ── Finish times (founder only, for now) ────────────────────────────────────
//
// "It basically just tells us what time we will finish if we go at the
// standard rate" (Graeme, 3 Dec 2026; Objective G). One small reading per
// station — the production line, the packing room, prep — independent of
// shift hours and of every KPI score. Shown only to Graeme "so I can assess
// them and get them accurate before we publish them to the rest of the team".
//
// All the sums are in lib/finish-times-view.ts (tested); this only lays them
// out, in the Fridge & Freezer tile's style.
import { useMemo, type ReactNode } from "react";
import { Clock } from "lucide-react";
import { formatClock, formatDuration } from "@workspace/production-schedule";
import { useIsFounder } from "@/components/improvement-credit-weight";
import { useFinishTimesFacts, usePrepInputs } from "@/hooks/use-finish-times";
import { lineReadings, prepReading, roomReadings, type RateReading, type StationReading } from "@/lib/finish-times-view";
import { prepTasks, prepWork } from "@/lib/prep-work-left";

/** Graeme's own yardstick: "can we prep 120 batches in 8.25 hours?" */
const PREP_DAY_HOURS = 8.25;

const rate = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const pct = (n: number) => `${Math.round(Math.abs(n) * 100)}%`;
const plusBreaks = (r: RateReading) => (r.breaks.length ? `, with ${r.breaks.join(" and ").toLowerCase()} still to come` : "");

function Tile({ title, tag, children }: { title: string; tag?: string; children: ReactNode }) {
  return (
    <div className="rounded-xl p-3 border border-border bg-card min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-medium truncate">{title}</p>
        {tag && <span className="text-[10px] uppercase tracking-widest text-muted-foreground shrink-0">{tag}</span>}
      </div>
      {children}
    </div>
  );
}

const Big = ({ children }: { children: ReactNode }) => (
  <p className="text-2xl font-display font-bold leading-tight text-foreground">{children}</p>
);
const Sub = ({ children }: { children: ReactNode }) => (
  <p className="text-xs text-muted-foreground mt-0.5">{children}</p>
);

/** One station: its finish at the standard rate, then at today's own pace. */
function Station({ s, finishWord, compact }: { s: StationReading; finishWord: string; compact?: boolean }) {
  if (s.total <= 0) return <Sub>{s.label}: nothing planned today.</Sub>;
  const headline = s.left <= 0
    ? "Done"
    : s.standard
      ? formatClock(s.cleanedDownMinutes ?? s.standard.finishMinutes)
      : "—";
  return (
    <div className={compact ? "mt-2 pt-2 border-t border-border" : undefined}>
      {compact
        ? <p className="text-sm font-medium">{s.label} <span className="font-display font-bold text-foreground">{headline}</span></p>
        : <Big>{headline}</Big>}
      {s.left <= 0 ? (
        <Sub>All {s.total} {s.unit} done.</Sub>
      ) : s.standard ? (
        <>
          <Sub>
            {s.left} {s.unit} left at {rate(s.standard.perHour)} an hour: {finishWord} {formatClock(s.standard.finishMinutes)}{plusBreaks(s.standard)}
            {s.cleanedDownMinutes != null && `, cleaned down ${formatClock(s.cleanedDownMinutes)} (${s.cleanDownMinutes} min)`}.
          </Sub>
          {s.today && (
            <Sub>At today's pace ({rate(s.today.perHour)} an hour): {finishWord} {formatClock(s.today.finishMinutes)}.</Sub>
          )}
        </>
      ) : (
        <Sub>{s.left} {s.unit} left — no standard rate to time it with.</Sub>
      )}
    </div>
  );
}

export function FinishTimesPanel({ todayPlanId, packsWrapped, packsTotal, ordersPacked, ordersTotal, prepPlanId, prepBatches }: {
  /** Today's plan on the line, if any. */
  todayPlanId: number | null;
  /** Today's packs to wrap, from the dashboard's own totals (null while loading). */
  packsWrapped: number | null;
  packsTotal: number | null;
  /** Today's orders to pack, from the dashboard's own Shopify count. */
  ordersPacked: number | null;
  ordersTotal: number | null;
  /** The plan being prepped for, and its calzone batches. */
  prepPlanId: number | null;
  prepBatches: number | null;
}) {
  const isFounder = useIsFounder();
  const { data: facts, isError } = useFinishTimesFacts(todayPlanId, isFounder);
  const { data: prepInputs } = usePrepInputs(prepPlanId, isFounder);

  const line = useMemo(() => (facts ? lineReadings(facts) : null), [facts]);
  const room = useMemo(() => (facts && packsTotal != null ? roomReadings(facts, {
    packsWrapped: packsWrapped ?? 0, packsTotal, ordersPacked, ordersTotal,
  }) : null), [facts, packsWrapped, packsTotal, ordersPacked, ordersTotal]);
  const prep = useMemo(() => {
    if (!facts?.prep || !prepInputs) return null;
    return prepReading(facts, prepWork(prepTasks(prepInputs), facts.prep.standards), prepBatches ?? 0);
  }, [facts, prepInputs, prepBatches]);

  if (!isFounder) return null;

  const lineLast = line?.building.left ? line.building.standard?.finishMinutes ?? null : null;
  const wrapLast = room?.wrapping.left ? room.wrapping.standard?.finishMinutes ?? null : null;

  return (
    <div className="glass-panel rounded-2xl p-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="font-display font-bold text-lg flex items-center gap-2 whitespace-nowrap shrink-0">
          <Clock className="w-5 h-5 text-violet-500" /> Finish times
        </h3>
        <span className="text-xs uppercase tracking-widest text-muted-foreground text-right">at the standard rate · only you see this</span>
      </div>

      {!facts ? (
        <p className="text-sm text-muted-foreground">{isError ? "Couldn't load the finish times just now." : "Working them out…"}</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Tile title="Production line" tag={line && !facts.line?.started ? "not started" : undefined}>
            {line ? (
              <>
                <Station s={line.building} finishWord="last batch built" />
                <Station s={line.doughSheeting} finishWord="last batch sheeted" compact />
              </>
            ) : (
              <><Big>—</Big><Sub>No plan on the line today.</Sub></>
            )}
          </Tile>

          <Tile title="Packing room">
            {room ? (
              <>
                <p className="text-sm font-medium mt-1">Wrapping</p>
                <Station s={room.wrapping} finishWord="last pack wrapped" />
                {lineLast != null && wrapLast != null && lineLast > wrapLast && (
                  <Sub>The line's last batch is built at {formatClock(lineLast)}, so wrapping can't finish before it's through the ovens.</Sub>
                )}
                <div className="mt-2 pt-2 border-t border-border">
                  <p className="text-sm font-medium">Packing</p>
                  {room.packing
                    ? <><Station s={room.packing} finishWord="last order packed" /><Sub>Orders still coming in today add to this.</Sub></>
                    : <Sub>Today's order count isn't in yet.</Sub>}
                </div>
              </>
            ) : (
              <><Big>—</Big><Sub>{facts.room ? "Waiting for today's packs." : "The room's standard rates couldn't be read."}</Sub></>
            )}
          </Tile>

          <Tile title="Prep" tag="estimate">
            {prepPlanId == null ? (
              <><Big>—</Big><Sub>No plan to prep for.</Sub></>
            ) : !prep ? (
              <><Big>—</Big><Sub>{facts.prep ? "Reading the prep lists…" : "The prep standards couldn't be read."}</Sub></>
            ) : prep.totalPersonMinutes == null || prep.leftPersonMinutes == null ? (
              <><Big>—</Big><Sub>Not enough timed prep days yet to turn item times into hours.</Sub></>
            ) : (
              <>
                <Big>{formatDuration(prep.totalPersonMinutes)} <span className="text-sm font-sans font-normal text-muted-foreground">for one person</span></Big>
                <Sub>
                  {prep.batches} batches, weighted by what each recipe takes
                  {prep.batchesPerHourToday != null && ` (${rate(Math.round(prep.batchesPerHourToday * 10) / 10)} batches an hour; ${Math.round(prep.batchesPerHourToday * PREP_DAY_HOURS)} in an ${formatDuration(PREP_DAY_HOURS * 60)} day)`}.
                </Sub>
                <Sub>
                  {prep.tasksLeft === 0
                    ? "All prep ticked."
                    : <>{formatDuration(prep.leftPersonMinutes)} left ({prep.tasksLeft} of {prep.tasks} tasks){prep.finishMinutes != null && <> — with {prep.peopleKnown ? `the ${prep.people} on prep today` : "one person"}, done about <span className="font-semibold text-foreground">{formatClock(prep.finishMinutes)}</span>{prep.breaks.length ? `, with ${prep.breaks.join(" and ").toLowerCase()} still to come` : ""}</>}.</>}
                </Sub>
                {prep.flatPersonMinutes != null && prep.typicalBatchesPerHour != null && (
                  <Sub>
                    If every recipe weighed the same: {formatDuration(prep.flatPersonMinutes)} ({rate(prep.typicalBatchesPerHour)} batches an hour over the last {prep.typicalDays} prep days).
                  </Sub>
                )}
                {prep.check ? (
                  <Sub>
                    Check, last {prep.check.days} prep days: the prep team's own items came to {rate(Math.round(prep.check.teamBenchHours))}h of item time in {rate(Math.round(prep.check.paidHours))}h paid — the estimate uses that, so it corrects itself. A single day is typically {pct(prep.check.typicalMiss)} out either way
                    {prep.check.fixedLineBias != null && Math.abs(prep.check.fixedLineBias) >= 0.05 && `; the prep KPI's fixed line would have been ${pct(prep.check.fixedLineBias)} ${prep.check.fixedLineBias > 0 ? "short" : "long"}`}.
                  </Sub>
                ) : (
                  <Sub>Using the prep KPI's fixed line — not enough recent prep days to check it against yet.</Sub>
                )}
                {prep.guessedTasks > 0 && (
                  <Sub>{prep.guessedTasks} of {prep.tasks} tasks have never been timed and use the typical prep time.</Sub>
                )}
                {prep.recipes.length > 0 && (
                  <details className="mt-2">
                    <summary className="text-xs font-medium text-foreground cursor-pointer select-none">Recipe weights, heaviest first</summary>
                    <table className="w-full text-xs mt-1">
                      <thead>
                        <tr className="text-muted-foreground text-left">
                          <th className="font-normal py-0.5">Recipe</th>
                          <th className="font-normal py-0.5 text-right">Batches</th>
                          <th className="font-normal py-0.5 text-right whitespace-nowrap">Min a batch</th>
                          <th className="font-normal py-0.5 text-right">Left</th>
                        </tr>
                      </thead>
                      <tbody>
                        {prep.recipes.map(r => (
                          <tr key={r.recipeId} className="border-t border-border">
                            <td className="py-0.5 pr-2 truncate max-w-[10rem]">{r.name}</td>
                            <td className="py-0.5 text-right tabular-nums">{r.batches}</td>
                            <td className="py-0.5 text-right tabular-nums">{r.minutesPerBatch == null ? "—" : r.minutesPerBatch.toFixed(1)}</td>
                            <td className="py-0.5 text-right tabular-nums whitespace-nowrap">{r.done ? "done" : r.leftPersonMinutes == null ? "—" : formatDuration(r.leftPersonMinutes)}</td>
                          </tr>
                        ))}
                        {prep.sharedPersonMinutes != null && prep.sharedPersonMinutes > 0 && (
                          <tr className="border-t border-border text-muted-foreground">
                            <td className="py-0.5 pr-2" colSpan={3}>Bases made once for the whole plan (in all)</td>
                            <td className="py-0.5 text-right tabular-nums">{formatDuration(prep.sharedPersonMinutes)}</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </details>
                )}
              </>
            )}
          </Tile>
        </div>
      )}

      {facts && facts.problems.length > 0 && (
        <p className="text-xs text-amber-600 mt-2">Couldn't read {facts.problems.join(", ")} just now.</p>
      )}
    </div>
  );
}
