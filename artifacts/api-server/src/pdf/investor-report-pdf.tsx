/**
 * The investor report as a PDF, in the design of the InDesign reports of
 * March and July 2026 (Graeme, 2 Dec 2026): A4 landscape, Filson Soft
 * headings, Poppins words, the olive/orange/black pages, the P&L bar chart.
 * Same library as every other PDF in the app (@react-pdf/renderer).
 *
 * The chart and number tiles are drawn from the report's numbers, never
 * pasted in — the July report's chart was an image left over from March.
 *
 * Every page is in normal flow, so words that don't fit spill onto an extra
 * page instead of being cut off (the July "What's changed" box stopped
 * mid-sentence). A hidden marker on each page counts its pages; more than
 * one is reported back as overflow, and the final PDF can't be made until
 * it's fixed. Objective I.
 */
import React from "react";
import path from "node:path";
import { readFileSync } from "node:fs";
import { Document, Page, View, Text, Image, Svg, Path, Font, StyleSheet, renderToBuffer } from "@react-pdf/renderer";
import {
  kMoney, monthShort, monthName, monthsBetween, parseBody, periodLabel, statTiles, yearToDate,
  type Background, type ReportNumbers, type Section, type Period, type MonthFacts, type StatTile,
} from "@workspace/investor-report";

type Style = Parameters<typeof StyleSheet.create>[0][string];

const ASSETS = path.resolve(import.meta.dirname, "../../assets/investor-report");
const asset = (name: string) => path.join(ASSETS, name);

let fontsReady = false;
function registerFonts() {
  if (fontsReady) return;
  Font.register({ family: "Filson", src: asset("FilsonSoft-Heavy.ttf") });
  Font.register({ family: "Poppins", fonts: [{ src: asset("Poppins-Regular.ttf") }, { src: asset("Poppins-SemiBold.ttf"), fontWeight: 600 }] });
  // Whole words only, as InDesign set them.
  Font.registerHyphenationCallback(word => [word]);
  fontsReady = true;
}

const C = {
  dark: "#231F20",
  black: "#0A0A0A",
  olive: "#7A8448",
  heading: "#6E7B35",
  yellow: "#F2D80D",
  pink: "#CD0D62",
  cream: "#F1EBDC",
  ink: "#1A1A1A",
  grey: "#8E8E8E",
  axis: "#C3C7CA",
  white: "#FFFFFF",
  up: "#5E8F2B",
  down: "#CD0D62",
};
const BG: Record<Background, string> = { sage: "#A0A67A", olive: "#929B5F", orange: "#F38F1C", dark: C.dark, white: C.white };

const W = 841.89;
const H = 595.28;

const s = StyleSheet.create({
  page: { fontFamily: "Poppins", fontSize: 9.5, color: C.ink },
  h1: { fontFamily: "Filson", fontSize: 26, color: C.heading, textTransform: "uppercase" },
  h2: { fontFamily: "Filson", fontSize: 21, color: C.heading, textTransform: "uppercase", marginBottom: 8 },
  sub: { fontFamily: "Filson", fontSize: 11.5, color: C.heading, marginTop: 6, marginBottom: 2 },
  para: { fontSize: 9.5, lineHeight: 1.38, marginBottom: 7 },
  panel: { backgroundColor: C.white, borderWidth: 1, borderColor: C.ink, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 },
  tab: { backgroundColor: C.white, borderWidth: 1, borderColor: C.ink, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 6, alignSelf: "flex-start" },
  tabText: { fontFamily: "Filson", fontSize: 24, color: C.ink, textTransform: "uppercase" },
});

export interface PhotoSource { data: Buffer; format: "jpg" | "png" }

export interface ReportPdfInput {
  period: Period;
  sections: Section[];
  numbers: ReportNumbers | null;
  photos: Map<number, PhotoSource>;
  /** Draft watermark on every page */
  draft: boolean;
}

export interface ReportPdfResult {
  pdf: Buffer;
  pages: number;
  /** Pages whose content ran onto more than one page */
  overflow: Array<{ sectionId: string; pages: number }>;
  /** The page each section starts on (1-based), in order — lets the
   *  preview jump to the section being edited. */
  starts: Array<{ sectionId: string; page: number }>;
}

function photo(input: ReportPdfInput, id: number | null, fallback: string): PhotoSource {
  if (id != null) {
    const p = input.photos.get(id);
    if (p) return p;
  }
  return { data: readFileSync(asset(fallback)), format: fallback.endsWith(".png") ? "png" : "jpg" };
}

function Words({ body, style }: { body: string; style?: Style }) {
  return (
    <>
      {parseBody(body).map((b, i) => b.type === "subheading"
        ? <Text key={i} style={s.sub}>{b.text}</Text>
        : <Text key={i} style={[s.para, style ?? {}]}>{b.text}</Text>)}
    </>
  );
}

/** Counts the pages each section produces (react-pdf renders fixed
 *  elements once per page). */
function Marker({ id, seen }: { id: string; seen: Map<string, Set<number>> }) {
  return (
    <Text fixed style={{ position: "absolute", left: 0, top: 0, fontSize: 1, color: "transparent" }}
      render={({ pageNumber }) => {
        const set = seen.get(id) ?? new Set<number>();
        set.add(pageNumber);
        seen.set(id, set);
        return " ";
      }} />
  );
}

function Draft({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <Text fixed style={{ position: "absolute", right: 14, bottom: 8, fontFamily: "Filson", fontSize: 9, color: "#E0457B" }}>
      DRAFT — NOT FOR SENDING
    </Text>
  );
}

// ── Cover ───────────────────────────────────────────────────────────────────

function Cover({ input, sec }: { input: ReportPdfInput; sec: Extract<Section, { kind: "cover" }> }) {
  const band = 226;
  return (
    <>
      <View style={{ position: "absolute", left: 0, top: 0, width: W, height: band, backgroundColor: C.dark }} />
      <Image src={photo(input, sec.photoId, "cover.jpg")} style={{ position: "absolute", left: 0, top: band, width: W, height: H - band, objectFit: "cover" }} />
      <Image src={{ data: readFileSync(asset("logo-cream.png")), format: "png" }} style={{ position: "absolute", left: (W - 270) / 2, top: 52, width: 270, height: 66 }} />
      <Text style={{ position: "absolute", left: 0, top: 138, width: W, textAlign: "center", fontFamily: "Filson", fontSize: 13, color: C.cream, letterSpacing: 1 }}>
        {periodLabel(input.period.from, input.period.to).toUpperCase()}
      </Text>
      <View style={{ position: "absolute", left: (W - 420) / 2, top: band - 34, width: 420, height: 64, backgroundColor: C.white, borderWidth: 1.2, borderColor: C.ink, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontFamily: "Filson", fontSize: 38, color: C.ink }}>{sec.title.toUpperCase()}</Text>
      </View>
    </>
  );
}

// ── Letter ──────────────────────────────────────────────────────────────────

function Letter({ sec }: { sec: Extract<Section, { kind: "letter" }> }) {
  return (
    <View style={{ margin: 22, borderWidth: 1, borderColor: C.ink, paddingHorizontal: 22, paddingTop: 16, paddingBottom: 14 }}>
      <Text style={[s.h1, { marginBottom: 10 }]}>{sec.heading}</Text>
      {sec.greeting ? <Text style={s.para}>{sec.greeting}</Text> : null}
      <Words body={sec.body} />
      {sec.signOff ? <Text style={s.para}>{sec.signOff}</Text> : null}
      <View wrap={false}>
        {sec.signature ? <Image src={{ data: readFileSync(asset("signature.png")), format: "png" }} style={{ width: 82, height: 46, marginTop: -2, marginBottom: 2 }} /> : <View style={{ height: 12 }} />}
        <Text style={{ fontSize: 9.5 }}>{sec.name}</Text>
        <Text style={{ fontSize: 9.5 }}>{sec.role}</Text>
      </View>
    </View>
  );
}

// ── P&L chart ───────────────────────────────────────────────────────────────

function Legend() {
  const box = (bg: string, fg: string, label: string) => (
    <View style={{ width: 76, height: 38, backgroundColor: bg, marginLeft: 8, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 }}>
      <Text style={{ fontFamily: "Filson", fontSize: 9, color: fg, textAlign: "center" }}>{label}</Text>
    </View>
  );
  return (
    <View style={{ flexDirection: "row" }}>
      {box(C.olive, C.white, "REVENUE")}
      {box(C.yellow, C.ink, "OPERATING PROFIT")}
      {box(C.pink, C.white, "OPERATING LOSS")}
    </View>
  );
}

interface Bar { label: string; revenue: number; profit: number }

/** One column: label on top, revenue bar standing on the baseline with the
 *  profit inside its foot, or the loss hanging below.
 *
 *  Profit and loss are drawn to the SAME scale as revenue (Graeme, 2 Dec
 *  2026: "make it to scale"), so a £15K month stands three times taller than
 *  a £5K one and a loss drops as far as a profit of that size rises. A strip
 *  too thin to hold its figure has the figure beside it — just above a
 *  profit, inside the revenue bar; just under a loss. */
export function profitStrip(profit: number, scale: number, fontSize: number): { height: number; labelInside: boolean } {
  // Never quite zero, so a small profit or loss still shows as a line.
  const height = profit === 0 ? 0 : Math.max(1.5, Math.abs(profit) * scale);
  return { height, labelInside: height >= fontSize + 8 };
}

function Column({ bar, x, width, baseline, scale, labelTop, small }: { bar: Bar; x: number; width: number; baseline: number; scale: number; labelTop: number; small: boolean }) {
  const h = Math.max(30, bar.revenue * scale);
  const fs = small ? 8.5 : 10.5;
  const { height: seg, labelInside } = profitStrip(bar.profit, scale, fs);
  const lineH = fs + 6;
  const figure = (colour: string, top: number) => (
    <Text style={{ position: "absolute", left: x - 6, top, width: width + 12, textAlign: "center", fontFamily: "Filson", fontSize: fs, color: colour }}>{kMoney(bar.profit)}</Text>
  );
  return (
    <>
      <Text style={{ position: "absolute", left: x - 10, top: labelTop, width: width + 20, textAlign: "center", fontFamily: "Filson", fontSize: small ? 10 : 12, color: C.white }}>{bar.label}</Text>
      <View style={{ position: "absolute", left: x, top: baseline - h, width, height: h, backgroundColor: C.olive }}>
        <Text style={{ marginTop: 8, textAlign: "center", fontFamily: "Filson", fontSize: fs, color: C.white }}>{kMoney(bar.revenue)}</Text>
      </View>
      {bar.profit >= 0 ? (
        <>
          {seg > 0 ? <View style={{ position: "absolute", left: x, top: baseline - seg, width, height: seg, backgroundColor: C.yellow }} /> : null}
          {labelInside
            ? figure(C.ink, baseline - seg / 2 - fs * 0.62)
            : figure(C.ink, baseline - seg - lineH + 1)}
        </>
      ) : (
        <>
          <View style={{ position: "absolute", left: x, top: baseline, width, height: seg, backgroundColor: C.pink }} />
          {labelInside
            ? figure(C.white, baseline + seg / 2 - fs * 0.62)
            : figure(C.white, baseline + seg + 4)}
        </>
      )}
    </>
  );
}

function PnlChart({ input, sec }: { input: ReportPdfInput; sec: Extract<Section, { kind: "pnl" }> }) {
  const n = input.numbers;
  const range = sec.range === "year" ? yearToDate(input.period) : input.period;
  const rows: MonthFacts[] = n ? (sec.range === "year" ? n.ytdMonths : n.periodMonths) : [];
  const total = n ? (sec.range === "year" ? n.ytd : n.period) : null;
  const side = sec.sideHeading.trim() !== "" || sec.sideBody.trim() !== "";
  const totalLabel = sec.range === "year" ? `YEAR TO\nEND OF ${monthShort(range.to)}` : `${monthsBetween(range.from, range.to).length} MONTH\nPERIOD TOTAL`;

  // Chart region
  const left = side ? 372 : 34;
  const right = sec.showTotal ? W - 190 : W - 34;
  const baseline = 452;
  const labelTop = 228;
  const maxH = 190;
  const maxRev = Math.max(1, ...rows.map(r => r.revenue));
  const scale = maxH / maxRev;
  const slot = rows.length ? (right - left) / rows.length : 0;
  const width = Math.min(92, slot * 0.72);
  const small = rows.length > 7;

  return (
    <>
      <View style={{ position: "absolute", left: 0, top: 0, width: W, height: H, backgroundColor: C.black }} />
      <View style={{ position: "absolute", left: 34, top: 34, width: 104, height: 54, backgroundColor: C.white, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontFamily: "Filson", fontSize: 30, color: C.ink }}>P&amp;L</Text>
      </View>
      <Text style={{ position: "absolute", left: 156, top: 40, fontFamily: "Filson", fontSize: 19, color: C.white }}>THE CALZONE KITCHEN LTD</Text>
      <Text style={{ position: "absolute", left: 156, top: 66, fontFamily: "Filson", fontSize: 11.5, color: C.grey }}>{periodLabel(range.from, range.to).toUpperCase()}</Text>
      <View style={{ position: "absolute", right: 34, top: 40 }}><Legend /></View>

      {side ? (
        <View style={{ position: "absolute", left: 34, top: 118, width: 306, maxHeight: 440, backgroundColor: C.white, borderWidth: 1, borderColor: C.ink, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 6 }}>
          {sec.sideHeading ? <Text style={[s.h2, { fontSize: 18 }]}>{sec.sideHeading}</Text> : null}
          <Words body={sec.sideBody} style={{ fontSize: 8.6 }} />
        </View>
      ) : null}

      {rows.length === 0 ? (
        <Text style={{ position: "absolute", left, top: 300, width: right - left, textAlign: "center", color: C.white, fontFamily: "Filson", fontSize: 14 }}>
          No QuickBooks figures yet — press Refresh numbers.
        </Text>
      ) : null}
      {rows.length > 0 ? <View style={{ position: "absolute", left: left - 6, top: baseline, width: right - left + 12, height: 1.2, backgroundColor: C.axis }} /> : null}
      {rows.map((r, i) => (
        <Column key={r.month} bar={{ label: monthShort(r.month), revenue: r.revenue, profit: r.operatingProfit }}
          x={left + i * slot + (slot - width) / 2} width={width} baseline={baseline} scale={scale} labelTop={labelTop} small={small} />
      ))}
      {sec.showTotal && total && rows.length > 0 ? (
        <>
          <Text style={{ position: "absolute", left: W - 168, top: 150, width: 140, textAlign: "center", fontFamily: "Filson", fontSize: 13, color: C.white, lineHeight: 1.1 }}>{totalLabel}</Text>
          <Column bar={{ label: "", revenue: total.revenue, profit: total.operatingProfit }}
            x={W - 150} width={104} baseline={total.operatingProfit < 0 ? baseline : baseline + 34} scale={260 / Math.max(total.revenue, 1)} labelTop={0} small={false} />
        </>
      ) : null}
    </>
  );
}

// ── Key numbers ─────────────────────────────────────────────────────────────

function Arrow({ up, colour }: { up: boolean; colour: string }) {
  return (
    <Svg width={9} height={9} viewBox="0 0 10 10" style={{ marginRight: 3 }}>
      <Path d={up ? "M5 1 L9.5 9 L0.5 9 Z" : "M5 9 L9.5 1 L0.5 1 Z"} fill={colour} />
    </Svg>
  );
}

function Tile({ t, size }: { t: StatTile; size: number }) {
  const colour = t.direction === "up" ? C.up : t.direction === "down" ? C.down : C.grey;
  return (
    <View wrap={false} style={{ width: size, height: size * 0.86, backgroundColor: C.white, borderWidth: 1, borderColor: C.ink, marginHorizontal: 10, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 }}>
      <Text style={{ fontFamily: "Filson", fontSize: size > 150 ? 30 : 24, color: C.heading }}>{t.value}</Text>
      <Text style={{ fontFamily: "Filson", fontSize: 12, color: C.heading, marginTop: 4, textTransform: "uppercase", textAlign: "center" }}>{t.label}</Text>
      {t.change ? (
        <View style={{ flexDirection: "row", alignItems: "center", marginTop: 6 }}>
          {t.direction === "up" || t.direction === "down" ? <Arrow up={t.direction === "up"} colour={colour} /> : null}
          <Text style={{ fontSize: 7.8, color: colour, fontWeight: 600 }}>{t.change}</Text>
        </View>
      ) : null}
    </View>
  );
}

function Stats({ input, sec }: { input: ReportPdfInput; sec: Extract<Section, { kind: "stats" }> }) {
  const tiles = input.numbers ? statTiles(input.numbers, input.period, sec.tiles, sec.compareTo) : [];
  const hasWords = sec.body.trim() !== "" || sec.heading.trim() !== "";
  const size = hasWords ? 136 : 180;
  return (
    <View style={{ flexGrow: 1, backgroundColor: sec.bgPhotoId != null ? "transparent" : BG[sec.background], paddingHorizontal: 110, paddingTop: hasWords ? 34 : 120 }}>
      {hasWords ? (
        <View style={[s.panel, { marginBottom: 24 }]}>
          {sec.heading ? <Text style={s.h2}>{sec.heading}</Text> : null}
          <Words body={sec.body} />
        </View>
      ) : null}
      <View wrap={false} style={{ flexDirection: "row", justifyContent: "center" }}>
        {tiles.map(t => <Tile key={t.key} t={t} size={size} />)}
      </View>
    </View>
  );
}

// ── Text pages ──────────────────────────────────────────────────────────────

function TextPage({ sec }: { sec: Extract<Section, { kind: "text" }> }) {
  const bg = sec.bgPhotoId != null ? "transparent" : BG[sec.background];
  if (sec.layout === "tab") {
    const [first, ...rest] = sec.panels;
    return (
      <View style={{ flexGrow: 1, backgroundColor: bg, paddingLeft: 40, paddingRight: 150, paddingTop: 26, paddingBottom: 20 }}>
        <View style={[s.tab, { marginBottom: 18 }]}><Text style={s.tabText}>{first?.heading ?? ""}</Text></View>
        <View style={[s.panel, { marginLeft: 12 }]}>
          <Words body={first?.body ?? ""} />
          {rest.map((p, i) => (
            <View key={i}>
              {p.heading ? <Text style={s.sub}>{p.heading.toUpperCase()}</Text> : null}
              <Words body={p.body} />
            </View>
          ))}
        </View>
      </View>
    );
  }
  return (
    <View style={{ flexGrow: 1, backgroundColor: bg, paddingLeft: 80, paddingRight: 170, paddingTop: sec.panels.length > 1 ? 30 : 44, paddingBottom: 20 }}>
      {sec.panels.map((p, i) => (
        <View key={i} style={[s.panel, { marginBottom: 16 }]}>
          {p.heading ? <Text style={s.h2}>{p.heading}</Text> : null}
          <Words body={p.body} />
        </View>
      ))}
    </View>
  );
}

// ── Final note ──────────────────────────────────────────────────────────────

function FinalNote({ input, sec }: { input: ReportPdfInput; sec: Extract<Section, { kind: "final_note" }> }) {
  return (
    <>
      <Image fixed src={photo(input, sec.photoId, "cover.jpg")} style={{ position: "absolute", left: 0, top: 0, width: W, height: H, objectFit: "cover" }} />
      <View fixed style={{ position: "absolute", left: 0, top: 0, width: W, height: H, backgroundColor: C.black, opacity: 0.55 }} />
      <View style={{ paddingLeft: 54, paddingRight: 260, paddingTop: 40 }}>
        <View style={[s.tab, { marginBottom: 14 }]}><Text style={[s.tabText, { fontSize: 22 }]}>{sec.heading}</Text></View>
        <View style={[s.panel, { marginLeft: 6 }]}>
          <Words body={sec.body} style={{ fontSize: 10.5 }} />
        </View>
      </View>
    </>
  );
}

// ── Back cover ──────────────────────────────────────────────────────────────

function Contact({ sec }: { sec: Extract<Section, { kind: "contact" }> }) {
  return (
    <View style={{ flexGrow: 1, backgroundColor: C.dark, alignItems: "center", justifyContent: "center", paddingHorizontal: 200 }}>
      <Text style={{ fontFamily: "Filson", fontSize: 15, color: "#8E9A4E", textAlign: "center", lineHeight: 1.25 }}>{sec.lead}</Text>
      <Text style={{ fontFamily: "Filson", fontSize: 17, color: C.cream, marginTop: 34 }}>GET IN TOUCH:</Text>
      <Text style={{ fontFamily: "Filson", fontSize: 11, color: "#8E9A4E", marginTop: 2 }}>{sec.name.toUpperCase()}</Text>
      <Text style={{ fontFamily: "Filson", fontSize: 11, color: "#8E9A4E" }}>{sec.email.toUpperCase()}</Text>
      <Image src={{ data: readFileSync(asset("logo-cream.png")), format: "png" }} style={{ width: 270, height: 66, marginTop: 30 }} />
      <Text style={{ fontFamily: "Filson", fontSize: 11, color: C.cream, marginTop: 8 }}>{sec.website.toUpperCase()}</Text>
    </View>
  );
}

// ── Document ────────────────────────────────────────────────────────────────

function ReportDocument({ input, seen }: { input: ReportPdfInput; seen: Map<string, Set<number>> }) {
  const label = periodLabel(input.period.from, input.period.to);
  return (
    <Document title={`The Calzone Kitchen — Investor Report, ${label}`} author="The Calzone Kitchen" creator="TCK Planner">
      {input.sections.filter(x => x.include).map(sec => {
        // A key-number or text page can have a photo behind it instead of its colour.
        const bgPhoto = (sec.kind === "stats" || sec.kind === "text") && sec.bgPhotoId != null ? input.photos.get(sec.bgPhotoId) ?? null : null;
        const pageBg = bgPhoto ? C.dark
          : sec.kind === "letter" ? C.white
          : sec.kind === "stats" || sec.kind === "text" ? BG[sec.background]
          : sec.kind === "contact" ? C.dark : C.black;
        return (
          <Page key={sec.id} size="A4" orientation="landscape" style={[s.page, { backgroundColor: pageBg, flexDirection: "column" }]}>
            <Marker id={sec.id} seen={seen} />
            {bgPhoto ? <Image fixed src={bgPhoto} style={{ position: "absolute", left: 0, top: 0, width: W, height: H, objectFit: "cover" }} /> : null}
            {sec.kind === "cover" ? <Cover input={input} sec={sec} /> : null}
            {sec.kind === "letter" ? <Letter sec={sec} /> : null}
            {sec.kind === "pnl" ? <PnlChart input={input} sec={sec} /> : null}
            {sec.kind === "stats" ? <Stats input={input} sec={sec} /> : null}
            {sec.kind === "text" ? <TextPage sec={sec} /> : null}
            {sec.kind === "final_note" ? <FinalNote input={input} sec={sec} /> : null}
            {sec.kind === "contact" ? <Contact sec={sec} /> : null}
            <Draft on={input.draft} />
          </Page>
        );
      })}
    </Document>
  );
}

export async function renderInvestorReport(input: ReportPdfInput): Promise<ReportPdfResult> {
  registerFonts();
  const seen = new Map<string, Set<number>>();
  const pdf = await renderToBuffer(<ReportDocument input={input} seen={seen} />);
  const overflow = [...seen.entries()].filter(([, set]) => set.size > 1).map(([sectionId, set]) => ({ sectionId, pages: set.size }));
  const pages = [...seen.values()].reduce((n, set) => n + set.size, 0);
  const starts = [...seen.entries()].map(([sectionId, set]) => ({ sectionId, page: Math.min(...set) })).sort((a, b) => a.page - b.page);
  return { pdf, pages, overflow, starts };
}

/** "Investor Report November 26.pdf" — the name investors download. */
export function reportFileName(p: Period): string {
  return `Investor Report ${monthName(p.to)} ${p.to.slice(2, 4)}.pdf`;
}
