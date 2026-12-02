/**
 * Several photos of one invoice, as one document (Graeme, 2 Dec 2026: "a two-
 * or three-page invoice … we need to be able to add multiple photos"). One
 * photo stays a photo; two or more become one PDF, a photo per A4 page, so
 * Finance holds a single invoice and the reader sees every page at once.
 * Objectives D and I.
 */
import React from "react";
import { Document, Image, Page, renderToBuffer } from "@react-pdf/renderer";

export interface InvoicePage { bytes: Buffer; mime: string }

export type CombineResult = { ok: true; file: InvoicePage; pages: number } | { ok: false; error: string };

const PHOTO = /^image\/(jpeg|png)$/;

export async function combineInvoicePages(pages: readonly InvoicePage[]): Promise<CombineResult> {
  if (pages.length === 0) return { ok: false, error: "No photo came through — take it again." };
  if (pages.length === 1) {
    const [p] = pages;
    if (PHOTO.test(p!.mime) || p!.mime === "image/webp" || p!.mime === "application/pdf") return { ok: true, file: p!, pages: 1 };
    return { ok: false, error: "That isn't a photo — use the camera." };
  }
  if (!pages.every(p => PHOTO.test(p.mime))) return { ok: false, error: "Several pages must all be photos (JPEG or PNG) — or choose one PDF." };
  const pdf = await renderToBuffer(
    <Document title="Invoice" creator="TCK Planner — goods-in">
      {pages.map((p, i) => (
        <Page key={i} size="A4" style={{ padding: 12, backgroundColor: "#FFFFFF" }}>
          {/* A4 less the padding, exactly — a box any taller won't fit the page. */}
          <Image src={{ data: p.bytes, format: p.mime === "image/png" ? "png" : "jpg" }} style={{ width: 571, height: 817, objectFit: "contain" }} />
        </Page>
      ))}
    </Document>,
  );
  return { ok: true, file: { bytes: pdf, mime: "application/pdf" }, pages: pages.length };
}
