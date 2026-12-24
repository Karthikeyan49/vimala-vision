import { apiFetch, type ApiInit } from "@/lib/api/client";
import type { AttendanceLog } from "@/types/mptv/attendance";
import type { ApiEnvelope } from "@/types/mptv/common";
import { type Params, qs } from "./shared";

// ── Attendance (req.md §3.1) ─────────────────────────────────────────────────

export const attendanceApi = {
  list: (params?: Params, init?: ApiInit) =>
    apiFetch<ApiEnvelope<AttendanceLog[]>>(`/admin/attendance${qs(params)}`, init),
  get:  (id: string | number) => apiFetch<ApiEnvelope<AttendanceLog>>(`/admin/attendance/${id}`),
  /** Sessions with GPS still ON. */
  open: (init?: ApiInit) => apiFetch<ApiEnvelope<AttendanceLog[]>>("/admin/attendance/open", init),
  /** §3.1 step 1 — GPS attendance ON at the customer location. */
  checkIn: (body: { employee_id: number; latitude: number; longitude: number; ticket_id?: number; location_name?: string; notes?: string }) =>
    apiFetch<ApiEnvelope<AttendanceLog>>("/admin/attendance/check-in", { method: "POST", body: JSON.stringify(body) }),
  /** §3.1 step 3 — GPS attendance OFF, work marked over. */
  checkOut: (body: { id?: number; employee_id?: number; latitude?: number; longitude?: number; proof_image_path?: string }) =>
    apiFetch<ApiEnvelope<AttendanceLog>>("/admin/attendance/check-out", { method: "POST", body: JSON.stringify(body) }),
  /** §3.1 step 2 — upload the completion photo. Multipart: field name `photo`. */
  uploadProof: (id: string | number, file: File) => {
    const form = new FormData();
    form.append("photo", file);
    return apiFetch<ApiEnvelope<AttendanceLog>>(`/admin/attendance/${id}/proof`, { method: "POST", body: form });
  },
  /** Migration 137 — the office accepts the photo, or sends it back with a reason. */
  approveProof: (sessionId: number | string, approved: boolean, note?: string) =>
    apiFetch<ApiEnvelope<null>>(`/admin/attendance/${sessionId}/proof/approve`, {
      method: "POST",
      body: JSON.stringify({ approved, note: note ?? "" }),
    }),
  manual: (body: Record<string, unknown>) =>
    apiFetch<ApiEnvelope<AttendanceLog>>("/admin/attendance/manual", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Record<string, unknown>) =>
    apiFetch<ApiEnvelope<AttendanceLog>>(`/admin/attendance/${id}`, { method: "PUT", body: JSON.stringify(body) }),
};
