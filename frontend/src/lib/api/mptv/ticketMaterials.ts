import { apiFetch, type ApiInit } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { TicketMaterial, TicketMaterialFeed } from "@/types/mptv/ticketMaterials";

// ── Material used on a job (migration 157) ──────────────────────────────────

export const ticketMaterialApi = {
  /** The lines on one ticket, plus the catalogue the picker offers. */
  list: (ticketId: string | number, init?: ApiInit) =>
    apiFetch<ApiEnvelope<TicketMaterialFeed>>(`/admin/tickets/${ticketId}/materials`, init),
  add: (ticketId: string | number, body: { asset_type?: string; product_id?: number; quantity: number; notes?: string }) =>
    apiFetch<ApiEnvelope<TicketMaterial>>(`/admin/tickets/${ticketId}/materials`, {
      method: "POST", body: JSON.stringify(body),
    }),
  remove: (ticketId: string | number, materialId: number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/tickets/${ticketId}/materials/${materialId}`, { method: "DELETE" }),
  /**
   * The inventory manager's call — the Material Approvals grant (migration
   * 208). This is the call that actually takes the material out of stock.
   */
  approve: (materialId: number) =>
    apiFetch<ApiEnvelope<TicketMaterial>>(`/admin/ticket-materials/${materialId}/approve`, {
      method: "POST", body: "{}",
    }),
  /** Refuse a line, or take back an approval — which puts the stock back. */
  reject: (materialId: number, reason: string) =>
    apiFetch<ApiEnvelope<null>>(`/admin/ticket-materials/${materialId}/reject`, {
      method: "POST", body: JSON.stringify({ reason }),
    }),
  pending: () => apiFetch<ApiEnvelope<TicketMaterial[]>>("/admin/ticket-materials/pending"),
};
