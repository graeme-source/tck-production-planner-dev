/**
 * The new-message alert (Graeme, 30 Nov 2026): "play a little incoming
 * message sound and a little animation on the messages button so it's very
 * obvious. Ding, and then the animation."
 *
 * announceNewMessage() plays a two-note chime and tells every Messages
 * button to ring (NEW_MESSAGE_EVENT). It's called from both places that
 * notice a new message — the pop-up cards (every 20 s) and the unread count
 * going up (catches must-confirm messages too) — so it's held to one chime
 * per few seconds however many notice it at once.
 *
 * iPads (Safari) only let a page make sound after a tap on it, so the audio
 * is unlocked on the first tap anywhere; station screens get tapped all day.
 * Sound is best effort: if the device won't play it, the animation still runs.
 */
export const NEW_MESSAGE_EVENT = "tck:new-message";

/** One chime however many places notice the same message. */
export const CHIME_GAP_MS = 4000;

let ctx: AudioContext | null = null;
let lastChimeAt = -Infinity;

function audio(): AudioContext | null {
  if (ctx) return ctx;
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) return null;
  try { ctx = new Ctor(); } catch { return null; }
  return ctx;
}

/** Unlock audio on the first tap or key press (Safari's rule). */
function unlockOnce() {
  const unlock = () => {
    const c = audio();
    if (c && c.state === "suspended") void c.resume().catch(() => {});
    window.removeEventListener("pointerdown", unlock, true);
    window.removeEventListener("keydown", unlock, true);
  };
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("keydown", unlock, true);
}
if (typeof window !== "undefined") unlockOnce();

/** Should a chime play now? Pure, for the test. */
export function chimeDue(now: number, last: number, gap = CHIME_GAP_MS): boolean {
  return now - last >= gap;
}

/** A soft two-note "ding-ding", bell-like (quick strike, slow fade). */
export function playMessageChime(now = Date.now()) {
  if (!chimeDue(now, lastChimeAt)) return;
  lastChimeAt = now;
  const c = audio();
  if (!c) return;
  try {
    if (c.state === "suspended") void c.resume().catch(() => {});
    const strike = (at: number, freq: number) => {
      // The note plus a quieter octave above it gives the bell its shimmer.
      for (const [f, level] of [[freq, 0.32], [freq * 2, 0.08]] as const) {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, at);
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(level, at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start(at);
        osc.stop(at + 0.95);
      }
    };
    const t = c.currentTime + 0.02;
    strike(t, 1046.5); // C6
    strike(t + 0.16, 1568); // G6
  } catch {
    // Sound is best effort; the animation still shows.
  }
}

let lastAnnouncedAt = -Infinity;

/**
 * Ding, then every Messages button rings. `unlessAnnouncedWithin`: skip if
 * the same message was probably announced already — the unread count
 * (checked once a minute) passes it when the pop-up cards (every 20 s) got
 * there first.
 */
export function announceNewMessage(opts: { unlessAnnouncedWithin?: number } = {}) {
  const now = Date.now();
  if (opts.unlessAnnouncedWithin != null && now - lastAnnouncedAt < opts.unlessAnnouncedWithin) return;
  lastAnnouncedAt = now;
  playMessageChime(now);
  window.dispatchEvent(new Event(NEW_MESSAGE_EVENT));
}

/** Has the unread count gone up since the last look? Null = first look. */
export function unreadWentUp(previous: number | null, now: number): boolean {
  return previous != null && now > previous;
}
