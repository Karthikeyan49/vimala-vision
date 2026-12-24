/**
 * The signed-in session: where it is kept, and how it is renewed.
 *
 * Kept in localStorage under one key, so a reload or
 * a second tab stays signed in. The access token lives 12 hours, the refresh
 * token 7 days, and the refresh token ROTATES on every use — the one presented
 * is deleted server-side and a new pair issued.
 *
 * Rotation is what makes renewal delicate: two tabs, or two requests in one
 * tab, renewing with the same refresh token means the second is refused and
 * the user is thrown out for no reason. So renewal is single-flight within a
 * tab (one shared promise) and serialised across tabs with the Web Locks API
 * where it exists; whoever waits re-reads storage first and adopts a session
 * another tab has already renewed.
 *
 * No React in here: the API client needs it, and the client must not depend
 * on the component tree.
 */
import type { AuthPayload, User } from "@/types/common";
import { ApiError, apiErrorFromResponse, networkError } from "./errors";

/** The API root, from VITE_API_BASE_URL (e.g. http://127.0.0.1:8010/api). Never hardcoded. */
export const API_BASE_URL: string = String(import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

if (!API_BASE_URL && import.meta.env.MODE !== "test") {
  console.warn("VITE_API_BASE_URL is not set — every API request will fail. Add it to .env.local.");
}

export const SESSION_STORAGE_KEY = "rv_erp_auth";

/** Fired (on window) when the session is gone for good: refresh refused, or signed out elsewhere. */
export const AUTH_EXPIRED_EVENT = "erp:auth-expired";

/** Fired (on window, detail = StoredSession) whenever a new session is written — login or renewal. */
export const SESSION_UPDATED_EVENT = "erp:session-updated";

const FALLBACK_TTL_MS = 12 * 60 * 60 * 1000;
const LOCK_NAME = "rv-erp-auth-refresh";

export interface StoredSession {
  token: string;
  refresh_token: string;
  user: User;
  /** Epoch ms when the access token stops working (from its `exp` claim). */
  expires_at: number;
}

/** The `exp` of a JWT, in epoch ms. Read only for scheduling — the server verifies it. */
export function decodeJwtExpiry(token: string): number | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function isStoredSession(value: unknown): value is StoredSession {
  if (!value || typeof value !== "object") return false;
  const s = value as Partial<StoredSession>;
  return (
    typeof s.token === "string" &&
    typeof s.refresh_token === "string" &&
    typeof s.expires_at === "number" &&
    !!s.user &&
    typeof s.user === "object" &&
    typeof s.user.user_id === "number" &&
    Array.isArray(s.user.permissions)
  );
}

/**
 * Held here as well as in storage for the one environment where storage
 * throws (locked-down private browsing): the tab still works, it just does
 * not survive a reload.
 */
let memorySession: StoredSession | null = null;

export function readSession(): StoredSession | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return memorySession;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isStoredSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSession(session: StoredSession): void {
  memorySession = session;
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Storage full or blocked — the in-memory copy carries this tab.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<StoredSession>(SESSION_UPDATED_EVENT, { detail: session }));
  }
}

export function clearSession(): void {
  memorySession = null;
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Nothing to remove.
  }
}

const SIGNED_OUT_REASON_KEY = "erp_signed_out_reason";

/** Why this device was signed out, for the sign-in screen — read once, then forgotten. */
export function takeSignedOutReason(): string | null {
  try {
    const reason = sessionStorage.getItem(SIGNED_OUT_REASON_KEY);
    sessionStorage.removeItem(SIGNED_OUT_REASON_KEY);
    return reason;
  } catch {
    return null;
  }
}

function rememberSignedOutReason(code: unknown): void {
  if (code !== "signed_out_elsewhere") return;
  try {
    sessionStorage.setItem(SIGNED_OUT_REASON_KEY, code);
  } catch {
    // Storage blocked: the sign-in screen simply shows no reason.
  }
}

/** The session is over. Everything listening (AuthContext, the GET cache) resets. */
export function signalAuthExpired(): void {
  clearSession();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
}

export function getAuthToken(): string | null {
  return readSession()?.token ?? null;
}

export function sessionFromPayload(payload: AuthPayload): StoredSession {
  return {
    token: payload.token,
    refresh_token: payload.refresh_token,
    user: payload.user,
    expires_at: decodeJwtExpiry(payload.token) ?? Date.now() + FALLBACK_TTL_MS,
  };
}

/** True when the access token has `withinMs` or less left to live. */
export function isExpiringSoon(session: StoredSession, withinMs = 60_000, now = Date.now()): boolean {
  return session.expires_at - now <= withinMs;
}

type LockLike = { request: <T>(name: string, callback: () => Promise<T>) => Promise<T> };

async function withCrossTabLock<T>(work: () => Promise<T>): Promise<T> {
  const locks =
    typeof navigator !== "undefined" ? (navigator as unknown as { locks?: LockLike }).locks : undefined;
  if (!locks || typeof locks.request !== "function") return work();
  return locks.request(LOCK_NAME, work);
}

let inflight: Promise<StoredSession> | null = null;

/**
 * Renew the session, once, however many callers ask at the same moment.
 *
 * `staleToken` is the access token the caller was holding. If storage already
 * holds a different, still-valid token by the time the lock is ours, another
 * tab or request renewed it — that session is returned without spending the
 * refresh token again.
 *
 * Resolves with the new session. Rejects with an `ApiError`:
 *   unauthenticated — the refresh token was refused; the session is cleared
 *                     and AUTH_EXPIRED_EVENT has fired.
 *   network_error   — no answer; the session is left as it was.
 */
export function refreshSession(staleToken?: string | null): Promise<StoredSession> {
  if (!inflight) {
    inflight = withCrossTabLock(() => performRefresh(staleToken ?? null)).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

async function performRefresh(staleToken: string | null): Promise<StoredSession> {
  const current = readSession();
  if (!current) {
    signalAuthExpired();
    throw new ApiError({ status: 401, code: "unauthenticated" });
  }

  if (staleToken && current.token !== staleToken && !isExpiringSoon(current)) {
    return current;
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "X-Client-Type": "web" },
      body: JSON.stringify({ refresh_token: current.refresh_token }),
    });
  } catch {
    throw networkError();
  }

  const body: unknown = await res.json().catch(() => null);
  const data = (body as { data?: Partial<AuthPayload> } | null)?.data;

  if (res.ok && data && data.token && data.refresh_token && data.user) {
    const next = sessionFromPayload(data as AuthPayload);
    writeSession(next);
    return next;
  }

  if (res.status === 401 || res.status === 403) {
    // Another tab may have rotated the token between our read and our request.
    const latest = readSession();
    if (latest && latest.refresh_token !== current.refresh_token && !isExpiringSoon(latest, 0)) {
      return latest;
    }
    // Signed out because this login signed in on another device (ADR-84): say so on the sign-in screen.
    rememberSignedOutReason((body as { code?: unknown } | null)?.code);
    signalAuthExpired();
    throw new ApiError({ status: 401, code: "unauthenticated" });
  }

  // Rate limited or a server fault: transient. Keep the session.
  throw apiErrorFromResponse(res.status, body);
}
