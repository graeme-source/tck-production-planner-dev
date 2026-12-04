/**
 * The Business → Bonus calculator (Graeme, 29 Oct 2026): the founder's own,
 * behind his private PIN — "I don't want Tommy to have access to it".
 * requireFounder (no grant opens it, not even founder.sales) and
 * requirePeopleUnlock (423 until the private PIN is entered) on every route.
 *
 * The scheme's numbers live in founder_settings (key staff_bonus_scheme),
 * which only founder routes read — never app_settings, whose GET is open to
 * every signed-in user. The maths is client-side (lib/staff-bonus.ts); this
 * only stores the numbers and hands over the month targets. Objective I.
 *
 * 6 Nov 2026: each month's revenue is that month's sales, the same as Month to
 * Date on Numbers (GET /month/:month). Its net operating profit comes from the
 * QuickBooks Profit and Loss report for finished months; a typed figure wins
 * (PUT /month/:month, autosaved).
 *
 * 4 Dec 2026: one bonus per person. ?person=<People id> on every route picks
 * whose (lib/staff-bonus-people.ts); none = the original bonus. Each person
 * has their own scheme and their own locked months; a month's profit and
 * revenue override are the company's, typed once. GET /people lists who can
 * be picked, with the job title from People. Months now run from January.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { isMonthKey, monthOf, targetsForMonths } from "@workspace/revenue-targets";
import { getOrdersByLondonDays } from "../services/shopify";
import { bestMonthBefore, monthDays, monthlyRevenueTotals, monthRevenue, runningMonth } from "../lib/bonus-month-revenue";
import { getCachedRevenueByMonth } from "../lib/orders-cache";
import { qboProfitForMonth } from "../lib/finance/qbo-profit";
import { requireFounder } from "../middleware/founder-access";
import { requirePeopleUnlock } from "../middleware/people-unlock";
import { rawBody, validate, validateQuery } from "../middleware/validate";
import { LockBody, SchemeBody, type BonusLock } from "../lib/staff-bonus-schemas";

export { LockBody, SchemeBody };
import { loadRevenueTargetsState } from "../lib/revenue-targets-store";
import {
  BONUS_FIRST_PERSON_KEY, bonusMonths, lockKey, lockKeyPrefix, monthKey, resolveBonusPerson, schemeKey, type BonusPerson,
} from "../lib/staff-bonus-people";
import { londonDateString } from "../lib/london-time";

const router: IRouter = Router();
router.use(requireFounder, requirePeopleUnlock);

// ── Whose bonus ─────────────────────────────────────────────────────────

export const PersonQuery = z.object({ person: z.coerce.number().int().positive().optional() });
export const FirstPersonBody = z.object({ personId: z.number().int().positive() }).strict();

async function firstPersonId(): Promise<number | null> {
  const row = (await db.execute<{ value: string }>(
    sql`SELECT value FROM founder_settings WHERE key = ${BONUS_FIRST_PERSON_KEY} LIMIT 1`,
  )).rows[0];
  const n = Number(row?.value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Whose bonus this request is about, or null once a 409 has been sent. */
async function personOf(res: Response): Promise<BonusPerson | null> {
  const asked = (res.locals["query"] as z.infer<typeof PersonQuery> | undefined)?.person ?? null;
  const r = resolveBonusPerson(asked, asked == null ? null : await firstPersonId());
  if (!r.ok) { res.status(409).json({ error: r.error }); return null; }
  return r.person;
}

router.use(validateQuery(PersonQuery));

/** Everyone on People who could have a bonus, with their job title. */
router.get("/people", async (_req: Request, res: Response) => {
  const people = (await db.execute<{ id: number; name: string; job_title: string | null }>(
    sql`SELECT id, name, job_title FROM app_users WHERE is_active = true ORDER BY name`,
  )).rows;
  res.json({
    firstPersonId: await firstPersonId(),
    people: people.map(p => ({ id: Number(p.id), name: p.name, jobTitle: p.job_title?.trim() || null })),
  });
});

/** Say, once, whose the bonus already set up here is. */
router.put("/people/first", validate(FirstPersonBody), async (req: Request, res: Response) => {
  const { personId } = req.body as z.infer<typeof FirstPersonBody>;
  const person = (await db.execute<{ id: number }>(sql`SELECT id FROM app_users WHERE id = ${personId} LIMIT 1`)).rows[0];
  if (!person) { res.status(400).json({ error: "That person isn't on People" }); return; }
  // Only if it hasn't been said — the saved months belong to whoever it was.
  const row = (await db.execute<{ value: string }>(sql`
    INSERT INTO founder_settings (key, value, updated_at) VALUES (${BONUS_FIRST_PERSON_KEY}, ${String(personId)}, NOW())
    ON CONFLICT (key) DO NOTHING RETURNING value
  `)).rows[0];
  if (!row) { res.status(409).json({ error: "It's already been said whose this bonus is" }); return; }
  res.json({ ok: true, firstPersonId: personId });
});



router.get("/scheme", async (_req: Request, res: Response) => {
  const who = await personOf(res);
  if (!who) return;
  const row = (await db.execute<{ value: string; updated_at: string | null }>(
    sql`SELECT value, updated_at FROM founder_settings WHERE key = ${schemeKey(who)} LIMIT 1`,
  )).rows[0];
  let scheme: unknown = null;
  try { scheme = row ? JSON.parse(row.value) : null; } catch { scheme = null; }
  const targets = await loadRevenueTargetsState();
  const thisMonth = monthOf(londonDateString());
  // The whole year to date, and three months ahead (Graeme, 4 Dec 2026).
  const months = bonusMonths(thisMonth);
  const finished = months.filter(m => m < thisMonth);
  const today = londonDateString();
  const qboProfits = Object.fromEntries(await Promise.all(finished.map(async m => [m, (await readQboProfit(m, today)).profit] as const)));
  res.json({
    scheme,
    savedAt: row?.updated_at ?? null,
    thisMonth,
    months: targetsForMonths(months, targets.minimum, targets.rows, targets.minimums).map(t => ({ month: t.month, minimum: t.minimum, stretch: t.stretch })),
    // What's been typed for each month (profit, any revenue override), so
    // the page can show which finished months still await their profit.
    entries: await readMonthEntries(months, who),
    qboProfits,
    // The best finished month before each month — its bonus curve tops out
    // there when that's below the stretch (Graeme, 29 Nov 2026).
    bestMonths: await readBestMonths(months),
  });
});

// Monthly totals over the whole order history change only as refunds land,
// so they're worked out at most every 15 minutes.
let monthTotalsCache: { at: number; totals: Map<string, number>; coverageStart: string | null } | null = null;
const MONTH_TOTALS_TTL_MS = 15 * 60_000;

async function readMonthTotals(): Promise<{ totals: Map<string, number>; coverageStart: string | null }> {
  if (!monthTotalsCache || Date.now() - monthTotalsCache.at > MONTH_TOTALS_TTL_MS) {
    const { coverageStart, rows } = await getCachedRevenueByMonth();
    monthTotalsCache = { at: Date.now(), totals: monthlyRevenueTotals(rows), coverageStart };
  }
  return monthTotalsCache;
}

async function readBestMonths(months: readonly string[]): Promise<Record<string, { month: string; revenue: number } | null>> {
  try {
    const { totals, coverageStart } = await readMonthTotals();
    return Object.fromEntries(months.map(m => [m, bestMonthBefore(totals, m, coverageStart)]));
  } catch (err) {
    console.warn("[staff-bonus] best-ever month failed:", err instanceof Error ? err.message : err);
    return Object.fromEntries(months.map(m => [m, null]));
  }
}

// ── One month: revenue + profit, each with a typed figure on top ─────────
//
// Revenue is the month's sales (lib/bonus-month-revenue.ts). Net operating
// profit is read from QuickBooks once the month has finished, and can keep
// moving until the books are signed off. A typed figure, if any, is used
// instead of either. Both are kept per month in founder_settings
// ("staff_bonus_month:YYYY-MM"), founder-only like the scheme.

async function readQboProfit(month: string, today: string): Promise<{ profit: number | null; error: string | null }> {
  try {
    return { profit: await qboProfitForMonth(month, today), error: null };
  } catch (err) {
    console.warn(`[staff-bonus] QuickBooks profit for ${month} failed:`, err instanceof Error ? err.message : err);
    return { profit: null, error: "Couldn't reach QuickBooks" };
  }
}

const MONTH_KEY_PREFIX = "staff_bonus_month:";


export interface MonthEntry {
  profit: number | null;
  profitSavedAt: string | null;
  revenueOverride: number | null;
  revenueOverrideSavedAt: string | null;
  lock: BonusLock | null;
}

const EMPTY_ENTRY: MonthEntry = { profit: null, profitSavedAt: null, revenueOverride: null, revenueOverrideSavedAt: null, lock: null };

function parseLock(x: unknown): BonusLock | null {
  if (!x || typeof x !== "object") return null;
  const { lockedAt, ...rest } = x as Record<string, unknown>;
  const body = LockBody.safeParse(rest);
  return body.success && typeof lockedAt === "string" ? { ...body.data, lockedAt } : null;
}

function parseEntry(raw: string | null | undefined): MonthEntry {
  if (!raw) return { ...EMPTY_ENTRY };
  try {
    const v = JSON.parse(raw) as Partial<MonthEntry>;
    const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
    const s = (x: unknown) => (typeof x === "string" ? x : null);
    return { profit: n(v.profit), profitSavedAt: s(v.profitSavedAt), revenueOverride: n(v.revenueOverride), revenueOverrideSavedAt: s(v.revenueOverrideSavedAt), lock: parseLock(v.lock) };
  } catch {
    return { ...EMPTY_ENTRY };
  }
}

/** The lock in a person's own lock record (anyone but the first person). */
function parseOwnLock(raw: string | null | undefined): BonusLock | null {
  if (!raw) return null;
  try { return parseLock((JSON.parse(raw) as { lock?: unknown }).lock); } catch { return null; }
}

/** A month's shared figures with THIS person's lock: the first person's is
 *  in the month record; anyone else's is in their own. */
function entryFor(who: BonusPerson, monthRaw: string | null | undefined, ownLockRaw: string | null | undefined): MonthEntry {
  const entry = parseEntry(monthRaw);
  return who.kind === "first" ? entry : { ...entry, lock: parseOwnLock(ownLockRaw) };
}

async function readMonthEntries(months: readonly string[], who: BonusPerson): Promise<Record<string, MonthEntry>> {
  const keys = months.flatMap(m => [monthKey(m), lockKey(who, m)]).filter((k): k is string => k != null);
  const rows = (await db.execute<{ key: string; value: string }>(
    sql`SELECT key, value FROM founder_settings WHERE key IN (${sql.join(keys.map(k => sql`${k}`), sql`, `)})`,
  )).rows;
  const byKey = new Map(rows.map(r => [r.key, r.value]));
  return Object.fromEntries(months.map(m => [m, entryFor(who, byKey.get(monthKey(m)), byKey.get(lockKey(who, m) ?? ""))]));
}

const MonthParam = z.string().refine(isMonthKey, "month must be YYYY-MM");
const money = z.number().finite().min(-100_000_000).max(100_000_000).nullable();
export const MonthEntryBody = z.object({
  profit: money.optional(),
  revenueOverride: money.optional(),
}).strict().refine(b => b.profit !== undefined || b.revenueOverride !== undefined, "Nothing to save");

router.get("/month/:month", async (req: Request, res: Response) => {
  const month = MonthParam.safeParse(req.params.month);
  if (!month.success) { res.status(400).json({ error: "month must be YYYY-MM" }); return; }
  const who = await personOf(res);
  if (!who) return;
  const m = month.data;
  const today = londonDateString();
  const entry = (await readMonthEntries([m], who))[m]!;
  const none = { qboProfit: null, qboError: null };
  if (m > monthOf(today)) { res.json({ month: m, revenue: null, revenueError: null, ...none, entry }); return; }
  const days = monthDays(m, today);
  let revenue: (ReturnType<typeof monthRevenue> & { complete: boolean; running: ReturnType<typeof runningMonth> | null }) | null = null;
  let revenueError: string | null = null;
  try {
    const orders = await getOrdersByLondonDays(days.from, days.to);
    revenue = {
      ...monthRevenue(orders),
      complete: days.complete,
      // A running month's projection needs today's sales so far.
      running: days.complete ? null : runningMonth(orders, today, iso => londonDateString(new Date(iso))),
    };
  } catch (err) {
    console.error("[staff-bonus] month revenue failed:", err);
    revenueError = "Couldn't reach Shopify just now. Try again, or type a figure";
  }
  const profit = days.complete ? await readQboProfit(m, today) : { profit: null, error: null };
  res.json({ month: m, revenue, revenueError, qboProfit: profit.profit, qboError: profit.error, entry });
});

router.put("/month/:month", validate(MonthEntryBody), async (req: Request, res: Response) => {
  const month = MonthParam.safeParse(req.params.month);
  if (!month.success) { res.status(400).json({ error: "month must be YYYY-MM" }); return; }
  const body = MonthEntryBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Invalid figures", details: body.error.flatten() }); return; }
  const who = await personOf(res);
  if (!who) return;
  const now = new Date().toISOString();
  const patch: Partial<MonthEntry> = {};
  if (body.data.profit !== undefined) { patch.profit = body.data.profit; patch.profitSavedAt = now; }
  if (body.data.revenueOverride !== undefined) { patch.revenueOverride = body.data.revenueOverride; patch.revenueOverrideSavedAt = now; }
  // Merge in the database, so saving profit never overwrites an override
  // saved a moment earlier (and the other way round).
  const key = `${MONTH_KEY_PREFIX}${month.data}`;
  const row = (await db.execute<{ value: string }>(sql`
    INSERT INTO founder_settings (key, value, updated_at) VALUES (${key}, ${JSON.stringify(patch)}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = (founder_settings.value::jsonb || EXCLUDED.value::jsonb)::text, updated_at = NOW()
    RETURNING value
  `)).rows[0];
  // The figures are shared; the lock shown back is this person's.
  const ownKey = lockKey(who, month.data);
  const own = ownKey ? (await db.execute<{ value: string }>(sql`SELECT value FROM founder_settings WHERE key = ${ownKey} LIMIT 1`)).rows[0] : undefined;
  res.json({ ok: true, entry: entryFor(who, row?.value, own?.value) });
});

// ── Lock in a finished month's bonus ─────────────────────────────────────

router.put("/month/:month/lock", validate(LockBody), async (req: Request, res: Response) => {
  const month = MonthParam.safeParse(req.params.month);
  if (!month.success) { res.status(400).json({ error: "month must be YYYY-MM" }); return; }
  if (month.data >= monthOf(londonDateString())) { res.status(400).json({ error: "A month can only be locked in once it has finished" }); return; }
  const body = LockBody.safeParse(rawBody(req));
  if (!body.success) { res.status(400).json({ error: "Invalid figures", details: body.error.flatten() }); return; }
  const who = await personOf(res);
  if (!who) return;
  const lock: BonusLock = { ...body.data, lockedAt: new Date().toISOString() };
  const ownKey = lockKey(who, month.data);
  if (ownKey) {
    // Their own record: made once, never overwritten by a second tap.
    const made = (await db.execute<{ value: string }>(sql`
      INSERT INTO founder_settings (key, value, updated_at) VALUES (${ownKey}, ${JSON.stringify({ lock })}, NOW())
      ON CONFLICT (key) DO NOTHING RETURNING value
    `)).rows[0];
    if (!made) { res.status(409).json({ error: "This month is already locked in" }); return; }
    res.json({ ok: true, entry: (await readMonthEntries([month.data], who))[month.data] });
    return;
  }
  const key = `${MONTH_KEY_PREFIX}${month.data}`;
  // Only if not already locked — a second tap can never overwrite what was decided.
  const row = (await db.execute<{ value: string }>(sql`
    INSERT INTO founder_settings (key, value, updated_at) VALUES (${key}, ${JSON.stringify({ lock })}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = (founder_settings.value::jsonb || EXCLUDED.value::jsonb)::text, updated_at = NOW()
      WHERE (founder_settings.value::jsonb -> 'lock') IS NULL OR (founder_settings.value::jsonb -> 'lock') = 'null'::jsonb
    RETURNING value
  `)).rows[0];
  if (!row) { res.status(409).json({ error: "This month is already locked in" }); return; }
  res.json({ ok: true, entry: parseEntry(row.value) });
});

router.delete("/month/:month/lock", async (req: Request, res: Response) => {
  const month = MonthParam.safeParse(req.params.month);
  if (!month.success) { res.status(400).json({ error: "month must be YYYY-MM" }); return; }
  const who = await personOf(res);
  if (!who) return;
  const ownKey = lockKey(who, month.data);
  if (ownKey) {
    await db.execute(sql`DELETE FROM founder_settings WHERE key = ${ownKey}`);
    res.json({ ok: true, entry: (await readMonthEntries([month.data], who))[month.data] });
    return;
  }
  const key = `${MONTH_KEY_PREFIX}${month.data}`;
  const row = (await db.execute<{ value: string }>(sql`
    UPDATE founder_settings SET value = (value::jsonb || '{"lock": null}'::jsonb)::text, updated_at = NOW()
    WHERE key = ${key} RETURNING value
  `)).rows[0];
  res.json({ ok: true, entry: parseEntry(row?.value) });
});

/** Every locked month with its figures now — paid vs what today's figures say. */
router.get("/locked", async (_req: Request, res: Response) => {
  const who = await personOf(res);
  if (!who) return;
  const prefix = lockKeyPrefix(who) ?? MONTH_KEY_PREFIX;
  const rows = (await db.execute<{ key: string; value: string }>(
    sql`SELECT key, value FROM founder_settings WHERE key LIKE ${`${prefix}%`}`,
  )).rows;
  const locked = rows
    .map(r => ({ month: r.key.slice(prefix.length), lock: who.kind === "first" ? parseEntry(r.value).lock : parseOwnLock(r.value) }))
    .filter((x): x is { month: string; lock: BonusLock } => x.lock != null && isMonthKey(x.month))
    .sort((a, b) => b.month.localeCompare(a.month));
  const today = londonDateString();
  let totals: Map<string, number> | null = null;
  try { totals = (await readMonthTotals()).totals; } catch (err) {
    console.warn("[staff-bonus] locked: month totals failed:", err instanceof Error ? err.message : err);
  }
  const months = await Promise.all(locked.map(async x => {
    const q = await readQboProfit(x.month, today);
    return { ...x, revenueNow: totals?.get(x.month) ?? null, qboProfitNow: q.profit, qboError: q.error };
  }));
  res.json({ months });
});

router.put("/scheme", validate(SchemeBody), async (req: Request, res: Response) => {
  const parsed = SchemeBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid scheme", details: parsed.error.flatten() }); return; }
  const who = await personOf(res);
  if (!who) return;
  await db.execute(sql`
    INSERT INTO founder_settings (key, value, updated_at) VALUES (${schemeKey(who)}, ${JSON.stringify(parsed.data)}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `);
  res.json({ ok: true, savedAt: new Date().toISOString() });
});

export default router;
