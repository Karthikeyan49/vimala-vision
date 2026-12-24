import { apiFetch, qs } from "@/lib/api/client";
import type { ApiEnvelope, ApiListEnvelope } from "@/types/common";

/**
 * Thin, typed-enough wrappers for the ERP API used by module pages.
 *
 * `useServerList` sends the search box as `search`, which every list endpoint reads.
 */
export type Params = Record<string, string | number | boolean | null | undefined>;

export function toQuery(p: Record<string, string>): Params {
  return p;
}

export function listFetcher<T, S = unknown>(path: string, extra: Params = {}) {
  return (p: Record<string, string>) =>
    apiFetch<ApiListEnvelope<T, S>>(`${path}${qs({ ...extra, ...toQuery(p) })}`, { skipCache: true });
}

export const api = {
  get: <T>(path: string, params?: Params, opts: { fresh?: boolean } = {}) =>
    apiFetch<ApiEnvelope<T>>(`${path}${qs(params)}`, { skipCache: opts.fresh ?? true }),

  post: <T>(path: string, body: unknown, opts: { idempotencyKey?: string; invalidates?: string[] } = {}) =>
    apiFetch<ApiEnvelope<T>>(path, { method: "POST", body: JSON.stringify(body ?? {}), ...opts }),

  put: <T>(path: string, body: unknown, opts: { idempotencyKey?: string; invalidates?: string[] } = {}) =>
    apiFetch<ApiEnvelope<T>>(path, { method: "PUT", body: JSON.stringify(body ?? {}), ...opts }),

  patch: <T>(path: string, body: unknown, opts: { invalidates?: string[] } = {}) =>
    apiFetch<ApiEnvelope<T>>(path, { method: "PATCH", body: JSON.stringify(body ?? {}), ...opts }),

  delete: <T>(path: string, opts: { invalidates?: string[] } = {}) =>
    apiFetch<ApiEnvelope<T>>(path, { method: "DELETE", ...opts }),
};
