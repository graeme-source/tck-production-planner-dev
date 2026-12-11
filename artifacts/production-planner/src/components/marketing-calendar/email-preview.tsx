/**
 * The email itself, inside the calendar (Graeme, 11 Dec 2026: read and
 * approve without opening Klaviyo). Objective I.
 *
 * Klaviyo's HTML in a sandboxed frame: no scripts can run, and a tapped link
 * opens in a new tab. Phone / Desktop switch the width; "Full screen" opens
 * it over the whole window with its own X. Read-only.
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Maximize2, Monitor, Smartphone, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useEmailPreview, type EmailPreviewResponse, type EmailPreviewVersion } from "./api";

const PROBLEM: Record<string, string> = {
  not_connected: "Klaviyo isn't connected, so the email can't be shown here.",
  deleted: "This email is no longer in Klaviyo.",
  no_content: "Nothing has been designed for this email in Klaviyo yet.",
  error: "Couldn't fetch the email from Klaviyo just now. Try again in a minute, or open it in Klaviyo.",
};

function Frame({ version, phone, className }: { version: EmailPreviewVersion; phone: boolean; className?: string }) {
  return (
    <div className={cn("bg-neutral-200 dark:bg-neutral-800 flex justify-center overflow-hidden", className)}>
      <iframe
        title="Email preview"
        srcDoc={version.html}
        // No allow-scripts / allow-same-origin: the email can't run code or
        // touch the Planner. Links may open a new tab.
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        className={cn("h-full bg-white border-0", phone ? "w-[390px] max-w-full" : "w-full")}
      />
    </div>
  );
}

export function EmailPreview({ campaignId }: { campaignId: string }) {
  return <EmailPreviewView q={useEmailPreview(campaignId)} />;
}

/** The frame and its controls, for an email from anywhere (Klaviyo, or one
 *  the campaign builder has written but not yet created there). */
export function EmailPreviewView({ q, loadingText = "Fetching the email from Klaviyo…", note }: {
  q: { isLoading: boolean; isError: boolean; data?: EmailPreviewResponse };
  loadingText?: string;
  /** Replaces the line under an email shown "as saved in Klaviyo". */
  note?: string;
}) {
  const [phone, setPhone] = useState(true);
  const [index, setIndex] = useState(0);
  const [full, setFull] = useState(false);

  const heading = <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">The email</p>;

  if (q.isLoading) {
    return (
      <div className="space-y-2">
        {heading}
        <div className="h-40 rounded-xl border border-border flex items-center justify-center gap-2 text-muted-foreground">
          <Loader2 className="w-5 h-5 animate-spin" /> {loadingText}
        </div>
      </div>
    );
  }
  const versions = q.data?.state === "ok" ? q.data.versions ?? [] : [];
  if (versions.length === 0) {
    return (
      <div className="space-y-2">
        {heading}
        <p className="rounded-xl border border-border p-4 text-sm text-muted-foreground">
          {PROBLEM[q.isError ? "error" : q.data?.state ?? "error"] ?? PROBLEM["error"]}
        </p>
      </div>
    );
  }
  const version = versions[Math.min(index, versions.length - 1)];

  const pill = (active: boolean) => cn(
    "min-h-[44px] px-3 rounded-lg border text-sm font-semibold inline-flex items-center gap-1.5",
    active ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary/60",
  );
  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      {versions.length > 1 && versions.map((v, i) => (
        <button key={v.label ?? i} type="button" onClick={() => setIndex(i)} className={pill(i === index)}>{v.label}</button>
      ))}
      <button type="button" onClick={() => setPhone(true)} className={pill(phone)} aria-pressed={phone}><Smartphone className="w-4 h-4" /> Phone</button>
      <button type="button" onClick={() => setPhone(false)} className={pill(!phone)} aria-pressed={!phone}><Monitor className="w-4 h-4" /> Desktop</button>
    </div>
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        <button type="button" onClick={() => setFull(true)} className={pill(false)}><Maximize2 className="w-4 h-4" /> Full screen</button>
      </div>
      {controls}
      <Frame version={version} phone={phone} className="h-[70dvh] rounded-xl border border-border" />
      {!version.rendered && (
        <p className="text-xs text-muted-foreground">
          {note ?? "Shown as saved in Klaviyo: personal bits such as the customer's name and the unsubscribe link are filled in when it sends."}
        </p>
      )}

      {full && createPortal(
        <div className="fixed inset-0 z-[140] bg-card flex flex-col" role="dialog" aria-modal="true" aria-label="Email preview, full screen">
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border">
            {controls}
            <button type="button" onClick={() => setFull(false)} className="p-2 rounded-lg hover:bg-secondary" aria-label="Close full screen">
              <X className="w-6 h-6" />
            </button>
          </div>
          <Frame version={version} phone={phone} className="flex-1 min-h-0" />
        </div>,
        document.body,
      )}
    </div>
  );
}
