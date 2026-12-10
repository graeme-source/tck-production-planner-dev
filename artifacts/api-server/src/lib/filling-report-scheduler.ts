/**
 * Weekly leftover-filling report to-do (Graeme, 10 Dec 2026): "comes up on a
 * weekly basis, every Monday morning for me, for the previous week at 7 am".
 *
 * Checks at boot and then hourly. From 07:00 London on Monday it adds one
 * to-do for the founder linking to last week's report; every later check is a
 * no-op (services/filling-report.ts matches on the link), so a restart never
 * doubles it and a server that was down on Monday still sends it.
 * Modules are imported lazily, like the other boot schedulers.
 */
const INTERVAL_MS = 60 * 60 * 1000;

export function startFillingReportScheduler(): void {
  const run = async () => {
    try {
      const [{ londonDateString, londonHour, addDaysToDateString }, { mondayOf }, { FOUNDER_EMAILS }, { reportWeekDue }, { ensureFillingReportTodo }] = await Promise.all([
        import("./london-time"), import("../routes/morning-meetings"), import("../routes/lean-reviews"),
        import("./filling-balance"), import("../services/filling-report"),
      ]);
      const today = londonDateString();
      const monday = mondayOf(today);
      const week = reportWeekDue({ today, weekdayMon0: today === monday ? 0 : 1, hour: londonHour(), mondayOfToday: monday, addDays: addDaysToDateString });
      if (!week) return;
      const label = `week of ${new Date(`${week}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`;
      const added = await ensureFillingReportTodo(week, [...FOUNDER_EMAILS], label);
      if (added) console.log(`[filling-report] to-do added for the ${label}`);
    } catch (err) {
      console.warn("[filling-report] weekly to-do failed (will retry next hour):", err);
    }
  };
  setTimeout(run, 25_000);
  setInterval(run, INTERVAL_MS);
}
