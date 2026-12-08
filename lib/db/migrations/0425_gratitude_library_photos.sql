-- A private library of gratitude-slide photos, one per person (Graeme,
-- 8 Dec 2026; Objective D — the morning meeting).
--
-- "I can upload user-specific images to be rotated through the gratitude
-- screen ... If I upload 10, it will just rotate through those images and
-- remember which ones it's used. If I add new ones, it always prioritises
-- the ones I haven't used ... those images shouldn't be accessible to anyone
-- apart from me."
--
-- gratitude_library_photos: the owner's pictures, with how often and when
-- each has been used. Only the owner can list, open, add or remove them.
-- morning_meetings.gratitude_library_photo_id: the library picture chosen
-- for that day's slide, when the meeting has no photo of its own (a photo
-- added to the meeting always wins). Removing a picture from the library
-- takes it off any meeting that used it.

CREATE TABLE IF NOT EXISTS gratitude_library_photos (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  photo         BYTEA NOT NULL,
  photo_mime    TEXT NOT NULL,
  use_count     INTEGER NOT NULL DEFAULT 0,
  last_used_at  TIMESTAMP,
  created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_gratitude_library_photos_user ON gratitude_library_photos (user_id);

ALTER TABLE morning_meetings
  ADD COLUMN IF NOT EXISTS gratitude_library_photo_id INTEGER
  REFERENCES gratitude_library_photos(id) ON DELETE SET NULL;
