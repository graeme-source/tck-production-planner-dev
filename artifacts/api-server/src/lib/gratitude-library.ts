/**
 * Which picture from a person's gratitude library goes on the slide next —
 * PURE (Graeme, 8 Dec 2026; Objective D).
 *
 * "If I upload 10, it will just rotate through those images and remember
 * which ones it's used. If I add new ones, it always prioritises the ones I
 * haven't used. I could add one every day, and it would always use the new
 * one ... always with the least used at the forefront."
 *
 * So: the least-used picture first. Among equals, one never used before one
 * that has been, then the one used longest ago, then the one added first.
 */
export interface LibraryPhoto {
  id: number;
  useCount: number;
  /** ISO time it last went on a slide; null = never. */
  lastUsedAt: string | null;
}

export function nextLibraryPhoto<T extends LibraryPhoto>(photos: readonly T[], exceptId?: number | null): T | null {
  // Skipping the one on the slide now only makes sense when there's another.
  const pool = photos.length > 1 && exceptId != null ? photos.filter(p => p.id !== exceptId) : [...photos];
  if (pool.length === 0) return null;
  return [...pool].sort((a, b) =>
    a.useCount - b.useCount
    || (a.lastUsedAt == null ? 0 : 1) - (b.lastUsedAt == null ? 0 : 1)
    || (a.lastUsedAt ?? "").localeCompare(b.lastUsedAt ?? "")
    || a.id - b.id,
  )[0]!;
}

/** Most pictures one person can keep, and the image types taken. */
export const LIBRARY_MAX_PHOTOS = 300;
export const LIBRARY_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif"] as const;
