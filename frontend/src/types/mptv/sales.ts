import type { MachineStatus } from "./common";

// ── Sales, and what an operator owes (migrations 147 and 148) ────────────────

export type SalePaymentMode = "cash" | "credit";
/**
 * The sales-order pipeline (migration 173): draft -> confirmed -> invoiced ->
 * closed, with `void` off to the side. Older rows are `confirmed` or `void`.
 */
export type SaleStatus      = "draft" | "confirmed" | "invoiced" | "closed" | "void";
export type ReplacementMode = "swap" | "cash";

/**
 * Ledger entry kinds. `sale` and `cash_in_lieu` are written by whatever
 * actually happened; only `settlement` and `adjustment` can be posted by hand.
 */
export type LedgerKind = "sale" | "cash_in_lieu" | "settlement" | "adjustment";

export interface SaleItem {
  id: number;
  /** The serialised ONT or box. Exactly one of unit_id / product_id is set. */
  unit_id: number | null;
  product_id: number | null;
  machine_id: string | null;
  serial_no: string | null;
  /** Where the unit is now — `issued` while the buyer still has it. */
  unit_status?: MachineStatus | null;
  /** Set when the unit came back after this sale (migration 204). */
  released_at?: string | null;
  mac_address: string | null;
  item_type: string | null;
  model: string | null;
  product_name: string | null;
  sku: string | null;
  quantity: number;
  unit_price: number;
  amount: number;
  /** Migration 160 — off the catalogue row, or off the unit for a serialised line. */
  hsn_code: string;
  /** Per cent. `null` means nobody has set one, and the tenant default answers. */
  gst_rate: number | null;
}

export interface Sale {
  id: number;
  sale_code: string;
  /** Permanent internal bill reference, allocated with the order. */
  bill_number: string;
  /** Null on a customer sale. Exactly one of operator_id / customer_id is set. */
  operator_id: number | null;
  operator_name: string | null;
  operator_code: string | null;
  /** Detail read only — the invoice cannot be addressed without them. */
  operator_phone?: string | null;
  operator_address?: string | null;
  operator_gstin?: string;
  /** The customer as a party (migration 174). Null on an operator sale. */
  customer_id?: number | null;
  customer_name?: string | null;
  customer_code?: string | null;
  /** Resolves to whichever party the sale is to — what the badge, header and
   *  invoice read without knowing which kind it is. */
  party_type?: "operator" | "customer";
  party_name?: string | null;
  party_code?: string | null;
  /** TCCL ID of an operator sale (detail read only); a customer sale has none. */
  party_tccl?: string | null;
  operator_tccl?: string | null;
  party_phone?: string | null;
  party_address?: string | null;
  /** Empty for a customer — customers carry no GSTIN. */
  party_gstin?: string;
  /** The buyer's area and hub, on the list read. Null on a customer sale —
   *  a customer belongs to no hub, which is not the same as a blank area. */
  operator_area?: string | null;
  hub_name?: string | null;
  hub_district?: string | null;
  sold_on: string;
  payment_mode: SalePaymentMode;
  status: SaleStatus;
  /** Chosen when the order is invoiced. Null until then. Migration 173. */
  invoice_kind?: "tax" | "normal" | null;
  invoice_no?: string | null;
  confirmed_at?: string | null;
  invoiced_at?: string | null;
  closed_at?: string | null;
  /** SUM over the lines before the order discount. */
  gross_amount: number;
  /** Persisted order-level discount in rupees. */
  discount_amount: number;
  /** GST contained in the discounted total. */
  gst_amount: number;
  /** gross_amount - discount_amount, derived on every read. */
  total_amount: number;
  notes: string | null;
  /** This sale's own terms & conditions; null = the default from Settings (207). */
  terms?: string | null;
  voided_at: string | null;
  void_reason: string | null;
  created_at: string;
  items: SaleItem[];
  /** SUM over the payment rows. Migration 159. */
  paid_amount: number;
  /** total_amount − paid_amount, and 0 on a void sale. */
  amount_due: number;
  /** Derived by the server, never stored. */
  payment_status: SalePaymentStatus;
  /** Only on the detail read; the list sends an empty array. */
  payments: SalePayment[];
}

/** What was handed over, by what route. Migration 159. */
export interface SalePayment {
  id: number;
  sale_id: number;
  paid_on: string;
  /** Always positive — this is money coming in. */
  amount: number;
  /** From `dropdown_mptv_payment_method`: Cash, UPI, Bank Transfer, Cheque… */
  method: string;
  /** UTR, cheque number, whatever identifies the transfer. */
  reference: string;
  notes: string | null;
  created_at: string;
}

export type SalePaymentStatus = "paid" | "part" | "unpaid" | "void" | "draft";

export interface SalePaymentInput {
  amount: number;
  method: string;
  reference?: string;
  paid_on?: string;
  notes?: string;
}

export interface SalePayload {
  /** Which kind of party. Defaults to "operator" when omitted. */
  party_type?: "operator" | "customer";
  /** Set for an operator sale. */
  operator_id?: number;
  /** Set for a customer sale (migration 174). */
  customer_id?: number;
  sold_on: string;
  payment_mode: SalePaymentMode;
  discount_amount?: number;
  notes?: string;
  /** Blank = print the default terms from Settings. */
  terms?: string;
  items: Array<{
    unit_id?: number | null;
    product_id?: number | null;
    quantity?: number;
    unit_price: number;
    /** Frozen on the order line so later catalogue changes do not rewrite it. */
    gst_rate?: number | null;
    /**
     * A temporary serial for a serialised item not physically in stock. The
     * server creates an on_order placeholder unit for it — the order can be
     * raised now, but not confirmed until a received box replaces it.
     */
    temp_serial?: string;
  }>;
  /**
   * What was collected at the counter. Omit the key entirely and the server
   * keeps the old behaviour — `payment_mode: "cash"` means paid in full.
   * Send `[]` to say explicitly that nothing was handed over.
   */
  payments?: SalePaymentInput[];
}

/** One operator's outstanding balance, on the dues list. */
export interface OperatorDueRow {
  id: number;
  name: string;
  operator_code: string;
  phone: string;
  area: string;
  /** Positive: they owe MP TV. Negative: MP TV owes them. Never take ABS(). */
  balance: number;
  last_entry: string | null;
  entry_count: number;
}

export interface LedgerEntry {
  id: number;
  entry_date: string;
  kind: LedgerKind;
  /** Signed. Positive increases what the operator owes. */
  amount: number;
  /** The running total after this line, oldest first. */
  balance_after: number;
  reference: string;
  sale_id: number | null;
  sale_code: string | null;
  replacement_id: number | null;
  notes: string | null;
  created_at: string;
}

export interface OperatorLedger {
  /** `code` is the TCCL ID (the quoted number); `operator_code` is the internal OPR-xxxx. */
  operator: { id: number; name: string; code?: string; operator_code: string; phone: string; area: string };
  /**
   * Which side of the book this is. MP TV sells to operators and to direct
   * customers, and both run a balance in the one ledger — `operator` is still
   * the key holding the party either way, so the page renders one shape.
   */
  party?: LedgerParty;
  balance: number;
  entries: LedgerEntry[];
}

export type LedgerParty = "operator" | "customer";

export interface LedgerEntryPayload {
  kind: "settlement" | "adjustment";
  amount: number;
  entry_date?: string;
  reference?: string;
  notes?: string;
}

export interface BoxReplacement {
  id: number;
  operator_id: number;
  operator_name: string | null;
  operator_code: string | null;
  /** Null when the old box was never one of ours — `old_serial` carries it. */
  old_unit_id: number | null;
  old_serial: string;
  old_code: string | null;
  new_unit_id: number | null;
  new_code: string | null;
  new_serial: string | null;
  mode: ReplacementMode;
  cash_amount: number;
  /** 'in' = operator paid us on a swap; 'out' = we paid them instead of a box. */
  cash_direction: "in" | "out" | null;
  replaced_on: string;
  notes: string | null;
  created_at: string;
}

export interface BoxReplacementPayload {
  operator_id: number;
  mode: ReplacementMode;
  old_unit_id?: number | null;
  old_serial?: string;
  /** What a typed box is, so its Old stock unit is named (migration 204). */
  old_product_id?: number | null;
  new_unit_id?: number | null;
  cash_amount?: number;
  replaced_on: string;
  notes?: string;
}
