/** QBO_DISABLED=1 switches QuickBooks off on this server (Graeme, 2 Dec 2026).
 *  For local and test servers: the local database is a copy of live and holds
 *  the LIVE QuickBooks tokens — a refresh from here rotates them and signs the
 *  live app out. Never set on live. Pure. */
export function qboDisabled(env: Record<string, string | undefined> = process.env): boolean {
  return env["QBO_DISABLED"] === "1" || env["QBO_DISABLED"] === "true";
}
