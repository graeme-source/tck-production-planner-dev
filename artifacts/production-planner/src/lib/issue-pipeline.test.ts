import { describe, it, expect } from "vitest";
import { safeTestPath, tabCount, noticeStatusLine, batchedNoticeCopy, cardActions, proposedReply, recommendedStep, waitingLine, withReplySent, type FixQueueItem, type Triage } from "./issue-pipeline";

describe("safeTestPath", () => {
  it("keeps in-app paths", () => {
    expect(safeTestPath("/recipes")).toBe("/recipes");
    expect(safeTestPath(" /plans/12/station/ovens?tab=q ")).toBe("/plans/12/station/ovens?tab=q");
  });
  it("drops anything that could leave the app", () => {
    expect(safeTestPath(null)).toBeNull();
    expect(safeTestPath("")).toBeNull();
    expect(safeTestPath("https://evil.example")).toBeNull();
    expect(safeTestPath("//evil.example")).toBeNull();
    expect(safeTestPath("/\\evil.example")).toBeNull();
    expect(safeTestPath("/javascript:alert(1)")).toBeNull();
    expect(safeTestPath("recipes")).toBeNull();
  });
});

describe("tabCount", () => {
  const counts = { proposed: 3, approved: 1, rejected: 2, in_progress: 0, fixed: 4, wont_fix: 1, awaitingReply: 1 };
  it("reads each tab's count, folding won't-fix into Rejected", () => {
    expect(tabCount({ counts: counts }, "proposed")).toBe(2);
    expect(tabCount({ counts: counts }, "rejected")).toBe(3);
    expect(tabCount(undefined, "fixed")).toBe(0);
  });
  it("Done counts fixed and answered-by-message together", () => {
    expect(tabCount({ counts: { ...counts, fixed: 4, answered: 2 } as typeof counts & { answered: number } }, "fixed")).toBe(6);
    expect(tabCount({ counts: { ...counts, fixed: 1, answered: 1, dismissed: 3 } as typeof counts & { answered: number; dismissed: number } }, "fixed")).toBe(5);
  });
  it("prefers the server's per-tab counts", () => {
    expect(tabCount({ counts, tabCounts: { proposed: 4, in_progress: 5, snoozed: 2 } }, "in_progress")).toBe(5);
    expect(tabCount({ counts, tabCounts: { snoozed: 2 } }, "snoozed")).toBe(2);
  });
  it("To review leaves out cards waiting on Claude's answer to a reply", () => {
    expect(tabCount({ counts: { ...counts, proposed: 2, awaitingReply: 2 } }, "proposed")).toBe(0);
    expect(tabCount({ counts: { ...counts, proposed: 0, awaitingReply: 1 } }, "proposed")).toBe(0);
  });
});

describe("noticeStatusLine", () => {
  it("says whether the reporter has seen it and what they chose", () => {
    expect(noticeStatusLine({ ackAction: null, acknowledgedAt: null })).toMatch(/not seen yet/);
    expect(noticeStatusLine({ ackAction: "test_now", acknowledgedAt: "2026-09-24T10:00:00Z" })).toMatch(/testing it now/);
    expect(noticeStatusLine({ ackAction: "later", acknowledgedAt: "2026-09-24T10:00:00Z" })).toMatch(/will test later/);
  });
  it("a message to the reporter says whether they've read it", () => {
    expect(noticeStatusLine({ kind: "message", ackAction: null, acknowledgedAt: null })).toMatch(/Your message — not seen yet/);
    expect(noticeStatusLine({ kind: "message", ackAction: "later", acknowledgedAt: "2026-09-24T10:00:00Z" })).toMatch(/has read it/);
  });
});

describe("batchedNoticeCopy", () => {
  it("all fixes", () => {
    expect(batchedNoticeCopy([{ kind: "fixed" }, { kind: "fixed" }, { kind: "fixed" }])).toEqual({ heading: "3 of your reports have been fixed", button: "Got it — I'll test them" });
  });
  it("all replies", () => {
    expect(batchedNoticeCopy([{ kind: "message" }, { kind: "message" }])).toEqual({ heading: "2 replies to your reports", button: "Got it" });
  });
  it("a mix", () => {
    expect(batchedNoticeCopy([{ kind: "message" }, { kind: "fixed" }])).toEqual({ heading: "Updates on 2 of your reports", button: "Got it — I'll test it" });
  });
});

describe("cardActions — the right action in the right place", () => {
  const base = { status: "proposed" as const, questionForGraeme: null, awaitingRetriage: false, noActionNeeded: false };
  it("a settled proposal can be approved", () => {
    const a = cardActions(base);
    expect(a.canApprove).toBe(true);
    expect(a.approveBlocked).toBe(false);
  });
  // Regression (Graeme, 4 Dec 2026, issue #419): an optional question from
  // Claude hid the Approve button, so the fix couldn't be approved as proposed.
  it("an open question from Claude does not hide Approve — you can answer or approve", () => {
    const a = cardActions({ ...base, questionForGraeme: "Boxes as well?" });
    expect(a.canApprove).toBe(true);
    expect(a.approveBlocked).toBe(false);
    expect(a.openQuestion).toBe(true);
    expect(a.canReply).toBe(true);
  });
  it("no Approve or Reply while Claude is working on your reply", () => {
    const a = cardActions({ ...base, awaitingRetriage: true });
    expect(a.canApprove).toBe(false);
    expect(a.canReply).toBe(false);
    expect(a.waitingOnClaude).toBe(true);
  });
  it("already done offers Dismiss, never Approve", () => {
    const a = cardActions({ ...base, noActionNeeded: true });
    expect(a.canDismiss).toBe(true);
    expect(a.canApprove).toBe(false);
    expect(a.approveBlocked).toBe(false);
  });
  it("closed cards offer nothing", () => {
    const a = cardActions({ ...base, status: "fixed" as never });
    expect([a.canApprove, a.canDismiss, a.canReply, a.canReject]).toEqual([false, false, false, false]);
  });
  // Regression (Graeme, 2026-10-12): no way to talk back to Claude unless it asked.
  it("Reply to Claude is on every card, whatever its state", () => {
    for (const status of ["proposed", "approved", "rejected", "in_progress", "fixed", "wont_fix", "answered", "dismissed"] as const) {
      for (const awaitingRetriage of [false, true]) {
        const a = cardActions({ ...base, status, awaitingRetriage });
        expect(a.canReplyToClaude).toBe(true);
        expect(a.replyReopens).toBe(status !== "proposed");
      }
    }
  });
});

describe("withReplySent — the card right after Reply to Claude", () => {
  const item = {
    triage: {
      id: 9, andonIssueId: 318, status: "approved", awaitingRetriage: false, snoozedUntil: "2026-10-20T00:00:00Z",
      noActionAt: null, noActionBy: null, decisionNote: null, decidedAt: null,
    },
    issue: null, notices: [], related: [],
    thread: [{ at: "2026-10-11T09:00:00Z", who: "claude", kind: "recommendation", text: "Not a bug" }],
  } as unknown as FixQueueItem;
  it("is back with Claude, shows your words, and keeps the earlier thread", () => {
    const now = new Date("2026-10-12T10:00:00Z");
    const out = withReplySent(item, "Your understanding is wrong — it's the wrapping count", now);
    expect(out.triage.status).toBe("proposed");
    expect(out.triage.awaitingRetriage).toBe(true);
    expect(out.triage.snoozedUntil).toBeNull();
    expect(out.triage.decisionNote).toBe("Your understanding is wrong — it's the wrapping count");
    expect(out.thread).toHaveLength(2);
    expect(out.thread![1]).toEqual({ at: now.toISOString(), who: "you", kind: "reply", text: "Your understanding is wrong — it's the wrapping count" });
    expect(cardActions(out.triage).waitingOnClaude).toBe(true);
    // The original is untouched (it's the rollback copy).
    expect(item.thread).toHaveLength(1);
    expect(item.triage.status).toBe("approved");
  });
  it("'Send and fix it this way' goes straight to Approved with the go-ahead in the thread (2026-10-15)", () => {
    const now = new Date("2026-10-15T09:00:00Z");
    const out = withReplySent({ ...item, triage: { ...item.triage, status: "proposed" } } as FixQueueItem, "Use the wrapping count, not stock", now, true);
    expect(out.triage.status).toBe("approved");
    expect(out.triage.awaitingRetriage).toBe(false);
    expect(out.fixNow).toBe(true);
    expect(out.thread!.slice(-2).map(e => e.text)).toEqual(["Use the wrapping count, not stock", "Approved — fix it the way you said"]);
    expect(cardActions(out.triage).waitingOnClaude).toBe(false);
  });
});

describe("proposedReply", () => {
  it("offers Claude's draft until it's been overtaken", () => {
    expect(proposedReply({ suggestedReply: "Thanks, sorted." }, false, false)).toBe("Thanks, sorted.");
    expect(proposedReply({ suggestedReply: "Thanks, sorted." }, true, false)).toBe("");
    expect(proposedReply({ suggestedReply: "Thanks, sorted." }, false, true)).toBe("");
    expect(proposedReply({ suggestedReply: "  " }, false, false)).toBe("");
  });
});

describe("recommendedStep — the one highlighted button", () => {
  const card = (t: Partial<Triage>, extra: Partial<FixQueueItem> = {}) => ({
    triage: { status: "proposed", lane: "defect", proposedFix: "", suggestedReply: null, questionForGraeme: null, noActionNeeded: false, awaitingRetriage: false, ...t } as Triage,
    ...extra,
  });
  it("puts someone's reply first", () => {
    expect(recommendedStep(card({ proposedFix: "x", questionForGraeme: "ok?" }, { unreadReplies: 1 }), true)).toBe("reply_reporter");
  });
  it("answers Claude's question before anything can be approved", () => {
    expect(recommendedStep(card({ proposedFix: "x", questionForGraeme: "ok?" }), true)).toBe("reply_claude");
  });
  it("offers approval when there's a fix to approve", () => {
    expect(recommendedStep(card({ proposedFix: "x" }), true)).toBe("approve");
  });
  it("dismisses what's already done", () => {
    expect(recommendedStep(card({ noActionNeeded: true }), true)).toBe("dismiss_done");
  });
  it("replies when the answer is a message, not a build", () => {
    expect(recommendedStep(card({ lane: "understanding", proposedFix: "x", suggestedReply: "It's under Orders" }), true)).toBe("reply_reporter");
    expect(recommendedStep(card({ lane: "understanding", proposedFix: "x", suggestedReply: "It's under Orders" }, { thread: [{ at: "", who: "you", kind: "message", text: "hi" }] }), true)).toBe("approve");
  });
  it("recommends nothing while the ball isn't in his court", () => {
    expect(recommendedStep(card({ proposedFix: "x", awaitingRetriage: true }), true)).toBeNull();
    expect(recommendedStep(card({ proposedFix: "x", awaitingReporterSince: "2026-11-04T09:00:00Z" }), true)).toBeNull();
    expect(recommendedStep(card({ status: "in_progress" }), true)).toBeNull();
    expect(recommendedStep(card({ proposedFix: "x", noActionAt: "2026-11-04T09:00:00Z" }), true)).toBeNull();
  });
  it("says where it stands instead", () => {
    expect(waitingLine(card({ status: "fixed" }), "Jane")).toMatch(/next deploy, then Jane is told/);
    expect(waitingLine(card({ status: "approved" }, { fixNow: true }), "Jane")).toMatch(/the way you said/);
  });
});
