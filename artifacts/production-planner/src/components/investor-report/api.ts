/**
 * The investor report's data (routes/investor-reports.ts). React Query for
 * reads; the editor saves through `saveReport` with the report's version, so
 * two tabs can't overwrite each other. Objective I.
 */
import { useQuery } from "@tanstack/react-query";
import { addMonths, type Highlight, type Period, type Problem, type ReportNumbers, type Section, type StatKey } from "@workspace/investor-report";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
export const API = `${BASE}/api/investor-reports`;

export interface Suggestions {
  storyline: string;
  include: Array<{ text: string; why: string }>;
  leave_out: Array<{ text: string; why: string }>;
  drafts: Array<{ section_id: string; panel?: number; heading?: string; body: string }>;
  madeAt: string;
}

export interface Report {
  id: number;
  period: Period;
  label: string;
  status: "draft" | "final" | "sent";
  sections: Section[];
  notes: string;
  suggestions: Suggestions | null;
  dismissed: string[];
  version: number;
  updatedAt: string;
  numbersReadAt: string | null;
  numbers: ReportNumbers | null;
  highlights: Highlight[];
  suggestedTiles: StatKey[];
  problems: Problem[];
  pdfMadeAt: string | null;
  hasPdf: boolean;
  publicUrl: string | null;
  fileName: string;
  klaviyo: { campaignId: string; status: string | null; url: string } | null;
  sentAt: string | null;
  aiAvailable: boolean;
  warning?: string | null;
}

export interface ReportListItem { id: number; period: Period; label: string; status: Report["status"]; updatedAt: string; sentAt: string | null; pdfMadeAt: string | null }
export interface ReportList {
  reports: ReportListItem[];
  /** The month after the last report that went out, for three full months. */
  next: Period & {
    label: string;
    /** Every month of it has ended, so it can be made. */
    finished: boolean;
    /** A draft for exactly these months, if one's started. */
    draftId: number | null;
    lastReported: { to: string; label: string };
  };
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly body: unknown) { super(message); }
}

export async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const r = await fetch(`${API}${path}`, {
    credentials: "include",
    ...rest,
    ...(json !== undefined ? { body: JSON.stringify(json), headers: { "Content-Type": "application/json" } } : {}),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, (body as { error?: string }).error ?? `Request failed (${r.status})`, body);
  return body as T;
}

export const useReportList = () => useQuery({ queryKey: ["investor-reports"], queryFn: () => call<ReportList>("") });

export const useReport = (id: number | null) => useQuery({
  queryKey: ["investor-report", id],
  queryFn: () => call<Report>(`/${id}`),
  enabled: id != null,
});

export const usePhotos = () => useQuery({
  queryKey: ["investor-report-photos"],
  queryFn: () => call<{ photos: Array<{ id: number; name: string }> }>("/photos"),
});

export const photoUrl = (id: number) => `${API}/photos/${id}`;

/** Any picture the browser can show (HEIC on Apple devices too) → a JPEG
 *  no wider than 2400px, which is what the PDF takes. */
export async function uploadPhoto(file: File): Promise<number> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("That file couldn't be read as a picture."));
      i.src = url;
    });
    const scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error("Couldn't convert the photo."))), "image/jpeg", 0.88));
    const form = new FormData();
    form.append("photo", blob, file.name.replace(/\.[^.]+$/, "") + ".jpg");
    const { id } = await call<{ id: number }>("/photos", { method: "POST", body: form });
    return id;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The finished months a report can cover, newest first (the last 30). */
export function finishedMonths(): string[] {
  const now = new Date().toISOString().slice(0, 7);
  return Array.from({ length: 30 }, (_, i) => addMonths(now, -(i + 1)));
}
