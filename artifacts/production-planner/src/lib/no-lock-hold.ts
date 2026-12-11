/**
 * "Don't lock me out while I'm in the middle of this."
 *
 * Graeme, 11 Dec 2026 (Objective D, goods-in that can be trusted): he was
 * entering use-by dates on a big delivery, the iPad screen slept, and he came
 * back to the PIN pad and then the dashboard — everything typed was gone.
 * "I need that to never log out."
 *
 * A screen that holds unsaved work takes a hold while it is open. While any
 * hold is out, the idle timeout is treated as unlimited (auth-context reads
 * noLockHeld()), so the idle PIN lock and the quiet bundle reload don't fire.
 * Holds are counted, so two open screens don't release each other.
 *
 * This is deliberately narrow: only the idle rules. Signing out, the server's
 * own session rules and the nightly PIN reset are untouched.
 */
let holds = 0;

export function takeNoLockHold(): () => void {
  holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds = Math.max(0, holds - 1);
  };
}

export function noLockHeld(): boolean {
  return holds > 0;
}

/** The idle allowance to use: unlimited while a hold is out. */
export function idleAllowanceMs(normalMs: number): number {
  return noLockHeld() ? Number.POSITIVE_INFINITY : normalMs;
}
