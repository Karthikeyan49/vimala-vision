/**
 * Shared report formatting and structured-totals export helpers (GA4A-22, GA4A-23).
 *
 * Ensures Excel (.xlsx), CSV (.csv) and PDF exports carry the exact same columns,
 * percentage/money/date formatting, aligned Totals row, and structured unit/group
 * subtotals displayed on screen — without double-counting group summary rows.
 */
import type { ExportColumn } from "@/lib/exportCsv";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import type { PdfColumn } from "@/lib/reportPdf";
import { UOM_LONG } from "@/lib/units";

export type ReportColType = "text" | "qty" | "money" | "number" | "date" | "datetime" | "pct";

export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColType;
}

export type ReportRow = Record<string, unknown> & {
  _open?: string;
  _links?: Record<string, string>;
  is_group?: boolean;
};

export interface ReportResultLike {
  key: string;
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: Record<string, unknown> & { by_unit?: Record<string, number> };
}

const MONEY_TOTAL_KEYS = new Set([
  "value", "total", "balance", "charge", "cash", "upi", "card", "voucher", "advance", "exchange", "on_account",
  "received", "paid", "posted", "pending", "sale", "money", "taxable", "tax", "tax_amount", "gross", "net",
  "returns", "return_value", "debit_notes", "landed", "due", "outstanding", "over_45_days", "billed", "collected",
  "open_balance", "overdue", "margin", "sales", "net_sales", "order_sales", "counter_sales", "gross_sales",
  "production_cost", "school_expenses", "contribution", "net_revenue", "cogs", "expenses", "net_margin",
  "discount_cost", "clawbacks", "balance_value", "savings_vs_high", "adj_amount", "unbilled", "wages",
  "fabric", "trims", "job", "overhead", "other", "variance", "est_cost", "short_value", "excess_value", "net_value",
  "current", "days_1_30", "days_31_60", "days_61_90", "days_90_plus",
]);

const PCT_TOTAL_KEYS = new Set(["pct", "margin_pct", "collection_pct", "return_pct", "contribution_pct"]);

export function isNumericReportCol(type: ReportColType): boolean {
  return type === "qty" || type === "money" || type === "number" || type === "pct";
}

export function formatReportCell(c: ReportColumn, v: unknown, opts?: { plainMoney?: boolean }): string {
  if (v === null || v === undefined || v === "") return "";
  if (c.type === "money") {
    const n = Number(v);
    if (!Number.isFinite(n)) return String(v);
    return opts?.plainMoney
      ? n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : inr(n);
  }
  if (c.type === "pct") {
    const n = Number(v);
    return Number.isFinite(n) ? `${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}%` : String(v);
  }
  if (c.type === "date") return formatDate(String(v));
  if (c.type === "datetime") return formatDateTime(String(v));
  if (c.type === "qty") {
    const n = Number(v);
    return Number.isFinite(n) ? n.toLocaleString("en-IN", { maximumFractionDigits: 3 }) : String(v);
  }
  if (c.type === "number") {
    const n = Number(v);
    return Number.isFinite(n) ? n.toLocaleString("en-IN", { maximumFractionDigits: 3 }) : String(v);
  }
  return String(v);
}

export function formatTotalValue(
  key: string,
  value: unknown,
  moneyKeys: Set<string>,
  opts?: { plainMoney?: boolean },
): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([n, x]) => {
        const label = UOM_LONG[n] ?? (n || "Qty");
        if (typeof x === "number") {
          const isMoneyMap = key.includes("group") || key.includes("sale") || key.includes("money");
          const formatted = isMoneyMap
            ? (opts?.plainMoney ? x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : inr(x))
            : x.toLocaleString("en-IN", { maximumFractionDigits: 3 });
          return `${label}: ${formatted}`;
        }
        return `${label}: ${String(x)}`;
      })
      .join(" · ");
  }
  if (typeof value !== "number") return String(value);
  if (PCT_TOTAL_KEYS.has(key) || key.endsWith("_pct")) {
    return `${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
  }
  if (moneyKeys.has(key) || MONEY_TOTAL_KEYS.has(key)) {
    return opts?.plainMoney
      ? value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : inr(value);
  }
  return value.toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

function humanLabel(key: string): string {
  const pretty = key.replace(/_/g, " ").replace(/vendor/g, "supplier");
  return pretty.charAt(0).toUpperCase() + pretty.slice(1);
}

/**
 * Builds structured footer rows for XLSX/CSV (numeric values preserved where aligned to columns)
 * and PDF (formatted string arrays aligned to columns).
 */
export function buildReportFooterRows(data: ReportResultLike): {
  xlsxFooter: Array<Array<string | number>>;
  pdfTotals: string[] | null;
  pdfSummaryRows: string[][];
} {
  const cols = data.columns;
  const totals = data.totals ?? {};
  const entries = Object.entries(totals).filter(([, v]) => v !== null && v !== undefined);
  if (!cols.length || !entries.length) {
    return { xlsxFooter: [], pdfTotals: null, pdfSummaryRows: [] };
  }

  const colIndex = new Map(cols.map((c, idx) => [c.key, idx]));
  const moneyKeys = new Set(cols.filter((c) => c.type === "money").map((c) => c.key));

  const mainXlsx: Array<string | number> = cols.map(() => "");
  const mainPdf: string[] = cols.map(() => "");
  let hasMainColTotal = false;

  const extraXlsx: Array<Array<string | number>> = [];
  const extraPdf: string[][] = [];

  for (const [k, v] of entries) {
    if (typeof v === "object" && v !== null) {
      const mapEntries = Object.entries(v as Record<string, unknown>);
      if (!mapEntries.length) continue;
      // Put each unit or group subtotal on its own structured row, aligning value under a qty/money column when possible.
      const isMoneyMap = k.includes("group") || k.includes("sale") || k.includes("money");
      const targetIdx = isMoneyMap
        ? (colIndex.get("value") ?? colIndex.get("total") ?? Math.min(1, cols.length - 1))
        : (cols.findIndex((c) => c.type === "qty") >= 0 ? cols.findIndex((c) => c.type === "qty") : Math.min(1, cols.length - 1));
      const prefix = k === "by_unit" ? "Total" : humanLabel(k);
      for (const [subKey, subVal] of mapEntries) {
        const subLabel = `${prefix} (${UOM_LONG[subKey] ?? (subKey || "Qty")})`;
        const rx: Array<string | number> = cols.map(() => "");
        const rp: string[] = cols.map(() => "");
        rx[0] = subLabel;
        rp[0] = subLabel;
        if (cols.length > 1) {
          rx[targetIdx] = typeof subVal === "number" ? subVal : String(subVal ?? "");
          rp[targetIdx] = typeof subVal === "number"
            ? (isMoneyMap ? subVal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : subVal.toLocaleString("en-IN", { maximumFractionDigits: 3 }))
            : String(subVal ?? "");
        } else {
          const text = typeof subVal === "number" ? String(subVal) : String(subVal ?? "");
          rx[0] = `${subLabel}: ${text}`;
          rp[0] = `${subLabel}: ${text}`;
        }
        extraXlsx.push(rx);
        extraPdf.push(rp);
      }
      continue;
    }

    const idx = colIndex.get(k);
    if (idx !== undefined && idx > 0) {
      hasMainColTotal = true;
      const col = cols[idx];
      mainXlsx[idx] = typeof v === "number" ? v : String(v);
      mainPdf[idx] = formatReportCell(col, v, { plainMoney: true });
    } else if (idx === 0 && cols.length > 1) {
      // Column 0 holds the "Total" label; move any scalar keyed to col 0 to an extra summary line.
      const rx: Array<string | number> = cols.map(() => "");
      const rp: string[] = cols.map(() => "");
      rx[0] = humanLabel(k);
      rx[1] = typeof v === "number" ? v : String(v);
      rp[0] = humanLabel(k);
      rp[1] = formatTotalValue(k, v, moneyKeys, { plainMoney: true });
      extraXlsx.push(rx);
      extraPdf.push(rp);
    } else {
      const rx: Array<string | number> = cols.map(() => "");
      const rp: string[] = cols.map(() => "");
      const label = humanLabel(k);
      if (cols.length > 1) {
        rx[0] = label;
        rx[1] = typeof v === "number" ? v : String(v);
        rp[0] = label;
        rp[1] = formatTotalValue(k, v, moneyKeys, { plainMoney: true });
      } else {
        const formatted = formatTotalValue(k, v, moneyKeys, { plainMoney: true });
        rx[0] = `${label}: ${formatted}`;
        rp[0] = `${label}: ${formatted}`;
      }
      extraXlsx.push(rx);
      extraPdf.push(rp);
    }
  }

  const xlsxFooter: Array<Array<string | number>> = [];
  let pdfTotals: string[] | null = null;
  if (hasMainColTotal) {
    mainXlsx[0] = "Total";
    mainPdf[0] = "Total";
    xlsxFooter.push(mainXlsx);
    pdfTotals = mainPdf;
  }
  xlsxFooter.push(...extraXlsx);
  return { xlsxFooter, pdfTotals, pdfSummaryRows: extraPdf };
}

export function buildXlsxColumns(columns: ReportColumn[]): Array<ExportColumn<ReportRow>> {
  return columns.map((c) => ({
    key: c.key,
    label: c.label,
    value: (r) => {
      const raw = r[c.key];
      if (raw === null || raw === undefined || raw === "") return "";
      if (isNumericReportCol(c.type)) {
        const n = Number(raw);
        return Number.isFinite(n) ? n : String(raw);
      }
      return String(raw);
    },
  }));
}

export function buildPdfPayload(data: ReportResultLike): {
  columns: PdfColumn[];
  rows: string[][];
  totals: string[] | null;
  summaryRows: string[][];
} {
  const columns: PdfColumn[] = data.columns.map((c) => ({
    label: c.label,
    align: isNumericReportCol(c.type) ? "right" : "left",
    money: c.type === "money",
  }));
  const rows = data.rows.map((r) => data.columns.map((c) => formatReportCell(c, r[c.key], { plainMoney: true })));
  const { pdfTotals, pdfSummaryRows } = buildReportFooterRows(data);
  return { columns, rows, totals: pdfTotals, summaryRows: pdfSummaryRows };
}
