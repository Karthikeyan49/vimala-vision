import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Role, User } from "@/types/common";
import { hasPermission, type PermissionKey, type PermissionRequirement } from "@/lib/permissions";
import { homePath as homePathFor } from "@/lib/navigation";
import { authApi, type SignedInDevice } from "@/lib/api/auth";
import { ApiError, clearApiCache, errorMessage } from "@/lib/api/client";
import {
  AUTH_EXPIRED_EVENT,
  SESSION_STORAGE_KEY,
  SESSION_UPDATED_EVENT,
  clearSession,
  isExpiringSoon,
  readSession,
  refreshSession,
  sessionFromPayload,
  writeSession,
  type StoredSession,
} from "@/lib/api/session";
import { clearFileCache } from "@/lib/fileCache";
import { clearAllAiChats } from "@/lib/aiChatStorage";
import { onUserActivity } from "@/lib/userActivity";

/**
 * Who is signed in, and what they may do.
 *
 *   const { user, can, logout } = useAuth();
 *   {can("payments.record") && <Button>Record payment</Button>}
 *
 * `can()` hides and disables; it never protects. Every endpoint checks the same
 * permission server-side.
 *
 * The session (tokens + profile) lives in localStorage (see lib/api/session.ts).
 * It is renewed when the app is used or returned to within five minutes of the access
 * token expiring, before any request that would need it, and on any 401 (by the API
 * client) — never on a timer, so an untouched app sends nothing. A second tab stays
 * in step through the `storage` event; signing out anywhere signs out everywhere.
 */

export interface LoginResult {
  ok: boolean;
  /** Safe to show on the login form. */
  error?: string;
  user?: User;
  /** Set when the login is already on its maximum of devices: pick one to sign out (ADR-84). */
  devices?: SignedInDevice[];
  /** The number of devices one login may be signed in on. */
  deviceLimit?: number;
}

export interface AuthContextValue {
  /** True until a stored session has been restored (or found absent). */
  loading: boolean;
  isAuthenticated: boolean;
  user: User | null;
  role: Role | null;
  permissions: readonly PermissionKey[];
  /** Any one of the given permissions. No argument = signed in. */
  can: (required?: PermissionRequirement | null) => boolean;
  /** Where this user lands: "/" for either login. */
  homePath: string;
  /** `identifier` is an email when it contains "@", otherwise a mobile number. */
  login: (identifier: string, password: string, signOutDevice?: string) => Promise<LoginResult>;
  /** Ends the session locally at once and revokes both tokens server-side. */
  logout: () => Promise<void>;
  /** Re-read /auth/me — call after changing this user's own profile or role. */
  refreshProfile: () => Promise<User | null>;
  /** Changes the password, then signs in again with it (the server ends every other session). */
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
}

const NO_PERMISSIONS: readonly PermissionKey[] = [];

export const defaultAuthValue: AuthContextValue = {
  loading: false,
  isAuthenticated: false,
  user: null,
  role: null,
  permissions: NO_PERMISSIONS,
  can: (required) => hasPermission(NO_PERMISSIONS, required),
  homePath: "/login",
  login: async () => ({ ok: false, error: "Sign-in is not available here." }),
  logout: async () => {},
  refreshProfile: async () => null,
  changePassword: async () => {
    throw new ApiError({ status: 401, code: "unauthenticated" });
  },
};

export const AuthContext = createContext<AuthContextValue>(defaultAuthValue);

/** Renew this long before the access token expires. */
const RENEW_BEFORE_MS = 5 * 60_000;

function resetClientCaches(): void {
  clearApiCache();
  clearFileCache();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<StoredSession | null>(null);
  const [loading, setLoading] = useState(true);
  const sessionRef = useRef<StoredSession | null>(null);
  sessionRef.current = session;

  // ── Restore on load ──
  useEffect(() => {
    let cancelled = false;

    const restore = async () => {
      const stored = readSession();
      if (!stored) return;

      if (!isExpiringSoon(stored, 0)) {
        setSession(stored);
        // Re-confirm role and permissions in the background: a change made on
        // the Users page must not wait for the next sign-in.
        authApi
          .me()
          .then((res) => {
            const current = readSession();
            if (!cancelled && current && res?.data) writeSession({ ...current, user: res.data });
          })
          .catch(() => {
            // Expiry is handled by the client; offline keeps the cached profile.
          });
        return;
      }

      try {
        const renewed = await refreshSession(stored.token);
        if (!cancelled) setSession(renewed);
      } catch (error) {
        // Offline with an expired access token: keep the shell. The first request
        // renews or fails with a clear message. A refused renewal has already
        // cleared the session.
        if (!cancelled && error instanceof ApiError && error.isNetworkError) setSession(stored);
      }
    };

    restore().finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Stay in step with renewals, expiry and other tabs ──
  useEffect(() => {
    const onUpdated = (event: Event) => {
      const next = (event as CustomEvent<StoredSession>).detail;
      if (next) setSession(next);
    };
    const onExpired = () => {
      clearAllAiChats();
      resetClientCaches();
      setSession(null);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== SESSION_STORAGE_KEY) return;
      const next = readSession();
      const prev = sessionRef.current;
      if (!next) {
        if (prev) onExpired();
        return;
      }
      if (prev && prev.user.user_id !== next.user.user_id) {
        // Somebody else signed in from another tab. Start this tab clean rather
        // than leave the previous person's screen open under the new login.
        window.location.assign("/");
        return;
      }
      setSession(next);
    };

    window.addEventListener(SESSION_UPDATED_EVENT, onUpdated);
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SESSION_UPDATED_EVENT, onUpdated);
      window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // ── Silent renewal near expiry, when the app is used (never on a timer) ──
  const token = session?.token ?? null;
  const expiresAt = session?.expires_at ?? null;

  useEffect(() => {
    if (!token || !expiresAt) return;

    const renew = () => {
      refreshSession(token)
        .then((next) => {
          if (next.token !== sessionRef.current?.token) setSession(next);
        })
        .catch(() => {
          // A refused renewal has already ended the session; a transient failure is
          // tried again the next time the app is used.
        });
    };

    const onWake = () => {
      if (document.visibilityState === "visible" && expiresAt - Date.now() <= RENEW_BEFORE_MS) renew();
    };
    const stopActivity = onUserActivity(onWake);
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);

    return () => {
      stopActivity();
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
    };
  }, [token, expiresAt]);

  // ── Actions ──
  const login = useCallback(async (identifier: string, password: string, signOutDevice?: string): Promise<LoginResult> => {
    const id = identifier.trim();
    if (!id || !password) return { ok: false, error: "Enter your email or mobile number and your password." };
    try {
      const credentials = id.includes("@") ? { email: id, password } : { phone: id, password };
      const res = await authApi.login(signOutDevice ? { ...credentials, sign_out_device: signOutDevice } : credentials);
      const next = sessionFromPayload(res.data);
      clearAllAiChats();
      resetClientCaches();
      writeSession(next);
      setSession(next);
      return { ok: true, user: next.user };
    } catch (error) {
      if (error instanceof ApiError && error.code === "device_limit") {
        const raw = (error.raw ?? {}) as { devices?: SignedInDevice[]; limit?: number };
        return { ok: false, error: error.message, devices: raw.devices ?? [], deviceLimit: raw.limit };
      }
      return { ok: false, error: errorMessage(error, "Could not sign in. Please try again.") };
    }
  }, []);

  const logout = useCallback(async () => {
    const current = readSession();
    clearSession();
    clearAllAiChats();
    resetClientCaches();
    setSession(null);
    if (!current) return;
    try {
      await authApi.logout(current.token, current.refresh_token);
    } catch {
      // The local session is gone either way; an unreachable server just means
      // the tokens expire on their own schedule.
    }
  }, []);

  const refreshProfile = useCallback(async (): Promise<User | null> => {
    const res = await authApi.me();
    const current = readSession();
    if (!current || !res?.data) return null;
    writeSession({ ...current, user: res.data });
    return res.data;
  }, []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      const current = readSession();
      if (!current) throw new ApiError({ status: 401, code: "unauthenticated" });
      await authApi.changePassword(currentPassword, newPassword);
      // The server deletes EVERY refresh token of this user — this tab's too —
      // so sign in again with the new password to keep this session alive.
      const identifier = current.user.email || current.user.phone;
      if (!identifier) return;
      const result = await login(identifier, newPassword);
      if (!result.ok) {
        throw new ApiError({
          status: 401,
          code: "unauthenticated",
          message: "Password changed. Please sign in again with the new password.",
        });
      }
    },
    [login],
  );

  const value = useMemo<AuthContextValue>(() => {
    const user = session?.user ?? null;
    const permissions = user?.permissions ?? NO_PERMISSIONS;
    return {
      loading,
      isAuthenticated: !!session,
      user,
      role: user?.role ?? null,
      permissions,
      can: (required) => hasPermission(permissions, required),
      homePath: session ? homePathFor(permissions) : "/login",
      login,
      logout,
      refreshProfile,
      changePassword,
    };
  }, [session, loading, login, logout, refreshProfile, changePassword]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
