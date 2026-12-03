-- The morning's estimated finish times, kept (Graeme, 3 Dec 2026; Objective G).
--
-- "Can we keep a record every morning of the estimated finish times before
-- we start anything, and then have a comparison report (so we can see what
-- the difference of the actual finish time is for any given day on all of
-- these different predictions going forwards)?"
--
-- One row per day per station (line | packing | wrapping | prep): the
-- estimate as it stood at the start of the day — the whole day's work at the
-- standard rate from the start time, with the day's breaks — and, once the
-- day is over, the time the station's last tap really came. The first
-- estimate of the day is the one kept; it is never overwritten.
--
-- All times are minutes since London midnight. estimate_minutes is when the
-- WORK is done (so it compares with the last tap); clean_down_minutes is the
-- allowance the dashboard adds on top, kept beside it.

CREATE TABLE IF NOT EXISTS finish_time_records (
  id                 SERIAL PRIMARY KEY,
  day                DATE NOT NULL,
  station            TEXT NOT NULL,
  estimate_minutes   INTEGER NOT NULL,
  clean_down_minutes INTEGER NOT NULL DEFAULT 0,
  basis              JSONB NOT NULL DEFAULT '{}',
  recorded_at        TIMESTAMP NOT NULL DEFAULT NOW(),
  recorded_by        INTEGER,
  actual_minutes     INTEGER,
  actual_set_at      TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_finish_time_records_day_station
  ON finish_time_records (day, station);
