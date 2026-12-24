import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { TrunkLink, TrunkLinkDetail } from "@/types/mptv/trunkLinks";
import { type Params, qs } from "./shared";

// ── Hubs (req.md §9) ─────────────────────────────────────────────────────────

/**
 * Trunk links — the named fibre runs between hubs (migration 166).
 *
 * The ticket form reads this list to offer one name instead of two hub
 * dropdowns; the master itself is maintained under CRM.
 */
export const trunkLinkApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<TrunkLink[]>>(`/admin/mptv-trunk-links${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<TrunkLinkDetail>>(`/admin/mptv-trunk-links/${id}`),
  create: (body: Partial<TrunkLink>) =>
    apiFetch<ApiEnvelope<TrunkLink>>("/admin/mptv-trunk-links", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<TrunkLink>) =>
    apiFetch<ApiEnvelope<TrunkLink>>(`/admin/mptv-trunk-links/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/mptv-trunk-links/${id}`, { method: "DELETE" }),
};

/** The values the Area and Taluk filters can offer, taken from the column. */
/** The fibre types actually on file, for the Trunk Links filter. */
export const trunkLinkFacets = () =>
  apiFetch<ApiEnvelope<{ fibre_types: string[] }>>("/admin/mptv-trunk-links/facets");
