import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  CustomerDueRow,
  CustomerLedger,
  LedgerEntryPayload,
  Sale,
  SalePayload,
  SalePaymentInput,
} from "@/types/mptv/sales";
import { type Params, qs } from "./shared";

// ── Sales, and what a customer owes (migrations 147 and 148) ────────────────

export const saleApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<Sale[]>>(`/admin/mptv-sales${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}`),
  create: (body: SalePayload) =>
    apiFetch<ApiEnvelope<Sale>>("/admin/mptv-sales", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: SalePayload) =>
    apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  /** Money taken against a sale after the fact. */
  addPayment: (id: string | number, body: SalePaymentInput) =>
    apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}/payments`, {
      method: "POST", body: JSON.stringify(body),
    }),
  /** Reverses a mis-keyed payment; the ledger keeps both halves. */
  removePayment: (id: string | number, paymentId: string | number) =>
    apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}/payments/${paymentId}`, { method: "DELETE" }),
  /** A sale is never deleted — it is voided, with a reason, and reversed. */
  void:   (id: string | number, reason: string) =>
    apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}/void`, {
      method: "POST", body: JSON.stringify({ void_reason: reason }),
    }),

  // ── The sales-order pipeline: draft -> confirmed -> invoiced -> closed ──────
  /** Confirm a draft order — this is where stock leaves and the ledger posts. */
  confirm: (id: string | number) =>
    apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}/confirm`, { method: "POST" }),
  /** Raise the invoice, choosing a tax invoice or a plain bill. */
  invoice: (id: string | number, kind: "tax" | "normal") =>
    apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}/invoice`, {
      method: "POST", body: JSON.stringify({ kind }),
    }),
  /** Close an invoiced order — the end of the line. */
  close: (id: string | number) =>
    apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}/close`, { method: "POST" }),
  /**
   * Step the order back one stage.
   *
   * closed -> invoiced -> confirmed -> draft. The last of those puts the units
   * back on the shelf and reverses the amount owed, so Stock, Assets and the
   * customer's dues all need refreshing after it — see the publishDataChange on
   * the caller.
   */
  revert: (id: string | number) =>
    apiFetch<ApiEnvelope<Sale>>(`/admin/mptv-sales/${id}/revert`, { method: "POST" }),
};

// The server paths keep their old name; every account on them is a customer's.
export const customerDuesApi = {
  list: (params?: Params) => apiFetch<ApiEnvelope<CustomerDueRow[]>>(`/admin/operator-dues${qs(params)}`),
  get:  (id: string | number) =>
    apiFetch<ApiEnvelope<CustomerLedger>>(`/admin/operator-dues/${id}${qs({ party: "customer" })}`),
  /** Only a settlement or an adjustment. Sales post their own. */
  addEntry: (id: string | number, body: LedgerEntryPayload) =>
    apiFetch<ApiEnvelope<CustomerLedger>>(`/admin/operator-dues/${id}/entries${qs({ party: "customer" })}`, {
      method: "POST", body: JSON.stringify(body),
    }),
};
