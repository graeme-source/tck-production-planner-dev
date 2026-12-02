/**
 * The Capital on Tap card statement upload (CSV). Sits beside Add invoices
 * at the top of Finance, so the two "bring things in" buttons share one row
 * (Graeme, 2 Dec 2026: fewer header rows). Objective I.
 */
import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { jsonFetch } from "@/pages/finance-invoice-drop";
import { UndoUploadLink } from "@/pages/finance-upload-undo";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

type UploadResult = { new: number; duplicates: number; foundPosted: number | null; autoMatched: number; autoDone: number; toCheck: number };

/** What a card statement upload found, in one read. */
function statementSummary(r: UploadResult): string {
  const parts = [`${r.new} new transaction${r.new === 1 ? "" : "s"}, ${r.duplicates} already known.`];
  parts.push(r.foundPosted === null ? "QuickBooks couldn't be checked; it will try again within the hour." : `${r.foundPosted} found posted in QuickBooks.`);
  if (r.autoMatched > 0) parts.push(`${r.autoMatched} invoice${r.autoMatched === 1 ? "" : "s"} matched automatically.`);
  if (r.toCheck > 0) parts.push(`${r.toCheck} invoice${r.toCheck === 1 ? "" : "s"} to check.`);
  return parts.join(" ");
}

export function CardStatementUploadCard({ className }: { className?: string }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const upload = useMutation({
    mutationFn: async (file: File): Promise<UploadResult> => {
      const form = new FormData();
      form.append("file", file);
      return jsonFetch(`${BASE}/api/finance/uploads`, { method: "POST", body: form });
    },
    onSuccess: (r) => {
      toast({ title: "Statement imported", description: statementSummary(r) });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/lines"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
    },
    onError: (e: Error) => toast({ title: "Import failed", description: e.message, variant: "destructive" }),
  });

  return (
    <Card
      className={cn("rounded-xl transition-colors", dragOver && "bg-primary/10 outline-dashed outline-2 outline-primary", className)}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = Array.from(e.dataTransfer.files).find((x) => x.name.toLowerCase().endsWith(".csv"));
        if (f) upload.mutate(f);
      }}
    >
      <CardContent className="p-3 sm:px-4 h-full flex items-center gap-3 flex-wrap">
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) upload.mutate(f);
            e.target.value = "";
          }}
        />
        <Button variant="outline" onClick={() => fileInput.current?.click()} disabled={upload.isPending}>
          {upload.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Upload className="h-4 w-4 mr-2" />}
          {upload.isPending ? "Uploading and matching…" : "Upload CSV"}
        </Button>
        <div className="flex-1 min-w-[200px] text-sm text-muted-foreground">
          Card statement: drop the Capital on Tap CSV here. Re-uploading overlapping exports is safe.
          <div><UndoUploadLink /></div>
        </div>
      </CardContent>
    </Card>
  );
}
