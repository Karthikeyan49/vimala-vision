import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { GoodsReceipt, GoodsReceiptDetail, GoodsReceiptDraftLine } from "@/types/mptv/goodsReceipts";
import { type Params, qs } from "./shared";

// ── Goods receipts — one document per delivery (migration 141) ──────────────
//
// The path carries the mptv- prefix because the template already owns
// /admin/goods-receipts against its own purchase-order tables.

export const goodsReceiptApi = {
  list: (params?: Params) => apiFetch<ApiEnvelope<GoodsReceipt[]>>(`/admin/mptv-goods-receipts${qs(params)}`),
  get:  (id: string | number) => apiFetch<ApiEnvelope<GoodsReceiptDetail>>(`/admin/mptv-goods-receipts/${id}`),
  /** Records one delivery. Lines left at zero are simply not sent. */
  create: (body: {
    purchase_request_id: number;
    received_on: string;
    /** The supplier's bill / invoice number that came with this delivery (207). */
    supplier_bill_no?: string;
    notes?: string;
    lines: GoodsReceiptDraftLine[];
  }) => apiFetch<ApiEnvelope<GoodsReceiptDetail>>("/admin/mptv-goods-receipts", {
    method: "POST",
    body: JSON.stringify(body),
  }),
  /** Undoes a receipt booked in by mistake. Refused once the goods have moved. */
  void: (id: string | number, reason?: string) =>
    apiFetch<ApiEnvelope<{ id: number; status: string; purchase_status: string }>>(
      `/admin/mptv-goods-receipts/${id}/void`,
      { method: "POST", body: JSON.stringify({ reason: reason ?? "" }) },
    ),
};
