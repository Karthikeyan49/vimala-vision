export { api } from "@/lib/api/admin";

/** `{ from: "2026-10-01", location_ids: "1,2" }` → "?from=2026-10-01&location_ids=1%2C2" (empty values dropped). */
export function qsFrom(filters: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}
