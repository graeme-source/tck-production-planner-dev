/**
 * Client-side helpers for the issue pipeline (docs/ISSUE_PIPELINE.md): the
 * shapes the Fix queue and the reporter's "fixed — please test" pop-up read,
 * plus the small pure bits they share (unit-tested alongside).
 */

export type TriageLane = "defect" | "data_fix" | "understanding" | "improvement" | "needs_info" | "not_app";
export type TriageStatus = "proposed" | "approved" | "rejected" | "in_progress" | "fixed" | "wont_fix" | "answered" | "dismissed";
export type FixQueueTab = "proposed" | "in_progress" | "snoozed" | "approved" | "fixed" | "rejected" | "no_action";

export interface Triage {
  id: number;
  andonIssueId: number;
  lane: TriageLane;
  verdictSummary: string;
  explanation: string;
  proposedFix: string;
  objective: string | null;
  blastRadius: "low" | "medium" | "high";
  confidence: "low" | "medium" | "high";
  behaviourChange: boolean;
  questionForGraeme: string | null;
  /** Claude's draft message to the reporter — pre-fills "Message the reporter". */
  suggestedReply: string | null;
  /** Claude verified nothing needs doing (already fixed/built, withdrawn,
   *  not a problem) — the card offers Dismiss instead of Approve. */
  noActionNeeded: boolean;
  /** "Not now" — off To review until then (null = not snoozed). */
  snoozedUntil: string | null;
  /** "Dismiss — no action": out of the queue silently (null = not). */
  noActionAt?: string | null;
  noActionBy?: string | null;
  /** The day the fix/feature went live. */
  completedOn: string | null;
  /** The improvement credited to the reporter when this closed. */
  improvementId: number | null;
  relatedIssueIds: number[];
  causeTag: string | null;
  status: TriageStatus;
  awaitingRetriage: boolean;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  fixRef: string | null;
  fixedAt: string | null;
  issueResolvedAt: string | null;
  triagedAt: string;
  triagedBy: string;
  /** Graeme messaged the reporter and is waiting for their answer. */
  awaitingReporterSince?: string | null;
  /** The reporter answered and Graeme hasn't looked yet — "New reply". */
  reporterReplyAt?: string | null;
}

export interface IssueView {
  id: number;
  createdAt: string;
  area: string | null;
  category: string;
  severity: "yellow" | "red" | "green";
  station: string;
  description: string | null;
  reportContext: string | null;
  reporter: { id: number | null; name: string | null };
  resolved: { at: string; byName: string | null } | null;
  comments: Array<{ id: number; author: string | null; text: string; createdAt: string }>;
  attachments: Array<{ id: number; kind: string; mime: string; fileName: string | null; createdAt: string; url: string }>;
}

export interface FixNoticeSummary {
  id: number;
  andonIssueId: number;
  userId: number;
  kind: "fixed" | "message";
  ackAction: "test_now" | "later" | null;
  acknowledgedAt: string | null;
  createdAt: string;
}

export interface ThreadEntry {
  at: string;
  who: "claude" | "you" | "reporter";
  /** who "you": "reply" = to Claude (the reporter never sees it), "message"
   *  = to the reporter. who "reporter": "reply" = their words, "read" = a
   *  read receipt ("Got it"), not a reply. */
  kind: "question" | "recommendation" | "reply" | "message" | "decision" | "read";
  text: string;
}

export interface FixQueueItem {
  triage: Triage;
  /** Which tab the card is in now (shown on search results). */
  tab?: FixQueueTab;
  issue: IssueView | null;
  notices: FixNoticeSummary[];
  /** The back-and-forth on this card, oldest first. */
  thread?: ThreadEntry[];
  /** The reporter's replies Graeme hasn't read yet (21 Oct 2026). */
  unreadReplies?: number;
  latestUnreadAt?: string | null;
  /** Approved with "Send and fix it this way" (2026-10-15): Claude builds it
   *  from Graeme's words on its next run, without asking again. */
  fixNow?: boolean;
  /** People who pressed "Keep me posted" rather than report it again. */
  followers?: number;
  related: Array<{ id: number; description: string | null; station: string | null; reporterName: string | null; createdAt: string | null; resolvedAt: string | null; triageStatus: TriageStatus | null }>;
}

export interface FixQueueResponse {
  tab: FixQueueTab;
  /** Set when this is a search across every tab. */
  q?: string | null;
  counts: Record<TriageStatus, number> & { awaitingReply: number };
  /** Cards per tab, bucketed server-side by the same rule as the lists. */
  tabCounts?: Partial<Record<FixQueueTab, number>>;
  items: FixQueueItem[];
}

export interface MyFixedNotice {
  id: number;
  andonIssueId: number;
  /** 'fixed' = "your report has been fixed"; 'message' = a reply from Graeme. */
  kind: "fixed" | "message";
  quote: string;
  whatChanged: string;
  testPath: string | null;
  createdAt: string;
  reportedAt: string;
  station: string;
  /** Every comment on the report (Graeme's messages, their replies), oldest
   *  first — the pop-up shows it as a chat (21 Oct 2026). */
  conversation?: ReporterChatEntry[];
}

export interface ReporterChatEntry {
  id: number;
  at: string;
  who: "me" | "them";
  name: string;
  text: string;
}

/**
 * The reporter's pop-up as a chat (21 Oct 2026): everything said on the
 * report BEFORE Graeme's newest message, then that message, highlighted.
 * If two messages went before they looked, the pop-up only carries the
 * newest — the earlier one is in `earlier`, so nothing is missed.
 */
export function noticeChat(conversation: ReporterChatEntry[] | undefined, whatChanged: string): { earlier: ReporterChatEntry[]; latest: string } {
  const list = conversation ?? [];
  let at = -1;
  list.forEach((e, i) => { if (e.who === "them" && e.text.trim() === whatChanged.trim()) at = i; });
  return { earlier: at === -1 ? list : list.slice(0, at), latest: whatChanged };
}

/** "Graeme Carter" → "Graeme" for chat headings; "You" stays "You". */
export function chatFirstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** What the "Fix queue" nav count reads. */
export interface FixQueueUnread {
  cards: number;
  replies: number;
  items: Array<{ triageId: number; andonIssueId: number; count: number; reporterName: string | null }>;
}

export const LANE_LABELS: Record<TriageLane, string> = {
  defect: "Defect",
  data_fix: "Data fix",
  understanding: "Understanding",
  improvement: "Improvement",
  needs_info: "Needs more info",
  not_app: "Not an app issue",
};

/** Count shown on each Fix queue tab. Rejected also holds won't-fix. */
export function tabCount(data: Pick<FixQueueResponse, "counts" | "tabCounts"> | undefined, tab: FixQueueTab): number {
  if (!data) return 0;
  // The server buckets every card by one rule (waiting-on-Claude → In
  // progress, snoozed → Snoozed); use its numbers when present.
  const fromServer = data.tabCounts?.[tab];
  if (fromServer != null) return fromServer;
  const counts = data.counts;
  if (tab === "rejected") return (counts.rejected ?? 0) + (counts.wont_fix ?? 0);
  if (tab === "fixed") return (counts.fixed ?? 0) + (counts.answered ?? 0) + (counts.dismissed ?? 0);
  if (tab === "proposed") return Math.max(0, (counts.proposed ?? 0) - (counts.awaitingReply ?? 0));
  if (tab === "snoozed" || tab === "no_action") return 0;
  return counts[tab] ?? 0;
}

/**
 * The server only ever stores in-app paths, but the pop-up navigates on
 * whatever it is given — so it checks again: a single leading "/", no
 * protocol-relative "//", no backslashes or whitespace. Anything else means
 * no "Test it now" button, never an off-site jump.
 */
export function safeTestPath(p: string | null | undefined): string | null {
  if (!p) return null;
  const t = p.trim();
  if (!t.startsWith("/") || t.startsWith("//")) return null;
  if (/[\s\\]/.test(t)) return null;
  if (/^\/[a-z][a-z0-9+.-]*:/i.test(t)) return null;
  return t;
}

/** "Reporter notified — tested it now" etc., for the Fix queue card. */
export function noticeStatusLine(n: Pick<FixNoticeSummary, "ackAction" | "acknowledgedAt"> & { kind?: FixNoticeSummary["kind"] }): string {
  if (n.kind === "message") return n.acknowledgedAt ? "Your message — reporter has read it" : "Your message — not seen yet";
  if (!n.acknowledgedAt) return "Reporter notified — not seen yet";
  return n.ackAction === "test_now" ? "Reporter notified — testing it now" : "Reporter notified — will test later";
}

/**
 * Batched reporter pop-up (Graeme, 2026-09-24): when several updates are
 * waiting, one pop-up lists them all instead of a string of separate ones.
 * Wording depends on what's in the batch — fixes to test, replies to read.
 */
export function batchedNoticeCopy(notices: Array<Pick<MyFixedNotice, "kind">>): { heading: string; button: string } {
  const fixes = notices.filter(n => n.kind !== "message").length;
  const replies = notices.length - fixes;
  const heading = fixes > 0 && replies === 0
    ? `${fixes} of your reports ${fixes === 1 ? "has" : "have"} been fixed`
    : replies > 0 && fixes === 0
      ? `${replies} ${replies === 1 ? "reply" : "replies"} to your reports`
      : `Updates on ${notices.length} of your reports`;
  const button = fixes > 0 ? (fixes === 1 ? "Got it — I'll test it" : "Got it — I'll test them") : "Got it";
  return { heading, button };
}

/**
 * The card as it stands the moment Graeme sends "Reply to Claude" — mirrors
 * the server (replyToClaudePlan): back to 'proposed', flagged for Claude,
 * un-snoozed and un-dismissed, with his words added to the conversation.
 * Used to show "Sent — Claude will look at this on its next pass" straight
 * away instead of the card vanishing to another tab.
 */
export function withReplySent(item: FixQueueItem, note: string, now: Date = new Date(), fixNow = false): FixQueueItem {
  const at = now.toISOString();
  return {
    ...item,
    // "Send and fix it this way": straight to Approved, not back to Claude.
    fixNow,
    triage: {
      ...item.triage,
      status: fixNow ? "approved" : "proposed",
      awaitingRetriage: !fixNow,
      snoozedUntil: null,
      noActionAt: null,
      noActionBy: null,
      decisionNote: note,
      decidedAt: at,
    },
    thread: [
      ...(item.thread ?? []),
      { at, who: "you", kind: "reply", text: note },
      ...(fixNow ? [{ at, who: "you" as const, kind: "decision" as const, text: "Approved — fix it the way you said" }] : []),
    ],
  };
}

// ── Talking with the reporter (Graeme, 2026-10-13) ──────────────────────────

/** Tab names as the Fix queue shows them — also on search results, so a card
 *  that moved (#323 went to Done) says where it is now. */
export const QUEUE_TAB_LABELS: Record<FixQueueTab, string> = {
  proposed: "To review",
  in_progress: "In progress",
  snoozed: "Snoozed",
  approved: "Approved",
  fixed: "Done",
  rejected: "Rejected",
  no_action: "Dismissed",
};

const LONDON_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });
const LONDON_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
const LONDON_DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short" });

/** "12:09" today, "Mon 12 Oct, 12:09" any other day (London clock). */
export function clockLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return LONDON_DAY.format(d) === LONDON_DAY.format(now) ? LONDON_TIME.format(d) : `${LONDON_DATE.format(d)}, ${LONDON_TIME.format(d)}`;
}

/** "Waiting for Jane's reply · asked 12:09", or null when not waiting. */
export function waitingForReporterLabel(t: Pick<Triage, "awaitingReporterSince">, firstName: string, now: Date = new Date()): string | null {
  if (!t.awaitingReporterSince) return null;
  return `Waiting for ${firstName}'s reply · asked ${clockLabel(t.awaitingReporterSince, now)}`;
}

/** What the reporter has WRITTEN since Graeme last wrote to them (oldest
 *  first). A "Got it" read receipt is not a reply (21 Oct 2026). */
export function newReporterWords(thread: ThreadEntry[]): ThreadEntry[] {
  let lastMine = -1;
  thread.forEach((e, i) => { if (e.who === "you" && e.kind === "message") lastMine = i; });
  return thread.slice(lastMine + 1).filter(e => e.who === "reporter" && e.kind === "reply");
}

export interface ChatLine {
  /** right = Graeme; left = the reporter or Claude; centre = a small note
   *  (a decision, a read receipt). */
  side: "left" | "right" | "centre";
  tone: "you" | "reporter" | "claude" | "note";
  /** Who, as the bubble's heading: "Jane", "Claude", "You → Jane",
   *  "You → Claude (Jane doesn't see this)". */
  label: string;
  text: string;
}

/**
 * How one conversation entry reads on the Fix queue card (21 Oct 2026):
 * one chat, oldest at the top. Graeme on the right; the reporter (by first
 * name) and Claude on the left; decisions and read receipts as small
 * centred notes. Graeme's replies to Claude are marked as private, so it's
 * clear which of his words the reporter has seen.
 */
export function chatLine(e: ThreadEntry, firstName: string): ChatLine {
  if (e.who === "reporter") {
    return e.kind === "reply"
      ? { side: "left", tone: "reporter", label: firstName, text: e.text }
      : { side: "centre", tone: "note", label: firstName, text: `${firstName} — ${e.text.charAt(0).toLowerCase()}${e.text.slice(1)}` };
  }
  if (e.who === "claude") {
    return { side: "left", tone: "claude", label: e.kind === "question" ? "Claude asks you" : "Claude", text: e.text };
  }
  if (e.kind === "message") return { side: "right", tone: "you", label: `You → ${firstName}`, text: e.text };
  if (e.kind === "reply") return { side: "right", tone: "you", label: `You → Claude (${firstName} doesn't see this)`, text: e.text };
  return { side: "centre", tone: "note", label: "You", text: e.text };
}

/** "Jane replied" / "Jane replied · 2 new" for the card strip and badge. */
export function unreadLabel(firstName: string, unread: number): string {
  return unread > 1 ? `${firstName} replied · ${unread} new` : `${firstName} replied`;
}

/** The card the moment Graeme opens (reads) its conversation: badge off,
 *  card left exactly where it is. */
export function withThreadRead(item: FixQueueItem): FixQueueItem {
  return { ...item, unreadReplies: 0, latestUnreadAt: null };
}

/**
 * The card the moment Graeme sends a message — mirrors the server
 * (messagePlan): "Message <name>" keeps the status and starts waiting for
 * them; "Send and close" marks it answered. Either way any "New reply" is
 * now seen and his words join the conversation.
 */
export function withMessageSent(item: FixQueueItem, message: string, close: boolean, now: Date = new Date()): FixQueueItem {
  const at = now.toISOString();
  return {
    ...item,
    unreadReplies: 0,
    latestUnreadAt: null,
    triage: {
      ...item.triage,
      reporterReplyAt: null,
      awaitingReporterSince: close ? null : at,
      ...(close ? { status: "answered" as const, decisionNote: message, decidedAt: at, issueResolvedAt: at } : {}),
    },
    thread: [...(item.thread ?? []), { at, who: "you", kind: "message", text: message }],
  };
}

/**
 * Which actions a Fix queue card offers, and where (Graeme, 2026-09-24).
 * Each action sits inside the thing it affects — Reply on Claude's question,
 * Approve/Dismiss on the proposed fix, Message on the suggested reply — and
 * Approve is NOT offered while Claude is working on his reply: there's a
 * conversation to finish before there's a plan.
 *
 * An open question from Claude does NOT hold Approve back (Graeme, 4 Dec
 * 2026, issue #419: the question was optional — "boxes as well?" — and the
 * missing button stopped him approving the fix as proposed). Answering is
 * still the recommended step; Approve sits beside it.
 */
export function cardActions(t: Pick<Triage, "status" | "questionForGraeme" | "awaitingRetriage" | "noActionNeeded">) {
  const open = t.status === "proposed" || t.status === "approved" || t.status === "rejected";
  const waitingOnClaude = t.status === "proposed" && t.awaitingRetriage;
  const openQuestion = t.status === "proposed" && !!t.questionForGraeme && !t.awaitingRetriage;
  return {
    /** The in-place "Answer Claude" / "Ask Claude first" prompts. */
    canReply: t.status === "proposed" && !t.awaitingRetriage,
    /** "Reply to Claude" in the bottom row — on EVERY card, whatever its
     *  state (Graeme, 2026-10-12): correct its understanding or give a new
     *  instruction even when it hasn't asked anything. A decided or closed
     *  card is reopened for Claude by the reply. */
    canReplyToClaude: true,
    /** Sending a reply from here reopens a decided/closed card. */
    replyReopens: t.status !== "proposed",
    openQuestion,
    waitingOnClaude,
    canDismiss: open && t.noActionNeeded && !openQuestion && !waitingOnClaude,
    canApprove: (t.status === "proposed" || t.status === "rejected") && !t.noActionNeeded && !waitingOnClaude,
    /** Approve is held back because Claude is still working on his reply. */
    approveBlocked: t.status === "proposed" && !t.noActionNeeded && waitingOnClaude,
    canReject: t.status === "proposed" || t.status === "approved",
  };
}

/** One recommended next move per card (Graeme, 2026-11-04): the button
 *  highlighted in the card's single row of actions. */
export type NextStep = "reply_reporter" | "reply_claude" | "dismiss_done" | "approve";

/** Lanes where the answer is usually a message, not a build. */
const ANSWER_LANES: ReadonlySet<TriageLane> = new Set<TriageLane>(["understanding", "not_app", "needs_info"]);

/**
 * What Graeme should do next on this card, or null when the ball isn't in
 * his court. In order: someone replied, Claude asked something, it's
 * already done, the answer is a message, or there's a fix to approve.
 */
export function recommendedStep(item: Pick<FixQueueItem, "triage" | "unreadReplies" | "thread">, hasReporter: boolean): NextStep | null {
  const t = item.triage;
  if (t.noActionAt) return null;
  const a = cardActions(t);
  if (hasReporter && ((item.unreadReplies ?? 0) > 0 || t.reporterReplyAt)) return "reply_reporter";
  if (a.waitingOnClaude) return null;
  if (a.openQuestion) return "reply_claude";
  if (t.status !== "proposed") return a.canDismiss ? "dismiss_done" : null;
  if (t.awaitingReporterSince) return null;
  if (a.canDismiss) return "dismiss_done";
  const messaged = (item.thread ?? []).some(e => e.who === "you" && e.kind === "message");
  const draftReady = hasReporter && !!t.suggestedReply?.trim() && !messaged;
  if (draftReady && ANSWER_LANES.has(t.lane)) return "reply_reporter";
  if (t.proposedFix.trim()) return "approve";
  return draftReady ? "reply_reporter" : "reply_claude";
}

/** Claude's draft reply, while it's still worth sending: not once he's messaged
 *  them, and not once they've written back, which it can't have answered. */
export function proposedReply(t: Pick<Triage, "suggestedReply">, alreadyMessaged: boolean, repliedBack: boolean): string {
  return t.suggestedReply?.trim() && !alreadyMessaged && !repliedBack ? t.suggestedReply : "";
}

/** Where a card stands when there's nothing for Graeme to do. */
export function waitingLine(item: Pick<FixQueueItem, "triage" | "fixNow">, firstName: string, now: Date = new Date()): string | null {
  const t = item.triage;
  if (t.noActionAt) return "Dismissed — nobody was messaged";
  if (t.status === "proposed" && t.awaitingRetriage) return "Waiting for Claude — it answers on its next pass";
  if (t.status === "proposed") return waitingForReporterLabel(t, firstName, now);
  if (t.status === "approved") return item.fixNow ? "Approved — Claude will fix it the way you said" : "Approved — Claude builds this next";
  if (t.status === "in_progress") return "Claude is building this";
  if (t.status === "fixed") return t.issueResolvedAt ? `Live — ${firstName} has been told` : `Built — goes live with the next deploy, then ${firstName} is told`;
  if (t.status === "answered") return `Answered — ${firstName} has your message`;
  if (t.status === "dismissed") return "Closed as already done";
  if (t.status === "rejected" || t.status === "wont_fix") return "Not going ahead";
  return null;
}
