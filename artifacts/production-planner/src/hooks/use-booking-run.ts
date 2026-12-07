/**
 * Is someone booking APC labels right now? (Graeme, 7 Dec 2026.) Two
 * computers booked the same day's orders at once; now every packing screen
 * asks the server every few seconds, so the Book button switches off
 * everywhere the moment one person starts — no refresh needed — and comes
 * back when they finish. The server refuses a second run regardless
 * (api lib/apc-booking-run.ts). Objective C.
 */
import { useQuery } from "@tanstack/react-query";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface BookingRun {
  tag: string;
  byUserId: number | null;
  byName: string | null;
  startedAt: string;
  total: number;
  done: number;
}

export const BOOKING_RUN_KEY = ["apc-booking-run"] as const;

export function useBookingRun(enabled = true): BookingRun | null {
  const q = useQuery<{ running: BookingRun | null }>({
    queryKey: BOOKING_RUN_KEY,
    enabled,
    refetchInterval: 4_000,
    refetchIntervalInBackground: true,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const res = await fetch(`${BASE}/api/fulfilment/batch-book/status`, { credentials: "include", signal });
      if (!res.ok) throw new Error("Couldn't check whether labels are being booked");
      return res.json();
    },
  });
  return q.data?.running ?? null;
}

/** "Graeme is booking labels — 15 of 149" */
export function bookingRunLabel(run: BookingRun): string {
  const who = run.byName?.trim() || "Someone else";
  return `${who} is booking labels${run.total > 0 ? ` — ${Math.min(run.done, run.total)} of ${run.total}` : ""}`;
}
