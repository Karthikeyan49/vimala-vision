import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { OutstandingStockRow, StockIssue } from "@/types/mptv/stockIssues";
import { type Params, qs } from "./shared";

// ── v2 §7.3 — Stock issues and returns ──────────────────────────────────────

export const stockIssueApi = {
  list: (params?: Params) => apiFetch<ApiEnvelope<StockIssue[]>>(`/admin/stock-issues${qs(params)}`),
  get:  (id: string | number) => apiFetch<ApiEnvelope<StockIssue>>(`/admin/stock-issues/${id}`),
  outstanding: (params?: Params) =>
    apiFetch<ApiEnvelope<OutstandingStockRow[]>>(`/admin/stock-issues/outstanding${qs(params)}`),
  create: (body: {
    product_id: number; employee_id: number; qty_issued: number;
    ticket_id?: number; uom?: string; notes?: string;
  }) => apiFetch<ApiEnvelope<StockIssue>>("/admin/stock-issues", { method: "POST", body: JSON.stringify(body) }),
  /** Both quantities ADD to what is already recorded — see the controller. */
  returnStock: (id: string | number, body: { qty_returned?: number; qty_consumed?: number; notes?: string }) =>
    apiFetch<ApiEnvelope<StockIssue>>(`/admin/stock-issues/${id}/return`, { method: "POST", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/stock-issues/${id}`, { method: "DELETE" }),
};

// Asset purchases are no longer entered anywhere: a purchase is a purchase
// request now, carrying the same bill columns plus lines and the §6.8 flow.
// The bills already recorded are years of real spend, so the table, its
// endpoint and its Reports dataset all stay — this client just has nothing
// left that calls them.
