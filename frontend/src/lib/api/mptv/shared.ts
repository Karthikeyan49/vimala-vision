/**
 * apiFetch takes RequestInit — there is no { params } key. Query strings are
 * built here. Empty and undefined values are dropped so a cleared filter does
 * not send `?status=`, which the PHP side would treat as a real filter.
 */
export function qs(params?: Record<string, string | number | undefined | null>): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.append(key, String(value));
  }
  const str = search.toString();
  return str ? `?${str}` : "";
}

export type Params = Record<string, string | number | undefined | null>;
