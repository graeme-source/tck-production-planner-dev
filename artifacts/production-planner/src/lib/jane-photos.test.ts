import { describe, it, expect } from "vitest";
import { attachmentNote, filesForReport, fitWithin, forJane, wordsForTurn, wordsOnly, JANE_MAX_CHAT_IMAGES, type JaneImage, type PhotoTurn } from "./jane-photos";

// Report #423 (Ji-Hey, 30 Nov 2026): the chat with AI Jane had no photo
// option. Photos are now added in the chat, Jane looks at them, and the same
// files arrive on the report form without being added twice.
const photo = (name: string) => ({ name, type: "image/jpeg" }) as unknown as File;
const video = (name: string) => ({ name, type: "video/mp4" }) as unknown as File;
const img = (n: number): JaneImage => ({ mediaType: "image/jpeg", data: `AAAA${n}` });

describe("filesForReport", () => {
  it("carries every photo and video from the chat to the report form, in order, once each", () => {
    const a = photo("label.jpg"), b = video("clip.mp4"), c = photo("damage.jpg"), waiting = photo("not-sent.jpg");
    const turns: PhotoTurn[] = [
      { role: "user", text: "this is the label", files: [a, b], images: [img(1)] },
      { role: "assistant", text: "Thanks, I can see it." },
      { role: "user", text: "and the damage", files: [c], images: [img(2)] },
    ];
    expect(filesForReport(turns, [waiting])).toEqual([a, b, c, waiting]);
  });

  it("is empty when nothing was added", () => {
    expect(filesForReport([{ role: "user", text: "the oven is beeping" }])).toEqual([]);
  });
});

describe("forJane", () => {
  it("sends Jane the pictures with the message they came with", () => {
    const sent = forJane([{ role: "user", text: "this is the label", files: [photo("a.jpg")], images: [img(1)] }]);
    expect(sent).toEqual([{ role: "user", text: "this is the label\n[Added 1 photo]", images: [img(1)] }]);
  });

  it("keeps only the newest pictures in a long chat, never more than the server takes", () => {
    const turns: PhotoTurn[] = [];
    for (let i = 0; i < JANE_MAX_CHAT_IMAGES + 3; i++) {
      turns.push({ role: "user", text: `photo ${i}`, files: [photo(`${i}.jpg`)], images: [img(i)] }, { role: "assistant", text: "ok" });
    }
    const sent = forJane(turns);
    expect(sent.reduce((n, t) => n + (t.images?.length ?? 0), 0)).toBe(JANE_MAX_CHAT_IMAGES);
    expect(sent[0].images).toBeUndefined();
    expect(sent[sent.length - 2].images).toEqual([img(JANE_MAX_CHAT_IMAGES + 2)]);
    // …but every dropped picture's file still goes with the report.
    expect(filesForReport(turns)).toHaveLength(JANE_MAX_CHAT_IMAGES + 3);
  });
});

describe("wordsOnly / attachmentNote / wordsForTurn", () => {
  it("marks what was attached in the words kept with the report", () => {
    expect(wordsOnly([{ role: "user", text: "look", files: [photo("a"), photo("b"), video("c")] }]))
      .toEqual([{ role: "user", text: "look\n[Added 2 photos and 1 video]" }]);
    expect(attachmentNote([])).toBe("");
    expect(attachmentNote([video("c")])).toBe("[Added 1 video]");
  });

  it("gives a photo sent on its own some words, so it can be sent without typing", () => {
    expect(wordsForTurn("  ", [photo("a")])).toBe("Here's a photo.");
    expect(wordsForTurn("", [photo("a"), photo("b")])).toBe("Here are some photos.");
    expect(wordsForTurn("", [video("a")])).toBe("Here's what I've added.");
    expect(wordsForTurn(" the label ", [photo("a")])).toBe("the label");
    expect(wordsForTurn("", [])).toBe("");
  });
});

describe("fitWithin", () => {
  it("shrinks a big photo to fit, keeping its shape, and never enlarges a small one", () => {
    expect(fitWithin(4032, 3024, 1568)).toEqual({ width: 1568, height: 1176 });
    expect(fitWithin(3024, 4032, 1568)).toEqual({ width: 1176, height: 1568 });
    expect(fitWithin(800, 600, 1568)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(0, 0)).toEqual({ width: 0, height: 0 });
  });
});
