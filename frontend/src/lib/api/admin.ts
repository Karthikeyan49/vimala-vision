import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope, ApiListEnvelope } from "@/types/common";

export type Params = Record<string, string | number | boolean | null | undefined>;

/** Query string; an empty value is left out, so a cleared filter never reaches the server as a real one. */
export function qs(params?: Params): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null && v !== "") out.append(k, String(v));
  const s = out.toString();
  return s ? `?${s}` : "";
}

/** For useServerList: a list endpoint, with fixed parameters if any. */
export const listFetcher = <T, S = unknown>(path: string, extra: Params = {}) =>
  (p: Record<string, string>) => apiFetch<ApiListEnvelope<T, S>>(`${path}${qs({ ...extra, ...p })}`, { skipCache: true });

type Save = { idempotencyKey?: string };
const init = (method: string, body: unknown, { idempotencyKey }: Save) => ({
  method,
  body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
  ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}),
});

export const api = {
  get: <T>(path: string, params?: Params) => apiFetch<ApiEnvelope<T>>(`${path}${qs(params)}`, { skipCache: true }),
  post: <T>(path: string, body: unknown = {}, opts: Save = {}) => apiFetch<ApiEnvelope<T>>(path, init("POST", body, opts)),
  put: <T>(path: string, body: unknown = {}, opts: Save = {}) => apiFetch<ApiEnvelope<T>>(path, init("PUT", body, opts)),
  delete: <T>(path: string) => apiFetch<ApiEnvelope<T>>(path, { method: "DELETE" }),
};
