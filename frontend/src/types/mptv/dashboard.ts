import type { ResolutionType, StaffRole, TicketPriority, TicketStatus, TicketSubject } from "./common";
import type { PendingFollowupTicket } from "./tickets";

// ── Dashboard (req.md §4) ────────────────────────────────────────────────────

export interface DashboardData {
  period: string;
  /** Who is looking — the page renders a different set of cards per role (§5). */
  role: StaffRole;
  /** "own" when the figures cover only this person's work, "company" otherwise. */
  scope: "own" | "company";
  /** A technician's GPS session, when one is currently ON (§3.1). */
  open_session: {
    id: number;
    ticket_id: number | null;
    ticket_number: string | null;
    check_in_time: string;
  } | null;
  stats: {
    direct_customers: number;
    operator_customers: number;
    operators: number;
    hubs: number;
    open_tickets: number;
    tickets_today: number;
    resolved_today: number;
    technicians: number;
    machines_in_stock: number;
    machines_issued: number;
  };
  /** §5.2 — the figures this role acts on. `kind` selects the dashboard. */
  focus?:
    | { kind: "full" }
    | { kind: "helpdesk"; raised_today: number; awaiting_pickup: number;
        operators_added: number; customers_added: number; stock_out: number; movements_open: number }
    | { kind: "technical"; awaiting_diagnosis: number; in_progress: number;
        assigned_to_me: number; unassigned: number; visits_today: number; resolved_this_month: number }
    | { kind: "accounts"; asset_spend_month: number; asset_bills_month: number;
        machines_in_stock: number; purchase_requests_open: number; stock_outstanding: number };
  recharge: {
    period: string;
    direct_expected: number;
    direct_done: number;
    direct_not_done: number;
    collected: number;
    pending: number;
    direct_collection_rate: number;
  };
  alerts: {
    pending_followup_count: number;
    pending_followups: PendingFollowupTicket[];
    escalated_count: number;
    expiring_machines: number;
    maintenance_due: number;
  };
  recent_tickets: Array<{
    id: number; ticket_number: string; title: string; status: TicketStatus;
    priority: TicketPriority; resolution_type: ResolutionType; created_at: string;
    subject_type?: TicketSubject;
    customer_name: string | null; operator_name?: string | null; employee_name: string | null;
  }>;
  tickets_by_status: Array<{ status: TicketStatus; count: number }>;
}

/** req.md §4.4 — month-wise operations. */
export interface MonthlyRow {
  period_month: string;
  tickets_raised: number;
  tickets_solved: number;
  in_person: number;
  remote: number;
  escalated: number;
  avg_resolution_hours: number | null;
  collected: number;
  pending: number;
  paid_count: number;
  recharge_count: number;
}

export interface MonthlyData {
  months: number;
  rows: MonthlyRow[];
}
