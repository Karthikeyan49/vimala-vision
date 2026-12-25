/** Reads a portal's Excel or CSV file in the browser. Only its cells are sent to the server, as text. */
export interface Sheet { name: string; rows: string[][] }

type Xlsx = typeof import("xlsx");
type Cell = { t?: string; v?: unknown; z?: string | number };

const pad = (n: number) => String(n).padStart(2, "0");
const DAY = 86_400_000;

/**
 * Excel keeps a date as a number of days. It is turned into a date by counting, never through the computer's clock:
 * in Indian time that gave the evening of the day before.
 */
function dayOf(serial: number, from1904: boolean): string {
  // Before 1 March 1900 Excel counts a 29 February that never was; no portal has such a date.
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial + 1e-6 + (from1904 ? 1462 : 0)) * DAY);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function text(cell: Cell | undefined, isDate: (format: string) => boolean, from1904: boolean): string {
  const v = cell?.v;
  if (v === null || v === undefined || cell?.t === "e") return "";
  if (typeof v === "number") {
    // Less than one day is only a time.
    if (v >= 1 && typeof cell?.z === "string" && isDate(cell.z)) return dayOf(v, from1904);
    // A landline or a mobile saved as a number must not become 9.8E+9.
    return Number.isInteger(v) ? v.toFixed(0) : String(v);
  }
  return String(v).trim();
}

function rowsOf(XLSX: Xlsx, sheet: import("xlsx").WorkSheet, from1904: boolean): string[][] {
  if (!sheet["!ref"]) return [];
  const { s, e } = XLSX.utils.decode_range(sheet["!ref"]); const isDate = (f: string) => !!XLSX.SSF.is_date(f); const rows: string[][] = [];
  for (let r = s.r; r <= e.r; r++) {
    const row: string[] = [];
    for (let c = s.c; c <= e.c; c++) row.push(text(sheet[XLSX.utils.encode_cell({ r, c })] as Cell | undefined, isDate, from1904));
    if (row.some((x) => x !== "")) rows.push(row);
  }
  return rows;
}

const DATE_CELL = /(<(?:\w+:)?c\b[^>]*?\s)t="d"/g;

/**
 * Excel's "Strict" files hold a date as text (2026-12-25) in a cell of its own kind. The library sends that through the
 * computer's clock as well, so such cells are made ordinary text first. Every other file comes back as null.
 */
function strictAsText(XLSX: Xlsx, bytes: Uint8Array, files: Record<string, { content?: ArrayLike<number> }> | undefined): Uint8Array | null {
  const xml = (c: ArrayLike<number> | undefined) => new TextDecoder().decode(Uint8Array.from(c ?? [])); const isSheet = (name: string) => /xl\/worksheets\/[^/]+\.xml$/i.test(name);
  if (!Object.entries(files ?? {}).some(([name, f]) => isSheet(name) && xml(f.content).search(DATE_CELL) >= 0)) return null;
  const zip = XLSX.CFB.read(bytes, { type: "array" }) as { FullPaths: string[]; FileIndex: { content: unknown; size: number }[] };
  zip.FullPaths.forEach((name, i) => { if (!isSheet(name)) return; const out = new TextEncoder().encode(xml(zip.FileIndex[i].content as ArrayLike<number>).replace(DATE_CELL, '$1t="str"')); zip.FileIndex[i].content = out; zip.FileIndex[i].size = out.length; });
  return Uint8Array.from(XLSX.CFB.write(zip as never, { type: "array", fileType: "zip" } as never) as ArrayLike<number>);
}

export async function readSheets(file: File): Promise<Sheet[]> {
  const XLSX = await import("xlsx"); const bytes = new Uint8Array(await file.arrayBuffer());
  // `raw`: a CSV, and a web page saved as .xls, stay as they are written. Otherwise 05/12/2026 becomes 12 May and a landline loses its 0.
  const how = { type: "array", raw: true, cellNF: true, cellText: false } as const; let book = XLSX.read(bytes, { ...how, bookFiles: true });
  const plain = strictAsText(XLSX, bytes, (book as unknown as { files?: Record<string, { content?: ArrayLike<number> }> }).files); if (plain) book = XLSX.read(plain, how);
  const from1904 = !!book.Workbook?.WBProps?.date1904;
  return book.SheetNames.map((name) => ({ name, rows: rowsOf(XLSX, book.Sheets[name], from1904) })).filter((x) => x.rows.length > 1);
}

/** Reports often begin with a title or two: the heading row is the first one with the most filled cells. */
export function headingRow(rows: string[][]): number {
  let best = 0; let most = 0;
  rows.slice(0, 15).forEach((r, i) => { const n = r.filter((c) => c && !/^[\d./:-]+$/.test(c)).length; if (n > most) { most = n; best = i; } });
  return best;
}

/** Two columns with one name would be mixed up: the second gets a number. */
export function headings(row: string[]): string[] {
  const seen = new Map<string, number>();
  return row.map((c, i) => { const name = c.trim() || `Column ${i + 1}`; const n = (seen.get(name) ?? 0) + 1; seen.set(name, n); return n > 1 ? `${name} (${n})` : name; });
}

const GUESS: Record<string, RegExp[]> = {
  user_ref: [/^(user|login|account|subscriber|customer|cust|can|box|stb)[\s_.-]*(id|name|no|number|code)$/i, /user\s*name|userid|landline|telephone\s*n|phone\s*no.*(line|ftth)/i, /^id$/i],
  name: [/^(customer|subscriber|cust|full|first)?[\s_.-]*name$/i, /name/i],
  phone: [/^(mobile|contact|phone|cell)/i, /mobile|contact/i],
  phone2: [/(alternate|second|other).*(mobile|phone|contact|no)/i],
  address: [/install.*address/i, /address/i],
  area: [/^(area|locality|zone|location)$/i],
  plan: [/^(plan|package|pack|scheme|tariff)([\s_.-]*name)?$/i, /plan\s*name|package/i],
  amount: [/^(plan|package|recharge)?[\s_.-]*(amount|price|rate|rental|mrp)$/i],
  plan_start: [/(start|activation|renew|recharge|from)[\s_.-]*(date|on)?$/i],
  plan_end: [/(expiry|expire|end|valid|renewal due|to)[\s_.-]*(date|on|till|upto|up to)?$/i],
  email: [/e-?mail/i],
  mac: [/mac/i],
};

/** A first try at the columns, from what they are called. The office checks it before the preview. */
export function guess(heads: string[]): Record<string, string> {
  const out: Record<string, string> = {}; const taken = new Set<string>();
  for (const [field, tests] of Object.entries(GUESS)) for (const t of tests) { const h = heads.find((x) => !taken.has(x) && t.test(x)); if (h) { out[field] = h; taken.add(h); break; } }
  return out;
}
