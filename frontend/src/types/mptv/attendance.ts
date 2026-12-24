import type { AttendanceStatus } from "./common";

// ── Attendance (req.md §3.1) ─────────────────────────────────────────────────

export interface AttendanceLog {
  id: number;
  employee_id: number;
  employee_name: string | null;
  ticket_id: number | null;
  ticket_number: string | null;
  customer_name: string | null;
  date: string;
  check_in_time: string | null;
  check_in_lat: number | null;
  check_in_lng: number | null;
  check_out_time: string | null;
  check_out_lat: number | null;
  check_out_lng: number | null;
  location_name: string | null;
  status: AttendanceStatus;
  hours_worked: number | null;
  method: string;
  proof_image_path: string | null;
  /** Migration 137 — the office's verdict on the photo, recorded on the ticket. */
  proof_approved_at: string | null;
  proof_approved_by: number | null;
  proof_rejected_note: string | null;
  /** GPS still ON. */
  is_open: boolean;
  notes: string | null;
  created_at: string;
}
