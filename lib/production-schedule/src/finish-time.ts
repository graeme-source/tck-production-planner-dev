// "What time will we finish?" — one rule for every station (Graeme, 3 Dec
// 2026: "it basically just tells us what time we will finish if we go at the
// standard rate … minus the break and the lunch, if the lunch is still to
// happen"). Objective G.
//
//   finish = the moment work carries on from
//            + the work still to do, at a rate
//            + each break still to come that starts before that finish
//   cleaned down = finish + the station's clean-down allowance
//
// It is deliberately independent of every KPI score and of anyone's shift
// hours: it answers one question, "at this rate, when are we done?". The
// same rule as the builders' target finish (target-finish.ts), but worked
// from now and what's left, not from the start of the day and the whole plan.
//
// Wall-clock minutes since London midnight, like the rest of this package.

export interface FinishBreak {
  id: string;
  label: string;
  /** When the break is due to start, minutes since midnight. */
  anchorMinutes: number;
  /** What it costs: its length plus the restart allowance. */
  minutes: number;
}

export interface FinishInput {
  /** When the remaining work carries on from (now, or the end of the break
   *  being taken, or the start time when the day hasn't begun). */
  clockMinutes: number;
  /** Working minutes still to do. */
  workMinutes: number;
  /** Breaks not yet taken. */
  breaks?: readonly FinishBreak[];
}

export interface FinishResult {
  /** Whole minutes since midnight. */
  finishMinutes: number;
  workMinutes: number;
  breaksAdded: FinishBreak[];
}

/** Null when the work can't be measured. Nothing left = finished now. */
export function finishFrom(input: FinishInput): FinishResult | null {
  const { clockMinutes, workMinutes } = input;
  if (!Number.isFinite(clockMinutes) || !Number.isFinite(workMinutes) || workMinutes < 0) return null;
  let finish = clockMinutes + workMinutes;
  const breaksAdded: FinishBreak[] = [];
  if (workMinutes > 0) {
    // Earliest first: an earlier break pushes the finish later, which can
    // pull a later one (lunch) inside the day.
    const ordered = [...(input.breaks ?? [])].sort((a, b) => a.anchorMinutes - b.anchorMinutes);
    for (const br of ordered) {
      if (br.minutes > 0 && br.anchorMinutes >= clockMinutes && br.anchorMinutes < finish) {
        finish += br.minutes;
        breaksAdded.push(br);
      }
    }
  }
  return { finishMinutes: Math.round(finish), workMinutes: Math.round(workMinutes), breaksAdded };
}

/** Working minutes for `units` of work at `perHour`; null when the rate is unusable. */
export function minutesAtRate(units: number, perHour: number | null | undefined): number | null {
  if (!Number.isFinite(units) || units < 0) return null;
  if (perHour == null || !Number.isFinite(perHour) || perHour <= 0) return null;
  return (units / perHour) * 60;
}

/**
 * Breaks still to come by the clock alone: one whose start time hasn't been
 * reached yet. For stations with no way of seeing a break being taken (the
 * packing room, prep). The building line does better — it sees the line stop
 * (live-replan.ts pendingBreaks) — and passes its own list.
 */
export function breaksStillAhead(breaks: readonly FinishBreak[], nowMinutes: number): FinishBreak[] {
  return breaks.filter(b => b.anchorMinutes > nowMinutes);
}

/** "2h 40m", "45m", "0m" — whole minutes, never negative. */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r}m`;
  return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

// ── Prep: how long a prep day is ────────────────────────────────────────────

/** The prep day as it is normally staffed (the prep shift, with the usual
 *  help from the line): `batches` calzone batches take `hours`, and
 *  `fixedMinutes` of that is the same whatever the size of the day. */
export interface PrepDayStandard { batches: number; hours: number; fixedMinutes?: number }

/**
 * Working minutes for a prep day of `batches` (Graeme, 7 Dec 2026: "130
 * batches is definitely a full day … somewhere around 4:00 or 3:30").
 *
 *   the fixed part + (batches ÷ the standard's batches) × the rest of its day
 *
 * The fixed part is why an 80-batch day doesn't finish at lunchtime: over
 * 28 Oct to 4 Dec 2026 prep ran from about 07:20 to 14:15 on 80 batches and
 * 06:30 to 15:30 on 120 to 130. It is NOT divided by the people on the rota:
 * days with one person ticking prep and days with seven finished at the same
 * time, so the standard already is the team as it works. Null when the
 * standard is unusable.
 */
export function prepDayMinutes(batches: number, std: PrepDayStandard): number | null {
  if (!Number.isFinite(batches) || batches < 0) return null;
  if (!(std.batches > 0) || !(std.hours > 0)) return null;
  const full = std.hours * 60;
  const fixed = Math.min(full, Math.max(0, Number.isFinite(std.fixedMinutes) ? (std.fixedMinutes as number) : 0));
  if (batches === 0) return 0;
  return fixed + (batches / std.batches) * (full - fixed);
}
