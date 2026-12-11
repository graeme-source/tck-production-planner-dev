/**
 * Campaign builder data (11 Dec 2026). Server:
 * api-server/src/routes/marketing-campaigns.ts. React Query throughout.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CampaignBrief, CampaignCheck, CampaignSettings, DiscountFact, ProductFact } from "@workspace/marketing-calendar";
import { calApi, type EmailPreviewResponse } from "../api";

const KEY = ["marketing-campaigns"] as const;
const BASE = "/marketing-calendar/campaigns";

export interface CampaignEmail {
  id: number; stepKey: string; stepLabel: string; sendAt: string; name: string;
  subject: string; previewText: string; headline: string; caption: string; body: string;
  heroAlt: string; heroImageUrl: string; reviewQuote: string; reviewName: string;
  linkUrl: string; included: string[]; excluded: string[]; tag: string; edited: boolean; removed: boolean;
  klaviyo: { campaignId: string; url: string; pushedAt: string | null; behind: boolean } | null;
}
export type EmailPatch = Partial<Pick<CampaignEmail,
  "name" | "subject" | "previewText" | "headline" | "caption" | "body" | "heroAlt" | "heroImageUrl" | "reviewQuote" | "reviewName" | "linkUrl" | "included" | "excluded" | "tag">>
  & { sendDay?: string; sendTime?: string };

export interface CampaignSetResponse {
  event: { id: number; name: string; startDate: string; endDate: string; offers: string[] };
  brief: CampaignBrief;
  saved: boolean;
  generation: number;
  emails: CampaignEmail[];
  generations: Array<{ generation: number; emails: number; madeAt: string }>;
  history: Array<{ id: number; action: string; summary: string; userName: string | null; at: string }>;
  canBuild: boolean; klaviyoReady: boolean; writerReady: boolean;
}
export interface ChecksResponse {
  checkedAt: string; problems: string[]; products: ProductFact[]; discount: DiscountFact | null;
  link: { ok: boolean; status: number | null; finalUrl: string | null } | null;
  emails: Array<{ id: number; pass: boolean; checks: CampaignCheck[] }>;
}
export interface SettingsResponse {
  settings: CampaignSettings; updatedByName: string | null; updatedAt: string | null;
  canBuild: boolean; klaviyoReady: boolean; writerReady: boolean;
}
export interface KlaviyoResult { id: number; name: string; result: string; reason?: string }

const json = (body: unknown, method = "POST"): RequestInit => ({ method, body: JSON.stringify(body) });

export function useCampaignSet(eventId: number | null) {
  return useQuery({
    enabled: eventId != null,
    queryKey: [...KEY, "set", eventId],
    queryFn: () => calApi<CampaignSetResponse>(`${BASE}/sets/${eventId}`),
  });
}

/** Live checks against Shopify and the website. Asked for on demand and after changes. */
export function useCampaignChecks(eventId: number, enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: [...KEY, "checks", eventId],
    queryFn: () => calApi<ChecksResponse>(`${BASE}/sets/${eventId}/checks`),
    staleTime: 30_000,
  });
}

export function useCampaignSettings() {
  return useQuery({ queryKey: [...KEY, "settings"], queryFn: () => calApi<SettingsResponse>(`${BASE}/settings`) });
}

export function useCampaignProducts(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: [...KEY, "products"],
    queryFn: () => calApi<{ products: ProductFact[] }>(`${BASE}/products`),
    staleTime: 5 * 60_000,
  });
}

export function useCampaignEmailPreview(emailId: number, version: string, enabled: boolean) {
  return useQuery({
    enabled,
    // `version` changes when the email's words do, so the picture is re-made.
    queryKey: [...KEY, "preview", emailId, version],
    queryFn: () => calApi<EmailPreviewResponse>(`${BASE}/emails/${emailId}/preview`),
    staleTime: 60_000,
  });
}

export const saveBrief = (eventId: number, brief: CampaignBrief) => calApi<{ ok: true }>(`${BASE}/sets/${eventId}/brief`, json(brief, "PUT"));
export const patchEmail = (id: number, patch: EmailPatch) => calApi<{ ok: true }>(`${BASE}/emails/${id}`, json(patch, "PATCH"));
export const saveSettings = (settings: CampaignSettings) => calApi<{ ok: true }>(`${BASE}/settings`, json(settings, "PUT"));
export const originalRulebook = () => calApi<{ rulebook: string }>(`${BASE}/settings/original-rulebook`);
export const eventForMenuChange = (menuChangeId: number) => calApi<{ eventId: number | null }>(`${BASE}/event-for-menu-change/${menuChangeId}`);

/** Everything that changes a campaign refreshes the set and its checks. */
export function useCampaignAction<TArgs, TOut>(eventId: number, fn: (args: TArgs) => Promise<TOut>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: [...KEY, "set", eventId] });
      void qc.invalidateQueries({ queryKey: [...KEY, "checks", eventId] });
    },
  });
}

export function useRefreshCampaign(eventId: number) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: [...KEY, "set", eventId] });
    void qc.invalidateQueries({ queryKey: [...KEY, "checks", eventId] });
  };
}
export function useRefreshSettings() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: [...KEY] });
}

export const generate = (eventId: number) => (brief: CampaignBrief) =>
  calApi<{ ok: true; generation: number; narrative: string }>(`${BASE}/sets/${eventId}/generate`, json(brief));
export const restoreVersion = (eventId: number) => (generation: number) =>
  calApi<{ ok: true }>(`${BASE}/sets/${eventId}/restore`, json({ generation }));
export const setEmailRemoved = ({ id, removed }: { id: number; removed: boolean }) =>
  calApi<{ ok: true }>(`${BASE}/emails/${id}/${removed ? "remove" : "restore"}`, json({}));
export const pushToKlaviyo = (eventId: number) => (args: { emailIds?: number[]; allowFailedChecks: boolean }) =>
  calApi<{ results: KlaviyoResult[] }>(`${BASE}/sets/${eventId}/klaviyo/push`, json({ ...args, confirm: true }));
export const removeFromKlaviyo = (eventId: number) => (args: { emailIds?: number[] }) =>
  calApi<{ results: KlaviyoResult[] }>(`${BASE}/sets/${eventId}/klaviyo/remove`, json({ ...args, confirm: true }));

// UK wall-clock pieces of an instant, for the date and time boxes.
export const ukDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date(iso));
export const ukTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
export const ukWhen = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
