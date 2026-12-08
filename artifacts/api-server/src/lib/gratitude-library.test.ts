import { describe, expect, it } from "vitest";
import { nextLibraryPhoto } from "./gratitude-library";

const p = (id: number, useCount: number, lastUsedAt: string | null = null) => ({ id, useCount, lastUsedAt });

describe("nextLibraryPhoto", () => {
  it("nothing in the library, nothing to show", () => {
    expect(nextLibraryPhoto([])).toBeNull();
  });
  it("a new, never-used picture always goes first", () => {
    const photos = [p(1, 3, "2026-12-01T08:00:00Z"), p(2, 3, "2026-12-02T08:00:00Z"), p(3, 0)];
    expect(nextLibraryPhoto(photos)?.id).toBe(3);
  });
  it("several unused: the one added first", () => {
    expect(nextLibraryPhoto([p(5, 0), p(4, 0), p(6, 1, "2026-12-01T08:00:00Z")])?.id).toBe(4);
  });
  it("all used the same: the one used longest ago", () => {
    const photos = [p(1, 2, "2026-12-03T08:00:00Z"), p(2, 2, "2026-12-01T08:00:00Z"), p(3, 2, "2026-12-02T08:00:00Z")];
    expect(nextLibraryPhoto(photos)?.id).toBe(2);
  });
  it("the least used wins over the one used longest ago", () => {
    expect(nextLibraryPhoto([p(1, 5, "2026-01-01T08:00:00Z"), p(2, 1, "2026-12-07T08:00:00Z")])?.id).toBe(2);
  });
  it("rotates through ten, then starts again", () => {
    let photos = Array.from({ length: 10 }, (_, i) => p(i + 1, 0));
    const shown: number[] = [];
    for (let day = 1; day <= 12; day++) {
      const next = nextLibraryPhoto(photos)!;
      shown.push(next.id);
      photos = photos.map(x => x.id === next.id ? p(x.id, x.useCount + 1, `2026-12-${String(day).padStart(2, "0")}T08:00:00Z`) : x);
    }
    expect(shown).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1, 2]);
  });
  it("asking for a different one skips the one on the slide — unless it's the only one", () => {
    expect(nextLibraryPhoto([p(1, 0), p(2, 4, "2026-12-01T08:00:00Z")], 1)?.id).toBe(2);
    expect(nextLibraryPhoto([p(1, 7, "2026-12-01T08:00:00Z")], 1)?.id).toBe(1);
  });
});
