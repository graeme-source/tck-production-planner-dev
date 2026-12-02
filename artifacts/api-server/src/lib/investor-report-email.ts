/**
 * The investor report email — evergreen, the same every quarter (Graeme,
 * 2 Dec 2026: "maybe we'll just make that the same thing every time").
 * Copied from the Klaviyo campaign "Investor Report July 26" (template
 * Rxz84n): same list, sender, subject and words; only the link changes.
 * Pure, tested.
 */

export const INVESTOR_EMAIL = {
  /** The investors list every report has gone to (July 2026's audience). */
  listId: "Xz2eV7",
  subject: "Investor Report Inside 🧾",
  previewText: "",
  fromEmail: "founder@thecalzonekitchen.co.uk",
  fromLabel: "The Calzone Kitchen",
} as const;

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const p = (inner: string) => `<p><span style="font-family: Helvetica, Arial, sans-serif; font-size: 14px;">${inner}</span></p>`;

export function investorEmailHtml(reportUrl: string): string {
  return `<html><body>`
    + p("Hi {{ person.first_name|default:'Investor' }}")
    + p("Please find your investor report at the following link:")
    + `<p><a href="${escapeAttr(reportUrl)}" rel="noopener noreferrer nofollow" target="_blank"><span style="font-family: Helvetica, Arial, sans-serif; font-size: 14px;">Download Report</span></a></p>`
    + p("Kind regards")
    + p("Graeme Carter<br/>Chief Calzone Consumer<br/>TCK<br/>")
    + `</body></html>`;
}
