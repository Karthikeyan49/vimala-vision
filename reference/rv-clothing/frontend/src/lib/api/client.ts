/**
 * Central API client — every request in the app goes through here.
 *
 *   apiFetch<T>(path, init)   JSON in, JSON out. Returns the raw envelope
 *                             (`res.data`, `res.pagination`).
 *   apiUpload<T>(path, form)  multipart with upload progress.
 *   apiBlob(path)             file bytes, fetched WITH the Authorization header.
 *
 * ## Auth
 * The bearer token is attached automatically. A token about to expire is
 * renewed first; a 401 triggers ONE silent renewal and ONE retry of the same
 * request (same body, same Idempotency-Key). If renewal is refused the session
 * ends and `erp:auth-expired` fires. A token never goes into a URL.
 *
 * ## Errors
 * Every failure is an `ApiError { status, code, errors }` — see ./errors.ts.
 * No response at all is `network_error`; an aborted request rethrows the
 * native AbortError untouched.
 *
 * ## GET cache
 * GET responses are held for 60s and concurrent identical GETs share one
 * request. A successful write invalidates: by default the WHOLE cache (safe),
 * or only the path prefixes named in `invalidates` —
 *
 *   apiFetch(`/admin/payments`, { method: "POST", body, idempotencyKey,
 *     invalidates: ["/admin/payments", `/admin/orders/${orderId}`, "/admin/dashboard"] })
 *
 * A prefix matches the path itself and anything under it (`/x`, `/x/1`,
 * `/x?page=2`) but not a sibling (`/xy`).
 *
 * `staleWhileRevalidate: true` is for operational screens (dashboard, queues):
 * a cached answer up to 10 minutes old is returned at once, a fresh one is
 * fetched in the background, and `onRevalidated(fresh)` is called — plus an
 * `api:revalidated` window event — only if the answer changed. Cached data is
 * never trusted for a final transaction: the server re-validates everything.
 *
 * Cached GETs ignore `signal` (the request is shared). Use `skipCache: true`
 * for anything that must be abortable, such as search-as-you-type.
 */
import { API_BASE_URL, AUTH_EXPIRED_EVENT, isExpiringSoon, readSession, refreshSession, signalAuthExpired } from "./session";
import { ApiError, apiErrorFromResponse, isAbortError, networkError } from "./errors";

export {
  ApiError,
  DEFAULT_ERROR_MESSAGES,
  errorMessage,
  fieldErrorsOf,
  isAbortError,
  isApiError,
} from "./errors";
export type { ApiErrorCode, FieldErrors, KnownApiErrorCode } from "./errors";
export { getAuthToken } from "./session";

const GET_TTL_MS = 60_000;
const SWR_MAX_STALE_MS = 10 * 60_000;
/** A background revalidation is not repeated for the same path within this window. */
const SWR_MIN_AGE_MS = 1_000;

export const API_REVALIDATED_EVENT = "api:revalidated";
/**
 * Fired on `window` after every successful write, with `{ path }`. The bell
 * listens so a movement you just sent or a garment you just received shows up
 * on it straight away instead of at the next poll.
 */
export const API_WRITE_EVENT = "api:write";

export type ApiInit<T = unknown> = RequestInit & {
  /** Bypass the GET cache entirely (always hits the network; `signal` is honoured). */
  skipCache?: boolean;
  /** GET only: serve a cached answer immediately and refresh it in the background. */
  staleWhileRevalidate?: boolean;
  /** With `staleWhileRevalidate`: called with the fresh envelope if it differs from what was served. */
  onRevalidated?: (fresh: T) => void;
  /** Sent as `Idempotency-Key`. One `newIdempotencyKey()` per confirm action, reused on retry. */
  idempotencyKey?: string;
  /** Writes only: GET-cache path prefixes to drop on success. Omit = clear all; `[]` = clear nothing. */
  invalidates?: readonly string[];
  /** Do not renew/retry on 401 (login, logout, refresh themselves). */
  skipAuthRetry?: boolean;
};

// ── GET cache ──────────────────────────────────────────────────────────────

interface CacheEntry {
  ts: number;
  promise: Promise<unknown>;
  settled: boolean;
  hasValue: boolean;
  value: unknown;
}

const cache = new Map<string, CacheEntry>();

/** Drop every cached GET. Called on login, logout and session expiry. */
export function clearApiCache(): void {
  cache.clear();
}

function matchesPrefix(key: string, prefix: string): boolean {
  if (!prefix) return true;
  if (!key.startsWith(prefix)) return false;
  if (key.length === prefix.length) return true;
  if (prefix.endsWith("/") || prefix.endsWith("?")) return true;
  const next = key.charAt(prefix.length);
  return next === "/" || next === "?";
}

/**
 * Drop cached GETs under any of `prefixes` (null/undefined = everything).
 *
 *   invalidateApiCache(["/admin/orders", "/admin/dashboard"])
 */
export function invalidateApiCache(prefixes?: readonly string[] | null): void {
  if (!prefixes) {
    cache.clear();
    return;
  }
  if (prefixes.length === 0) return;
  for (const key of [...cache.keys()]) {
    if (prefixes.some((prefix) => matchesPrefix(key, prefix))) cache.delete(key);
  }
}

if (typeof window !== "undefined") {
  // Never serve one user's cached data to the next person at the counter.
  window.addEventListener(AUTH_EXPIRED_EVENT, clearApiCache);
}

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * A fresh Idempotency-Key (UUID v4). `crypto.randomUUID` exists only in secure
 * contexts, so a shop PC opening the app over plain http on the LAN gets the
 * getRandomValues fallback.
 */
export function newIdempotencyKey(): string {
  const c = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * A query string from a params object, skipping empty values.
 *
 *   qs({ page: 2, q: "", status: undefined })  →  "?page=2"
 */
export function qs(params?: Record<string, string | number | boolean | null | undefined>): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === "") continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

// ── Transport ──────────────────────────────────────────────────────────────

/** The counter this browser is set up as (lib/pos/store.ts), so money taken on any page lands in that drawer's shift. */
function readCounter(): string | null {
  try {
    const id = (JSON.parse(localStorage.getItem("rv_pos_device") ?? "null") as { id?: number } | null)?.id;
    return id ? String(id) : null;
  } catch { return null; }
}

function buildHeaders(init: ApiInit, token: string | null): Headers {
  const headers = new Headers(init.headers);
  if (!headers.has("Accept")) headers.set("Accept", "application/json");
  if (!headers.has("X-Client-Type")) headers.set("X-Client-Type", "web");
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body !== undefined && init.body !== null && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const counter = readCounter();
  if (counter && !headers.has("X-Counter")) headers.set("X-Counter", counter);
  if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
  if (init.idempotencyKey) headers.set("Idempotency-Key", init.idempotencyKey);
  return headers;
}

function toRequestInit(init: ApiInit, headers: Headers): RequestInit {
  const {
    skipCache: _skipCache,
    staleWhileRevalidate: _swr,
    onRevalidated: _onRevalidated,
    idempotencyKey: _idempotencyKey,
    invalidates: _invalidates,
    skipAuthRetry: _skipAuthRetry,
    headers: _headers,
    ...rest
  } = init;
  return { ...rest, headers };
}

/** Busy or briefly unreachable: a read is tried again on its own (the server sends 503 + Retry-After). */
const RETRY_STATUSES = new Set([502, 503, 504]);
const READ_ATTEMPTS = 3;
/** A read that has not answered in this long is given up on (and retried), not left spinning. */
export const READ_TIMEOUT_MS = 30_000;

const pause = (attempt: number) => new Promise((resolve) => setTimeout(resolve, 400 * attempt + Math.random() * 300));

/** One fetch; a read gets a time limit that still honours the caller's own cancel. */
async function fetchOnce(url: string, init: RequestInit, timeoutMs: number | null): Promise<Response> {
  if (timeoutMs === null) return fetch(url, init);
  const controller = new AbortController();
  const caller = init.signal;
  const onAbort = () => controller.abort();
  if (caller) {
    if (caller.aborted) controller.abort();
    else caller.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", onAbort);
  }
}

/** A save carrying an Idempotency-Key waits in line this many times before giving up. */
const KEYED_WRITE_ATTEMPTS = 4;

/** 409 "request_in_progress": the first try of this same save is still running on the server. */
async function stillProcessing(res: Response): Promise<boolean> {
  if (res.status !== 409) return false;
  const body: unknown = await res.clone().json().catch(() => null);
  return !!body && typeof body === "object" && (body as { code?: unknown }).code === "request_in_progress";
}

/**
 * A network blip, a timeout or a busy server (502/503/504) is waited out and
 * tried again before any error shows:
 * - reads (GET) are always safe to repeat;
 * - a save carrying an Idempotency-Key is safe too — the server records it once
 *   and answers a repeat with the first result — so it queues and retries on its
 *   own, including while its first try is still being processed;
 * - any other write is sent once.
 */
async function send(path: string, init: ApiInit, token: string | null): Promise<Response> {
  const isRead = (init.method ?? "GET").toUpperCase() === "GET";
  const keyed = !isRead && !!init.idempotencyKey;
  const attempts = isRead ? READ_ATTEMPTS : keyed ? KEYED_WRITE_ATTEMPTS : 1;
  const requestInit = toRequestInit(init, buildHeaders(init, token));
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetchOnce(`${API_BASE_URL}${path}`, requestInit, isRead ? READ_TIMEOUT_MS : null);
      if (attempt < attempts && (RETRY_STATUSES.has(res.status) || (keyed && (await stillProcessing(res))))) {
        await pause(attempt);
        continue;
      }
      return res;
    } catch (error) {
      // The caller cancelled (page left, new search): stop quietly.
      if (init.signal?.aborted) throw error;
      if (attempt < attempts) {
        await pause(attempt);
        continue;
      }
      throw networkError();
    }
  }
}

/** A token good for at least the next half-minute — renewed first if not. */
async function usableToken(): Promise<string | null> {
  const session = readSession();
  if (!session) return null;
  if (!isExpiringSoon(session, 30_000)) return session.token;
  try {
    return (await refreshSession(session.token)).token;
  } catch (error) {
    // Offline: let the request try with what it has and fail on its own terms.
    if (error instanceof ApiError && error.code === "network_error") return session.token;
    throw error;
  }
}

/** A successful Response, or an ApiError. Handles the token and the one 401 retry. */
async function authedFetch(path: string, init: ApiInit): Promise<Response> {
  const callerSetAuth = new Headers(init.headers).has("Authorization");
  const canRenew = !callerSetAuth && !init.skipAuthRetry;
  const token = callerSetAuth ? null : canRenew ? await usableToken() : readSession()?.token ?? null;

  let res = await send(path, init, token);
  if (res.status === 401 && token && canRenew) {
    const renewed = await refreshSession(token);
    res = await send(path, init, renewed.token);
    // A fresh token refused as well: the account itself is no longer valid.
    if (res.status === 401) signalAuthExpired();
  }

  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    throw apiErrorFromResponse(res.status, body);
  }
  return res;
}

async function readJson<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiError({ status: res.status, code: "server_error", detail: "The response was not JSON" });
  }
  if (json && typeof json === "object" && (json as { success?: unknown }).success === false) {
    throw apiErrorFromResponse(res.status, json);
  }
  return json as T;
}

async function request<T>(path: string, init: ApiInit): Promise<T> {
  return readJson<T>(await authedFetch(path, init));
}

// ── Cache plumbing ─────────────────────────────────────────────────────────

function load(path: string, init: ApiInit, previous?: CacheEntry): CacheEntry {
  const entry: CacheEntry = {
    ts: Date.now(),
    settled: false,
    hasValue: !!previous?.hasValue,
    value: previous?.value,
    promise: Promise.resolve(),
  };
  // The request is shared by every caller that asks while it is in flight, so
  // no single caller's AbortSignal may cancel it for the others.
  entry.promise = request(path, { ...init, signal: undefined }).then(
    (value) => {
      entry.settled = true;
      entry.hasValue = true;
      entry.value = value;
      return value;
    },
    (error: unknown) => {
      entry.settled = true;
      if (cache.get(path) === entry) {
        // Keep serving the last good answer rather than none at all.
        if (previous && previous.settled && previous.hasValue) cache.set(path, previous);
        else cache.delete(path);
      }
      throw error;
    },
  );
  cache.set(path, entry);
  return entry;
}

function sameData(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function notifyWhenFresh<T>(entry: CacheEntry, stale: T, path: string, init: ApiInit<T>): void {
  entry.promise.then(
    (fresh) => {
      if (sameData(fresh, stale)) return;
      init.onRevalidated?.(fresh as T);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(API_REVALIDATED_EVENT, { detail: { path } }));
      }
    },
    () => {
      // Keep showing the stale answer; the next visit tries again.
    },
  );
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * JSON request. Resolves with the parsed envelope; rejects with `ApiError`.
 *
 *   const res = await apiFetch<ApiEnvelope<Order>>(`/admin/orders/${id}`);
 *   await apiFetch(`/admin/orders/${id}/confirm`, {
 *     method: "POST", body: JSON.stringify(payload),
 *     idempotencyKey: confirmKey, invalidates: ["/admin/orders"],
 *   });
 */
export async function apiFetch<T>(path: string, init: ApiInit<T> = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();

  if (method !== "GET") {
    const result = await request<T>(path, init as ApiInit);
    invalidateApiCache(init.invalidates ?? null);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(API_WRITE_EVENT, { detail: { path } }));
    return result;
  }

  if (init.skipCache) return request<T>(path, init as ApiInit);

  const hit = cache.get(path);
  const age = hit ? Date.now() - hit.ts : Number.POSITIVE_INFINITY;

  if (hit && init.staleWhileRevalidate && hit.hasValue && age < SWR_MAX_STALE_MS) {
    const stale = hit.value as T;
    if (!hit.settled) notifyWhenFresh(hit, stale, path, init);
    else if (age >= SWR_MIN_AGE_MS) notifyWhenFresh(load(path, init as ApiInit, hit), stale, path, init);
    return stale;
  }

  if (hit && age < GET_TTL_MS) return hit.promise as Promise<T>;
  return load(path, init as ApiInit, hit).promise as Promise<T>;
}

/** File bytes (a photo, a PDF) fetched with the Authorization header. */
export async function apiBlob(path: string, init: { signal?: AbortSignal } = {}): Promise<Blob> {
  const res = await authedFetch(path, { method: "GET", signal: init.signal, headers: { Accept: "*/*" } });
  return res.blob();
}

export interface UploadOptions {
  /** Sent as `Idempotency-Key`. */
  idempotencyKey?: string;
  /** GET-cache prefixes to drop on success. Omit = clear all. */
  invalidates?: readonly string[];
  /** 0…1 as the bytes go up. Restarts at 0 if the request is retried after a renewal. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  method?: "POST" | "PUT";
}

interface XhrReply {
  status: number;
  body: unknown;
}

function xhrSend(path: string, form: FormData, token: string | null, options: UploadOptions): Promise<XhrReply> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(options.method ?? "POST", `${API_BASE_URL}${path}`);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("X-Client-Type", "web");
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    if (options.idempotencyKey) xhr.setRequestHeader("Idempotency-Key", options.idempotencyKey);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) options.onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        body = null;
      }
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => reject(networkError());
    xhr.ontimeout = () => reject(networkError());
    xhr.onabort = () => reject(new DOMException("The upload was cancelled", "AbortError"));

    if (options.signal) {
      if (options.signal.aborted) {
        reject(new DOMException("The upload was cancelled", "AbortError"));
        return;
      }
      options.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    xhr.send(form);
  });
}

/**
 * Multipart upload with progress. Same auth, retry and error rules as apiFetch.
 *
 *   const res = await apiUpload<ApiEnvelope<FileRow>>("/admin/files", form, { onProgress: setPct });
 */
export async function apiUpload<T>(path: string, form: FormData, options: UploadOptions = {}): Promise<T> {
  const token = await usableToken();
  let reply = await xhrSend(path, form, token, options);
  if (reply.status === 401 && token) {
    const renewed = await refreshSession(token);
    reply = await xhrSend(path, form, renewed.token, options);
    if (reply.status === 401) signalAuthExpired();
  }
  if (reply.status < 200 || reply.status >= 300) throw apiErrorFromResponse(reply.status, reply.body);
  if (reply.body && typeof reply.body === "object" && (reply.body as { success?: unknown }).success === false) {
    throw apiErrorFromResponse(reply.status, reply.body);
  }
  invalidateApiCache(options.invalidates ?? null);
  return reply.body as T;
}
