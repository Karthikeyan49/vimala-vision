import type { PatrolCondition, PatrolStatus, StaffRole } from "./common";

// ── v2 §9.5 — Patrol Day ─────────────────────────────────────────────────────

export interface PatrolDay {
  id: number;
  patrol_date: string;
  /** HH:MM the round is planned to start, or null for no particular time. */
  patrol_time: string | null;
  title: string;
  led_by: number | null;
  led_by_name: string | null;
  status: PatrolStatus;
  notes: string | null;
  hub_count: number | null;
  visited_count: number | null;
  issue_count: number | null;
  staff_count: number | null;
  created_at: string;
  /** When the patrol was last changed — the round, the team or its own fields. */
  updated_at: string;
}

export interface PatrolVisit {
  id: number;
  patrol_day_id: number;
  hub_id: number;
  hub_name: string;
  hub_area: string;
  hub_code: string;
  visited_at: string | null;
  findings: string | null;
  hub_condition: PatrolCondition;
}

/** Migration 195 — one fibre trunk's check on one patrol. */
export interface PatrolTrunkVisit {
  trunk_link_id: number;
  link_code: string | null;
  trunk_name: string;
  from_hub_name: string | null;
  to_hub_name: string | null;
  /** Null until the trunk is first marked on this patrol. */
  visit_id: number | null;
  checked_at: string | null;
  has_defect: number;
  defect_details: string | null;
  work_done: string | null;
}

export interface PatrolDayDetail extends PatrolDay {
  visits: PatrolVisit[];
  /** Every active trunk, with any check already made on this patrol. */
  trunk_visits: PatrolTrunkVisit[];
  staff: Array<{ employee_id: number; name: string; staff_role: StaffRole; phone: string }>;
}
