import type { RechargeMethod, RechargeStatus } from "./common";

// ── Recharge (req.md §8) ─────────────────────────────────────────────────────

/**
 * A recharge is always a customer's. Migration 128 dropped `payer_type` and
 * `operator_id` — MP TV bills customers only, operators are never billed.
 */
/** Migration 201 — one movement in the company wallet ledger. */
export interface WalletTransaction {
  id: number;
  /** Signed: + is money in (top-up), − is money out (a recharge). */
  amount: number;
  kind: "topup" | "recharge" | "adjustment";
  reference: string | null;
  recharge_id: number | null;
  balance_after: number;
  notes: string | null;
  created_by_name: string | null;
  created_at: string;
}

export interface WalletState {
  balance: number;
  transactions: WalletTransaction[];
  ready?: boolean;
}

/** Migration 200 — a recharge plan: a name and the monthly amount it renews at. */
export interface RechargePlan {
  id: number;
  name: string;
  amount: number;
  is_active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface Recharge {
  id: number;
  customer_id: number | null;
  customer_name: string | null;
  customer_code: string | null;
  /**
   * The customer's own code (`customers.code`), not the recharge's. Spelt
   * out rather than left as `code`, which beside `reference_no` would read
   * as this payment's reference.
   */
  customer_manual_code: string | null;
  customer_phone: string | null;
  period_month: string;
  /** The cycle this payment covers (migration 130). Null on rows written before it. */
  period_start: string | null;
  period_due: string | null;
  /**
   * How many billing cycles this one payment settles (migration 184).
   *
   * The desk regularly clears a long arrears in a single transaction. Without
   * this the row said only "one cycle, paid", so seventeen months settled and
   * one month settled were the same record — and the customer went to the Paid
   * tab either way, with the remainder owed by nobody's reckoning.
   */
  months_covered: number;
  amount: number;
  paid_on: string | null;
  method: RechargeMethod;
  status: RechargeStatus;
  reference_no: string | null;
  notes: string | null;
  created_at: string;
  updated_at?: string | null;
}

/** One row of the §8.2 done / not-done lists. */
export interface FollowUpEntry {
  id: number;
  /**
   * The customer's own code — allocated by the office, written on the box,
   * and the thing the desk is actually given over the phone. Named `code`
   * and `customer_code` exactly as `Customer` names them: a follow-up row is
   * a customer with a cycle attached, so the two must not mean the opposite
   * here of what they mean everywhere else.
   */
  code: string | null;
  /** The generated CUS-0001 id. */
  customer_code: string | null;
  name: string;
  phone: string;
  area: string;
  hub_name: string | null;
  customer_type: string | null;
  /** The cycle this row is collecting for — a rolling-30 customer can have two in a month. */
  period_start: string | null;
  period_due: string | null;
  /** The customer's standing figure, so Record opens pre-filled. */
  expected: number | null;
  recharge_id: number | null;
  amount: number | null;
  status: RechargeStatus | null;
  paid_on: string | null;
  method: RechargeMethod | null;
  /**
   * How many months this customer is behind, counting the selected month.
   * 0 once the cycle is paid. One missed month is an oversight and five is a
   * disconnection conversation, and the list could not tell them apart before.
   */
  unpaid_months: number;
  /** The last month they actually settled (YYYY-MM), or null if never. */
  last_paid_period: string | null;
  /**
   * The first month still owed (YYYY-MM) — the cycle a payment recorded now
   * will be filed against, whichever month the register happens to be showing.
   * Arrears are settled oldest first, so the form can say which months a
   * payment covers instead of letting the answer arrive afterwards.
   */
  arrears_from: string | null;
  /**
   * When this cycle was settled inside a LONGER payment: the month that
   * payment starts at, and how many cycles it covers.
   *
   * A payment records its first month and how many it settles, so every month
   * after the first has no recharge row of its own. Both null on an ordinary
   * row — a payment filed against this cycle and no other.
   */
  covered_from: string | null;
  covered_months: number | null;
}

export interface FollowUpGroup {
  expected_count: number;
  done_count: number;
  not_done_count: number;
  collected: number;
  collection_rate: number;
  done: FollowUpEntry[];
  not_done: FollowUpEntry[];
}

/**
 * req.md §8.2 — who has recharged this period and who has not.
 * `direct_customers` keeps its name for API compatibility; there is no other
 * kind of payer since migration 128.
 */
export interface RechargeFollowUp {
  period: string;
  direct_customers: FollowUpGroup;
}

export interface RechargeSummaryRow {
  period_month: string;
  collected: number;
  pending: number;
  paid_count: number;
  total_count: number;
}
