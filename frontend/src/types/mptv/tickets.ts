import type { AttendanceLog } from "./attendance";
import type {
  LineType,
  RaisedBy,
  ResolutionType,
  StaffRole,
  TicketPriority,
  TicketStatus,
  TicketSubject,
} from "./common";

// ── Ticket (req.md §2) ───────────────────────────────────────────────────────

export interface Ticket {
  /** The named trunk a backbone fault sits on (migration 166); null otherwise. */
  trunk_link_id?: number | null;
  trunk_link_name?: string | null;
  trunk_link_code?: string | null;
  id: number;
  ticket_number: string;
  /** NULL on an operator ticket — migration 131 made the column nullable. */
  customer_id: number | null;
  customer_name: string | null;
  customer_code: string | null;
  customer_phone: string | null;
  /** Which of the two ids below is the subject — migration 131. */
  subject_type: TicketSubject;
  operator_id: number | null;
  operator_name: string | null;
  operator_code: string | null;
  /** The operator's TCCL ID (public number); shown wherever a code is displayed. */
  operator_tccl: string | null;
  operator_phone: string | null;
  /** The subject already resolved, so nothing downstream has to branch on the type. */
  subject_name: string | null;
  subject_code: string | null;
  subject_phone: string | null;
  /** Where the job is — the technician portal routes and navigates from these. */
  customer_address: string | null;
  customer_area: string | null;
  customer_lat: number | null;
  customer_lng: number | null;
  hub_id: number;
  hub_name: string | null;
  /** Backbone (MP TV operator) line faults only — origin and destination hubs. */
  from_hub_id: number | null;
  to_hub_id: number | null;
  from_hub_name: string | null;
  to_hub_name: string | null;
  machine_id: number | null;
  machine_code: string | null;
  machine_model: string | null;
  /** The LEAD technician — the one the acceptance clock and escalations run against. */
  assigned_employee_id: number | null;
  employee_name: string | null;
  /**
   * Everybody on the job, lead first (migration 207). Sent on every read; an
   * older server leaves it out, so readers fall back to the lead alone.
   */
  technicians?: TicketTechnician[];
  /** The same people as ids, lead first — what a team edit sends back. */
  technician_ids?: number[];
  team_size?: number;
  title: string;
  description: string | null;
  resolution_type: ResolutionType;
  priority: TicketPriority;
  status: TicketStatus;
  raised_by: RaisedBy;
  raised_by_user_id: number | null;
  /** Present on detail reads; the server infers this from the logged-in user. */
  raised_by_name?: string | null;
  /** §2.5 — stops escalation timer 1. */
  first_viewed_at: string | null;
  /** §2.5 — stops escalation timer 2. */
  followup_started_at: string | null;
  /** The assigned technician explicitly took ownership of the job. */
  accepted_at: string | null;
  accepted_by_employee_id: number | null;
  /** Present on detail reads. */
  accepted_by_name?: string | null;
  /** Frozen T1 deadline stamped when the current technician was assigned. */
  accept_due_at: string | null;
  /** When the ticket most recently moved up an escalation level. */
  escalated_at: string | null;
  /** 0 = not escalated, 1 = timer 1 fired, 2 = timer 2 fired. */
  escalation_level: number;
  /** Migration 194 — settings-backed intake wording, stored not referenced. */
  ticket_type?: string | null;
  work_type?: string | null;
  /** v2 §2.7 — which line the fault is on; drives who gets assigned. */
  line_category: LineType | null;
  /** Required when line_category is internet. */
  internet_provider?: "TICK" | "BSNL" | "RailWire" | null;
  /** v2 §2.7 — free text against a settings-backed list, so it can grow. */
  defect_category: string | null;
  /** v2 §2.7 — found by the technician while out on another job. */
  self_assigned: boolean;
  parent_ticket_id: number | null;
  /** v2 §2.6 — false means raised outside hours; excluded from response KPI. */
  within_window: boolean;
  proof_image_path: string | null;
  work_notes: string | null;
  resolution_notes: string | null;
  assigned_at: string | null;
  started_at: string | null;
  resolved_at: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at?: string | null;
  /** Only present on the create response — §9.3 advisory suggestion. */
  suggested_technician?: SuggestedTechnician | null;
}

export interface TicketNote {
  id: number;
  ticket_id: number;
  author_name: string;
  author_role: "admin" | "customer" | "employee";
  note: string;
  created_at: string;
}

export interface TicketEscalation {
  id: number;
  ticket_id: number;
  level: number;
  /** Timer 1 notifies L2 Technical; timer 2 escalates to the L3 Lead. */
  notified_role: StaffRole;
  message: string;
  created_at: string;
}

export interface TicketDetail extends Ticket {
  notes: TicketNote[];
  escalations: TicketEscalation[];
  attendance: AttendanceLog[];
}

/**
 * Board-wide ticket totals, scoped exactly the way the caller's list is — a
 * field technician's counts are their own jobs.
 *
 * `awaiting_accept` uses the same predicate as the `awaiting_accept=1` list
 * filter (not accepted, not finished), so the header and the filter under it
 * can never disagree.
 */
export interface TicketBoardCounts {
  total: number;
  open: number;
  resolved: number;
  escalated: number;
  awaiting_accept: number;
}

/**
 * GET /admin/tickets/changes — the polling feed behind every live ticket
 * screen. See `src/hooks/useTicketPulse.ts` for how it is consumed.
 */
export interface TicketChangeFeed {
  /** Hand this back verbatim as the next `since`. It is the SERVER's clock. */
  server_time: string;
  /** Tickets whose `updated_at` moved, in full list shape. */
  changed: Ticket[];
  /** More changed than the server would send — re-fetch, do not patch. */
  truncated: boolean;
  counts: TicketBoardCounts;
}

export interface SuggestedTechnician {
  id: number;
  name: string;
  phone: string;
  hub_id: number;
  hub_name?: string;
  distance_km?: number;
  /** same_hub = §9.2 preferred; nearest_hub = §9.3 fallback. */
  match: "same_hub" | "nearest_hub";
}

export interface PendingFollowupTicket {
  id: number;
  ticket_number: string;
  title: string;
  status: TicketStatus;
  priority: TicketPriority;
  resolution_type?: ResolutionType;
  escalation_level: number;
  created_at: string;
  /** Which of the two ids below is the real one. */
  subject_type?: TicketSubject;
  customer_name: string | null;
  /** Set when the ticket was raised about an operator, NULL otherwise. */
  operator_name?: string | null;
  employee_name?: string | null;
  age_minutes?: number;
}

export interface EscalationQueue {
  role: StaffRole;
  role_label: string;
  level_1: number;
  level_2: number;
  timer_1_minutes: number;
  timer_2_minutes: number;
  tickets: Ticket[];
}

export interface EscalationSweepResult {
  timer_1_minutes: number;
  timer_2_minutes: number;
  escalated: {
    level_1: number;
    level_2: number;
  };
}

/** One person on a ticket's team (migration 207). */
export interface TicketTechnician {
  id: number;
  name: string;
  is_lead: boolean;
}
