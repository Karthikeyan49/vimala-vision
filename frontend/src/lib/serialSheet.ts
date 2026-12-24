/**
 * Serial numbers from a spreadsheet.
 *
 * Receiving 100 set-top boxes used to mean typing 100 serial numbers into 100
 * boxes. The supplier already sends them as a sheet, so the sheet is the input:
 * one serial per row, read here and handed to the receiving form exactly as if
 * it had been typed.
 *
 * The template and the reader live together so the columns one writes are the
 * columns the other looks for.
 */
import * as XLSX from "xlsx";

/** One unit read from the sheet. Only `serial_no` is always present. */
export interface SerialSheetRow {
  serial_no: string;
  /** Asset columns — read only when the caller asks for them. */
  make?: string;
  expiry?: string;
  frequency?: string;
  last_maintenance?: string;
}

export interface SerialSheetResult {
  rows: SerialSheetRow[];
  /** Serials that appear more than once in the file, as written. */
  duplicates: string[];
  /** Row-level problems ("Row 7: …"), e.g. an unreadable date. */
  problems: string[];
}

const TEMPLATE_SHEET = "Serial numbers";
const HEADERS = ["Serial No", "Make", "Expiry date", "Maintenance frequency", "Last maintenance date"] as const;
/** Rows pre-formatted as text in the template, so long numbers keep every digit. */
const TEXT_ROWS = 1000;
/** A sheet is a delivery, not a database export. */
export const MAX_SHEET_ROWS = 5000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Download the blank template: a data sheet plus how to fill it in. */
export function downloadSerialTemplate() {
  XLSX.writeFile(buildSerialTemplate(), "serial-numbers-template.xlsx");
}

/** The template workbook itself — separate from the download so it can be tested. */
export function buildSerialTemplate(): XLSX.WorkBook {
  // Serial No is formatted as text all the way down. Typed as a number, Excel
  // shows a 15-digit serial as 8.90123E+14 and drops leading zeros — the file
  // would then carry a different serial from the one on the box.
  const data: XLSX.WorkSheet = XLSX.utils.aoa_to_sheet([[...HEADERS]]);
  for (let r = 1; r <= TEXT_ROWS; r++) {
    data[XLSX.utils.encode_cell({ r, c: 0 })] = { t: "s", v: "", z: "@" };
  }
  data["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: TEXT_ROWS, c: HEADERS.length - 1 } });
  data["!cols"] = [{ wch: 26 }, { wch: 16 }, { wch: 14 }, { wch: 22 }, { wch: 22 }];

  const guide = XLSX.utils.aoa_to_sheet([
    ["How to fill in the serial number sheet"],
    [],
    ["1", "Put one serial number per row in the Serial No column of the \"Serial numbers\" sheet, starting on row 2."],
    ["2", "Enter as many serial numbers as units you are receiving — receiving 100 set-top boxes means 100 rows."],
    ["3", "Every serial number must be different, and not already in stock. Blank rows are skipped."],
    ["4", "Make, Expiry date, Maintenance frequency and Last maintenance date are optional and are read only for Assets. Leave them blank for stock such as set-top boxes, modems and ONTs."],
    ["5", "Dates: YYYY-MM-DD or DD-MM-YYYY. Maintenance frequency: none, monthly, quarterly, half_yearly or yearly."],
    ["6", "The Serial No column is already formatted as text, so long numbers and leading zeros are kept. When pasting from another file use Paste Values (Ctrl+Shift+V)."],
    ["7", "Save the file and use \"Upload serials\" on Receive goods (Purchase) or Add Stock (Inventory)."],
    [],
    ["Example"],
    [...HEADERS],
    ["ZTE2309A00017", "", "", "", ""],
    ["ZTE2309A00018", "", "", "", ""],
    ["UPS-44871", "APC", "2028-03-31", "yearly", "2026-09-01"],
  ]);
  guide["!cols"] = [{ wch: 22 }, { wch: 110 }, { wch: 14 }, { wch: 22 }, { wch: 22 }];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, data, TEMPLATE_SHEET);
  XLSX.utils.book_append_sheet(book, guide, "Instructions");
  return book;
}

/** A header that names the serial column: "Serial No", "S/N", "IMEI", "MAC". */
const SERIAL_HEADER = /serial|^\s*(s\/?n|sn|imei|mac( id| address)?)\s*$/i;

/** Header text → which field it is. Checked in this order. */
const COLUMN_MATCHERS: Array<[keyof SerialSheetRow, RegExp]> = [
  ["last_maintenance", /last.*(maint|servic)/i],
  ["frequency", /frequen|schedule|interval/i],
  ["expiry", /expir|warranty/i],
  ["make", /^\s*(make|brand|manufacturer)\b/i],
  ["serial_no", SERIAL_HEADER],
];

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  // A number cell keeps every digit: String(), not the display text, which
  // Excel renders as 8.90123E+14 in a General-format column.
  if (typeof value === "number") return Number.isInteger(value) ? value.toFixed(0) : String(value);
  return String(value).trim();
};

const pad = (n: number) => String(n).padStart(2, "0");

/** An Excel date cell or common typed forms → YYYY-MM-DD; null if unreadable. */
function toIsoDate(value: unknown): string | null {
  if (typeof value === "number") {
    const d = XLSX.SSF.parse_date_code(value);
    return d && d.y > 1900 ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : null;
  }
  const text = cellText(value);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  let y: number, mo: number, d: number;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else {
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
    if (!m) return null;
    d = +m[1]; mo = +m[2]; y = +m[3];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

/** "Every 3 months", "Quarterly", "half yearly" → the stored value; null if unknown. */
function toFrequency(value: unknown): string | null {
  const t = cellText(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!t || t === "none" || t === "no" || t === "nil" || t === "na" || t === "n a") return "none";
  if (/^(monthly|every 1 month|1 month|month)$/.test(t)) return "monthly";
  if (/^(quarterly|every 3 months|3 months|quarter)$/.test(t)) return "quarterly";
  if (/^(half yearly|halfyearly|half year|every 6 months|6 months)$/.test(t)) return "half_yearly";
  if (/^(yearly|annual|annually|every 1 year|1 year|every 12 months|12 months|year)$/.test(t)) return "yearly";
  return null;
}

/**
 * Read serial numbers from an uploaded .xlsx / .xls / .csv.
 *
 * The template's "Serial numbers" sheet is used when present, otherwise the
 * first sheet that is not the instructions. A header row is found by name
 * ("Serial No", "S/N", "IMEI"…); a sheet with no header is read as a plain list
 * in its first column.
 */
export async function parseSerialSheet(file: File, opts: { assetColumns?: boolean } = {}): Promise<SerialSheetResult> {
  if (file.size > MAX_FILE_BYTES) throw new Error("That file is larger than 5 MB — it should hold only serial numbers");

  let book: XLSX.WorkBook;
  try {
    // `raw` keeps a CSV's "000123" as text; parsed, it would become 123.
    book = XLSX.read(await file.arrayBuffer(), { type: "array", raw: /\.csv$/i.test(file.name) });
  } catch {
    throw new Error("Could not read that file — upload an Excel (.xlsx) or CSV file");
  }
  const sheetName = book.SheetNames.find((n) => n.trim().toLowerCase() === TEMPLATE_SHEET.toLowerCase())
    ?? book.SheetNames.find((n) => !/instruction/i.test(n))
    ?? book.SheetNames[0];
  const sheet = sheetName ? book.Sheets[sheetName] : undefined;
  if (!sheet) throw new Error("That file has no sheets");

  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "", blankrows: true });

  // The header is the first of the opening rows to name a serial column.
  let headerRow = -1;
  const columns: Partial<Record<keyof SerialSheetRow, number>> = {};
  for (let r = 0; r < Math.min(grid.length, 10) && headerRow < 0; r++) {
    const cells = (grid[r] ?? []).map(cellText);
    if (!cells.some((c) => SERIAL_HEADER.test(c))) continue;
    headerRow = r;
    cells.forEach((c, i) => {
      if (!c) return;
      const hit = COLUMN_MATCHERS.find(([, re]) => re.test(c));
      if (hit && columns[hit[0]] === undefined) columns[hit[0]] = i;
    });
  }
  if (headerRow < 0) columns.serial_no = 0;

  const rows: SerialSheetRow[] = [];
  const problems: string[] = [];
  const seen = new Map<string, number>();
  const duplicates: string[] = [];

  for (let r = headerRow + 1; r < grid.length; r++) {
    const cells = grid[r] ?? [];
    const serial = cellText(cells[columns.serial_no ?? 0]);
    if (!serial) continue;
    if (rows.length >= MAX_SHEET_ROWS) {
      throw new Error(`That file has more than ${MAX_SHEET_ROWS.toLocaleString("en-IN")} serial numbers — split it into smaller deliveries`);
    }
    const line = r + 1; // as Excel numbers it
    if (serial.length > 100) { problems.push(`Row ${line}: the serial number is longer than 100 characters`); continue; }

    const key = serial.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count === 2) duplicates.push(serial);

    const row: SerialSheetRow = { serial_no: serial };
    if (opts.assetColumns) {
      if (columns.make !== undefined) row.make = cellText(cells[columns.make]);
      if (columns.expiry !== undefined && cellText(cells[columns.expiry])) {
        const iso = toIsoDate(cells[columns.expiry]);
        if (iso) row.expiry = iso; else problems.push(`Row ${line}: Expiry date "${cellText(cells[columns.expiry])}" is not a date`);
      }
      if (columns.frequency !== undefined && cellText(cells[columns.frequency])) {
        const f = toFrequency(cells[columns.frequency]);
        if (f) row.frequency = f; else problems.push(`Row ${line}: Maintenance frequency "${cellText(cells[columns.frequency])}" is not one of none, monthly, quarterly, half_yearly, yearly`);
      }
      if (columns.last_maintenance !== undefined && cellText(cells[columns.last_maintenance])) {
        const iso = toIsoDate(cells[columns.last_maintenance]);
        const today = new Date();
        const todayIso = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
        if (!iso) problems.push(`Row ${line}: Last maintenance date "${cellText(cells[columns.last_maintenance])}" is not a date`);
        else if (iso > todayIso) problems.push(`Row ${line}: Last maintenance date cannot be in the future`);
        else row.last_maintenance = iso;
      }
    }
    rows.push(row);
  }

  return { rows, duplicates, problems };
}
