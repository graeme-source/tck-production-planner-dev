/**
 * Tap a supplier's name on the Inbox or in the invoice library to change its
 * default category and billing portal (Graeme, 1 Dec 2026: once a
 * transaction has its invoice it leaves Outstanding — the only place those
 * were editable). The supplier is found by name, the same way an invoice
 * takes its supplier's default category (GET /api/finance/vendors/by-name).
 * A supplier with no record yet can be added here. Objective I.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Save, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { VendorDefaultCategory } from "@/components/finance/vendor-default-category";
import { cleanLink } from "@/lib/supplier-name-suggest";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface VendorSummary { id: number; name: string; defaultCategoryId: number | null; portalUrl: string | null }

async function jsonOrThrow<T>(r: Response): Promise<T> {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? "Something went wrong");
  return j as T;
}

const vendorKey = (name: string) => ["/api/finance/vendors/by-name", name] as const;

/** The supplier's name as a button that opens its settings. */
export function SupplierNameButton({ name, children, className }: { name: string | null | undefined; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!name?.trim()) return <>{children}</>;
  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        className={`text-left underline decoration-dotted underline-offset-4 hover:decoration-solid hover:text-primary ${className ?? ""}`}
        title={`${name}: default category and billing portal`}
      >
        {children}
      </button>
      {/* Clicks inside the pop-up (it's portalled, but React still bubbles
          them up here) must not reach the row behind, which opens on click. */}
      {open && (
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <SupplierDialog name={name.trim()} onClose={() => setOpen(false)} />
        </span>
      )}
    </>
  );
}

export function SupplierDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const found = useQuery({
    queryKey: vendorKey(name),
    queryFn: async () => jsonOrThrow<{ vendor: VendorSummary | null }>(
      await fetch(`${BASE}/api/finance/vendors/by-name?${new URLSearchParams({ name })}`, { credentials: "include" }),
    ),
  });
  const add = useMutation({
    mutationFn: async () => jsonOrThrow<{ vendor: VendorSummary }>(
      await fetch(`${BASE}/api/finance/vendors`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }),
    ),
    onSuccess: (r) => queryClient.setQueryData(vendorKey(name), r),
  });
  const vendor = found.data?.vendor ?? null;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[92dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>{vendor?.name ?? name}</DialogTitle>
        </DialogHeader>
        {found.isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : found.isError ? (
          <p className="text-sm text-destructive">Couldn't look up this supplier — {(found.error as Error).message}</p>
        ) : vendor ? (
          <div className="space-y-5">
            <VendorDefaultCategory key={vendor.id} vendorId={vendor.id} value={vendor.defaultCategoryId} />
            <PortalUrlField vendor={vendor} lookupName={name} />
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">There's no supplier record for “{name}” yet.</p>
            <Button onClick={() => add.mutate()} disabled={add.isPending}>
              {add.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Add {name} as a supplier
            </Button>
            {add.isError && <p className="text-sm text-destructive">{(add.error as Error).message}</p>}
          </div>
        )}
        <div className="flex justify-end pt-2">
          <Button variant="secondary" onClick={onClose}>Done</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PortalUrlField({ vendor, lookupName }: { vendor: VendorSummary; lookupName: string }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(vendor.portalUrl ?? "");
  useEffect(() => setDraft(vendor.portalUrl ?? ""), [vendor.portalUrl]);
  const cleaned = draft.trim() ? cleanLink(draft) : null;
  const dirty = (cleaned ?? null) !== (vendor.portalUrl ?? null);
  const save = useMutation({
    mutationFn: async (portalUrl: string | null) => jsonOrThrow(
      await fetch(`${BASE}/api/finance/vendors/${vendor.id}`, {
        method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(portalUrl ? { portalUrl, invoiceBehaviour: "portal" } : { portalUrl: null }),
      }),
    ),
    onSuccess: (_r, portalUrl) => {
      queryClient.setQueryData(vendorKey(lookupName), { vendor: { ...vendor, portalUrl } });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
    },
  });
  const commit = () => { if (dirty && !save.isPending && (cleaned || !draft.trim())) save.mutate(cleaned); };
  const state = save.isPending ? "Saving…" : save.isError ? `Not saved — ${(save.error as Error).message}`
    : dirty ? (draft.trim() && !cleaned ? "That doesn't look like a link" : "Not saved yet") : save.isSuccess ? "Saved" : "";
  return (
    <div className="space-y-2">
      <div className="text-sm text-muted-foreground">Billing portal</div>
      <div className="flex gap-2 flex-wrap items-center">
        <Input
          className="flex-1 min-w-[14rem]"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
          placeholder={`${vendor.name}'s billing portal link`}
          aria-label={`${vendor.name}'s billing portal link`}
        />
        <Button size="sm" onClick={commit} disabled={!dirty || save.isPending || (!!draft.trim() && !cleaned)}>
          <Save className="h-4 w-4 mr-1" /> Save
        </Button>
        {draft.trim() !== "" && (
          <Button size="sm" variant="ghost" onClick={() => { setDraft(""); save.mutate(null); }} aria-label="Remove the billing portal link">
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
      <div className="flex items-center gap-3 flex-wrap text-xs">
        <span className={save.isError ? "text-destructive" : "text-muted-foreground"}>{state || "Every transaction from this supplier shows it"}</span>
        {vendor.portalUrl && !dirty && (
          <a href={vendor.portalUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary font-semibold">
            <ExternalLink className="h-3.5 w-3.5" /> Open the portal
          </a>
        )}
      </div>
    </div>
  );
}
