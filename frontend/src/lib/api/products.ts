import { apiFetch } from "@/lib/api/client";
import type { Product } from "@/types/product";

function qs(p?: Record<string, string>) {
  if (!p || !Object.keys(p).length) return "";
  return "?" + new URLSearchParams(p).toString();
}

/** The item catalogue: set-top boxes, modems, cable and other sales items. */
export const productsApi = {
  list:   (params?: Record<string, string>) => apiFetch<{ data: Product[] }>(`/admin/products${qs(params)}`),
  get:    (id: number)                       => apiFetch<{ data: Product }>(`/admin/products/${id}`),
  create: (body: Partial<Product>)           => apiFetch<{ data: Product }>("/admin/products", { method: "POST", body: JSON.stringify(body) }),
  update: (id: number, body: Partial<Product>) => apiFetch<{ data: Product }>(`/admin/products/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: number)                       => apiFetch<void>(`/admin/products/${id}`, { method: "DELETE" }),
};
