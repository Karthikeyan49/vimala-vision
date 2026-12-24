import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { InventoryDashboard } from "@/types/mptv/inventoryDashboard";
import { type Params, qs } from "./shared";

// ── Inventory dashboard ─────────────────────────────────────────────────────

export const inventoryDashboardApi = {
  /** `stale_hours` decides what counts as "out too long" — default 48. */
  get: (params?: Params) =>
    apiFetch<ApiEnvelope<InventoryDashboard>>(`/admin/inventory/dashboard${qs(params)}`),
};
