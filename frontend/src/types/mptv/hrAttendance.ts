import type { ActiveStatus } from "./common";

// ── HR attendance (the daily register) ───────────────────────────────────────
// Not to be confused with AttendanceLog, which is a §3.1 proof-of-visit session
// tied to a ticket. One row here per person per day; several AttendanceLogs.

export type HrAttendanceStatus =
  | "present" | "absent" | "half_day" | "leave" | "permission" | "week_off" | "holiday";

export interface HrAttendance {
  id: number;
  employee_id: number;
  employee_name: string | null;
  staff_role: string | null;
  hub_name: string | null;
  date: string;
  status: HrAttendanceStatus;
  check_in: string | null;
  check_out: string | null;
  hours_worked: number | null;
  late_minutes: number;
  /**
   * Hours excused by an approved permission (migration 181).
   *
   * Set only on a `permission` day. Unlike `leave`, the person was at work —
   * the check-in, check-out and hours below are real and payroll reads them.
   * This says how much of the day their manager signed off, so the shortfall
   * is accounted for instead of showing up as unexplained missing time.
   */
  permission_hours: number | null;
  /**
   * Minutes short of the configured end of the working day (migration 164).
   *
   * The counterpart to `late_minutes`, and the half that could not exist while
   * the day had a hard-coded start and no end at all.
   */
  early_minutes: number;
  source: "self" | "manual" | "auto";
  note: string | null;

  // ── §3.3 / §3.4 geofence (migration 120) ───────────────────────────────
  // The server has returned these all along; nothing on the client read them,
  // and nothing sent the coordinates that make them meaningful.
  check_in_lat: number | null;
  check_in_lng: number | null;
  check_out_lat: number | null;
  check_out_lng: number | null;
  /** true inside the allowed area, false outside, null when nothing to check against. */
  check_in_within: boolean | null;
  check_out_within: boolean | null;
  /** The hub or boundary the verdict was measured against. */
  boundary_name: string | null;
}

/**
 * §3.3 — a place office staff may mark attendance from.
 *
 * Field technicians are NOT judged by these; §3.4 measures them against their
 * own assigned hub, which is already a circle.
 */
export interface AttendanceBoundary {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  /** 50–5000. Below 50 m a phone cannot place itself reliably enough. */
  radius_m: number;
  status: ActiveStatus;
  notes: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface HrAttendanceMe {
  /** false for an admin, who has no employee record to mark. */
  linked: boolean;
  today: HrAttendance | null;
  month: HrAttendance[];
}

export interface HrAttendanceSummaryRow {
  employee_id: number;
  employee_name: string;
  staff_role: string;
  hub_name: string | null;
  present_days: number;
  absent_days: number;
  half_days: number;
  leave_days: number;
  total_hours: number;
  total_late_minutes: number;
}

// Payroll and advances were removed with migration 149.
