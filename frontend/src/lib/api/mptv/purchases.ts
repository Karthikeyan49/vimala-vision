import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { PurchasePaymentPlan, PurchaseRequest, PurchaseRequestDetail } from "@/types/mptv/purchases";
import { type Params, qs } from "./shared";

// ── Purchase requests (req.md §6.8) ──────────────────────────────────────────

export const purchaseRequestApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<PurchaseRequest[]>>(`/admin/mptv-purchase-requests${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<PurchaseRequestDetail>>(`/admin/mptv-purchase-requests/${id}`),
  create: (body: Record<string, unknown>) =>
    apiFetch<ApiEnvelope<PurchaseRequestDetail>>("/admin/mptv-purchase-requests", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (id: string | number, body: Record<string, unknown>) =>
    apiFetch<ApiEnvelope<PurchaseRequestDetail>>(`/admin/mptv-purchase-requests/${id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  /**
   * The REQUEST side's moves only: draft → submitted, and back to draft
   * (withdraw, or reopen after it was sent back). Confirming, sending back and
   * cancelling are purchaseOrderApi (migration 207).
   */
  setStatus: (id: string | number, status: string) =>
    apiFetch<ApiEnvelope<PurchaseRequestDetail>>(`/admin/mptv-purchase-requests/${id}/status`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/mptv-purchase-requests/${id}`, { method: "DELETE" }),

  /**
   * The agreed payment schedule — "40% advance, 40% on delivery, 20% after".
   *
   * Payments are made against an ORDER, so these go to the purchase-order
   * routes and answer to the Purchase Orders grant (migration 207).
   *
   * The plan only. Settling a phase writes the real payment into the vendor
   * ledger, so the vendor balance keeps moving through the one path it always
   * has and a phase can never show as paid without an entry behind it.
   * Every call returns the whole plan back, so the caller never has to refetch.
   */
  addPhase: (id: string | number, body: {
    label: string;
    amount: number;
    due_date?: string;
    payment_method?: string;
    notes?: string;
  }) =>
    apiFetch<ApiEnvelope<PurchasePaymentPlan>>(`/admin/mptv-purchase-orders/${id}/payment-phases`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  settlePhase: (id: string | number, phaseId: string | number, body: {
    /** Defaults to the phase's planned amount. */
    amount?: number;
    payment_method?: string;
    reference?: string;
    paid_on?: string;
  }) =>
    apiFetch<ApiEnvelope<PurchasePaymentPlan>>(
      `/admin/mptv-purchase-orders/${id}/payment-phases/${phaseId}/settle`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  removePhase: (id: string | number, phaseId: string | number) =>
    apiFetch<ApiEnvelope<PurchasePaymentPlan>>(
      `/admin/mptv-purchase-orders/${id}/payment-phases/${phaseId}`,
      { method: "DELETE" },
    ),

  /**
   * Record one payment straight against this purchase — no schedule. Capped at
   * what is still outstanding on the order. Writes the same vendor-ledger
   * payment a settled phase would, linked to the PR, and returns the plan back
   * so the card's Paid/Remaining move without a refetch.
   */
  recordPayment: (id: string | number, body: {
    amount: number;
    payment_method: string;
    reference?: string;
    paid_on?: string;
  }) =>
    apiFetch<ApiEnvelope<PurchasePaymentPlan>>(`/admin/mptv-purchase-orders/${id}/pay`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
};

/** The API prefix for a purchase at one stage or the other (migration 207). */
export const purchaseBase = (stage: "request" | "order") =>
  stage === "order" ? "/admin/mptv-purchase-orders" : "/admin/mptv-purchase-requests";

/**
 * Purchase ORDERS (migration 207) — the same records as purchaseRequestApi, at
 * the stage after a request is confirmed, under their own grant.
 */
export const purchaseOrderApi = {
  /** Confirmed orders; `{ queue: "to_confirm" }` lists the requests waiting instead. */
  list:   (params?: Params) => apiFetch<ApiEnvelope<PurchaseRequest[]>>(`/admin/mptv-purchase-orders${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<PurchaseRequestDetail>>(`/admin/mptv-purchase-orders/${id}`),
  /** A purchaser placing an order directly — born confirmed, with its PO number. */
  create: (body: Record<string, unknown>) =>
    apiFetch<ApiEnvelope<PurchaseRequestDetail>>("/admin/mptv-purchase-orders", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (id: string | number, body: Record<string, unknown>) =>
    apiFetch<ApiEnvelope<PurchaseRequestDetail>>(`/admin/mptv-purchase-orders/${id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  /** Turn a submitted request into an order; the body carries any edits made while reviewing it. */
  confirm: (id: string | number, body: Record<string, unknown>) =>
    apiFetch<ApiEnvelope<PurchaseRequestDetail>>(`/admin/mptv-purchase-orders/${id}/confirm`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** Send a submitted request back, or cancel an order nothing has arrived or been paid against. */
  reject: (id: string | number, reason: string) =>
    apiFetch<ApiEnvelope<PurchaseRequestDetail>>(`/admin/mptv-purchase-orders/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  /** Record that the order went to the vendor. */
  send: (id: string | number) =>
    apiFetch<ApiEnvelope<PurchaseRequestDetail>>(`/admin/mptv-purchase-orders/${id}/send`, {
      method: "POST",
      body: "{}",
    }),
};
