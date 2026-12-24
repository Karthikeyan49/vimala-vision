import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { Operator, OperatorDetail } from "@/types/mptv/operators";
import { type Params, qs } from "./shared";

// ── Operators (req.md §1) ────────────────────────────────────────────────────

/**
 * What a write to an operator carries.
 *
 * The same as reading one, except for the internet breakdown: it comes BACK as
 * an ordered array (a list has an order; an object's keys are not a contract)
 * and goes OUT as provider => count, which is the shape the form holds and the
 * shape the server reconciles against. `internet_count` and `railwire_count`
 * are derived from it server-side and are not sent.
 */
export type OperatorPayload =
  Partial<Omit<Operator, "internet_breakdown" | "internet_count" | "railwire_count">>
  & { internet_breakdown?: Record<string, number> };

export const operatorFacets = () =>
  apiFetch<ApiEnvelope<{ areas: string[]; taluks: string[] }>>("/admin/operators/facets");

export const operatorApi = {
  /** Filters: status, hub_id, area, taluk, stb (with|without), search. */
  list:   (params?: Params) => apiFetch<ApiEnvelope<Operator[]>>(`/admin/operators${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<OperatorDetail>>(`/admin/operators/${id}`),
  create: (body: OperatorPayload) =>
    apiFetch<ApiEnvelope<Operator>>("/admin/operators", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: OperatorPayload) =>
    apiFetch<ApiEnvelope<Operator>>(`/admin/operators/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/operators/${id}`, { method: "DELETE" }),
};
