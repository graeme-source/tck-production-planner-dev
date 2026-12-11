// Keep this screen alive while unsaved work is open (Graeme, 11 Dec 2026):
//  1. no idle PIN lock (lib/no-lock-hold.ts), and
//  2. ask the device not to dim or sleep the screen (the Screen Wake Lock
//     API — iPadOS 16.4+, Chrome). The browser drops the lock whenever the
//     page is hidden, so it is asked for again each time it comes back.
// Where the device doesn't support it, or refuses (low power mode), this
// quietly does nothing — the draft saved by the screen is the safety net.
import { useEffect } from "react";
import { takeNoLockHold } from "@/lib/no-lock-hold";

interface WakeLockSentinelLike { release: () => Promise<void> }
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> } };

export function useKeepAwake(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const releaseHold = takeNoLockHold();
    let sentinel: WakeLockSentinelLike | null = null;
    let stopped = false;
    const ask = async () => {
      const wakeLock = (navigator as WakeLockNavigator).wakeLock;
      if (stopped || !wakeLock || document.visibilityState !== "visible") return;
      try {
        const s = await wakeLock.request("screen");
        if (stopped) { void s.release().catch(() => {}); return; }
        sentinel = s;
      } catch { /* not allowed right now — nothing to do */ }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void ask(); };
    void ask();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release().catch(() => {});
      releaseHold();
    };
  }, [active]);
}
