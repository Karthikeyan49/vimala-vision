import type { PurchaseRequestStatus, VehicleType } from "./common";
import type { GoodsReceipt } from "./goodsReceipts";
import type { Machine } from "./machines";

// ── Purchase request (req.md §6.8) ───────────────────────────────────────────

/**
 * One line of a purchase — the client's own sheet, column for column:
 * description of goods, quantity with its unit, amount, CGST, SGST, total.
 */
/**
 * Which pool a purchase line lands in (migration 141).
 *
 * Purchase is where an item enters the system; the operational modules manage
 * its life afterwards. Stock moves a quantity, a machine and a vehicle each
 * become the single identified unit they already are.
 */
export type PurchaseItemKind = "stock" | "machine" | "vehicle";

/**
 * One agreed stage of paying a supplier bill (migration 165).
 *
 * `paid` is true only while the ledger entry that settled it still exists, so
 * reversing the payment on the vendor reopens the phase rather than leaving a
 * plan that claims money arrived.
 */
export interface PurchasePaymentPhase {
  id: number;
  seq: number;
  label: string;
  amount: number;
  due_date: string | null;
  payment_method: string;
  notes: string | null;
  paid: boolean;
  paid_on: string | null;
}

/** One payment recorded against a purchase — a vendor-ledger entry. */
export interface PurchasePayment {
  id: number;
  date: string;
  amount: number;
  method: string;
  reference: string;
  notes: string;
}

export interface PurchasePaymentPlan {
  rows: PurchasePaymentPhase[];
  planned_total: number;
  /** Read from the vendor ledger, not from the phases — money is the truth. */
  paid_total: number;
  /** The individual payments made against this purchase, newest first. */
  payments?: PurchasePayment[];
}

export interface PurchaseRequestItem {
  id?: number;
  item_kind?: PurchaseItemKind;
  /** 0 on a line naming goods that are not in the catalogue yet (migration 140). */
  product_id: number;
  /** Set on a machine line — the unit bought on it. */
  machine_id?: number | null;
  machine_code?: string | null;
  machine_status?: string | null;
  /** The asset's Make, when the order named one. Blank means receiving asks for it. */
  machine_make?: string | null;
  /** The asset's Serial No once it has been received; null while on order. */
  machine_serial?: string | null;
  /** Set on a vehicle line. */
  vehicle_id?: number | null;
  registration?: string | null;
  vehicle_make?: string | null;
  vehicle_model?: string | null;
  vehicle_type?: VehicleType | null;
  vehicle_status?: string | null;
  /** Summed from the receipts that are not void — computed, never stored. */
  qty_received?: number;
  /** quantity − qty_received, floored at zero. */
  outstanding?: number;
  /** The description of goods. On create, this alone is enough. */
  product_name?: string | null;
  sku?: string | null;
  /** The unit this line was bought in — km, nos, mtr. */
  uom?: string | null;
  /** The sales item's own default unit, which `uom` falls back to. */
  unit?: string | null;
  /** Received as machines with serial numbers, rather than as a stock quantity. */
  is_serialised?: boolean;
  quantity: number;
  /** Migration 170 — price of ONE unit. `amount` is this times the quantity. */
  rate?: number | null;
  /** Taxable value of the line as printed on the bill, before GST. */
  amount: number;
  /**
   * Migration 170 — one GST per cent for the whole line.
   *
   * `null` means no rate was recorded, which is NOT the same as 0: 0 is a line
   * taxed at nil. The three amounts below are DERIVED from this on save, from
   * the place of supply, and are kept because the GST returns and dashboards
   * read them directly.
   */
  gst_rate?: number | null;
  cgst: number;
  sgst: number;
  igst: number;
  /** amount + cgst + sgst + igst. Computed server-side; never stored. */
  line_total?: number;
  notes?: string | null;
}

export interface PurchaseRequest {
  id: number;
  pr_number: string;
  /** Permanent internal purchase bill sequence (PB-0001). */
  internal_bill_number?: string;
  requested_by: number;
  requested_by_name: string | null;
  request_date: string;
  /** Supplier bill number. Blank until the goods have been billed. */
  bill_no: string;
  /**
   * Who sold it to us, as written on the bill.
   *
   * Kept alongside `vendor_id` on purpose: this is the supplier as printed on
   * THAT bill, so renaming a vendor later cannot rewrite what an old bill said.
   */
  vendor?: string | null;
  /** mptv_vendors.id — null on rows raised before the vendor master (156). */
  vendor_id?: number | null;
  /** The vendor's current name, joined. Falls back to `vendor` when unlinked. */
  vendor_name?: string | null;
  vendor_code?: string | null;
  vendor_gstin?: string | null;
  vendor_address?: string | null;
  vendor_city?: string | null;
  vendor_state?: string | null;
  vendor_pincode?: string | null;
  status: PurchaseRequestStatus;
  /**
   * Migration 205 — a purchase REQUEST until somebody confirms it, then a
   * purchase ORDER with its own PO number. One record, two stages.
   */
  stage?: "request" | "order";
  po_number?: string | null;
  /** "request" = raised and then confirmed; "order" = created directly as an order. */
  origin?: "request" | "order";
  /** When the requester needs it. */
  needed_by?: string | null;
  confirmed_by_name?: string | null;
  confirmed_at?: string | null;
  sent_at?: string | null;
  sent_by_name?: string | null;
  /** Why it was sent back, or the confirmer's remark. */
  review_note?: string | null;
  /**
   * What the confirmer changed from what was asked for, one plain sentence each
   * ("RG-6 Cable: quantity 100 → 80"). Empty = confirmed as asked (migration 208).
   */
  confirm_changes?: string[];
  /** The viewer raised this request — so somebody else confirms it (208). */
  raised_by_me?: boolean;
  /** The order's own terms; null = the default from Settings. */
  terms?: string | null;
  notes: string | null;
  /** SUM(amount + cgst + sgst + igst) over the lines — computed, never stored. */
  estimated_total: number;
  /** The two halves of it. Only sent when one request is fetched, null in a list. */
  taxable_total?: number | null;
  tax_total?: number | null;
  item_count: number;
  /** "GPON Modem x2, RG-6 Cable x100" — what the request is actually for. */
  item_summary: string | null;
  created_at: string;
  updated_at?: string | null;
}

export interface PurchaseRequestDetail extends PurchaseRequest {
  /** The agreed payment schedule, returned with the request (migration 165). */
  payment_phases?: PurchasePaymentPlan;
  items: PurchaseRequestItem[];
  /** Every delivery booked in against this purchase, newest first. */
  receipts?: GoodsReceipt[];
  inwarded_machines: Array<Pick<Machine, "id" | "machine_id" | "make" | "serial_no" | "model" | "status" | "created_at">>;
}
