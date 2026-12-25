/**
 * Central API client.
 *   BASE_URL — sourced from VITE_API_BASE_URL in .env (e.g. https://example.com/api)
 * Auth token (set by Login) is read from localStorage and attached as Bearer.
 *
 * The template's mock mode is gone: its canned data only covered template
 * modules the business does not have, so it could never stand in for this API.
 */
export const BASE_URL = import.meta.env.VITE_API_BASE_URL;

if (!BASE_URL) {
  console.warn("WARNING: VITE_API_BASE_URL is missing in the .env file!");
}

export function getAuthToken(): string | null {
  try {
    const raw = localStorage.getItem("erp_admin_auth");
    if (!raw) return null;
    const data = JSON.parse(raw);
    return data.token ?? null;
  } catch {
    return null;
  }
}

/**
 * Lightweight GET response cache (stale-while-navigating).
 * Why: most pages fetch on mount via apiFetch; without this, navigating away and
 * back re-hits the (slow, shared-hosting) API every time. This caches GET responses
 * briefly and dedupes in-flight requests, so revisiting a page is instant.
 * Correctness: any non-GET request (create/update/delete) clears the whole cache,
 * so a write is always followed by fresh reads. Auth changes clear it too.
 */
const GET_TTL_MS = 60_000;
type CacheEntry = { ts: number; promise: Promise<unknown> };
const getCache = new Map<string, CacheEntry>();

/** Manually clear the GET cache (e.g. on login or a hard refresh action). */
export function clearApiCache(): void {
  getCache.clear();
}

if (typeof window !== "undefined") {
  // Never serve one user's cached data to another / after session end.
  window.addEventListener("erp:auth-expired", clearApiCache);
}

/** Extra apiFetch options beyond the standard fetch RequestInit. */
export type ApiInit = RequestInit & { skipCache?: boolean };

/**
 * An API answer that was not 2xx. Still an Error, so every existing
 * `err.message` toast keeps working; `status` and `body` are for the few
 * callers that act on the answer itself (the device picker at sign-in).
 */
export class ApiError extends Error {
  /** Field-level messages from a 422, one per field. */
  readonly errors: Record<string, string>;
  /** The server's own word for the problem: "please_confirm" asks to look again and continue. */
  readonly code: string;
  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = String((body as { code?: unknown } | null)?.code ?? "");
    const raw = (body as { errors?: unknown } | null)?.errors;
    this.errors = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [field, value] of Object.entries(raw as Record<string, unknown>)) {
        const first = Array.isArray(value) ? value[0] : value;
        if (typeof first === "string" && first.trim()) this.errors[field] = first;
      }
    }
  }
}

/** Why this device was signed out, kept for the login page to show once. */
export const SIGNOUT_NOTICE_KEY = "erp_signout_notice";

/** The server ends a device's session with `errors.session.code = session_ended`. */
export function rememberSignOutReason(body: unknown): void {
  const b = body as { message?: unknown; errors?: { session?: { code?: unknown } } } | null;
  if (b?.errors?.session?.code === "session_ended" && typeof b.message === "string") {
    try {
      localStorage.setItem(SIGNOUT_NOTICE_KEY, b.message);
    } catch {
      // Storage blocked: the person still lands on the login page, just without the reason.
    }
  }
}

/**
 * Busy moments (checklist 3.3). A read is retried by itself after a dropped
 * connection, a timeout or a "busy, try again" answer. A save is retried only
 * because it carries an Idempotency-Key: the server keeps the first answer for
 * that key, so a retry after "it saved but the answer was lost" gets that
 * answer back instead of saving twice (backend/helpers/RequestKeys.php).
 * Sign-in calls are never retried — each one opens a device session.
 */
const RETRY_DELAYS_MS = [700, 1800];
const RETRY_STATUSES = new Set([502, 503, 504]);
const READ_TIMEOUT_MS = 30_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function retryAfterMs(res: Response, fallback: number): number {
  const seconds = Number(res.headers.get("Retry-After"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 5) * 1000 : fallback;
}

/** One key per save: a repeated save with the same key gets its first answer back. */
export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The caller's cancel signal plus a time limit, where the browser can combine them. */
function withTimeout(signal: AbortSignal | null | undefined): AbortSignal | undefined {
  const anyOf = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof AbortSignal.timeout !== "function" || typeof anyOf !== "function") return signal ?? undefined;
  const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
  return signal ? anyOf([signal, timeout]) : timeout;
}

/**
 * PHP validation responses carry the useful field-level reason in `errors`,
 * but most callers only show `Error.message` in a toast. Keep that reason when
 * it exists instead of reducing every 422 to the unhelpful "Validation failed".
 */
function apiErrorMessage(status: number, text: string): string {
  try {
    const errorJson = JSON.parse(text) as {
      message?: unknown;
      errors?: Record<string, unknown>;
    };
    const errors = errorJson.errors;
    if (errors && typeof errors === "object") {
      for (const value of Object.values(errors)) {
        const message = Array.isArray(value) ? value[0] : value;
        if (typeof message === "string" && message.trim()) return message;
      }
    }
    if (typeof errorJson.message === "string" && errorJson.message.trim()) return errorJson.message;
    return status >= 500 ? "Something went wrong on the server. Please try again." : `The request failed (${status}).`;
  } catch {
    return status >= 500 ? "Something went wrong on the server. Please try again." : `The request failed (${status}).`;
  }
}

export async function apiFetch<T>(path: string, init: ApiInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();

  const cacheable = method === "GET" && init.skipCache !== true;

  if (cacheable) {
    const hit = getCache.get(path);
    if (hit && Date.now() - hit.ts < GET_TTL_MS) {
      return hit.promise as Promise<T>;
    }
  }

  const run = async (): Promise<T> => {
    const token = getAuthToken();
    const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
    const headers: Record<string, string> = {
      ...(isFormData ? {} : { "Content-Type": "application/json" }),
      "X-Client-Type": "web",
      ...(init.headers as Record<string, string> | undefined),
    };
    const t = localStorage.getItem("kyn_tenant_slug");
    if (t && !headers["X-Tenant"]) headers["X-Tenant"] = t;
    if (token) headers.Authorization = `Bearer ${token}`;

    const isAuthCall = path.startsWith("/auth/");
    const retries = method === "GET" || !isAuthCall ? RETRY_DELAYS_MS.length : 0;
    if (method !== "GET" && !isAuthCall && !headers["Idempotency-Key"]) {
      // One key for this save, the same on every retry of it.
      headers["Idempotency-Key"] = newIdempotencyKey();
    }

    let res!: Response;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await fetch(`${BASE_URL}${path}`, {
          ...init,
          headers,
          signal: method === "GET" ? withTimeout(init.signal) : init.signal,
        });
      } catch (err) {
        // Cancelled by the page (it was left): never retried. A timeout or a
        // dropped connection is.
        if (init.signal?.aborted || attempt >= retries) throw err;
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      if (!RETRY_STATUSES.has(res.status) || attempt >= retries || init.signal?.aborted) break;
      await sleep(retryAfterMs(res, RETRY_DELAYS_MS[attempt]));
    }

    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      if (res.status === 401 && typeof window !== "undefined") {
        rememberSignOutReason(body);
        window.dispatchEvent(new Event("erp:auth-expired"));
      }
      throw new ApiError(apiErrorMessage(res.status, text), res.status, body);
    }

    const json = await res.json();
    // Auto-unwrap standard { success, data } envelope returned by PHP backend
    return json as T;
  };

  if (cacheable) {
    const promise = run();
    getCache.set(path, { ts: Date.now(), promise });
    // Don't cache failures — drop the entry so the next call retries.
    promise.catch(() => {
      const cur = getCache.get(path);
      if (cur && cur.promise === promise) getCache.delete(path);
    });
    return promise;
  }

  const result = await run();
  // A successful write makes cached reads stale → clear so next reads are fresh.
  if (method !== "GET") clearApiCache();
  return result;
}

