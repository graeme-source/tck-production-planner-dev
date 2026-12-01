/**
 * "Delete — wrong file" (Graeme, 1 Dec 2026: "delete an invoice from a
 * transaction in the inbox if I've accidentally uploaded the wrong one").
 * Asks first, then takes the file off every transaction it's on and out of
 * the invoice library; those transactions need their invoice again. Server:
 * lib/finance/invoice-delete.ts. Objective I.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export type WrongFileTarget = { invoiceId: number } | { documentId: number };

export function DeleteWrongFileButton({ target, what, compact, className }: {
  target: WrongFileTarget;
  /** Shown in the question, e.g. "Vonage · £45.00 · invoice.pdf". */
  what: string;
  /** A small chip-sized button (inside a document chip). */
  compact?: boolean;
  className?: string;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const del = useMutation({
    mutationFn: async () => {
      const url = "invoiceId" in target
        ? `${BASE}/api/finance/invoices/${target.invoiceId}/delete`
        : `${BASE}/api/finance/documents/${target.documentId}/delete`;
      const r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j as { error?: string }).error ?? "Couldn't delete it");
      return j as { lines: number };
    },
    onSuccess: (r) => {
      setOpen(false);
      toast({
        title: "Wrong file deleted",
        description: r.lines > 0 ? `The transaction${r.lines === 1 ? " needs its" : "s need their"} invoice again.` : undefined,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
    },
  });

  return (
    <>
      {compact ? (
        <button type="button" onClick={(e) => { e.stopPropagation(); setOpen(true); }}
          className={`px-2.5 py-1.5 border-l hover:bg-destructive/10 text-xs text-destructive inline-flex items-center gap-1 ${className ?? ""}`}>
          <Trash2 className="h-3.5 w-3.5" /> Delete
        </button>
      ) : (
        <Button variant="ghost" size="sm" className={`text-destructive hover:text-destructive ${className ?? ""}`}
          onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
          <Trash2 className="h-4 w-4 mr-1" /> Delete — wrong file
        </Button>
      )}
      {open && (
        <span onClick={(e) => e.stopPropagation()}>
          <Dialog open onOpenChange={(o) => { if (!o && !del.isPending) setOpen(false); }}>
            <DialogContent className="max-w-md w-[calc(100vw-2rem)] max-h-[92dvh] overflow-y-auto">
              <DialogHeader><DialogTitle>Delete this file?</DialogTitle></DialogHeader>
              <div className="space-y-2 text-sm">
                <p className="font-medium break-words">{what}</p>
                <p className="text-muted-foreground">
                  It comes off every transaction it's on and out of the invoice library. Those transactions go back to needing their invoice.
                  Nothing changes in QuickBooks. To keep the file for a different transaction, use “Wrong transaction” instead.
                </p>
                {del.isError && <p className="text-destructive">{(del.error as Error).message}</p>}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" onClick={() => setOpen(false)} disabled={del.isPending}>Cancel</Button>
                <Button variant="destructive" onClick={() => del.mutate()} disabled={del.isPending}>
                  {del.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Trash2 className="h-4 w-4 mr-1" />} Delete it
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </span>
      )}
    </>
  );
}
