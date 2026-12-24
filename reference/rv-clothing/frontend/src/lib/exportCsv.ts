/**
 * Excel export with a chosen set of columns.
 *
 * A column is declared once with the label the table already uses, so the file
 * reads like the screen it came from rather than carrying API field names.
 * `downloadProtectedXlsx` writes the same workbook encrypted with a password.
 */
import * as XLSX from "xlsx";

export interface ExportColumn<T> {
  /** Stable id. Saved in the user's column choice, so renaming a label is safe. */
  key: string;
  /** Header written to the file — the same words as the table heading. */
  label: string;
  value: (row: T) => string | number | null | undefined;
  /** Left unticked the first time. For ids and other columns few people want. */
  offByDefault?: boolean;
}

/** RFC 4180: quote anything containing a comma, quote, or newline. */
export function csvEscape(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface WorkbookOptions {
  /** Extra summary / total rows appended after the data rows (GA4A-23). */
  footerRows?: Array<Array<string | number>>;
}

/** The same columns and rows as a real .xlsx — numbers stay numbers, phone numbers stay text. */
export function buildWorkbook<T>(sheetName: string, columns: Array<ExportColumn<T>>, rows: T[], options?: WorkbookOptions): XLSX.WorkBook {
  const header = columns.map((c) => c.label);
  const body = rows.map((row) =>
    columns.map((c) => {
      const v = c.value(row);
      return v === null || v === undefined ? "" : v;
    }),
  );
  const footer = (options?.footerRows ?? []).map((r) => columns.map((_, i) => r[i] ?? ""));
  const allRows = [header, ...body, ...footer];
  const sheet = XLSX.utils.aoa_to_sheet(allRows);
  sheet["!cols"] = columns.map((c, i) => ({
    wch: Math.min(46, Math.max(10, c.label.length + 2, ...allRows.slice(1).map((r) => String(r[i] ?? "").length + 2))),
  }));
  const book = XLSX.utils.book_new();
  // Excel refuses a sheet name over 31 characters or containing []:*?/\.
  XLSX.utils.book_append_sheet(book, sheet, sheetName.replace(/[[\]:*?/\\]/g, " ").slice(0, 31) || "Export");
  return book;
}

export function buildCsv<T>(columns: Array<ExportColumn<T>>, rows: T[], options?: WorkbookOptions): string {
  const header = columns.map((c) => csvEscape(c.label)).join(",");
  const body = rows.map((row) =>
    columns.map((c) => csvEscape(c.value(row))).join(","),
  );
  const footer = (options?.footerRows ?? []).map((r) =>
    columns.map((_, i) => csvEscape(r[i] ?? "")).join(","),
  );
  return [header, ...body, ...footer].join("\r\n");
}

export function downloadXlsx<T>(filename: string, sheetName: string, columns: Array<ExportColumn<T>>, rows: T[], options?: WorkbookOptions): void {
  XLSX.writeFile(buildWorkbook(sheetName, columns, rows, options), withExtension(filename, ".xlsx"));
}

export function downloadCsv<T>(filename: string, columns: Array<ExportColumn<T>>, rows: T[], options?: WorkbookOptions): void {
  const csv = "\uFEFF" + buildCsv(columns, rows, options);
  saveBlob(withExtension(filename, ".csv"), new Blob([csv], { type: "text/csv;charset=utf-8;" }));
}

/**
 * The same workbook, encrypted with a password.
 *
 * A real .xlsx that Excel, LibreOffice and Numbers all refuse to show until the
 * password is given — AES-256, not the sheet-protection flag that any unzip tool
 * walks straight past. The encryption is in `officeCrypto.ts`, with why it could
 * not simply be a SheetJS option.
 */
export async function downloadProtectedXlsx<T>(
  filename: string,
  sheetName: string,
  columns: Array<ExportColumn<T>>,
  rows: T[],
  password: string,
  options?: WorkbookOptions,
): Promise<void> {
  // Loaded on demand: an ordinary export should not pay for the encryption code.
  const { encryptOoxml } = await import("./officeCrypto");
  const plain = new Uint8Array(XLSX.write(buildWorkbook(sheetName, columns, rows, options), { type: "array", bookType: "xlsx" }) as ArrayBuffer);
  const encrypted = await encryptOoxml(plain, password);
  // Copied into a fresh buffer: the encrypted bytes may be a view onto a larger one.
  saveBlob(withExtension(filename, ".xlsx"),
    new Blob([encrypted.slice()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

function withExtension(filename: string, extension: string): string {
  return filename.endsWith(extension) ? filename : `${filename}${extension}`;
}

/** Hand a finished file to the browser. */
function saveBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked on the next tick: Firefox cancels a download whose URL is released in the same task.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Which columns this person last exported for this report. */
const STORAGE_PREFIX = "erp_export_cols_";

export function loadColumnChoice(reportKey: string): string[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + reportKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((k) => typeof k === "string") : null;
  } catch {
    return null;
  }
}

export function saveColumnChoice(reportKey: string, keys: string[]): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + reportKey, JSON.stringify(keys));
  } catch {
    // A full or blocked localStorage must not stop an export.
  }
}

/** Named column templates, per report, kept in this browser. */
const TEMPLATE_PREFIX = "erp_export_tpl_";

export interface ExportTemplate {
  name: string;
  /** Column keys, in the order they will be written. */
  keys: string[];
}

export function loadTemplates(reportKey: string): ExportTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATE_PREFIX + reportKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t) => t && typeof t.name === "string" && Array.isArray(t.keys))
      .map((t) => ({ name: String(t.name), keys: t.keys.filter((k: unknown) => typeof k === "string") }));
  } catch {
    return [];
  }
}

/** Saves, or overwrites the one already under that name. Returns the new list. */
export function saveTemplate(reportKey: string, name: string, keys: string[]): ExportTemplate[] {
  const clean = name.trim();
  if (!clean) return loadTemplates(reportKey);
  const rest = loadTemplates(reportKey).filter((t) => t.name.toLowerCase() !== clean.toLowerCase());
  const next = [...rest, { name: clean, keys }].sort((a, b) => a.name.localeCompare(b.name));
  try {
    localStorage.setItem(TEMPLATE_PREFIX + reportKey, JSON.stringify(next));
  } catch {
    // A full or blocked localStorage must not stop an export.
  }
  return next;
}

export function deleteTemplate(reportKey: string, name: string): ExportTemplate[] {
  const next = loadTemplates(reportKey).filter((t) => t.name !== name);
  try {
    localStorage.setItem(TEMPLATE_PREFIX + reportKey, JSON.stringify(next));
  } catch {
    // As above.
  }
  return next;
}

/** The saved choice intersected with what the report declares, or a compact first-time set. */
export function initialColumnKeys<T>(reportKey: string, columns: Array<ExportColumn<T>>): string[] {
  const declared = new Set(columns.map((c) => c.key));
  const saved = loadColumnChoice(reportKey)?.filter((k) => declared.has(k));
  if (saved && saved.length) return saved;
  return columns
    .filter((c) => !c.offByDefault)
    .slice(0, 4)
    .map((c) => c.key);
}
