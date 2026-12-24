import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  ReturnableUnit,
  SerialCheckPayload,
  ServiceCase,
  ServiceCaseDetail,
  ServiceCaseOutcome,
  ServiceResult,
} from "@/types/mptv/serviceCases";
import { type Params, qs } from "./shared";

// ── Returns & Service (migration 204) ───────────────────────────────────────
// A sold unit back with a problem: received, sent to a service centre, back,
// and where it ends up. Every physical turn carries a serial check.
export const serviceCaseApi = {
  list: (params?: Params) => apiFetch<ApiEnvelope<ServiceCase[]>>(`/admin/service-cases${qs(params)}`),
  get:  (id: string | number) => apiFetch<ApiEnvelope<ServiceCaseDetail>>(`/admin/service-cases/${id}`),
  /** Units a party holds now, or a search across every unit that is out. */
  returnable: (params: Params) => apiFetch<ApiEnvelope<ReturnableUnit[]>>(`/admin/service-cases/returnable${qs(params)}`),
  /** Take a unit back — opens its case. `send` sends it straight on to service. */
  create: (body: SerialCheckPayload & {
    unit_id: number;
    source?: "return" | "old_stock";
    party_type?: "customer" | "operator";
    customer_id?: number;
    operator_id?: number;
    received_on?: string;
    problem?: string;
    notes?: string;
    send?: SerialCheckPayload & { service_centre?: string; vendor_id?: number | null; sent_on?: string; notes?: string };
  }) => apiFetch<ApiEnvelope<ServiceCase>>("/admin/service-cases", { method: "POST", body: JSON.stringify(body) }),
  send: (id: number, body: SerialCheckPayload & { service_centre?: string; vendor_id?: number | null; sent_on?: string; notes?: string }) =>
    apiFetch<ApiEnvelope<ServiceCase>>(`/admin/service-cases/${id}/send`, { method: "POST", body: JSON.stringify(body) }),
  back: (id: number, body: SerialCheckPayload & { result: ServiceResult; back_on?: string; notes?: string }) =>
    apiFetch<ApiEnvelope<ServiceCase>>(`/admin/service-cases/${id}/back`, { method: "POST", body: JSON.stringify(body) }),
  replacement: (id: number, body: SerialCheckPayload & { replacement_unit_id: number; given_on?: string; notes?: string }) =>
    apiFetch<ApiEnvelope<ServiceCase>>(`/admin/service-cases/${id}/replacement`, { method: "POST", body: JSON.stringify(body) }),
  close: (id: number, body: Partial<SerialCheckPayload> & { outcome: ServiceCaseOutcome; closed_on?: string; notes?: string }) =>
    apiFetch<ApiEnvelope<ServiceCase>>(`/admin/service-cases/${id}/close`, { method: "POST", body: JSON.stringify(body) }),
};
