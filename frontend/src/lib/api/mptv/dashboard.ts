import { apiFetch, type ApiInit } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { DashboardData, MonthlyData } from "@/types/mptv/dashboard";
import { type Params, qs } from "./shared";

// ── Dashboard (req.md §4) ────────────────────────────────────────────────────

export const dashboardApi = {
  stats:   (init?: ApiInit) => apiFetch<ApiEnvelope<DashboardData>>("/admin/mptv/dashboard", init),
  /** §4.4 — 1..N months, filterable by Direct / Operator. */
  monthly: (params?: Params) => apiFetch<ApiEnvelope<MonthlyData>>(`/admin/mptv/dashboard/monthly${qs(params)}`),
};
