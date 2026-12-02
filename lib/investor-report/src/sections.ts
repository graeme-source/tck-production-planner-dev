/**
 * An investor report is an ordered list of pages ("sections"), each a kind
 * from the InDesign reports of March and July 2026. Each can be left out,
 * moved, and its words edited. Pure; the PDF is drawn by the api-server
 * (src/pdf/investor-report-pdf.tsx) and the editor lives on The Business.
 */
import type { StatKey } from "./facts";

export const BACKGROUNDS = ["sage", "olive", "orange", "dark", "white"] as const;
export type Background = (typeof BACKGROUNDS)[number];

export const BACKGROUND_LABELS: Record<Background, string> = {
  sage: "Light green",
  olive: "Green",
  orange: "Orange",
  dark: "Black",
  white: "White",
};

interface Base {
  /** Stable within a report */
  id: string;
  include: boolean;
  /** Text copied from the last report that hasn't been looked at since —
   *  the editor asks for a check before the report is final. */
  carriedOver?: boolean;
}

export interface CoverSection extends Base { kind: "cover"; title: string; photoId: number | null }

export interface LetterSection extends Base {
  kind: "letter";
  heading: string;
  greeting: string;
  body: string;
  signOff: string;
  name: string;
  role: string;
  signature: boolean;
}

export interface PnlSection extends Base {
  kind: "pnl";
  /** The months drawn: the report's period, or January to its last month */
  range: "period" | "year";
  /** The tall bar on the right */
  showTotal: boolean;
  /** Optional words beside the chart ("Results this year", March 2026) */
  sideHeading: string;
  sideBody: string;
}

export interface StatsSection extends Base {
  kind: "stats";
  heading: string;
  body: string;
  tiles: StatKey[];
  compareTo: "previous" | "last_year";
  background: Background;
  /** A photo filling the page behind the box and tiles, instead of the
   *  colour (Graeme, 2 Dec 2026: "a big background picture and then a text
   *  box"). Absent on pages made before it existed. */
  bgPhotoId?: number | null;
}

export interface TextPanel { heading: string; body: string }

export interface TextSection extends Base {
  kind: "text";
  /** "panel": heading inside the box. "tab": heading in its own box above
   *  (Summary & what next). */
  layout: "panel" | "tab";
  background: Background;
  /** One or two boxes on the page */
  panels: TextPanel[];
  /** A photo behind the boxes instead of the colour (as on key-number pages). */
  bgPhotoId?: number | null;
}

export interface FinalNoteSection extends Base { kind: "final_note"; heading: string; body: string; photoId: number | null }

export interface ContactSection extends Base { kind: "contact"; lead: string; name: string; email: string; website: string }

export type Section = CoverSection | LetterSection | PnlSection | StatsSection | TextSection | FinalNoteSection | ContactSection;
export type SectionKind = Section["kind"];

export const SECTION_KIND_LABELS: Record<SectionKind, string> = {
  cover: "Cover",
  letter: "Letter from the founder",
  pnl: "P&L chart",
  stats: "Key numbers",
  text: "Text page",
  final_note: "Final note",
  contact: "Back cover",
};

/** What a page is called in the editor's list. */
export function sectionTitle(s: Section): string {
  switch (s.kind) {
    case "text": return s.panels.map(p => p.heading).filter(Boolean).join(" + ") || "Text page";
    case "stats": return s.heading || "Key numbers";
    case "letter": return s.heading || SECTION_KIND_LABELS.letter;
    case "final_note": return s.heading || SECTION_KIND_LABELS.final_note;
    default: return SECTION_KIND_LABELS[s.kind];
  }
}

let seq = 0;
export const newSectionId = () => `s${Date.now().toString(36)}${(seq++).toString(36)}`;

/** A blank page of a kind, for "Add a page". */
export function blankSection(kind: SectionKind): Section {
  const id = newSectionId();
  switch (kind) {
    case "cover": return { id, kind, include: true, title: "INVESTOR REPORT", photoId: null };
    case "letter": return { id, kind, include: true, heading: "FROM THE FOUNDER...", greeting: "Dear Investors,", body: "", signOff: "Kind regards,", name: "Graeme Carter", role: "Founder of The Calzone Kitchen", signature: true };
    case "pnl": return { id, kind, include: true, range: "period", showTotal: true, sideHeading: "", sideBody: "" };
    case "stats": return { id, kind, include: true, heading: "WHAT'S CHANGED?", body: "", tiles: ["gross_margin", "aov", "operating_profit"], compareTo: "previous", background: "sage" };
    case "text": return { id, kind, include: true, layout: "panel", background: "sage", panels: [{ heading: "", body: "" }] };
    case "final_note": return { id, kind, include: true, heading: "A FINAL NOTE FROM GRAEME", body: "", photoId: null };
    case "contact": return { ...CONTACT, id };
  }
}

const CONTACT: ContactSection = {
  id: "contact", kind: "contact", include: true,
  lead: "Feel free to get in touch directly if you have any questions regarding the information in this report.",
  name: "Graeme Carter", email: "founder@thecalzonekitchen.co.uk", website: "www.thecalzonekitchen.co.uk",
};

/** The July 2026 report's evergreen words — the first report's starting
 *  point. Period-specific words (the letter, what's changed) start empty
 *  and are written, or drafted from the numbers. */
export const JULY_2026_SUMMARY = `## SHORT TERM
Within our direct to consumer business the immediate focus is on delivering more exciting recipes and product ranges for our existing customer base while continuing to refine a more profitable model for acquiring new customers.

At the same time we are placing increased emphasis on growing our wholesale business and are actively working to secure a number of medium to large scale partnerships. These relationships will help diversify revenue streams and reduce reliance on any single channel.

## LONG TERM
We have now secured planning permission for a future facility which will be required once the business reaches somewhere between six and ten million pounds in annual revenue.

Our goal is to reach that level within the next three years or sooner and continue building towards our longer term ambition of making The Calzone Kitchen the treat night meal delivery company for households across the UK.`;

export function firstReportSections(): Section[] {
  return [
    { id: "cover", kind: "cover", include: true, title: "INVESTOR REPORT", photoId: null },
    { id: "letter", kind: "letter", include: true, heading: "FROM THE FOUNDER...", greeting: "Dear Investors,", body: "", signOff: "Kind regards,", name: "Graeme Carter", role: "Founder of The Calzone Kitchen", signature: true },
    { id: "pnl", kind: "pnl", include: true, range: "year", showTotal: true, sideHeading: "", sideBody: "" },
    { id: "changed", kind: "stats", include: true, heading: "WHAT'S CHANGED?", body: "", tiles: ["gross_margin", "aov", "operating_profit"], compareTo: "previous", background: "sage" },
    { id: "summary", kind: "text", include: true, layout: "tab", background: "olive", carriedOver: true, panels: [{ heading: "SUMMARY & WHAT NEXT", body: JULY_2026_SUMMARY }] },
    { id: "final", kind: "final_note", include: true, heading: "A FINAL NOTE FROM GRAEME", body: "", photoId: null },
    { ...CONTACT },
  ];
}

/** The next report starts from the last one's pages: same order, headings,
 *  colours and photos. The letter, final note and "what's changed" words
 *  are about one period, so they start empty; the rest is kept but marked
 *  for a check. */
export function nextReportSections(last: readonly Section[]): Section[] {
  return last.map((s): Section => {
    switch (s.kind) {
      case "letter": return { ...s, body: "", carriedOver: false };
      case "final_note": return { ...s, body: "", carriedOver: false };
      case "stats": return { ...s, body: "", carriedOver: false };
      case "pnl": return { ...s, sideBody: "", carriedOver: false };
      case "text": return { ...s, carriedOver: s.panels.some(p => p.body.trim() !== "") };
      // A new cover photo every report (Graeme, 2 Dec 2026: "I just upload
      // one every time"): last quarter's isn't reused by mistake.
      case "cover": return { ...s, photoId: null, carriedOver: false };
      default: return { ...s, carriedOver: false };
    }
  });
}

/** The words a page carries, for checks and the AI. */
export function sectionText(s: Section): string {
  switch (s.kind) {
    case "letter": return s.body;
    case "pnl": return s.sideBody;
    case "stats": return s.body;
    case "text": return s.panels.map(p => p.body).join("\n\n");
    case "final_note": return s.body;
    default: return "";
  }
}

/** Pages whose main words are written per report. */
export const WRITTEN: ReadonlySet<SectionKind> = new Set(["letter", "stats", "text", "final_note"]);
