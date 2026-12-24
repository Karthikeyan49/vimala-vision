import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  DirectCustomerReportRow,
  HubReportRow,
  OperatorReportRow,
  OperatorReportTotals,
  RechargeTotals,
  ReportEnvelope,
  TechnicianReportRow,
} from "@/types/mptv/reports";
import { type Params, qs } from "./shared";

// ── Reports (req.md §10) ─────────────────────────────────────────────────────

export const reportApi = {
  technicians:     (params?: Params) =>
    apiFetch<ApiEnvelope<ReportEnvelope<TechnicianReportRow>>>(`/admin/reports/technicians${qs(params)}`),
  operators:       (params?: Params) =>
    apiFetch<ApiEnvelope<ReportEnvelope<OperatorReportRow, OperatorReportTotals>>>(`/admin/reports/operators${qs(params)}`),
  directCustomers: (params?: Params) =>
    apiFetch<ApiEnvelope<ReportEnvelope<DirectCustomerReportRow, RechargeTotals>>>(`/admin/reports/direct-customers${qs(params)}`),
  hubs:            (params?: Params) =>
    apiFetch<ApiEnvelope<ReportEnvelope<HubReportRow>>>(`/admin/reports/hubs${qs(params)}`),
};
