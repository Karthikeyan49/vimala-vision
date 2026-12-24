import type { PurchaseRequestStatus, VehicleType } from "./common";
import type { PurchaseItemKind } from "./purchases";

// ── Goods receipts (migration 141) ───────────────────────────────────────────
//
// One purchase, many deliveries. A receipt is the document saying goods
// physically arrived; nothing enters inventory until one exists for it.

export interface GoodsReceipt {
  id: number;
  grn_number: string;
  purchase_request_id?: number;
  pr_number?: string | null;
  bill_no?: string | null;
  /** The supplier's bill that came with THIS delivery (migration 207). */
  supplier_bill_no?: string | null;
  received_on: string;
  received_by?: number | null;
  received_by_name: string | null;
  notes: string | null;
  /** `recorded`, or `void` when it was booked in by mistake. Never deleted. */
  status: "recorded" | "void";
  voided_at?: string | null;
  void_reason?: string | null;
  line_count: number | null;
  total_quantity?: number;
  created_at: string;
}

export interface GoodsReceiptLine {
  id: number;
  item_id: number;
  item_kind: PurchaseItemKind;
  product_id: number | null;
  machine_id: number | null;
  vehicle_id: number | null;
  is_serialised: boolean;
  display_name: string;
  sku: string | null;
  unit: string;
  uom: string;
  ordered_quantity: number;
  quantity: number;
  notes: string | null;
}

export interface GoodsReceiptDetail extends GoodsReceipt {
  lines: GoodsReceiptLine[];
  /** What the purchase became once this receipt was applied. */
  purchase_status?: PurchaseRequestStatus;
}

/** One line of a delivery being recorded. Zero means "not this one, not today". */
export interface GoodsReceiptDraftLine {
  item_id: number;
  quantity: number;
  units?: Array<{
    make?: string;
    /** Required for stock/asset units; absent for a vehicle (it has a plate, not a serial). */
    serial_no?: string;
    model?: string;
    expiry_date?: string | null;
    /** monthly | quarterly | half_yearly | yearly — sets the next service date. */
    maintenance_frequency?: string;
    /** A vehicle's number plate, captured at receiving. */
    registration?: string;
    /** Prevents a plate-only payload from bypassing the receiving details step. */
    details_confirmed?: boolean;
    /** Full vehicle setup is captured before its receipt is posted. */
    vehicle_type?: VehicleType;
    insurance_provider?: string;
    insurance_company?: string;
    insurance_policy_no?: string;
    insurance_expiry?: string | null;
    fitness_expiry?: string | null;
    maintenance_required?: boolean;
    /** Latest service date supplied while receiving an asset or vehicle. */
    last_maintenance_date?: string | null;
    notes?: string;
  }>;
}
