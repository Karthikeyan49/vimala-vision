import { apiFetch } from "@/lib/api/client";
import type {
  AccessControl,
  AccessLevel,
  StaffAccessResponse,
  StaffLoginPayload,
  StaffRoleMatrixResponse,
} from "@/types/mptv/accessControl";
import type { ApiEnvelope } from "@/types/mptv/common";

// ── Access control (req.md §5.1) — admin only ────────────────────────────────

/**
 * Staff logins and what each PERSON may open — migration 138.
 *
 * Sits beside accessControlApi rather than replacing it: that one still sets
 * the ROLE defaults, which is what a login without its own map follows.
 */
export const staffAccessApi = {
  list:   () => apiFetch<ApiEnvelope<StaffAccessResponse>>("/admin/staff-access"),
  /**
   * The ROLE matrix, for Access Control — what a role gets before anybody is
   * singled out. `list()` above is the per-person layer that User Management
   * edits; both read the same module catalogue on the server.
   */
  roleMatrix: () => apiFetch<ApiEnvelope<StaffRoleMatrixResponse>>("/admin/staff-access/roles"),
  saveRoleMatrix: (role: string, permissions: Record<string, AccessLevel>) =>
    apiFetch<ApiEnvelope<{ role: string; permissions: Record<string, AccessLevel> }>>(
      `/admin/staff-access/roles/${encodeURIComponent(role)}`,
      { method: "PUT", body: JSON.stringify({ permissions }) },
    ),
  create: (body: StaffLoginPayload) =>
    apiFetch<ApiEnvelope<{ user_id: number; login_id: string }>>("/admin/staff-access", {
      method: "POST", body: JSON.stringify(body),
    }),
  update: (userId: number, body: StaffLoginPayload) =>
    apiFetch<ApiEnvelope<{ user_id: number; changed: string[] }>>(`/admin/staff-access/${userId}`, {
      method: "PUT", body: JSON.stringify(body),
    }),
  remove: (userId: number) =>
    apiFetch<ApiEnvelope<{ user_id: number }>>(`/admin/staff-access/${userId}`, { method: "DELETE" }),
};

export const accessControlApi = {
  get: () => apiFetch<ApiEnvelope<AccessControl>>("/admin/access-control"),
  /**
   * Replaces the role's grants wholesale — the matrix is saved as one picture.
   *
   * Sends the levelled map. A module the owner set to Hidden is simply left
   * out, which is how absence stays the third state all the way down to the
   * table.
   */
  update: (role: string, levels: Record<string, "view" | "edit">) =>
    apiFetch<ApiEnvelope<{ role: string; modules: string[]; levels: Record<string, "view" | "edit"> }>>(
      `/admin/access-control/${role}`,
      { method: "PUT", body: JSON.stringify({ levels }) },
    ),
};
