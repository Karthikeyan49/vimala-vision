import { apiFetch } from "./client";
import type { ApiEnvelope, AuthPayload, User } from "@/types/common";

/** A device this login is signed in on, as the sign-in screen lists it (ADR-84). */
export interface SignedInDevice {
  device_id: string;
  /** "Chrome on Windows", "Safari on iPhone" … */
  label: string;
  signed_in_at: string;
  last_active_at: string;
}

/**
 * The /auth endpoints. Screens do not call these directly — use `useAuth()`,
 * which keeps the stored session, the caches and the UI in step.
 */
export const authApi = {
  /**
   * `{ email }` or `{ phone }` plus password. Past the device limit the server answers 409
   * `device_limit` with the signed-in devices; `sign_out_device` names the one to sign out.
   */
  login: (credentials: { email?: string; phone?: string; password: string; sign_out_device?: string }) =>
    apiFetch<ApiEnvelope<AuthPayload>>("/auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
      skipAuthRetry: true,
      invalidates: [],
    }),

  me: () => apiFetch<ApiEnvelope<User>>("/auth/me", { skipCache: true }),

  /**
   * Revokes the access token (from the header) AND the refresh token (named in
   * the body — without it the refresh token would stay good for 7 days).
   * The token is passed explicitly because the local session is already gone.
   */
  logout: (token: string, refreshToken: string) =>
    apiFetch<ApiEnvelope<null>>("/auth/logout", {
      method: "POST",
      body: JSON.stringify({ refresh_token: refreshToken }),
      headers: { Authorization: `Bearer ${token}` },
      skipAuthRetry: true,
      invalidates: [],
    }),

  changePassword: (currentPassword: string, newPassword: string) =>
    apiFetch<ApiEnvelope<null>>("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
      invalidates: [],
    }),
};
