import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  AttendanceBoundary,
  HrAttendance,
  HrAttendanceMe,
  HrAttendanceSummaryRow,
} from "@/types/mptv/hrAttendance";
import { type Params, qs } from "./shared";

// ── HR attendance (req.md §3.2) ──────────────────────────────────────────────

export const hrAttendanceApi = {
  list:     (params?: Params) => apiFetch<ApiEnvelope<HrAttendance[]>>(`/admin/hr/attendance${qs(params)}`),
  get:      (id: string | number) => apiFetch<ApiEnvelope<HrAttendance>>(`/admin/hr/attendance/${id}`),
  summary:  (month?: string)  => apiFetch<ApiEnvelope<{ month: string; rows: HrAttendanceSummaryRow[] }>>(
                                   `/admin/hr/attendance/summary${qs(month ? { month } : undefined)}`),
  me:       ()                => apiFetch<ApiEnvelope<HrAttendanceMe>>("/admin/hr/attendance/me"),
  /**
   * Daily shift attendance. Coordinates are REQUIRED by the server (§3.3/§3.4):
   * these calls used to send no body at all, so every row was written with a
   * null position and a null geofence verdict — the columns existed and were
   * never filled.
   */
  checkIn:  (body: { latitude: number; longitude: number; accuracy?: number }) =>
              apiFetch<ApiEnvelope<HrAttendance>>("/admin/hr/attendance/check-in",
                { method: "POST", body: JSON.stringify(body) }),
  checkOut: (body: { latitude: number; longitude: number; accuracy?: number }) =>
              apiFetch<ApiEnvelope<HrAttendance>>("/admin/hr/attendance/check-out",
                { method: "POST", body: JSON.stringify(body) }),
  mark:     (body: Record<string, unknown>) =>
              apiFetch<ApiEnvelope<HrAttendance>>("/admin/hr/attendance/mark", { method: "POST", body: JSON.stringify(body) }),
  /**
   * Several people across several days in one request. The dates apply to every
   * entry — a grid, not a list of rows. Partial success is reported, never
   * hidden: `failures` names the rows that did not land.
   */
  /** Removes one recorded day. A mistake is not a day that happened. */
  remove:   (id: string | number) =>
              apiFetch<ApiEnvelope<null>>(`/admin/hr/attendance/${id}`, { method: "DELETE" }),
  markBulk: (body: { dates: string[]; entries: Array<Record<string, unknown>> }) =>
              apiFetch<ApiEnvelope<{ created: number; updated: number; failed: number; failures: string[] }>>(
                "/admin/hr/attendance/mark-bulk", { method: "POST", body: JSON.stringify(body) }),
};

/** §3.3 — the places office staff may clock in from. L3 and admin only. */
export const attendanceBoundaryApi = {
  list:   () => apiFetch<ApiEnvelope<AttendanceBoundary[]>>("/admin/hr/attendance/boundaries"),
  create: (body: Partial<AttendanceBoundary>) =>
            apiFetch<ApiEnvelope<AttendanceBoundary>>("/admin/hr/attendance/boundaries",
              { method: "POST", body: JSON.stringify(body) }),
  update: (id: number, body: Partial<AttendanceBoundary>) =>
            apiFetch<ApiEnvelope<AttendanceBoundary>>(`/admin/hr/attendance/boundaries/${id}`,
              { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: number) =>
            apiFetch<ApiEnvelope<{ remaining_active: number }>>(`/admin/hr/attendance/boundaries/${id}`,
              { method: "DELETE" }),
};

// Payroll and advances were removed with migration 149, which dropped the
// tables behind both endpoints.
