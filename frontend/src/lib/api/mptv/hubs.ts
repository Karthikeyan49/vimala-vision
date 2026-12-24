import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { Hub, HubDetail, HubDistance, HubMapData } from "@/types/mptv/hubs";
import { type Params, qs } from "./shared";

export const hubApi = {
  list:    (params?: Params) => apiFetch<ApiEnvelope<Hub[]>>(`/admin/hubs${qs(params)}`),
  /** §9.4 Hub Map View — hubs with their live counts. */
  map:     () => apiFetch<ApiEnvelope<HubMapData>>("/admin/hubs/map"),
  /** §9.3 — hubs by shortest path from a point. */
  nearest: (lat: number, lng: number) =>
    apiFetch<ApiEnvelope<HubDistance[]>>(`/admin/hubs/nearest${qs({ lat, lng })}`),
  get:     (id: string | number) => apiFetch<ApiEnvelope<HubDetail>>(`/admin/hubs/${id}`),
  create:  (body: Partial<Hub>) =>
    apiFetch<ApiEnvelope<Hub>>("/admin/hubs", { method: "POST", body: JSON.stringify(body) }),
  update:  (id: string | number, body: Partial<Hub>) =>
    apiFetch<ApiEnvelope<Hub>>(`/admin/hubs/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove:  (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/hubs/${id}`, { method: "DELETE" }),
};
