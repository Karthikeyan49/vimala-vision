import type { ActiveStatus, BillingCycle, LineType, MachineStatus } from "./common";
import type { Machine } from "./machines";
import type { Recharge } from "./recharges";
import type { Ticket } from "./tickets";

// ── Customer (req.md §1) ─────────────────────────────────────────────────────

export interface Customer {
  id: number;
  customer_code: string;
  name: string;
  contact_person: string | null;
  email: string | null;
  phone: string;
  customer_type: string;
  customer_sub_type: string | null;
  line_type: LineType | null;
  is_cctv: boolean;
  code: string;
  area: string;
  hub_id: number;
  hub_name: string | null;
  latitude: number;
  longitude: number;
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
  connection_date: string | null;
  /** How this customer is billed — migration 130. */
  billing_cycle: BillingCycle;
  /** 1-28. The day of the month, for `monthly_date`. */
  billing_day: number;
  /** Where a `rolling_30` cycle counts from. Null for monthly customers. */
  billing_anchor_date: string | null;
  /** The standing figure they pay each cycle. 0 = not set. Driven by the plan. */
  recharge_amount: number;
  /** Migration 200 — the subscribed plan. plan_name/amount only on some reads. */
  plan_id?: number | null;
  plan_name?: string | null;
  plan_amount?: number | null;
  /**
   * `draft` is a customer somebody started and could not finish — see
   * AdminCustomerController::DRAFT. Deliberately NOT part of ActiveStatus, for
   * the same reason it is left out of the operator's: a draft is not one of the
   * two states a customer toggles between, and every picker asks for
   * `status=active`, so widening the shared alias would quietly let drafts into
   * all of them.
   */
  status: ActiveStatus | "draft";
  notes: string | null;
  user_id: number | null;
  created_at: string;
  updated_at?: string | null;
}

export interface CustomerDetail extends Customer {
  machines: Array<Pick<Machine, "id" | "machine_id" | "make" | "serial_no" | "model" | "category" | "status" | "expiry_date">>;
  /** Stock SOLD to this customer, reached through the sale (migration 174). */
  sales_units?: Array<{
    id: number;
    machine_id: string;
    item_type: string | null;
    model: string | null;
    serial_no: string | null;
    mac_address: string | null;
    status: MachineStatus;
    warranty_expiry: string | null;
    sale_code: string | null;
    sold_on: string | null;
  }>;
  tickets: Array<Pick<Ticket, "id" | "ticket_number" | "title" | "priority" | "status" | "resolution_type" | "created_at">>;
  recharges: Array<Pick<Recharge,
    "id" | "period_month" | "period_start" | "period_due" | "amount" | "status" | "paid_on" | "method">>;
}
