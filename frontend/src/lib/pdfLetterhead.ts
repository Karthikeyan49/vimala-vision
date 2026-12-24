import type jsPDF from "jspdf";
import type { CompanyProfile } from "@/lib/companyProfile";

/**
 * The parts of an the business document that are the same on every PDF: the letterhead
 * (logo with the company's details beside it) and the terms & conditions block.
 *
 * Both the sale invoice and the purchase order draw through here, so the logo
 * sits in the same place on both and a change to the letterhead is made once.
 */

/** The brand logo shipped with the app — the fallback when Settings holds none. */
const BRAND_LOGO_URL = "/vimala-logo.png";

type Logo = { dataUrl: string; format: "JPEG" | "PNG"; width: number; height: number };

let brandLogo: Promise<string | null> | null = null;

/** Fetch an image and return it as a data URL, or null if it cannot be had. */
async function fetchAsDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/**
 * The logo to print: the one uploaded in Settings when there is one, otherwise
 * the brand logo. Null only when neither can be read — a document without a
 * logo is better than no document.
 */
async function resolveLogo(doc: jsPDF, company: CompanyProfile): Promise<Logo | null> {
  const candidates: Array<string | null> = [];
  if (company.logo.startsWith("data:image/")) candidates.push(company.logo);
  brandLogo ??= fetchAsDataUrl(BRAND_LOGO_URL);
  candidates.push(await brandLogo);

  for (const dataUrl of candidates) {
    if (!dataUrl) continue;
    const format = /^data:image\/png/i.test(dataUrl) ? "PNG"
      : /^data:image\/jpe?g/i.test(dataUrl) ? "JPEG"
      : null;
    if (!format) continue;
    try {
      const props = doc.getImageProperties(dataUrl);
      if (props.width > 0 && props.height > 0) return { dataUrl, format, width: props.width, height: props.height };
    } catch {
      // A corrupt upload: fall through to the next candidate.
    }
  }
  return null;
}

export interface Letterhead {
  /** Where the content below the letterhead may start (the lower of the two columns, plus a gap). */
  bottom: number;
  /** The right edge of the writable area. */
  right: number;
}

const LOGO_MAX_W = 120;
const LOGO_MAX_H = 56;

/**
 * Draw the letterhead: the logo at the top-left, the company's details beside
 * it, and the document title with its identity lines flush right.
 *
 * `identity` is the stack under the title (number, date, status…); the first
 * entry is drawn bold. `gstin` is shown only when passed — a counter invoice
 * carries none.
 */
export async function drawLetterhead(
  doc: jsPDF,
  company: CompanyProfile,
  opts: { title: string; identity: string[]; showGstin: boolean; margin: number; voidMark?: boolean },
): Promise<Letterhead> {
  const { margin } = opts;
  const pageWidth = doc.internal.pageSize.getWidth();
  const right = pageWidth - margin;
  const top = margin;

  // ── Left: logo, then the company beside it ──
  const logo = await resolveLogo(doc, company);
  let textX = margin;
  let leftBottom = top;
  if (logo) {
    const scale = Math.min(LOGO_MAX_W / logo.width, LOGO_MAX_H / logo.height);
    const w = logo.width * scale;
    const h = logo.height * scale;
    doc.addImage(logo.dataUrl, logo.format, margin, top, w, h, undefined, "FAST");
    textX = margin + w + 12;
    leftBottom = top + h;
  }

  // The right column needs ~190pt; the company text takes what is between.
  const textWidth = Math.max(120, right - 190 - textX);
  let y = top + 10;
  doc.setFont("helvetica", "bold").setFontSize(12).setTextColor(0);
  for (const wrapped of doc.splitTextToSize(company.name, textWidth)) {
    doc.text(wrapped, textX, y);
    y += 14;
  }
  doc.setFont("helvetica", "normal").setFontSize(9);
  const details = [company.subtitle, company.address, [company.phone, company.email].filter(Boolean).join(" · ")];
  for (const line of details) {
    if (!line) continue;
    for (const wrapped of doc.splitTextToSize(line, textWidth)) {
      doc.text(wrapped, textX, y);
      y += 11;
    }
  }
  if (opts.showGstin && company.gstin) {
    doc.setFont("helvetica", "bold");
    doc.text(`GSTIN: ${company.gstin}`, textX, y);
    doc.setFont("helvetica", "normal");
    y += 11;
  }
  leftBottom = Math.max(leftBottom, y);

  // ── Right: the title and what identifies this document ──
  let ry = top + 12;
  doc.setFont("helvetica", "bold").setFontSize(16);
  doc.text(opts.title, right, ry, { align: "right" });
  ry += 18;
  doc.setFontSize(10);
  opts.identity.forEach((line, i) => {
    doc.setFont("helvetica", i === 0 ? "bold" : "normal").setFontSize(i === 0 ? 10 : 9);
    doc.text(line, right, ry, { align: "right" });
    ry += i === 0 ? 13 : 11;
  });
  if (opts.voidMark) {
    ry += 2;
    doc.setFont("helvetica", "bold").setTextColor(180, 30, 30);
    doc.text("VOID", right, ry, { align: "right" });
    doc.setTextColor(0, 0, 0);
    ry += 11;
  }
  doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(0);

  return { bottom: Math.max(leftBottom, ry) + 14, right };
}

/** Start a new page if fewer than `needed` points remain. Returns the y to continue from. */
export function ensureSpace(doc: jsPDF, y: number, needed: number, margin: number): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (y + needed <= pageHeight - margin) return y;
  doc.addPage();
  return margin;
}

/**
 * The terms & conditions block, wrapped and paginated. Prints nothing when
 * there is no text. Returns the y below it.
 */
export function drawTerms(doc: jsPDF, text: string, y: number, margin: number): number {
  const body = text.trim();
  if (!body) return y;
  const right = doc.internal.pageSize.getWidth() - margin;
  const width = right - margin;

  y = ensureSpace(doc, y + 10, 40, margin);
  doc.setFont("helvetica", "bold").setFontSize(9).setTextColor(0);
  doc.text("Terms & conditions", margin, y);
  y += 12;
  doc.setFont("helvetica", "normal").setFontSize(8);
  doc.setTextColor(60);
  // Keep the author's own line breaks (numbered points) and wrap each within the page.
  for (const paragraph of body.split(/\r?\n/)) {
    const wrapped: string[] = paragraph.trim() === "" ? [""] : doc.splitTextToSize(paragraph, width);
    for (const line of wrapped) {
      y = ensureSpace(doc, y, 11, margin);
      if (line) doc.text(line, margin, y);
      y += 10.5;
    }
  }
  doc.setTextColor(0);
  return y + 4;
}
