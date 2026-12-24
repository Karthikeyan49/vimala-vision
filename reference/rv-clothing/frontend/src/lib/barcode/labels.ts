import { canEncode, code128Svg } from "@/lib/barcode/code128";

/*
 * Label sheets and the counter sheet, as HTML documents.
 *
 * Why HTML: the page is shown in a frame as a preview and printed from the very same markup, so what
 * the owner checks is what the cheap thermal printer (or the office A4 printer) draws. No script runs
 * inside it — printing is started by the app — and every text is escaped, so nothing typed into an
 * item name can become markup.
 */

export type LabelSize = "38x25" | "50x25" | "2x38x25" | "2x50x25" | "a4-65";

export const LABEL_SIZES: Record<LabelSize, { label: string; hint: string; w: number; h: number; cols?: 1 | 2; gap?: number }> = {
  "38x25": { label: "38×25", hint: "Small roll label 38 × 25 mm (thermal printer)", w: 38, h: 25 },
  "50x25": { label: "50×25", hint: "Roll label 50 × 25 mm (thermal printer)", w: 50, h: 25 },
  "2x38x25": { label: "2-up 38×25", hint: "Two across per roll row (38 × 25 mm each, 2 mm gap)", w: 38, h: 25, cols: 2, gap: 2 },
  "2x50x25": { label: "2-up 50×25", hint: "Two across per roll row (50 × 25 mm each, 2 mm gap)", w: 50, h: 25, cols: 2, gap: 2 },
  "a4-65": { label: "A4 65-up", hint: "Sticker sheet, 5 × 13 labels of 38.1 × 21.2 mm", w: 38.1, h: 21.2 },
};

/** Labels on one A4 sticker sheet: 5 across, 13 down. */
export const SHEET_COLUMNS = 5;
export const SHEET_ROWS = 13;
export const SHEET_CAPACITY = SHEET_COLUMNS * SHEET_ROWS;

export interface LabelData {
  /** The shop's name, small at the top. */
  business?: string | null;
  /** Item (or fabric) name — uses `print_name` when configured. */
  title: string;
  /** Size · tier · colour, or "Roll RL-00042 · 42.5 m". */
  detail?: string | null;
  school?: string | null;
  /** Selling price, tax included. */
  price?: number | null;
  barcode: string;
  /** Raw cost in rupees (never drawn directly; encoded into `costCode` only when toggled ON). */
  cost?: number | null;
  /** Encoded cost code rendered discreetly on the sticker when enabled. */
  costCode?: string | null;
  /** Goods-receipt design / style no. */
  designNo?: string | null;
  /** Short supplier code for received goods. */
  supplierCode?: string | null;
  /** Mill lot / batch no. (fabric roll). */
  lot?: string | null;
  /** Fabric shade (fabric roll). */
  shade?: string | null;
  /** Fabric width (fabric roll, e.g. "58 in"). */
  width?: string | null;
}

/**
 * Encodes a rupee cost using a 10-letter substitution key (indices `0`–`9` map to digits `'0'`–`'9'`).
 * Returns `null` when cost is missing/negative or the cipher does not have 10 unique A–Z letters.
 */
export function encodeCostCode(cost: number | null | undefined, letters: string | null | undefined): string | null {
  if (cost == null || !Number.isFinite(cost) || cost < 0) return null;
  const key = (letters ?? "").trim().toUpperCase();
  if (!/^[A-Z]{10}$/.test(key) || new Set(key).size !== 10) return null;
  const digits = String(Math.round(cost));
  let out = "";
  for (const ch of digits) {
    const idx = ch.charCodeAt(0) - 48;
    if (idx < 0 || idx > 9) return null;
    out += key[idx];
  }
  return out;
}

/** A row chosen for printing: the label and how many copies. */
export interface BasketEntry {
  key: string;
  label: LabelData;
  copies: number;
  /** Set when the barcode still has to be given (variant / set id). */
  variantId?: number;
  bundleId?: number;
  /** A bundle tag's label (brief v2 I8): logged against the tag when printed. */
  tagId?: number;
  /** Per-piece unique code(s) included in this basket row (Meeting 3 Item 3). */
  pieceCode?: string;
  /** On hand where the row was picked — "copies = stock" re-counts from it. */
  stock?: number | null;
}

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** Each label repeated by its copies (whole numbers, at least zero). */
export function expandCopies<T extends { copies: number }>(entries: T[]): T[] {
  return entries.flatMap((e) => Array.from({ length: Math.max(0, Math.floor(e.copies)) }, () => e));
}

export function chunk<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/** True when the text can be drawn as a Code 128 barcode. */
export const printable = (l: LabelData) => canEncode(l.barcode);

/** One label's markup. */
export function labelHtml(l: LabelData, size: LabelSize): string {
  const wide = size === "50x25" || size === "2x50x25";
  const extras = [l.designNo ? `D:${l.designNo}` : null, l.supplierCode || null, l.costCode || null].filter((x): x is string => Boolean(x));
  const hasExtras = extras.length > 0;
  const specs = [
    l.lot?.trim() ? `Lot: ${l.lot.trim()}` : null,
    l.shade?.trim() ? `Shade: ${l.shade.trim()}` : null,
    l.width?.trim() ? `Width: ${l.width.trim()}` : null,
  ].filter((x): x is string => Boolean(x));
  const bcHeight = wide ? (hasExtras ? "7.4mm" : "8.5mm") : size === "a4-65" ? (hasExtras ? "5.4mm" : "6.5mm") : (hasExtras ? "6.4mm" : "7.5mm");
  const bc = canEncode(l.barcode) ? code128Svg(l.barcode, { height: bcHeight }) : "";
  const meta = [l.detail, l.school].filter(Boolean).join(" · ");
  return `<div class="lb">`
    + (l.business ? `<div class="biz">${esc(l.business)}</div>` : "")
    + `<div class="name">${esc(l.title)}</div>`
    + `<div class="row"><span class="meta">${esc(meta)}</span>${l.price != null ? `<span class="price">${esc(rupees(l.price))}</span>` : ""}</div>`
    + (specs.length ? `<div class="specs">${specs.map((s) => `<span>${esc(s)}</span>`).join("")}</div>` : "")
    + `<div class="bc">${bc}</div>`
    + `<div class="digits">${esc(l.barcode)}</div>`
    + (hasExtras ? `<div class="extras">${extras.map((x) => `<span>${esc(x)}</span>`).join("<span>·</span>")}</div>` : "")
    + `</div>`;
}

const BASE_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; }
  .lb { display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; background: #fff; }
  .biz { font-size: 5.5pt; letter-spacing: .3px; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .name { font-size: 7pt; font-weight: 700; line-height: 1.1; max-height: 2.2em; overflow: hidden; }
  .row { display: flex; justify-content: space-between; align-items: baseline; gap: 1mm; }
  .meta { font-size: 6pt; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .price { font-size: 9pt; font-weight: 700; white-space: nowrap; }
  .specs { display: flex; flex-wrap: wrap; gap: .2mm 1.5mm; font-size: 4.8pt; line-height: 1.05; color: #111; }
  .digits { font: 6pt/1 "Courier New", monospace; text-align: center; letter-spacing: .6px; }
  .extras { display: flex; justify-content: center; gap: .8mm; font-size: 5pt; line-height: 1.05; letter-spacing: .2px; color: #222; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bc svg { width: 100%; }
`;

/** The whole document for a run of labels, one label per page (roll printers) or 65 to an A4 sheet. */
export function labelsDocument(labels: LabelData[], size: LabelSize, title = "Barcode labels"): string {
  const spec = LABEL_SIZES[size];
  const items = labels.map((l) => labelHtml(l, size));
  if (size === "a4-65") {
    const sheets = chunk(items, SHEET_CAPACITY).map((page) => `<section class="sheet">${page.join("")}</section>`).join("");
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${BASE_CSS}
      @page { size: A4; margin: 0; }
      .sheet { width: 210mm; height: 297mm; padding: 10.7mm 4.7mm; display: grid; grid-template-columns: repeat(${SHEET_COLUMNS}, 38.1mm); grid-auto-rows: 21.2mm; column-gap: 2.54mm; row-gap: 0; page-break-after: always; break-after: page; }
      .lb { width: 38.1mm; height: 21.2mm; padding: .8mm 1.4mm; }
      .name { font-size: 6.5pt; max-height: 1.1em; white-space: nowrap; text-overflow: ellipsis; }
      .meta { font-size: 5.5pt; } .price { font-size: 8pt; } .specs { font-size: 4.3pt; } .digits { font-size: 5.5pt; } .biz { font-size: 5pt; } .extras { font-size: 4.5pt; }
      @media screen { body { background: #d1d5db; padding: 8px; } .sheet { background: #fff; margin: 0 auto 10px; box-shadow: 0 1px 4px rgba(0,0,0,.25); }
        .lb { outline: 1px dashed #cbd5e1; } }
    </style></head><body>${sheets}</body></html>`;
  }
  const wide = size === "50x25" || size === "2x50x25";
  const wideCss = wide ? ".name { font-size: 8pt; } .meta { font-size: 6.5pt; } .price { font-size: 10pt; } .specs { font-size: 5.2pt; } .digits { font-size: 6.5pt; } .biz { font-size: 6pt; } .extras { font-size: 5.5pt; }" : "";
  if (spec.cols === 2) {
    const gap = spec.gap ?? 2;
    const rowW = spec.w * 2 + gap;
    const rows = chunk(items, 2)
      .map((pair) => `<div class="row2">${pair[0]}${pair[1] ?? `<div class="lb lb-empty" aria-hidden="true"></div>`}</div>`)
      .join("");
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${BASE_CSS}
      @page { size: ${rowW}mm ${spec.h}mm; margin: 0; }
      .row2 { width: ${rowW}mm; height: ${spec.h}mm; display: grid; grid-template-columns: ${spec.w}mm ${spec.w}mm; column-gap: ${gap}mm; page-break-after: always; break-after: page; }
      .lb { width: ${spec.w}mm; height: ${spec.h}mm; padding: 1.1mm 1.6mm; }
      .lb-empty { background: transparent; outline: 0; }
      ${wideCss}
      @media screen { body { background: #d1d5db; padding: 8px; display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start; }
        .row2 { background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.25); } }
      @media print { body { display: block; } }
    </style></head><body>${rows}</body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${BASE_CSS}
    @page { size: ${spec.w}mm ${spec.h}mm; margin: 0; }
    .lb { width: ${spec.w}mm; height: ${spec.h}mm; padding: 1.1mm 1.6mm; page-break-after: always; break-after: page; }
    ${wideCss}
    @media screen { body { background: #d1d5db; padding: 8px; display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start; }
      .lb { box-shadow: 0 1px 4px rgba(0,0,0,.25); } }
    @media print { body { display: block; } }
  </style></head><body>${items.join("")}</body></html>`;
}

// ── Counter sheet ───────────────────────────────────────────────────────────

export interface CounterCell {
  /** "Basic" / "Standard" / "Premium", or a package's own name. */
  caption: string;
  price: number | null;
  barcode: string | null;
}

export interface CounterGroup {
  /** "Bed", "Pillow cover", "Package · Hostel kit". */
  name: string;
  note?: string | null;
  cells: CounterCell[];
}

/**
 * The A4 sheet kept at the billing counter for things that cannot carry a barcode (beds, buckets,
 * plates): the cashier scans the code printed here, and the rate is beside it. Each item is a row of
 * its tiers, Basic · Standard · Premium.
 */
export function counterSheetDocument(groups: CounterGroup[], business: string | null | undefined, title = "Counter barcode sheet"): string {
  const cell = (c: CounterCell) => `<div class="cell">
      <div class="cap">${esc(c.caption)}</div>
      <div class="rate">${c.price != null ? esc(rupees(c.price)) : "—"}</div>
      ${c.barcode && canEncode(c.barcode) ? code128Svg(c.barcode, { height: "13mm" }) + `<div class="dg">${esc(c.barcode)}</div>` : `<div class="none">No barcode yet</div>`}
    </div>`;
  const blocks = groups.map((g) => `<section class="grp"><h2>${esc(g.name)}${g.note ? `<small>${esc(g.note)}</small>` : ""}</h2><div class="cells">${g.cells.map(cell).join("")}</div></section>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; } body { font-family: Arial, Helvetica, sans-serif; color: #000; }
    @page { size: A4; margin: 10mm; }
    header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1.5px solid #000; padding-bottom: 2mm; margin-bottom: 3mm; }
    header h1 { font-size: 15pt; margin: 0; } header span { font-size: 9pt; }
    .grp { break-inside: avoid; page-break-inside: avoid; margin: 0 0 4mm; }
    .grp h2 { font-size: 11pt; margin: 0 0 1.5mm; display: flex; align-items: baseline; gap: 3mm; } .grp h2 small { font-size: 8pt; font-weight: 400; color: #444; }
    .cells { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm; }
    .cell { border: 1px solid #000; border-radius: 1mm; padding: 2mm 3mm; min-height: 29mm; }
    .cap { font-size: 9pt; font-weight: 700; text-transform: uppercase; letter-spacing: .5px; }
    .rate { font-size: 14pt; font-weight: 700; margin: .5mm 0 1.5mm; }
    .dg { font: 8pt "Courier New", monospace; text-align: center; letter-spacing: 1px; margin-top: .5mm; } .none { font-size: 8pt; color: #666; padding: 4mm 0; }
    @media screen { body { background: #e5e7eb; padding: 10px; } .sheet { background: #fff; width: 210mm; margin: 0 auto; padding: 10mm; box-shadow: 0 1px 4px rgba(0,0,0,.25); } }
  </style></head><body><div class="sheet"><header><h1>${esc(title)}</h1><span>${esc(business ?? "")}</span></header>${blocks || "<p>Nothing to show yet.</p>"}</div></body></html>`;
}

// ── Printing ────────────────────────────────────────────────────────────────

/**
 * Prints a document through a hidden frame: no pop-up for a blocker to stop, and the browser's print
 * dialog offers the label printer. The frame is removed after printing.
 */
export function printHtml(html: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  frame.srcdoc = html;
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    window.setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}
