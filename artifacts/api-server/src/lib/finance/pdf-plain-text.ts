/**
 * The text of a simple PDF, row by row — no PDF library (Objective I).
 *
 * Built for the courier's weekly invoices (Crystal Reports: plain content
 * streams, deflated, one-byte Windows text). It reads each page's text
 * operators (Tm / Td for position, Tj / TJ for words), then joins the words
 * that share a line, left to right. A PDF it can't read (scanned pages,
 * two-byte fonts, encrypted) simply gives no rows — never a guess.
 */
import { inflateSync } from "node:zlib";

interface Word { x: number; y: number; text: string }

/** A PDF literal string's bytes as text: \( \) \\ and \ddd octal undone. */
export function pdfString(raw: string): string {
  return raw.replace(/\\(\d{1,3}|[\s\S])/g, (_m, c: string) => {
    if (/^\d/.test(c)) return String.fromCharCode(parseInt(c, 8) & 0xff);
    if (c === "n") return "\n";
    if (c === "r" || c === "\n" || c === "\r") return "";
    if (c === "t") return " ";
    return c;
  });
}

const TOKEN = /\((?:\\[\s\S]|[^\\()])*\)|\[(?:\((?:\\[\s\S]|[^\\()])*\)|[^\]\(])*\]|[-+]?\d*\.?\d+|[A-Za-z'"*]+|\/[^\s/\[\]()<>]+/g;

/** The words on one page (one content stream), with where they sit. */
export function contentStreamWords(stream: string): Word[] {
  const words: Word[] = [];
  let x = 0, y = 0, lineX = 0, lineY = 0, open: Word | null = null;
  const nums: number[] = [];
  let pending: string | null = null;
  const put = (text: string) => {
    if (!open) { open = { x, y, text: "" }; words.push(open); }
    open.text += text;
  };
  for (const m of stream.matchAll(TOKEN)) {
    const t = m[0];
    if (t[0] === "(") { pending = pdfString(t.slice(1, -1)); continue; }
    if (t[0] === "[") {
      pending = [...t.matchAll(/\((?:\\[\s\S]|[^\\()])*\)/g)].map(s => pdfString(s[0].slice(1, -1))).join("");
      continue;
    }
    if (/^[-+.\d]/.test(t)) { nums.push(Number(t)); continue; }
    if (t === "Tm" && nums.length >= 6) { lineX = x = nums[nums.length - 2]!; lineY = y = nums[nums.length - 1]!; open = null; }
    else if ((t === "Td" || t === "TD") && nums.length >= 2) { lineX = x = lineX + nums[nums.length - 2]!; lineY = y = lineY + nums[nums.length - 1]!; open = null; }
    else if ((t === "Tj" || t === "TJ" || t === "'" || t === '"') && pending != null) put(pending);
    else if (t === "BT") { x = y = lineX = lineY = 0; open = null; }
    nums.length = 0;
    pending = null;
  }
  return words.filter(w => w.text.trim() !== "");
}

/** Words → rows: same line (within 2 points), left to right, top to bottom. */
export function wordsToRows(words: readonly Word[]): string[] {
  const sorted = [...words].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Word[][] = [];
  for (const w of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0]!.y - w.y) <= 2) row.push(w);
    else rows.push([w]);
  }
  return rows.map(r => r.sort((a, b) => a.x - b.x).map(w => w.text.replace(/\s+/g, " ").trim()).join(" "));
}

/** Every text row of the PDF, page after page. */
export function pdfTextRows(pdf: Buffer): string[] {
  const rows: string[] = [];
  let at = 0;
  for (;;) {
    const start = pdf.indexOf("stream", at, "latin1");
    if (start < 0) break;
    let from = start + 6;
    if (pdf[from] === 0x0d) from++;
    if (pdf[from] === 0x0a) from++;
    const end = pdf.indexOf("endstream", from, "latin1");
    if (end < 0) break;
    at = end + 9;
    let text: string;
    try { text = inflateSync(pdf.subarray(from, end)).toString("latin1"); } catch { continue; }
    if (!/\bBT\b/.test(text)) continue;
    rows.push(...wordsToRows(contentStreamWords(text)));
  }
  return rows;
}
