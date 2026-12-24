import { apiFetch } from "@/lib/api/client";

/**
 * The roles a staff record may carry.
 *
 * One list, read by the employee form's dropdown, its filter, and the
 * attendance filter — so a role added in the form appears in the filters
 * without a second list to keep in step. `STAFF_ROLE_LABELS` in `@/lib/mptv`
 * stays as the offline mirror for the six built-ins; anything the owner added
 * is only known here.
 */
export interface StaffRoleOption {
  value: string;
  label: string;
  /** False for the six built into the code — those cannot be removed. */
  custom: boolean;
  /** Staff records holding it. A role in use cannot be deleted. */
  in_use: number;
  /** Whether its access is set in Access Control rather than by the code. */
  configurable: boolean;
  /** Modules granted, or null for a role the code governs. */
  modules: number | null;
}

export const staffRoleApi = {
  list: async (): Promise<StaffRoleOption[]> => {
    const res = await apiFetch<{ data: StaffRoleOption[] }>("/admin/staff-roles");
    return res.data ?? [];
  },
  create: async (label: string): Promise<{ value: string; label: string }> => {
    const res = await apiFetch<{ data: { value: string; label: string } }>("/admin/staff-roles", {
      method: "POST",
      body: JSON.stringify({ label }),
    });
    return res.data;
  },
  remove: (value: string) =>
    apiFetch<void>(`/admin/staff-roles/${encodeURIComponent(value)}`, { method: "DELETE" }),
};
