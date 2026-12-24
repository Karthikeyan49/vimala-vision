/*
 * Code 128 — the barcode printed on every label (garment, essential tier, set, fabric roll).
 *
 * Why our own encoder: the labels are printed from the browser on a cheap thermal printer, offline-
 * safe, with no library to ship. Code 128 holds any text and, in code set C, packs two digits into
 * one symbol — our EAN-style 13-digit codes then fit a 38 mm label with room to spare.
 *
 * Symbols are numbered 0..106. 103/104/105 start the barcode in set A/B/C, 106 stops it. We use
 * sets B (printable ASCII) and C (digit pairs) and choose the cheapest mix, so "2000000000017"
 * becomes start B, one digit, switch to C, six pairs. Each symbol is 11 modules (3 bars, 3 spaces,
 * drawn bar first); the stop is 13. The check symbol is (start + Σ position × value) mod 103.
 */

/** Bar/space widths (in modules) of symbols 0..106, bar first. The last entry is the stop pattern. */
export const PATTERNS: readonly string[] = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

export const CODE_B = 100;
export const CODE_C = 99;
export const START_B = 104;
export const START_C = 105;
export const STOP = 106;

const isDigit = (c: string) => c >= "0" && c <= "9";

/** Printable ASCII (space … ~) is what set B carries. */
export function canEncode(text: string): boolean {
  if (!text) return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 || c > 126) return false;
  }
  return true;
}

/**
 * The symbol values for `text`, start and stop included, with the cheapest B/C mix: a small search
 * over (position, set) that counts symbols. Even runs of digits go to set C; a lone digit between
 * letters stays in B.
 */
export function encode128(text: string): number[] {
  if (!canEncode(text)) throw new Error("Code 128 here carries printable ASCII only, and not an empty text");
  const n = text.length;
  const INF = 1e9;
  const pairAt = (i: number) => i + 1 < n && isDigit(text[i]) && isDigit(text[i + 1]);
  // best[i][m]: fewest symbols for text[i..] when already in set m (0 = B, 1 = C).
  const best: number[][] = Array.from({ length: n + 2 }, () => [0, 0]);
  for (let i = n - 1; i >= 0; i--) {
    const stayB = 1 + best[i + 1][0];
    const stayC = pairAt(i) ? 1 + best[i + 2][1] : INF;
    best[i][0] = Math.min(stayB, 1 + stayC);
    best[i][1] = Math.min(stayC, 1 + stayB);
  }
  let mode = 1 + best[0][1] < 1 + best[0][0] ? 1 : 0; // ties start in B
  const values: number[] = [mode === 1 ? START_C : START_B];
  let i = 0;
  while (i < n) {
    const stay = mode === 0 ? 1 + best[i + 1][0] : pairAt(i) ? 1 + best[i + 2][1] : INF;
    if (stay > best[i][mode]) { // switching first is cheaper
      mode = mode === 0 ? 1 : 0;
      values.push(mode === 1 ? CODE_C : CODE_B);
      continue;
    }
    if (mode === 0) { values.push(text.charCodeAt(i) - 32); i += 1; }
    else { values.push(Number(text.slice(i, i + 2))); i += 2; }
  }
  values.push(checksum(values));
  values.push(STOP);
  return values;
}

/** (start + Σ position × value) mod 103 over the start and data symbols (no check, no stop). */
export function checksum(startAndData: number[]): number {
  let sum = startAndData[0];
  for (let i = 1; i < startAndData.length; i++) sum += startAndData[i] * i;
  return sum % 103;
}

/** What the symbols say, back as text (for tests and for checking a scan against what was printed). */
export function decode128(values: number[]): string {
  if (values.length < 4 || values[values.length - 1] !== STOP) throw new Error("Not a Code 128 symbol list");
  const body = values.slice(0, -2);
  if (checksum(body) !== values[values.length - 2]) throw new Error("Check symbol does not match");
  let mode = body[0] === START_C ? 1 : body[0] === START_B ? 0 : -1;
  if (mode < 0) throw new Error("Only start B and start C are supported");
  let out = "";
  for (const v of body.slice(1)) {
    if (v === CODE_C) mode = 1;
    else if (v === CODE_B) mode = 0;
    else if (mode === 1) out += String(v).padStart(2, "0");
    else out += String.fromCharCode(v + 32);
  }
  return out;
}

/** Bar/space widths of all the symbols, one run of digits (bar first). */
export function modules(values: number[]): string {
  return values.map((v) => PATTERNS[v]).join("");
}

export interface Bars {
  /** Black bars as [start module, width in modules]. */
  runs: [number, number][];
  /** Width of the barcode itself, without the quiet zones. */
  width: number;
}

export function bars(text: string): Bars {
  const widths = modules(encode128(text));
  const runs: [number, number][] = [];
  let x = 0;
  for (let i = 0; i < widths.length; i++) {
    const w = Number(widths[i]);
    if (i % 2 === 0) runs.push([x, w]);
    x += w;
  }
  return { runs, width: x };
}

export interface SvgOptions {
  /** CSS height of the drawing ("8mm", "100%"). Default "10mm". */
  height?: string;
  /** Empty modules left and right; scanners need at least 10. Default 10. */
  quiet?: number;
  /** Colour of the bars. Default black. */
  color?: string;
}

/**
 * The barcode as an inline SVG string. It stretches to the width of its box (viewBox in modules,
 * `preserveAspectRatio="none"`), so the same drawing serves a 38 mm label and an A4 counter sheet.
 */
export function code128Svg(text: string, opts: SvgOptions = {}): string {
  const { runs, width } = bars(text);
  const quiet = opts.quiet ?? 10;
  const total = width + quiet * 2;
  const d = runs.map(([x, w]) => `M${x + quiet} 0h${w}v1h-${w}z`).join("");
  const label = text.replace(/[^\x20-\x7e]/g, "").replace(/[&<>"']/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} 1" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="Barcode ${label}" style="display:block;width:100%;height:${opts.height ?? "10mm"}"><path d="${d}" fill="${opts.color ?? "#000"}"/></svg>`;
}

/** EAN-13 check digit of the first twelve digits (the shop's own codes follow it). */
export function ean13CheckDigit(twelve: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(twelve[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code) === Number(code[12]);
}
