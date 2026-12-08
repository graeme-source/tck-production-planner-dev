// Puts a person's next library picture on a meeting's gratitude slide, and
// remembers it was used (rules: lib/gratitude-library.ts; Graeme, 8 Dec 2026).
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { nextLibraryPhoto } from "../lib/gratitude-library";

/**
 * Chooses for `meetingId` from `userId`'s own library. Does nothing when the
 * meeting has a photo of its own (that always wins), or — unless `replace` —
 * when a library picture is already chosen for it. Returns the picture's id,
 * or null when nothing changed.
 */
export async function assignLibraryPhoto(meetingId: number, userId: number, opts: { replace?: boolean } = {}): Promise<number | null> {
  return db.transaction(async tx => {
    const m = (await tx.execute<{ own: boolean; chosen: number | null }>(sql`
      SELECT gratitude_photo IS NOT NULL AS own, gratitude_library_photo_id AS chosen
        FROM morning_meetings WHERE id = ${meetingId} FOR UPDATE
    `)).rows[0];
    if (!m || m.own) return null;
    if (m.chosen != null && !opts.replace) return null;
    const photos = (await tx.execute<{ id: number; useCount: number; lastUsedAt: string | null }>(sql`
      SELECT id, use_count AS "useCount", to_char(last_used_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS "lastUsedAt"
        FROM gratitude_library_photos WHERE user_id = ${userId}
    `)).rows.map(r => ({ id: Number(r.id), useCount: Number(r.useCount), lastUsedAt: r.lastUsedAt }));
    const next = nextLibraryPhoto(photos, m.chosen);
    if (!next || next.id === m.chosen) return null;
    await tx.execute(sql`UPDATE morning_meetings SET gratitude_library_photo_id = ${next.id} WHERE id = ${meetingId}`);
    await tx.execute(sql`UPDATE gratitude_library_photos SET use_count = use_count + 1, last_used_at = NOW() WHERE id = ${next.id}`);
    return next.id;
  });
}

/** The same, but never lets a problem here stop a meeting from starting. */
export async function assignLibraryPhotoQuietly(meetingId: number, userId: number | null | undefined): Promise<void> {
  if (!userId) return;
  try { await assignLibraryPhoto(meetingId, userId); }
  catch (err) { console.error("[gratitude-library] couldn't choose a picture:", err instanceof Error ? err.message : err); }
}
