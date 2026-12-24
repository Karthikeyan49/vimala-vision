import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { Customer, CustomerDetail } from "@/types/mptv/customers";
import { type Params, qs } from "./shared";

/** The values the Area, Type and Sub type filters can offer. */
export const customerFacets = () =>
  apiFetch<ApiEnvelope<{ areas: string[]; types: string[]; sub_types: string[] }>>(
    "/admin/customers/facets",
  );
// ── Customers (req.md §1) ────────────────────────────────────────────────────

export const customerApi = {
  /** Filters: hub_id, customer_type, customer_sub_type, area, status, search. */
  list:   (params?: Params) => apiFetch<ApiEnvelope<Customer[]>>(`/admin/customers${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<CustomerDetail>>(`/admin/customers/${id}`),
  create: (body: Partial<Customer>) =>
    apiFetch<ApiEnvelope<Customer>>("/admin/customers", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<Customer>) =>
    apiFetch<ApiEnvelope<Customer>>(`/admin/customers/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/customers/${id}`, { method: "DELETE" }),
};
