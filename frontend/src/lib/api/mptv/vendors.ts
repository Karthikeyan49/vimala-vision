import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { Vendor, VendorDetail } from "@/types/mptv/vendors";
import { type Params, qs } from "./shared";

// ── Vendors (migration 156) ─────────────────────────────────────────────────

export const vendorApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<Vendor[]>>(`/admin/mptv-vendors${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<VendorDetail>>(`/admin/mptv-vendors/${id}`),
  create: (body: Partial<Vendor>) =>
    apiFetch<ApiEnvelope<Vendor>>("/admin/mptv-vendors", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<Vendor>) =>
    apiFetch<ApiEnvelope<Vendor>>(`/admin/mptv-vendors/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/mptv-vendors/${id}`, { method: "DELETE" }),
  /**
   * Record a payment to a vendor, or correct the balance.
   *
   * A payment always REDUCES what is owed, whichever sign is typed — the server
   * takes -abs(). It requires a method, because "what was paid, when and how"
   * is the question the ledger exists to answer.
   */
  addEntry: (
    id: string | number,
    body: {
      kind: "payment" | "adjustment";
      amount: number;
      payment_method?: string;
      reference?: string;
      entry_date?: string;
      notes?: string;
      /** Split a payment across the purchase orders it settles (each capped at outstanding). */
      allocations?: Array<{ purchase_request_id: number; amount: number }>;
    },
  ) =>
    apiFetch<ApiEnvelope<null>>(`/admin/mptv-vendors/${id}/entries`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
