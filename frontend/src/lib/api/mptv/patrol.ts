import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { PatrolDay, PatrolDayDetail } from "@/types/mptv/patrol";
import { type Params, qs } from "./shared";

// ── v2 §9.5 — Patrol Day ─────────────────────────────────────────────────────

export const patrolApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<PatrolDay[]>>(`/admin/patrols${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<PatrolDayDetail>>(`/admin/patrols/${id}`),
  /** `hub_ids` chooses the round; omit it and every active hub is seeded. */
  create: (body: { patrol_date: string; title?: string; led_by?: number; staff_ids?: number[]; hub_ids?: number[]; notes?: string }) =>
    apiFetch<ApiEnvelope<PatrolDay>>("/admin/patrols", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<PatrolDay> & { staff_ids?: number[]; hub_ids?: number[] }) =>
    apiFetch<ApiEnvelope<PatrolDay>>(`/admin/patrols/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/patrols/${id}`, { method: "DELETE" }),
  /** Record what was found at one hub. `condition` is the API's own wording. */
  updateVisit: (id: string | number, visitId: number, body: { findings?: string; condition?: string; visited?: boolean }) =>
    apiFetch<ApiEnvelope<PatrolDay>>(`/admin/patrols/${id}/visits/${visitId}`, { method: "PUT", body: JSON.stringify(body) }),
  /** Record a trunk-line check. Keyed on the trunk, upserted server-side. */
  updateTrunkVisit: (
    id: string | number,
    trunkLinkId: number,
    body: { checked?: boolean; has_defect?: boolean; defect_details?: string; work_done?: string },
  ) =>
    apiFetch<ApiEnvelope<PatrolDay>>(`/admin/patrols/${id}/trunk-visits/${trunkLinkId}`, { method: "PUT", body: JSON.stringify(body) }),
};
