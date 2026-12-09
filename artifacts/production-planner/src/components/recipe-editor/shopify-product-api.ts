/**
 * Shared by the recipe editor's Shopify product windows (create, update):
 * the fetch helper for /api/recipes/:id/shopify-product… and the status
 * labels. Objective A.
 */
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export const STATUS_LABEL: Record<string, string> = { DRAFT: "Draft", ACTIVE: "Active", ARCHIVED: "Archived", UNLISTED: "Unlisted" };

export async function call<T>(path: string, init?: RequestInit, acceptBlocked = false): Promise<T> {
  const res = await fetch(`${BASE}/api/recipes${path}`, {
    credentials: "include",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  const body = await res.json().catch(() => ({})) as { error?: string; code?: string; details?: { fieldErrors?: Record<string, string[]> } };
  // A run the write guard stopped still comes back with its message.
  if (acceptBlocked && res.status === 503 && body.code === "SHOPIFY_WRITES_BLOCKED") return body as T;
  if (!res.ok) {
    const field = body.details?.fieldErrors ? Object.values(body.details.fieldErrors)[0]?.[0] : undefined;
    throw new Error(field ?? body.error ?? `HTTP ${res.status}`);
  }
  return body as T;
}

