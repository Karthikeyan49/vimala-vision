import type { ActiveStatus, LineType, StaffRole } from "./common";

// ── Reports (req.md §10) ─────────────────────────────────────────────────────

export interface TechnicianReportRow {
  employee_id: number;
  name: string;
  phone: string;
  staff_role: StaffRole;
  status: ActiveStatus;
  hub_name: string | null;
  tickets_assigned: number;
  tickets_solved: number;
  tickets_open: number;
  in_person_tickets: number;
  remote_tickets: number;
  avg_resolution_hours: number | null;
  days_present: number;
  hours_worked: number;
}

export interface DirectCustomerReportRow {
  customer_id: number;
  customer_code: string;
  name: string;
  phone: string;
  area: string;
  hub_name: string | null;
  customer_type: string;
  customer_sub_type: string | null;
  line_type: LineType | null;
  status: ActiveStatus;
  connection_date: string | null;
  tickets_raised: number;
  tickets_solved: number;
  recharge_done: boolean;
  recharge_amount: number | null;
  recharge_status: string;
  paid_on: string | null;
}

export interface HubReportRow {
  hub_id: number;
  hub_code: string;
  name: string;
  area: string;
  radius_km: number;
  latitude: number;
  longitude: number;
  status: ActiveStatus;
  customer_count: number;
  technician_count: number;
  machine_count: number;
  tickets_raised: number;
  tickets_solved: number;
  tickets_open: number;
  /** Open work with no technician mapped to the hub — §9.3 red flag. */
  unstaffed: boolean;
}

export interface ReportEnvelope<TRow, TTotals = undefined> {
  from: string;
  to: string;
  period?: string;
  totals?: TTotals;
  rows: TRow[];
}

/** §10.3 — the direct-customer report's footer. Recharge lives here now. */
export interface RechargeTotals {
  direct_customers?: number;
  recharge_done: number;
  recharge_not_done: number;
  collected: number;
  collection_rate: number;
}
