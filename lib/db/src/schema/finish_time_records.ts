import { pgTable, serial, text, integer, timestamp, date, jsonb, uniqueIndex } from "drizzle-orm/pg-core";

/** What a morning estimate was worked out from — kept so a wrong estimate
 *  can be traced to the figure that was wrong. */
export interface FinishTimeBasis {
  /** The day's start, minutes since London midnight. */
  startMinutes: number;
  /** The whole day's work: batches, orders or packs. */
  amount: number;
  unit: string;
  /** The standard rate it was timed at (prep: batches a person-hour). */
  perHour: number;
  workMinutes: number;
  /** Break minutes added (their standard cost). */
  breakMinutes: number;
  /** Prep, records up to 6 Dec 2026 only: people the day was shared between,
   *  and whether the rota said so. Prep is no longer divided by people. */
  people?: number;
  peopleKnown?: boolean;
  /** Prep, from 7 Dec 2026: the part of the day that doesn't depend on its
   *  size, and (for information only) the people the rota had on prep. */
  fixedMinutes?: number;
  peopleOnRota?: number;
  /** The room (and, before 3 Dec 2026, wrapping): held to the line's last batch. */
  waitsForLine?: boolean;
  /** The packing and wrapping room only — amount/perHour above are its
   *  orders; these are the rest of its day. */
  packs?: number;
  packsPerHour?: number;
  deliveries?: number;
  deliveryLines?: number;
  /** Minutes of the work that are goods-in. */
  deliveryWorkMinutes?: number;
}

// The morning's estimated finish per station, and the real finish beside it
// (migration 0421; Graeme, 3 Dec 2026). Times are minutes since London
// midnight. First estimate of the day wins — see lib/finish-time-record.ts.
export const finishTimeRecordsTable = pgTable("finish_time_records", {
  id: serial("id").primaryKey(),
  day: date("day").notNull(),
  station: text("station").notNull(), // line | room | prep (packing | wrapping: 3 Dec 2026 only)
  estimateMinutes: integer("estimate_minutes").notNull(),
  cleanDownMinutes: integer("clean_down_minutes").notNull().default(0),
  basis: jsonb("basis").$type<FinishTimeBasis>().notNull(),
  recordedAt: timestamp("recorded_at").notNull().defaultNow(),
  recordedBy: integer("recorded_by"),
  actualMinutes: integer("actual_minutes"),
  actualSetAt: timestamp("actual_set_at"),
}, (t) => [uniqueIndex("ux_finish_time_records_day_station").on(t.day, t.station)]);

export type FinishTimeRecord = typeof finishTimeRecordsTable.$inferSelect;
