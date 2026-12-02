/**
 * A text box's words: paragraphs separated by a blank line, and "## " lines
 * as green subheadings (SHORT TERM / LONG TERM in "Summary & what next").
 * Pure; the PDF and the editor's hint both use it.
 */
export type Block = { type: "subheading"; text: string } | { type: "paragraph"; text: string };

export function parseBody(body: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    const text = para.join(" ").replace(/\s+/g, " ").trim();
    if (text) out.push({ type: "paragraph", text });
    para = [];
  };
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (/^#{1,3}\s+/.test(line)) {
      flush();
      out.push({ type: "subheading", text: line.replace(/^#{1,3}\s+/, "").toUpperCase() });
    } else if (line === "") {
      flush();
    } else {
      para.push(line);
    }
  }
  flush();
  return out;
}
