/**
 * The words and settings of one investor report page. Every change goes
 * straight to the editor, which autosaves it (visible save state at the top).
 */
import { useRef, useState, type ReactNode } from "react";
import { ImagePlus, Loader2, Plus, Trash2 } from "lucide-react";
import {
  BACKGROUNDS, BACKGROUND_LABELS, STAT_KEYS, STAT_LABELS,
  type Background, type Section, type StatKey, type TextPanel,
} from "@workspace/investor-report";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { photoUrl, uploadPhoto, usePhotos } from "./api";
import { useQueryClient } from "@tanstack/react-query";

const BG_SWATCH: Record<Background, string> = { sage: "#A0A67A", olive: "#929B5F", orange: "#F38F1C", dark: "#231F20", white: "#FFFFFF" };

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-semibold">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

const words = (t: string) => (t.trim() ? t.trim().split(/\s+/).length : 0);

function Words({ label, value, onChange, rows = 10, disabled }: { label: string; value: string; onChange: (v: string) => void; rows?: number; disabled: boolean }) {
  return (
    <Field label={label} hint={<>Blank line = new paragraph. Start a line with <code>##</code> for a green subheading. {words(value)} words.</>}>
      <Textarea value={value} onChange={e => onChange(e.target.value)} rows={rows} disabled={disabled} className="text-base leading-relaxed" />
    </Field>
  );
}

function Line({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled: boolean }) {
  return <Field label={label}><Input value={value} onChange={e => onChange(e.target.value)} disabled={disabled} className="text-base" /></Field>;
}

function Choice<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; disabled: boolean }) {
  return (
    <Field label={label}>
      <div className="flex flex-wrap gap-2">
        {options.map(o => (
          <button key={o.value} type="button" disabled={disabled} onClick={() => onChange(o.value)}
            className={cn("rounded-full border px-4 py-2 text-sm font-semibold transition-colors", value === o.value ? "bg-primary text-primary-foreground border-primary" : "bg-card hover:bg-secondary")}>
            {o.label}
          </button>
        ))}
      </div>
    </Field>
  );
}

function BackgroundPick({ value, onChange, disabled }: { value: Background; onChange: (v: Background) => void; disabled: boolean }) {
  return (
    <Field label="Page colour">
      <div className="flex flex-wrap gap-2">
        {BACKGROUNDS.map(b => (
          <button key={b} type="button" disabled={disabled} onClick={() => onChange(b)} title={BACKGROUND_LABELS[b]}
            className={cn("flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-semibold", value === b ? "ring-2 ring-primary" : "hover:bg-secondary")}>
            <span className="h-5 w-5 rounded-full border" style={{ background: BG_SWATCH[b] }} />
            {BACKGROUND_LABELS[b]}
          </button>
        ))}
      </div>
    </Field>
  );
}

export function PhotoPick({ value, onChange, disabled, label = "Photo", none = "Usual photo" }: { value: number | null; onChange: (id: number | null) => void; disabled: boolean; label?: string; none?: string }) {
  const photos = usePhotos();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  const qc = useQueryClient();
  const add = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const id = await uploadPhoto(f);
      await qc.invalidateQueries({ queryKey: ["investor-report-photos"] });
      onChange(id);
    } catch (e) {
      toast({ title: "Photo not added", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  const tile = (selected: boolean) => cn("relative h-20 w-28 overflow-hidden rounded-lg border-2 bg-muted", selected ? "border-primary" : "border-transparent hover:border-muted-foreground/40");
  return (
    <Field label={label}>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={disabled} onClick={() => onChange(null)} className={tile(value == null)}>
          <span className="absolute inset-0 flex items-center justify-center px-1 text-center text-xs font-semibold text-muted-foreground">{none}</span>
        </button>
        {(photos.data?.photos ?? []).map(p => (
          <button key={p.id} type="button" disabled={disabled} onClick={() => onChange(p.id)} className={tile(value === p.id)} title={p.name}>
            <img src={photoUrl(p.id)} alt={p.name} className="h-full w-full object-cover" loading="lazy" />
          </button>
        ))}
        <button type="button" disabled={disabled || busy} onClick={() => input.current?.click()} className={cn(tile(false), "flex flex-col items-center justify-center gap-1 text-xs font-semibold text-muted-foreground")}>
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <ImagePlus className="h-5 w-5" />} Add photo
        </button>
        <input ref={input} type="file" accept="image/*" className="hidden" onChange={e => { void add(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
    </Field>
  );
}

export function SectionForm({ section, onChange, disabled, suggestedTiles }: {
  section: Section;
  onChange: (s: Section) => void;
  disabled: boolean;
  suggestedTiles: StatKey[];
}) {
  // Any edit counts as having read words carried over from the last report.
  const set = (patch: Record<string, unknown>) => onChange({ ...section, ...patch, carriedOver: false } as Section);

  switch (section.kind) {
    case "cover":
      return (
        <div className="space-y-4">
          <Line label="Title" value={section.title} onChange={v => set({ title: v })} disabled={disabled} />
          <p className="text-xs text-muted-foreground">The months covered print under the logo automatically.</p>
          <PhotoPick value={section.photoId} onChange={id => set({ photoId: id })} disabled={disabled} />
        </div>
      );
    case "letter":
      return (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Line label="Heading" value={section.heading} onChange={v => set({ heading: v })} disabled={disabled} />
            <Line label="Greeting" value={section.greeting} onChange={v => set({ greeting: v })} disabled={disabled} />
          </div>
          <Words label="Letter" value={section.body} onChange={v => set({ body: v })} rows={16} disabled={disabled} />
          <div className="grid gap-4 md:grid-cols-3">
            <Line label="Sign-off" value={section.signOff} onChange={v => set({ signOff: v })} disabled={disabled} />
            <Line label="Name" value={section.name} onChange={v => set({ name: v })} disabled={disabled} />
            <Line label="Role" value={section.role} onChange={v => set({ role: v })} disabled={disabled} />
          </div>
          <label className="flex items-center gap-3 text-sm font-semibold">
            <Switch checked={section.signature} onCheckedChange={v => set({ signature: v })} disabled={disabled} /> Your signature
          </label>
        </div>
      );
    case "pnl":
      return (
        <div className="space-y-4">
          <Choice label="Months on the chart" value={section.range} disabled={disabled} onChange={v => set({ range: v })}
            options={[{ value: "period", label: "This report's months" }, { value: "year", label: "January to the last month" }]} />
          <label className="flex items-center gap-3 text-sm font-semibold">
            <Switch checked={section.showTotal} onCheckedChange={v => set({ showTotal: v })} disabled={disabled} /> Total bar on the right
          </label>
          <p className="text-xs text-muted-foreground">Revenue and operating profit come from QuickBooks, as on the P&amp;L page. Operating profit is before depreciation, interest and other costs.</p>
          <Line label="Words beside the chart — heading (optional)" value={section.sideHeading} onChange={v => set({ sideHeading: v })} disabled={disabled} />
          <Words label="Words beside the chart (optional — leave empty for a full-width chart)" value={section.sideBody} onChange={v => set({ sideBody: v })} rows={6} disabled={disabled} />
        </div>
      );
    case "stats":
      return (
        <div className="space-y-4">
          <Line label="Heading" value={section.heading} onChange={v => set({ heading: v })} disabled={disabled} />
          <Words label="Words above the number tiles" value={section.body} onChange={v => set({ body: v })} rows={7} disabled={disabled} />
          <Field label="Number tiles (up to 4)" hint="★ = worth showing this time: they moved the right way.">
            <div className="flex flex-wrap gap-2">
              {STAT_KEYS.map(k => {
                const on = section.tiles.includes(k);
                return (
                  <button key={k} type="button" disabled={disabled || (!on && section.tiles.length >= 4)}
                    onClick={() => set({ tiles: on ? section.tiles.filter(t => t !== k) : [...section.tiles, k] })}
                    className={cn("rounded-full border px-4 py-2 text-sm font-semibold disabled:opacity-40", on ? "bg-primary text-primary-foreground border-primary" : "bg-card hover:bg-secondary")}>
                    {suggestedTiles.includes(k) ? "★ " : ""}{STAT_LABELS[k]}
                  </button>
                );
              })}
            </div>
          </Field>
          <Choice label="Compare with" value={section.compareTo} disabled={disabled} onChange={v => set({ compareTo: v })}
            options={[{ value: "previous", label: "The months before" }, { value: "last_year", label: "Same months last year" }]} />
          <PhotoPick label="Background photo (optional — fills the page behind the box and tiles)" none="No photo, use the colour"
            value={section.bgPhotoId ?? null} onChange={id => set({ bgPhotoId: id })} disabled={disabled} />
          {section.bgPhotoId == null ? <BackgroundPick value={section.background} onChange={v => set({ background: v })} disabled={disabled} /> : null}
        </div>
      );
    case "text": {
      const setPanel = (i: number, p: Partial<TextPanel>) => set({ panels: section.panels.map((x, j) => (j === i ? { ...x, ...p } : x)) });
      return (
        <div className="space-y-4">
          {section.panels.map((p, i) => (
            <div key={i} className="space-y-3 rounded-xl border p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold">Box {i + 1}</span>
                {section.panels.length > 1 ? (
                  <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => set({ panels: section.panels.filter((_, j) => j !== i) })}>
                    <Trash2 className="mr-1 h-4 w-4" /> Remove box
                  </Button>
                ) : null}
              </div>
              <Line label="Heading" value={p.heading} onChange={v => setPanel(i, { heading: v })} disabled={disabled} />
              <Words label="Words" value={p.body} onChange={v => setPanel(i, { body: v })} rows={section.panels.length > 1 ? 7 : 12} disabled={disabled} />
            </div>
          ))}
          {section.panels.length < 2 && section.layout === "panel" ? (
            <Button type="button" variant="outline" disabled={disabled} onClick={() => set({ panels: [...section.panels, { heading: "", body: "" }] })}>
              <Plus className="mr-1 h-4 w-4" /> Second box on this page
            </Button>
          ) : null}
          <Choice label="Heading" value={section.layout} disabled={disabled} onChange={v => set({ layout: v })}
            options={[{ value: "panel", label: "Inside the box" }, { value: "tab", label: "In its own box above (Summary style)" }]} />
          <PhotoPick label="Background photo (optional — fills the page behind the boxes)" none="No photo, use the colour"
            value={section.bgPhotoId ?? null} onChange={id => set({ bgPhotoId: id })} disabled={disabled} />
          {section.bgPhotoId == null ? <BackgroundPick value={section.background} onChange={v => set({ background: v })} disabled={disabled} /> : null}
        </div>
      );
    }
    case "final_note":
      return (
        <div className="space-y-4">
          <Line label="Heading" value={section.heading} onChange={v => set({ heading: v })} disabled={disabled} />
          <Words label="Note" value={section.body} onChange={v => set({ body: v })} rows={10} disabled={disabled} />
          <PhotoPick value={section.photoId} onChange={id => set({ photoId: id })} disabled={disabled} />
        </div>
      );
    case "contact":
      return (
        <div className="space-y-4">
          <Words label="Words" value={section.lead} onChange={v => set({ lead: v })} rows={3} disabled={disabled} />
          <div className="grid gap-4 md:grid-cols-3">
            <Line label="Name" value={section.name} onChange={v => set({ name: v })} disabled={disabled} />
            <Line label="Email" value={section.email} onChange={v => set({ email: v })} disabled={disabled} />
            <Line label="Website" value={section.website} onChange={v => set({ website: v })} disabled={disabled} />
          </div>
        </div>
      );
  }
}
