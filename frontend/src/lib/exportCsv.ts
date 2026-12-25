/**
 * CSV export with a chosen set of columns.
 *
 * The previous export took Object.keys() of the first row, which meant the file
 * carried the API's field names rather than the words on screen —
 * `avg_resolution_hours`, `staff_role`, `employee_id` — every column whether it
 * was wanted or not, and an internal id in the first position. A column is
 * declared here once with the label the table already uses, so the file reads
 * like the report it came from.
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
function escapeCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<T>(columns: Array<ExportColumn<T>>, rows: T[]): string {
  const lines = [columns.map((c) => escapeCell(c.label)).join(",")];
  for (const row of rows) {
    lines.push(columns.map((c) => escapeCell(c.value(row))).join(","));
  }
  // CRLF, because Excel treats a lone LF as one long line in some locales.
  return lines.join("\r\n");
}

/**
 * The same columns and rows, as a real .xlsx workbook.
 *
 * CSV is a text file and Excel guesses at every cell in it: a ticket number
 * like 0026 loses its zeros, "05-08-2026" becomes a US date or stays text
 * depending on the machine's locale, and a phone number turns into 9.1e+9.
 * Writing the workbook ourselves means a number arrives as a number and
 * everything else as text, with no guessing at the other end.
 */
function buildWorkbook<T>(
  sheetName: string,
  columns: Array<ExportColumn<T>>,
  rows: T[],
): XLSX.WorkBook {
  const header = columns.map((c) => c.label);
  const body = rows.map((row) =>
    columns.map((c) => {
      const v = c.value(row);
      return v === null || v === undefined ? "" : v;
    }),
  );
  const sheet = XLSX.utils.aoa_to_sheet([header, ...body]);
  // Widths from the content, capped: without them every column is 8 characters
  // wide and the whole sheet reads as ###.
  sheet["!cols"] = columns.map((c, i) => ({
    wch: Math.min(46, Math.max(10, c.label.length + 2, ...body.map((r) => String(r[i] ?? "").length + 2))),
  }));
  const book = XLSX.utils.book_new();
  // Excel refuses a sheet name over 31 characters or containing []:*?/\.
  XLSX.utils.book_append_sheet(book, sheet, sheetName.replace(/[[\]:*?/\\]/g, " ").slice(0, 31) || "Export");
  return book;
}

export function downloadXlsx<T>(
  filename: string,
  sheetName: string,
  columns: Array<ExportColumn<T>>,
  rows: T[],
): void {
  XLSX.writeFile(buildWorkbook(sheetName, columns, rows), withExtension(filename, ".xlsx"));
}

/** One file with several sheets, for the auditor. */
export function downloadSheets(filename: string, sheets: { name: string; columns: Array<ExportColumn<any>>; rows: any[] }[]): void {
  const book = XLSX.utils.book_new();
  for (const s of sheets) { const one = buildWorkbook(s.name, s.columns, s.rows); XLSX.utils.book_append_sheet(book, one.Sheets[one.SheetNames[0]], one.SheetNames[0]); }
  XLSX.writeFile(book, withExtension(filename, ".xlsx"));
}

/**
 * The same workbook, encrypted with a password.
 *
 * A real .xlsx that Excel, LibreOffice and Numbers all refuse to show until the
 * password is given — AES-256, not the sheet-protection flag that any unzip
 * tool walks straight past. The encryption is in `officeCrypto.ts`, along with
 * why it could not simply be a SheetJS option.
 */
export async function downloadProtectedXlsx<T>(
  filename: string,
  sheetName: string,
  columns: Array<ExportColumn<T>>,
  rows: T[],
  password: string,
): Promise<void> {
  // Loaded on demand, like the PDF path: nothing about an ordinary export
  // should pay for the encryption code.
  const { encryptOoxml } = await import("./officeCrypto");
  const plain = new Uint8Array(
    XLSX.write(buildWorkbook(sheetName, columns, rows), { type: "array", bookType: "xlsx" }) as ArrayBuffer,
  );
  const encrypted = await encryptOoxml(plain, password);
  // A protected workbook keeps the .xlsx name — that is what Excel expects, and
  // it is the same file, only unreadable without the password.
  saveBlob(
    withExtension(filename, ".xlsx"),
    // Copied into a fresh buffer: the encrypted bytes may be a view onto a
    // larger one, and Blob would take the whole thing.
    new Blob([encrypted.slice()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
  );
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
  // Revoked on the next tick: Firefox cancels a download whose object URL is
  // released in the same task as the click.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadCsv(filename: string, csv: string): void {
  // The BOM is not decoration: without it Excel reads the file in the system
  // codepage, and every rupee sign and Tamil name in it turns to mojibake.
  saveBlob(
    withExtension(filename, ".csv"),
    new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" }),
  );
}

/**
 * Which columns this person last exported for this report.
 *
 * Whoever pulls the operator report every month wants the same seven columns
 * every month, and re-ticking them each time is the reason people give up and
 * export everything.
 */
const STORAGE_PREFIX = "mptv_export_cols_";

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

/**
 * The columns to start with: the saved choice, or a compact first-time set.
 *
 * A saved choice is intersected with what the report currently declares, so a
 * column removed from the code cannot resurrect itself out of localStorage.
 */
/**
 * Named column templates, per report.
 *
 * The last selection is already remembered, silently and singly. That is right
 * for the person who pulls the same seven columns every month and wrong for the
 * one who pulls three different sheets from the same list — a short one for the
 * owner, a full one for the accountant, a two-column one for the technicians —
 * and had to re-tick twenty boxes each time. A template is that choice, named,
 * so it can be picked in one click.
 *
 * Kept in localStorage beside the last-used choice: it is one person's habit,
 * not company data, and putting it on the server would mean a table, an
 * endpoint and a sharing question nobody has asked for.
 */
const TEMPLATE_PREFIX = "mptv_export_tpl_";

export interface ExportTemplate {
  name: string;
  /** Column keys, in the order they will be written. */
  keys: string[];
}

export interface StoredExportTemplates {
  reportKey: string;
  templates: ExportTemplate[];
}

/** Every named export template in this browser, for the Reports library. */
export function listExportTemplates(): StoredExportTemplates[] {
  if (typeof window === "undefined") return [];
  const out: StoredExportTemplates[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(TEMPLATE_PREFIX)) continue;
    const reportKey = key.slice(TEMPLATE_PREFIX.length);
    const templates = loadTemplates(reportKey);
    if (templates.length) out.push({ reportKey, templates });
  }
  return out.sort((a, b) => a.reportKey.localeCompare(b.reportKey));
}

function announceTemplateChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("mptv-export-templates-changed"));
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
  // Case-insensitive, so "Monthly" does not end up sitting beside "monthly".
  const rest = loadTemplates(reportKey).filter((t) => t.name.toLowerCase() !== clean.toLowerCase());
  const next = [...rest, { name: clean, keys }].sort((a, b) => a.name.localeCompare(b.name));
  try {
    localStorage.setItem(TEMPLATE_PREFIX + reportKey, JSON.stringify(next));
    announceTemplateChange();
  } catch {
    // A full or blocked localStorage must not stop an export.
  }
  return next;
}

export function deleteTemplate(reportKey: string, name: string): ExportTemplate[] {
  const next = loadTemplates(reportKey).filter((t) => t.name !== name);
  try {
    localStorage.setItem(TEMPLATE_PREFIX + reportKey, JSON.stringify(next));
    announceTemplateChange();
  } catch {
    // As above.
  }
  return next;
}

export function initialColumnKeys<T>(reportKey: string, columns: Array<ExportColumn<T>>): string[] {
  const declared = new Set(columns.map((c) => c.key));
  const saved = loadColumnChoice(reportKey)?.filter((k) => declared.has(k));
  if (saved && saved.length) return saved;
  // A new list should be readable without twenty checked boxes. The first
  // fields are the page's primary columns; extra fields are one tick away and
  // the selection is then remembered for this user.
  return columns.filter((c) => !c.offByDefault).slice(0, 4).map((c) => c.key);
}

/**
 * The same columns and rows, as a PASSWORD-PROTECTED PDF.
 *
 * ## Why a PDF, when the ask was a protected spreadsheet
 *
 * It cannot be a protected .xlsx with what is installed. SheetJS accepts a
 * `password` option on write and the community build SILENTLY IGNORES IT — the
 * call succeeds, returns a normal file, and the first four bytes are `504b0304`,
 * a plain zip. Shipping that would be worse than shipping nothing: the dialog
 * would promise protection, the file would open with no password, and nobody
 * would find out until the file was already somewhere it should not be.
 * (Encrypted OOXML is a CFB container beginning `d0cf11e0`; SheetJS Pro writes
 * it, the free build does not.)
 *
 * jsPDF is already a dependency and its encryption is real: a `/Encrypt`
 * dictionary with the standard security handler, and the content genuinely not
 * readable in the raw bytes. So "protected" means PDF here, and the dialog says
 * so rather than letting somebody assume it applies to the Excel button too.
 *
 * Permissions are deliberately narrow: the reader may print, and nothing else.
 * Copy and modify are what turn a protected export back into an open one.
 */
export async function downloadProtectedPdf<T>(
  filename: string,
  title: string,
  columns: Array<ExportColumn<T>>,
  rows: T[],
  password: string,
): Promise<void> {
  // Loaded on demand: jsPDF and its table plugin are ~450 kB, and every list
  // page in the app imports this module.
  const [{ jsPDF }, autoTableModule] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const autoTable = autoTableModule.default;

  const doc = new jsPDF({
    orientation: columns.length > 6 ? "landscape" : "portrait",
    unit: "pt",
    format: "a4",
    encryption: {
      userPassword: password,
      // A different owner password, generated and thrown away, so the
      // permissions above cannot be lifted by entering the password the
      // recipient was given.
      ownerPassword: `${password}:${Math.random().toString(36).slice(2)}`,
      userPermissions: ["print"],
    },
  });

  doc.setFont("helvetica", "bold").setFontSize(13);
  doc.text(title, 40, 40);
  doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(120);
  doc.text(
    `${rows.length.toLocaleString("en-IN")} row${rows.length === 1 ? "" : "s"} · exported ${new Date().toLocaleString("en-IN")}`,
    40, 54,
  );
  doc.setTextColor(0);

  autoTable(doc, {
    startY: 68,
    head: [columns.map((c) => c.label)],
    body: rows.map((row) => columns.map((c) => String(c.value(row) ?? ""))),
    theme: "grid",
    styles: { fontSize: 7, cellPadding: 3, lineColor: [215, 215, 215], overflow: "linebreak" },
    headStyles: { fillColor: [240, 240, 240], textColor: 30, fontStyle: "bold" },
    margin: { left: 40, right: 40 },
  });

  saveBlob(withExtension(filename, ".pdf"), doc.output("blob"));
}
