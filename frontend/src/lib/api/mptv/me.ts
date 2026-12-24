import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { MyAccount } from "@/types/mptv/me";

// ── Your own login — contact details and password ───────────────────────────

/**
 * Everybody who can sign in has one of these, including a Field Technician with
 * no modules at all. `/admin/me` sits in StaffAccess::ALWAYS_ALLOWED, so none of
 * it is gated on a module grant.
 *
 * There is deliberately no way to send a role: it lives on the employee record
 * and the server never reads one out of these bodies.
 */
export const meApi = {
  get: () => apiFetch<ApiEnvelope<MyAccount>>("/admin/me"),
  changePassword: (body: { current_password: string; password: string; password_confirmation: string }) =>
    apiFetch<ApiEnvelope<null>>("/admin/me/password", { method: "POST", body: JSON.stringify(body) }),
};
