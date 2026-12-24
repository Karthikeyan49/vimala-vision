import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { Employee, EmployeeDetail } from "@/types/mptv/employees";
import { type Params, qs } from "./shared";

// ── Employees (req.md §2, §9.2) ──────────────────────────────────────────────

export const employeeApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<Employee[]>>(`/admin/employees${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<EmployeeDetail>>(`/admin/employees/${id}`),
  create: (body: Partial<Employee>) =>
    apiFetch<ApiEnvelope<Employee>>("/admin/employees", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<Employee>) =>
    apiFetch<ApiEnvelope<Employee>>(`/admin/employees/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  /** Sets the status to inactive. The verb is the API's, not ours. */
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/employees/${id}`, { method: "DELETE" }),
  /** Removes the row. Refused with a 409 naming what still points at them. */
  purge:  (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/employees/${id}/permanent`, { method: "DELETE" }),
};
