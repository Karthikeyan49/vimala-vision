import type { PurchaseRequestStatus } from "./common";

// ── Vendors (migration 156) ─────────────────────────────────────────────────

/** Who the business buys from. */
export interface Vendor {
  id: number;
  vendor_code: string;
  name: string;
  contact_person: string;
  phone: string;
  email: string | null;
  gstin: string;
  address: string | null;
  city: string;
  district: string;
  state: string;
  pincode: string;
  payment_terms: string;
  /** What the vendor extends to the business. 0 means NOT SET, not a limit of zero. */
  credit_limit: number;
  status: "active" | "inactive";
  notes: string | null;
  /** SUM of the ledger. Positive = the business still owes them. Never stored. */
  balance: number;
  /** Everything ever billed by this vendor. */
  purchase_total: number;
  purchase_count: number;
  last_purchase_on: string | null;
  /** limit − balance, or null when no limit has been set. */
  credit_remaining: number | null;
  created_at: string;
  updated_at?: string | null;
}

/** One money movement against a vendor. Signed: + owed more, − owed less. */
export interface VendorLedgerEntry {
  id: number;
  entry_date: string;
  kind: "purchase" | "payment" | "adjustment";
  amount: number;
  /** Payments only — an adjustment carries none, because no money moved. */
  payment_method: string;
  reference: string;
  purchase_request_id: number | null;
  notes: string | null;
  /** Running balance after this line, computed server-side so it cannot drift. */
  balance_after: number;
  created_at: string;
}

export interface VendorDetail extends Vendor {
  paid_total: number;
  purchases: Array<{
    id: number;
    pr_number: string;
    request_date: string;
    status: PurchaseRequestStatus;
    bill_no: string;
    total: number;
    /** Ledger payments already allocated to this purchase. */
    paid: number;
    /** total − paid, floored at zero — the most a payment may allocate to it. */
    outstanding: number;
  }>;
  ledger: VendorLedgerEntry[];
}
