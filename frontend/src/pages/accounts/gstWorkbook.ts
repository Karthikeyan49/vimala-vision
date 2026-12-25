import type { WorkBook } from "xlsx";
import { formatDate } from "@/lib/format";
import type { GstSplit } from "./shared";

export interface GstRow extends GstSplit { src: string; record_id: number; date: string; bill_no: string; party: string; gstin: string; what: string; rate: number; hsn?: string; qty?: number }
export interface GstTotal extends GstSplit { tax: number; count: number }
export interface HsnRow extends GstSplit { hsn: string; rate: number; what: string; qty: number }
export interface GstMonth { month: string; sales: GstTotal | null; purchases: GstTotal; to_pay: number | null }
export interface GstData {
  month: string; covers: "" | "full" | "share"; rate: number; state: string; gstin: string; sac: string; no_share: number; online_ours: number;
  sales: GstRow[] | null; sales_total: GstTotal | null; hsn: HsnRow[] | null; purchases: GstRow[]; purchases_total: GstTotal;
}

type Cell = string | number;
const MONEY = ["Taxable value", "CGST", "SGST", "IGST", "Total"];
const money = (r: GstSplit): Cell[] => [r.taxable, r.cgst, r.sgst, r.igst, r.total];
/** "2026-11" → "11-2026". */
const month = (m: string) => `${m.slice(5)}-${m.slice(0, 4)}`;

/** The sheets of the auditor's file, as rows. Amounts are numbers, so Excel can add them; dates and codes are text. */
export function gstSheets(d: GstData, months: GstMonth[]): { name: string; rows: Cell[][] }[] {
  const register = (rows: GstRow[], total: GstTotal, party: string, sales: boolean): Cell[][] => [
    ["Date", "Bill number", party, "GSTIN", "For", ...(sales ? ["HSN or SAC"] : []), "GST %", ...MONEY],
    ...rows.map((r) => [formatDate(r.date), r.bill_no, r.party, r.gstin, r.what, ...(sales ? [r.hsn ?? ""] : []), r.rate, ...money(r)]),
    ["Total", "", "", "", "", ...(sales ? [""] : []), "", ...money(total)],
  ];
  const wait: Cell[][] = [["Not worked out: set what the GST bill covers, and our share for every service, first."]];
  return [
    { name: "Sales register", rows: d.sales && d.sales_total ? register(d.sales, d.sales_total, "Customer", true) : wait },
    { name: "Purchase register", rows: register(d.purchases, d.purchases_total, "Supplier", false) },
    { name: "HSN summary", rows: d.hsn && d.sales_total ? [["HSN or SAC", "For", "GST %", "Quantity", ...MONEY], ...d.hsn.map((h) => [h.hsn || "Not set", h.what, h.rate, h.qty, ...money(h)]), ["Total", "", "", "", ...money(d.sales_total)]] : wait },
    { name: "Monthly totals", rows: [["Month", "Sales before GST", "GST on sales", "Purchases before GST", "GST on purchases", "Difference"], ...months.map((m) => [month(m.month), m.sales?.taxable ?? "Not known", m.sales?.tax ?? "Not known", m.purchases.taxable, m.purchases.tax, m.to_pay ?? "Not known"])] },
  ];
}

/** Saves the four sheets as one Excel file. The spreadsheet library is large, so it is loaded only here. */
export async function downloadGst(d: GstData, months: GstMonth[]): Promise<void> {
  const XLSX = await import("xlsx");
  const book: WorkBook = XLSX.utils.book_new();
  for (const s of gstSheets(d, months)) {
    const sheet = XLSX.utils.aoa_to_sheet(s.rows);
    sheet["!cols"] = (s.rows[0] ?? []).map((_, i) => ({ wch: Math.min(40, Math.max(10, ...s.rows.map((r) => String(r[i] ?? "").length + 2))) }));
    XLSX.utils.book_append_sheet(book, sheet, s.name);
  }
  XLSX.writeFile(book, `gst-${d.month}.xlsx`);
}
