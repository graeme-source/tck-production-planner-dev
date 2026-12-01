import { describe, it, expect } from "vitest";
import { draftFromTheirWords, keepKnownPath, keepKnownSops, keepLatestImages, liveTurnContent, trimLiveHistory, MAX_LIVE_IMAGES, MAX_LIVE_TURNS, type LiveImage, type LiveTurn } from "./report-live-chat-rules";

const turns = (n: number): LiveTurn[] => Array.from({ length: n }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", text: `t${i}` }));

describe("trimLiveHistory", () => {
  it("keeps a short chat as it is", () => {
    expect(trimLiveHistory(turns(5))).toEqual(turns(5));
  });
  it("keeps the opening message and the latest turns, still alternating", () => {
    const out = trimLiveHistory(turns(40));
    expect(out.length).toBeLessThanOrEqual(MAX_LIVE_TURNS);
    expect(out[0].text).toBe("t0");
    expect(out[out.length - 1].text).toBe("t39");
    for (let i = 1; i < out.length; i++) expect(out[i].role).not.toBe(out[i - 1].role);
  });
});

describe("draftFromTheirWords", () => {
  it("uses only what the person said", () => {
    expect(draftFromTheirWords([{ role: "user", text: "Oven 2 won't heat" }, { role: "assistant", text: "Is it on?" }, { role: "user", text: " Yes " }]))
      .toBe("Oven 2 won't heat\n\nYes");
  });
});

describe("keepKnownSops / keepKnownPath", () => {
  it("only lets through SOPs and paths Jane actually found", () => {
    const seen = new Map([[4, "Oven start-up"], [9, "Deep clean"]]);
    expect(keepKnownSops([4, "9", 77, 4], seen)).toEqual([{ id: 4, title: "Oven start-up" }, { id: 9, title: "Deep clean" }]);
    expect(keepKnownSops("4", seen)).toEqual([]);
    expect(keepKnownPath("/orders", new Set(["/orders"]))).toBe("/orders");
    expect(keepKnownPath("/made-up", new Set(["/orders"]))).toBeNull();
  });
});

// Report #423 (Ji-Hey, 30 Nov 2026): the chat with Jane had no photo option.
// Photos added in the chat now reach Jane as pictures she can look at.
describe("photos in the chat", () => {
  const img = (n: number): LiveImage => ({ mediaType: "image/jpeg", data: `AAAA${n}` });

  it("gives Jane the photo itself, before the words", () => {
    const content = liveTurnContent({ role: "user", text: "this is the label", images: [img(1)] });
    expect(content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA1" } },
      { type: "text", text: "this is the label" },
    ]);
  });

  it("leaves a turn with no photo as plain words, and never sends a picture as Jane", () => {
    expect(liveTurnContent({ role: "user", text: "hello" })).toBe("hello");
    expect(liveTurnContent({ role: "assistant", text: "hi", images: [img(1)] })).toBe("hi");
  });

  it("keeps the photos through trimming a long chat", () => {
    const h: LiveTurn[] = [{ role: "user", text: "look", images: [img(1)] }, { role: "assistant", text: "I see" }];
    expect(trimLiveHistory(h)[0].images).toEqual([img(1)]);
  });

  it("keeps only the newest photos, and every turn's words", () => {
    const h: LiveTurn[] = [];
    for (let i = 0; i < MAX_LIVE_IMAGES + 2; i++) {
      h.push({ role: "user", text: `photo ${i}`, images: [img(i)] }, { role: "assistant", text: "ok" });
    }
    const kept = keepLatestImages(h);
    expect(kept.map(t => t.text)).toEqual(h.map(t => t.text));
    expect(kept[0].images).toBeUndefined();
    expect(kept[2].images).toBeUndefined();
    expect(kept[4].images).toEqual([img(2)]);
    expect(kept.reduce((n, t) => n + (t.images?.length ?? 0), 0)).toBe(MAX_LIVE_IMAGES);
  });

  it("keeps the newest of several photos sent together", () => {
    const kept = keepLatestImages([{ role: "user", text: "three", images: [img(1), img(2), img(3)] }], 2);
    expect(kept[0].images).toEqual([img(2), img(3)]);
  });
});
