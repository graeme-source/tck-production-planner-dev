/**
 * The lock behind "one APC booking run at a time" (rules and words:
 * lib/apc-booking-run.ts). A Postgres advisory lock, held on its own
 * connection for the length of the run: it works across server instances,
 * and if the server dies mid-run the database lets go of it by itself, so a
 * crash can never leave booking locked out. Who is running and how far they
 * are is kept in memory for the screens to show.
 */
import { pool } from "@workspace/db";
import { runIsLive, type BookingRun } from "../lib/apc-booking-run";

/** pg_try_advisory_lock(key1, key2): this app's APC booking run. */
const LOCK_KEYS = [7306, 1] as const;

let current: BookingRun | null = null;

/** The run going on this server right now, if any. */
export function currentBookingRun(): BookingRun | null {
  return runIsLive(current, Date.now()) ? current : null;
}

export type BookingRunLock =
  | { ok: true; progress: (done: number) => void; release: () => Promise<void> }
  | { ok: false; running: BookingRun | null };

/** Take the lock, or say who has it. The caller MUST call release() (in a
 *  finally) when ok. */
export async function acquireBookingRun(run: Pick<BookingRun, "tag" | "byUserId" | "byName" | "total">): Promise<BookingRunLock> {
  const client = await pool.connect();
  let got = false;
  try {
    const r = await client.query<{ got: boolean }>("SELECT pg_try_advisory_lock($1, $2) AS got", [...LOCK_KEYS]);
    got = r.rows[0]?.got === true;
  } catch (err) {
    client.release();
    throw err;
  }
  if (!got) {
    client.release();
    return { ok: false, running: currentBookingRun() };
  }
  const mine: BookingRun = { ...run, startedAt: new Date().toISOString(), done: 0 };
  current = mine;
  let released = false;
  return {
    ok: true,
    progress: (done) => { mine.done = done; },
    release: async () => {
      if (released) return;
      released = true;
      if (current === mine) current = null;
      try {
        await client.query("SELECT pg_advisory_unlock($1, $2)", [...LOCK_KEYS]);
        client.release();
      } catch (err) {
        // Couldn't unlock cleanly: drop the connection, which frees the lock.
        client.release(err instanceof Error ? err : true);
      }
    },
  };
}
