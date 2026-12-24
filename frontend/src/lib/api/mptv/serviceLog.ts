import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { ServiceLog } from "@/types/mptv/serviceLog";
import { type Params, qs } from "./shared";

// ── v2 §10.4 — day-wise / month-wise service report ─────────────────────────

export const serviceLogApi = {
  get: (params?: Params) => apiFetch<ApiEnvelope<ServiceLog>>(`/admin/reports/service-log${qs(params)}`),
};
