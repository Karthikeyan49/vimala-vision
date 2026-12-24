import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { Product } from "@/types/mptv/products";
import { type Params, qs } from "./shared";

// ── Products / sales items (req.md §7) ───────────────────────────────────────

export const productApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<Product[]>>(`/admin/products${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<Product>>(`/admin/products/${id}`),
  create: (body: Partial<Product>) =>
    apiFetch<ApiEnvelope<Product>>("/admin/products", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<Product>) =>
    apiFetch<ApiEnvelope<Product>>(`/admin/products/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/products/${id}`, { method: "DELETE" }),
};

/** Atomic lifecycle actions for one grouped row on the unified Items page. */
export const inventoryItemApi = {
  setActive: (body: { kind: "stock" | "asset" | "vehicle"; ids: number[]; active: boolean }) =>
    apiFetch<ApiEnvelope<{ kind: string; ids: number[]; active: boolean }>>(
      "/admin/inventory/items/status",
      { method: "PUT", body: JSON.stringify(body) },
    ),
  remove: (body: { kind: "stock" | "asset" | "vehicle"; ids: number[] }) =>
    apiFetch<ApiEnvelope<null>>("/admin/inventory/items", {
      method: "DELETE", body: JSON.stringify(body),
    }),
};
