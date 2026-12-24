import type { ItemHit } from "@/components/erp/Pickers";
import { todayIso } from "@/lib/format";
import type { ItemType } from "@/types/common";
import type { PoForReceipt } from "./receiptHelpers";
import type { SampleMarksData } from "./rfq/SampleMarks";

export type PoPaymentMode = "credit" | "advance" | "on_delivery";
export type PoPaymentState = "not_billed" | "due" | "overdue" | "paid" | "advance_due";

export type PoPaymentPurpose = "advance" | "part" | "balance" | "freight" | "other";

export const PO_PAYMENT_PURPOSES: { value: PoPaymentPurpose; label: string }[] = [
  { value: "advance", label: "Advance" },
  { value: "part", label: "Part payment" },
  { value: "balance", label: "Balance / final payment" },
  { value: "freight", label: "Freight / transport" },
  { value: "other", label: "Other" },
];

export interface PoPaymentBlock {
  mode: PoPaymentMode;
  credit_days: number | null;
  advance_pct: number | null;
  terms: string | null;
  expected_due_date: string | null;
  advance_required: number;
  advance_paid: number;
  direct_paid?: number;
  bill_only_paid?: number;
  unallocated_advance?: number;
  paid_total?: number;
  payable_ceiling?: number;
  remaining_payable?: number;
  advances: { id: number; payment_no: string; date: string; method: string; purpose?: PoPaymentPurpose | string | null; purpose_label?: string | null; amount: number; allocated: number; reference?: string | null }[];
  bills: { id: number; grn_id?: number | null; bill_no: string; bill_date: string; due_date: string | null; total: number; paid: number; balance: number; status: string; overdue_days: number }[];
  billed: number;
  paid: number;
  balance: number;
  next_due_date: string | null;
  overdue: boolean;
}

export type PoReceiptRow = {
  id: number;
  grn_no: string;
  receipt_date: string;
  status: string;
  supplier_bill_no: string | null;
  supplier_bill_date?: string | null;
  due_days?: number | null;
  bill_id?: number | null;
  bill_no?: string | null;
  accepted: number;
  roll_count?: number;
};

export function poPaymentPurposeLabel(purpose?: string | null, label?: string | null): string {
  if (label) return label;
  const found = PO_PAYMENT_PURPOSES.find((p) => p.value === purpose);
  return found ? found.label : purpose ? purpose.charAt(0).toUpperCase() + purpose.slice(1).replace(/_/g, " ") : "Advance";
}

export function formatApprovedSampleLine(sample?: SampleMarksData | null): string | null {
  if (!sample || sample.status !== "approved") return null;
  const parts = (sample.checks ?? []).map((c) => {
    const label = c.label || c.criterion;
    const val = c.value?.trim();
    return `${c.ok ? "✓" : "✗"} ${label}${val ? ` ${val}` : ""}`;
  });
  if (!parts.length) parts.push(sample.sample_no);
  if (sample.score !== null && sample.score !== undefined) parts.push(`${sample.score}/5`);
  return `Sample approved: ${parts.join(" · ")}`;
}

export function defaultPoPaymentPurpose(po: {
  payment?: Pick<PoPaymentBlock, "advance_required" | "advance_paid" | "billed"> | null;
  bills?: { status?: string }[];
}): PoPaymentPurpose {
  const advReq = po.payment?.advance_required ?? 0;
  const advPaid = po.payment?.advance_paid ?? 0;
  const hasBills = (po.payment?.billed ?? 0) > 0.004 || (po.bills ?? []).some((b) => b.status !== "cancelled");
  if (advReq > advPaid + 0.004 && !hasBills) return "advance";
  return "part";
}

export function unbilledPoReceipts(
  receipts: PoReceiptRow[],
  bills: { id: number; grn_id?: number | null; status: string }[],
): PoReceiptRow[] {
  const billedGrnIds = new Set(
    bills.filter((b) => b.status !== "cancelled" && b.grn_id != null).map((b) => Number(b.grn_id)),
  );
  return receipts
    .filter((r) => r.status !== "cancelled" && r.bill_id == null && !billedGrnIds.has(r.id))
    .slice()
    .sort((a, b) => (a.receipt_date < b.receipt_date ? -1 : a.receipt_date > b.receipt_date ? 1 : a.id - b.id));
}

export interface VendorCreditInfo {
  limit: number | null;
  used: number;
  available: number | null;
  open_bills?: number;
  unbilled_pos?: number;
  overdue?: number;
  credit_days?: number | null;
  over_credit_limit?: boolean;
}

/** GET /purchase-orders/{id}: the order, its lines and everything that followed it (receipts, bills, returns). */
export interface PoDetail extends PoForReceipt {
  po_no: string; po_date: string; expected_date: string; status: string; supplier_id: number; supplier_gstin: string | null; supplier_mobile: string | null; lead_days: number | null; location_name: string;
  payment_mode: PoPaymentMode; credit_days: number | null; advance_pct: number | null;
  payment_terms: string | null; freight: number; tax_amount: number; subtotal: number; total: number; notes: string | null; cancel_reason: string | null; created_by_name: string | null; created_by: number | null; overdue: boolean; version: number;
  place_of_supply?: string; place_of_supply_label?: string; gst?: { cgst: number; sgst: number; igst: number; intra: boolean };
  revision: number; approval_id: number | null; approved_by_name: string | null; approved_at: string | null; approved_total: number | null; reject_note: string | null; approval_limit: number; needs_approval: boolean;
  rfq_id: number | null; rfq_no: string | null; location_id: number; created_at: string;
  plan_id?: number | null; plan_no?: string | null;
  payment?: PoPaymentBlock;
  vendor_credit?: VendorCreditInfo;
  rate_warnings: { variant_id: number; label: string; rate: number; last_rate: number; last_po_no: string; increase_pct: number | null }[];
  lines: (PoForReceipt["lines"][number] & { item_type: ItemType; hsn_code?: string | null; packs?: number | null; rate: number; discount_pct: number; tax_rate: number; rejected_qty: number; amount: number; req_no: string | null; req_id: number | null; plan_id: number | null; plan_no: string | null; so_id: number | null; so_no: string | null; rfq_sample_id?: number | null; rfq_sample?: SampleMarksData | null })[];
  receipts: PoReceiptRow[];
  bills: { id: number; grn_id?: number | null; bill_no: string; bill_date: string; due_date?: string | null; credit_days?: number | null; total: number; paid: number; balance?: number; status: string; overdue_days?: number }[];
  returns: { id: number; return_no: string; return_date: string; status: string; debit_note_id: number | null; dn_no: string | null; value: number | null }[];
}

/**
 * A line of the PO form. Its category (garments, fabric, cut piece, accessories, hostel essentials)
 * narrows the item search. A garment, cut piece or hostel essential is picked by model: the line then
 * holds the model, the quantities are typed across its sizes (or quality tiers) under the line, and
 * it becomes one line per size (meeting 2: readymade goods ordered by size, colour, model and school).
 */
export interface PoLine {
  id?: number; so_no?: string | null;
  variant_id: number | null; label?: string; uom?: string; qty: string; rate: string; discount_pct: string; tax_rate: string;
  type: ItemType | "";
  /** Ordered in the supplier's packs (brief v2 I4): qty = packs × pack_qty. */
  packs?: string; pack_qty?: number | null; pack_name?: string | null;
  model?: ItemHit | null;
  sizes?: Record<string, string>;
  /** The model's active sizes once loaded: grid label, line label, own rate. */
  sizeList?: { id: number; label: string; line: string; rate: number | null }[];
}

export const PO_CATEGORIES: { value: ItemType; label: string }[] = [
  { value: "garment", label: "Garments" },
  { value: "fabric", label: "Fabric" },
  { value: "cut_kit", label: "Cut piece" },
  { value: "accessory", label: "Accessories" },
  { value: "essential", label: "Hostel essentials" },
];

export const blankLine = (type: PoLine["type"] = ""): PoLine => ({ variant_id: null, qty: "", rate: "", discount_pct: "", tax_rate: "5", type });

export function newPo(lines: PoLine[]) {
  return {
    supplier_id: null, supplier_name: "", po_date: todayIso(), expected_date: "", location_id: null,
    payment_mode: "credit" as PoPaymentMode, credit_days: "", advance_pct: "", payment_terms: "",
    freight: "", notes: "", lines,
  };
}

/** A draft PO back into the form. */
export function poToForm(po: PoDetail): Record<string, unknown> {
  return {
    ...po,
    payment_mode: po.payment_mode ?? "credit",
    credit_days: po.credit_days !== null && po.credit_days !== undefined ? String(po.credit_days) : "",
    advance_pct: po.advance_pct !== null && po.advance_pct !== undefined ? String(po.advance_pct) : "",
    lines: po.lines.map((l): PoLine => ({
      id: l.id, so_no: l.so_no,
      variant_id: l.variant_id, type: l.item_type, label: `${l.item_name}${l.size ? ` · ${l.size}` : ""}`, uom: l.uom,
      qty: String(l.qty), rate: String(l.rate), discount_pct: String(l.discount_pct), tax_rate: String(l.tax_rate),
      ...(l.packs != null ? { packs: String(l.packs), pack_qty: l.pack_qty ?? null, pack_name: l.pack_name ?? null } : {}),
    })),
  };
}
