/**
 * The Messages button — same place on every page (Graeme, 2026-10-07): in
 * the top bar beside the bell on ordinary pages, and in the same spot on
 * station screens. The badge is your unread count (red when something is
 * waiting for you to confirm). Opens the chat panel.
 *
 * Also opens itself when:
 *   - a station banner's "Reply" asks (openMessages(key)), and
 *   - the app is opened from a message push (/?messages=<chat>).
 *
 * A new message dings and makes the button ring for a few seconds (Graeme,
 * 30 Nov 2026) — lib/message-alert.ts.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MessageCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { useMessagesUnread, OPEN_MESSAGES_EVENT } from "./messages-api";
import { MessagesPanel } from "./messages-panel";
import { MessageToasts } from "./message-toasts";
import { announceNewMessage, NEW_MESSAGE_EVENT, unreadWentUp } from "@/lib/message-alert";

/** How long the button rings after a new message. */
const RING_MS = 8000;
/** The unread count is checked once a minute: a rise within this long of an
 *  announcement is the same message the pop-up cards already announced. */
const SAME_MESSAGE_MS = 75_000;

export function MessagesButton({ at = [], className, labelAlways = false }: {
  at?: string[];
  className?: string;
  /** Show the word "Messages" at every width (the phone's top-bar menu). */
  labelAlways?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [initialKey, setInitialKey] = useState<string | null>(null);
  const unread = useMessagesUnread(at, open);
  const count = unread.data?.unread ?? 0;
  const waiting = (unread.data?.pendingAcks ?? 0) > 0;

  // Ring for a few seconds whenever a new message arrives.
  const [ringing, setRinging] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ring = () => {
      setRinging(true);
      clearTimeout(timer);
      timer = setTimeout(() => setRinging(false), RING_MS);
    };
    window.addEventListener(NEW_MESSAGE_EVENT, ring);
    return () => { window.removeEventListener(NEW_MESSAGE_EVENT, ring); clearTimeout(timer); };
  }, []);
  // The unread count going up also announces it (catches must-confirm
  // messages, which don't pop up as cards).
  const lastUnread = useRef<number | null>(null);
  const unreadTotal = unread.data ? unread.data.unread + unread.data.pendingAcks : null;
  useEffect(() => {
    if (unreadTotal == null) return;
    if (!open && unreadWentUp(lastUnread.current, unreadTotal)) announceNewMessage({ unlessAnnouncedWithin: SAME_MESSAGE_MS });
    lastUnread.current = unreadTotal;
  }, [unreadTotal, open]);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const key = (e as CustomEvent<{ conversationKey?: string }>).detail?.conversationKey ?? null;
      setInitialKey(key);
      setOpen(true);
    };
    window.addEventListener(OPEN_MESSAGES_EVENT, onOpen);
    // Tapped a message push: /?messages=u:3,u:7
    const params = new URLSearchParams(window.location.search);
    const fromPush = params.get("messages");
    if (fromPush) {
      setInitialKey(fromPush);
      setOpen(true);
      params.delete("messages");
      const qs = params.toString();
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
    }
    return () => window.removeEventListener(OPEN_MESSAGES_EVENT, onOpen);
  }, []);

  return (
    <>
      <button
        onClick={() => { setInitialKey(null); setOpen(true); setRinging(false); }}
        className={cn(
          "relative flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-semibold border transition-colors flex-shrink-0",
          ringing && "message-ringing",
          count > 0 || waiting ? "border-primary text-primary bg-primary/10 hover:bg-primary/15" : "border-border text-muted-foreground hover:text-foreground hover:bg-secondary/60",
          className,
        )}
        title="Messages"
        aria-label={count > 0 ? `Messages, ${count} unread` : "Messages"}
        data-testid="messages-button"
      >
        <MessageCircle className={cn("w-4 h-4", ringing && "message-ringing-icon")} />
        <span className={labelAlways ? undefined : "hidden sm:inline"}>Messages</span>
        {(count > 0 || waiting) && (
          <span className={cn(
            "absolute -top-2 -right-2 min-w-[20px] h-5 px-1 rounded-full text-[11px] font-bold flex items-center justify-center text-white",
            waiting ? "bg-red-600" : "bg-primary",
          )}>
            {ringing && <span className={cn("absolute inset-0 rounded-full animate-ping motion-reduce:hidden", waiting ? "bg-red-600" : "bg-primary")} aria-hidden />}
            <span className="relative">{count > 99 ? "99+" : count || "!"}</span>
          </span>
        )}
      </button>
      {open && createPortal(
        <MessagesPanel at={at} initialKey={initialKey} onClose={() => setOpen(false)} />,
        document.body,
      )}
      {/* New messages pop up as swipe-away cards (2026-10-26). */}
      <MessageToasts at={at} paused={open} />
    </>
  );
}
