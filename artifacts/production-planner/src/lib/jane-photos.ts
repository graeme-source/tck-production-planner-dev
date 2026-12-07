/**
 * Photos in a chat with AI Jane (Graeme, 1 Dec 2026, report #423: the chat
 * screen had no photo option, so people dropped the photo). A photo added in
 * the chat is shown to Jane as a picture she can look at, and the file itself
 * goes with the report that the chat turns into. Nobody adds it twice.
 *
 * Jane gets a shrunk JPEG (her side: api-server lib/report-live-chat-rules.ts);
 * the report gets the original file. Videos can't be shown to her, but they
 * are still kept for the report.
 *
 * The rules here are pure and unit-tested in jane-photos.test.ts; only
 * shrinkForJane touches the browser.
 */

/** Most photos Jane looks at in one chat; the newest win (same on the server). */
export const JANE_MAX_CHAT_IMAGES = 6;
/** Longest side of the picture Jane is sent, in pixels. */
export const JANE_IMAGE_MAX_SIDE = 1568;
/** Largest picture the server accepts, in base64 characters. */
export const JANE_IMAGE_MAX_CHARS = 1_400_000;

export interface JaneImage { mediaType: "image/jpeg"; data: string }

export const isPhotoFile = (f: { type: string }): boolean => f.type.startsWith("image/");

/** The size a picture is shrunk to: never bigger, same shape. */
export function fitWithin(width: number, height: number, maxSide = JANE_IMAGE_MAX_SIDE): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (!(longest > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, maxSide / longest);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** "[Added 2 photos and 1 video]": the mark left in the chat's words, so the
 *  report and the saved chat both show something was attached. */
export function attachmentNote(files: ReadonlyArray<{ type: string }>): string {
  const photos = files.filter(isPhotoFile).length;
  const videos = files.length - photos;
  const parts: string[] = [];
  if (photos) parts.push(`${photos} photo${photos === 1 ? "" : "s"}`);
  if (videos) parts.push(`${videos} video${videos === 1 ? "" : "s"}`);
  return parts.length ? `[Added ${parts.join(" and ")}]` : "";
}

/** What a message says when it was only a photo. */
export function wordsForTurn(text: string, files: ReadonlyArray<{ type: string }>): string {
  const said = text.trim();
  if (said) return said;
  if (files.length === 0) return "";
  return files.every(isPhotoFile) ? (files.length === 1 ? "Here's a photo." : "Here are some photos.") : "Here's what I've added.";
}

export interface PhotoTurn { role: "user" | "assistant"; text: string; files?: File[]; images?: JaneImage[] }

/** The chat as words only (for the report and the saved chat). */
export function wordsOnly(turns: readonly PhotoTurn[]): Array<{ role: "user" | "assistant"; text: string }> {
  return turns.map(t => {
    const note = t.files?.length ? attachmentNote(t.files) : "";
    return { role: t.role, text: note ? `${t.text}\n${note}` : t.text };
  });
}

/** The chat as Jane is sent it: words, plus the newest photos only. */
export function forJane(turns: readonly PhotoTurn[], max = JANE_MAX_CHAT_IMAGES): Array<{ role: "user" | "assistant"; text: string; images?: JaneImage[] }> {
  const words = wordsOnly(turns);
  let room = max;
  const out: Array<{ role: "user" | "assistant"; text: string; images?: JaneImage[] }> = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const mine = turns[i].role === "user" ? turns[i].images ?? [] : [];
    const kept = room > 0 ? mine.slice(-room) : [];
    room -= kept.length;
    out.unshift(kept.length ? { ...words[i], images: kept } : words[i]);
  }
  return out;
}

/** Every file added in the chat, in order, ready for the report form. */
export function filesForReport(turns: readonly PhotoTurn[], notSentYet: readonly File[] = []): File[] {
  return [...turns.flatMap(t => t.files ?? []), ...notSentYet];
}

/** A photo shrunk to a JPEG Jane can look at; null for a video, or a picture
 *  the browser can't read (it still goes with the report). */
export async function shrinkForJane(file: File): Promise<JaneImage | null> {
  if (!isPhotoFile(file)) return null;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error("unreadable")); img.src = url; });
    const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight);
    if (!width || !height) return null;
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, width, height);
    for (const quality of [0.8, 0.6, 0.4]) {
      const data = canvas.toDataURL("image/jpeg", quality).split(",")[1] ?? "";
      if (data && data.length <= JANE_IMAGE_MAX_CHARS) return { mediaType: "image/jpeg", data };
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
