import { pgTable, serial, text, integer, timestamp, jsonb, boolean } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { marketingEventsTable } from "./marketing";

// Campaign builder (migration 0436). Rules: @workspace/marketing-calendar
// campaigns.ts. Nothing in these tables sends or schedules an email.

/** ONE row (id = 1): the editable defaults, as CampaignSettings. */
export const marketingCampaignSettingsTable = pgTable("marketing_campaign_settings", {
  id: integer("id").primaryKey(),
  settings: jsonb("settings").notNull().default({}),
  updatedById: integer("updated_by_id").references(() => usersTable.id, { onDelete: "set null" }),
  updatedByName: text("updated_by_name"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** One per phase / product drop event: the brief (CampaignBrief). */
export const marketingCampaignSetsTable = pgTable("marketing_campaign_sets", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id").notNull().references(() => marketingEventsTable.id, { onDelete: "cascade" }),
  brief: jsonb("brief").notNull().default({}),
  // The live version of the emails; older generations are kept for undo.
  generation: integer("generation").notNull().default(0),
  createdByName: text("created_by_name"),
  updatedByName: text("updated_by_name"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const marketingCampaignEmailsTable = pgTable("marketing_campaign_emails", {
  id: serial("id").primaryKey(),
  setId: integer("set_id").notNull().references(() => marketingCampaignSetsTable.id, { onDelete: "cascade" }),
  generation: integer("generation").notNull(),
  position: integer("position").notNull(),
  stepKey: text("step_key").notNull(),
  stepLabel: text("step_label").notNull(),
  sendAt: timestamp("send_at", { withTimezone: true }).notNull(),
  name: text("name").notNull(),
  subject: text("subject").notNull().default(""),
  previewText: text("preview_text").notNull().default(""),
  headline: text("headline").notNull().default(""),
  caption: text("caption").notNull().default(""),
  body: text("body").notNull().default(""),
  heroAlt: text("hero_alt").notNull().default(""),
  heroImageUrl: text("hero_image_url").notNull().default(""),
  reviewQuote: text("review_quote").notNull().default(""),
  reviewName: text("review_name").notNull().default(""),
  linkUrl: text("link_url").notNull().default(""),
  included: jsonb("included").$type<string[]>().notNull().default([]),
  excluded: jsonb("excluded").$type<string[]>().notNull().default([]),
  tag: text("tag").notNull().default(""),
  // Changed by hand since it was written.
  edited: boolean("edited").notNull().default(false),
  // Set once it exists in Klaviyo as a draft.
  klaviyoCampaignId: text("klaviyo_campaign_id"),
  klaviyoMessageId: text("klaviyo_message_id"),
  klaviyoPushedAt: timestamp("klaviyo_pushed_at", { withTimezone: true }),
  // Fingerprint of what was last sent to Klaviyo: differs = Klaviyo is behind.
  klaviyoPushedHash: text("klaviyo_pushed_hash"),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const marketingCampaignHistoryTable = pgTable("marketing_campaign_history", {
  id: serial("id").primaryKey(),
  setId: integer("set_id").notNull().references(() => marketingCampaignSetsTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "set null" }),
  userName: text("user_name"),
  // brief | generated | edited | restored | removed | pushed | unpushed | settings
  action: text("action").notNull(),
  summary: text("summary").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type MarketingCampaignSet = typeof marketingCampaignSetsTable.$inferSelect;
export type MarketingCampaignEmail = typeof marketingCampaignEmailsTable.$inferSelect;
