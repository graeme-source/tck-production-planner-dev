/**
 * /api/gratitude-library — a person's OWN photos for the morning meeting's
 * gratitude slide (Graeme, 8 Dec 2026; Objective D). "Those images shouldn't
 * be accessible to anyone apart from me": every route here works only on the
 * signed-in person's own pictures — there is no way to name someone else's.
 *
 *   GET    /             my pictures (no image bytes): uses, last used
 *   GET    /:id/image    one of MY pictures
 *   POST   /             multipart `files` (up to 20 images) — add to mine
 *   DELETE /:id          take one of mine out
 *   POST   /use          { meetingId, different? } — put my next (least-used) picture on
 *                        that meeting's slide; a photo added to the meeting
 *                        itself still wins
 *
 * The picture chosen for a day is shown on that day's slide through the
 * meeting's own photo route — that one picture, to the people in the meeting.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { sql } from "drizzle-orm";
import * as z from "zod";
import { db } from "@workspace/db";
import { validate } from "../middleware/validate";
import { LIBRARY_IMAGE_MIMES, LIBRARY_MAX_PHOTOS } from "../lib/gratitude-library";
import { assignLibraryPhoto } from "../services/gratitude-library";

const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 20 } });

router.use((req: Request, res: Response, next: NextFunction) => {
  if (!req.session.userId) { res.status(401).json({ error: "Not signed in" }); return; }
  next();
});

async function listMine(userId: number) {
  const rows = await db.execute<{ id: number; useCount: number; lastUsedAt: string | null; createdAt: string }>(sql`
    SELECT id, use_count AS "useCount", last_used_at AS "lastUsedAt", created_at AS "createdAt"
      FROM gratitude_library_photos WHERE user_id = ${userId}
     ORDER BY use_count, last_used_at NULLS FIRST, id
  `);
  return { photos: rows.rows, max: LIBRARY_MAX_PHOTOS };
}

router.get("/", async (req: Request, res: Response) => {
  res.json(await listMine(req.session.userId!));
});

router.get("/:id/image", async (req: Request, res: Response) => {
  const id = z.coerce.number().int().positive().safeParse(req.params["id"]);
  if (!id.success) { res.status(400).json({ error: "Bad picture id" }); return; }
  const row = (await db.execute<{ photo: Buffer; mime: string }>(sql`
    SELECT photo, photo_mime AS mime FROM gratitude_library_photos WHERE id = ${id.data} AND user_id = ${req.session.userId!}
  `)).rows[0];
  // Someone else's picture answers exactly like one that doesn't exist.
  if (!row) { res.status(404).json({ error: "No such picture" }); return; }
  res.setHeader("Content-Type", row.mime);
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.send(row.photo);
});

router.post("/", upload.array("files", 20), async (req: Request, res: Response) => {
  const userId = req.session.userId!;
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) { res.status(400).json({ error: "No pictures were sent" }); return; }
  const bad = files.find(f => !(LIBRARY_IMAGE_MIMES as readonly string[]).includes(f.mimetype));
  if (bad) { res.status(400).json({ error: "Unsupported image type. Use JPEG, PNG, WebP, GIF or HEIC." }); return; }
  const have = Number((await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gratitude_library_photos WHERE user_id = ${userId}`)).rows[0]?.n ?? 0);
  if (have + files.length > LIBRARY_MAX_PHOTOS) {
    res.status(400).json({ error: `Your library holds up to ${LIBRARY_MAX_PHOTOS} pictures — take some out first.` });
    return;
  }
  for (const f of files) {
    await db.execute(sql`INSERT INTO gratitude_library_photos (user_id, photo, photo_mime) VALUES (${userId}, ${f.buffer}, ${f.mimetype})`);
  }
  res.status(201).json({ added: files.length, ...(await listMine(userId)) });
});

router.delete("/:id", async (req: Request, res: Response) => {
  const id = z.coerce.number().int().positive().safeParse(req.params["id"]);
  if (!id.success) { res.status(400).json({ error: "Bad picture id" }); return; }
  await db.execute(sql`DELETE FROM gratitude_library_photos WHERE id = ${id.data} AND user_id = ${req.session.userId!}`);
  res.json(await listMine(req.session.userId!));
});

// different: the slide already shows one of my pictures and I want another.
// Without it, a picture already chosen for the day is kept (making today's
// meeting chooses one, and it mustn't be counted twice).
const useBody = z.object({ meetingId: z.number().int().positive(), different: z.boolean().default(false) });

router.post("/use", validate(useBody), async (req: Request, res: Response) => {
  const { meetingId, different } = useBody.parse(req.body);
  const chosen = await assignLibraryPhoto(meetingId, req.session.userId!, { replace: different });
  res.json({ ok: true, changed: chosen != null });
});

export default router;
