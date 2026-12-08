/**
 * "My photo library" on the morning meeting's setup screen (Graeme, 8 Dec
 * 2026; Objective D): a person's own backup pictures for the gratitude
 * slide. Private — the server only ever shows a person their own. The
 * least-used picture goes on the slide when the day has no photo of its own;
 * a newly added picture is always used before one that's been shown.
 * API: /api/gratitude-library.
 */
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Images, Loader2, Lock, Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface LibraryPhoto { id: number; useCount: number; lastUsedAt: string | null; createdAt: string }
interface Library { photos: LibraryPhoto[]; max: number }

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}/api/gratitude-library${path}`, { credentials: "include", ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${r.status}`);
  return body as T;
}

const KEY = ["gratitude-library"];
const usedLabel = (p: LibraryPhoto) => p.useCount === 0 ? "Not used yet" : `Used ${p.useCount} time${p.useCount === 1 ? "" : "s"}`;

export function GratitudeLibraryButton({ ensureMeeting, hasOwnPhoto, fromLibrary, disabled, onChanged }: {
  /** Makes today's meeting if there isn't one yet, and gives its id. */
  ensureMeeting: () => Promise<number | null>;
  /** The day has a photo added to the meeting itself — that always wins. */
  hasOwnPhoto: boolean;
  /** The slide is showing a library picture now. */
  fromLibrary: boolean;
  disabled?: boolean;
  /** The slide's picture changed (or may have). */
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const lib = useQuery({ queryKey: KEY, queryFn: () => api<Library>("") });
  const photos = lib.data?.photos ?? [];

  const add = useMutation({
    mutationFn: async (files: File[]) => {
      // A few at a time, so a big batch from a phone doesn't hit a size limit.
      let last: Library | null = null;
      for (let i = 0; i < files.length; i += 4) {
        const form = new FormData();
        for (const f of files.slice(i, i + 4)) form.append("files", f);
        last = await api<Library & { added: number }>("", { method: "POST", body: form });
      }
      return { last, added: files.length };
    },
    onSuccess: r => {
      if (r.last) qc.setQueryData(KEY, { photos: r.last.photos, max: r.last.max });
      toast({ title: `${r.added} photo${r.added === 1 ? "" : "s"} added to your library`, description: "Saved — only you can see them" });
    },
    onError: (e: Error) => { toast({ title: "Didn't add", description: e.message, variant: "destructive" }); void qc.invalidateQueries({ queryKey: KEY }); },
  });
  const remove = useMutation({
    mutationFn: (id: number) => api<Library>(`/${id}`, { method: "DELETE" }),
    onSuccess: d => { qc.setQueryData(KEY, d); setConfirmId(null); onChanged(); toast({ title: "Photo removed from your library" }); },
    onError: (e: Error) => toast({ title: "Didn't remove", description: e.message, variant: "destructive" }),
  });
  const use = useMutation({
    mutationFn: async () => {
      const meetingId = await ensureMeeting();
      if (!meetingId) throw new Error("Couldn't create today's meeting");
      return api<{ ok: true; changed: boolean }>("/use", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ meetingId, different: fromLibrary }) });
    },
    onSuccess: r => {
      void qc.invalidateQueries({ queryKey: KEY });
      onChanged();
      toast(!r.changed && fromLibrary
        ? { title: "No other photo to use", description: "It's the only one in your library" }
        : { title: "Library photo set for today's slide" });
    },
    onError: (e: Error) => toast({ title: "Couldn't set the photo", description: e.message, variant: "destructive" }),
  });

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} disabled={disabled}
        className="px-3 py-2 rounded-lg border border-border text-sm font-medium hover:bg-secondary/40 disabled:opacity-50 inline-flex items-center gap-1.5">
        <Images className="w-4 h-4" /> My photo library{photos.length > 0 ? ` · ${photos.length}` : ""}
      </button>
      <Dialog open={open} onOpenChange={o => { setOpen(o); if (!o) setConfirmId(null); }}>
        <DialogContent className="max-w-3xl w-[calc(100vw-1.5rem)] max-h-[92dvh] flex flex-col gap-3 p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Images className="w-5 h-5" /> My photo library</DialogTitle>
            <DialogDescription className="flex items-start gap-1.5">
              <Lock className="w-4 h-4 mt-0.5 shrink-0" />
              <span>Only you can see these. When a day has no photo of its own, the gratitude slide uses the one you've used least — a new photo always goes first.</span>
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap gap-2">
            <input ref={fileRef} type="file" accept="image/*" multiple className="hidden"
              onChange={e => { const f = [...(e.target.files ?? [])]; if (f.length) add.mutate(f); e.target.value = ""; }} />
            <button type="button" onClick={() => fileRef.current?.click()} disabled={add.isPending}
              className="min-h-11 px-4 rounded-xl bg-primary text-primary-foreground font-semibold inline-flex items-center gap-2 disabled:opacity-50">
              {add.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Add photos
            </button>
            <button type="button" onClick={() => use.mutate()} disabled={use.isPending || photos.length === 0 || hasOwnPhoto}
              className="min-h-11 px-4 rounded-xl border-2 border-border font-semibold inline-flex items-center gap-2 hover:bg-secondary disabled:opacity-50">
              {use.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {fromLibrary ? "Use a different one today" : "Use the next one today"}
            </button>
          </div>
          {hasOwnPhoto && photos.length > 0 && (
            <p className="text-sm text-muted-foreground">Today has its own photo, which is used first. Remove it on the setup screen to use your library.</p>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1">
            {lib.isLoading ? (
              <div className="py-10 flex justify-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin" /></div>
            ) : lib.error ? (
              <p className="text-red-600">{(lib.error as Error).message}</p>
            ) : photos.length === 0 ? (
              <p className="py-8 text-center text-muted-foreground">No photos yet. Add some and the gratitude slide will rotate through them.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {photos.map((p, i) => (
                  <div key={p.id} className="rounded-xl border border-border overflow-hidden bg-card">
                    <div className="relative bg-black/5" style={{ aspectRatio: "3 / 2" }}>
                      <img src={`${BASE}/api/gratitude-library/${p.id}/image`} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />
                      {i === 0 && <span className="absolute top-1.5 left-1.5 rounded-full bg-primary text-primary-foreground text-xs font-semibold px-2 py-0.5">Next up</span>}
                    </div>
                    <div className="p-2 flex items-center gap-2">
                      <span className="flex-1 min-w-0 text-xs text-muted-foreground">{usedLabel(p)}</span>
                      {confirmId === p.id ? (
                        <button type="button" onClick={() => remove.mutate(p.id)} disabled={remove.isPending}
                          className="min-h-9 px-2 rounded-lg bg-destructive text-destructive-foreground text-xs font-semibold">Remove?</button>
                      ) : (
                        <button type="button" aria-label="Remove this photo" onClick={() => setConfirmId(p.id)}
                          className="h-9 w-9 rounded-lg border border-border inline-flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
