import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  Recharge,
  RechargeFollowUp,
  RechargePlan,
  RechargeSummaryRow,
  WalletState,
  WalletTransaction,
} from "@/types/mptv/recharges";
import { type Params, qs } from "./shared";

// ── Recharge (req.md §8) ─────────────────────────────────────────────────────

export const rechargeApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<Recharge[]>>(`/admin/recharges${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<Recharge>>(`/admin/recharges/${id}`),
  /** §8.2 — who has recharged this period and who has not. */
  followUp: (period?: string) =>
    apiFetch<ApiEnvelope<RechargeFollowUp>>(`/admin/recharges/follow-up${qs({ period })}`),
  summary: (months?: number) =>
    apiFetch<ApiEnvelope<RechargeSummaryRow[]>>(`/admin/recharges/summary${qs({ months })}`),
  create: (body: Partial<Recharge>) =>
    apiFetch<ApiEnvelope<Recharge>>("/admin/recharges", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<Recharge>) =>
    apiFetch<ApiEnvelope<Recharge>>(`/admin/recharges/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/recharges/${id}`, { method: "DELETE" }),
};

/** Recharge plans — the name + amount a customer subscribes to. */
export const rechargePlanApi = {
  list:   (activeOnly = false) =>
    apiFetch<ApiEnvelope<RechargePlan[]>>(`/admin/recharge-plans${activeOnly ? "?active_only=1" : ""}`),
  create: (body: { name: string; amount: number }) =>
    apiFetch<ApiEnvelope<RechargePlan>>("/admin/recharge-plans", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<{ name: string; amount: number; is_active: boolean }>) =>
    apiFetch<ApiEnvelope<RechargePlan>>(`/admin/recharge-plans/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/recharge-plans/${id}`, { method: "DELETE" }),
};

/** The single company wallet — funds recharges. */
export const walletApi = {
  get: () => apiFetch<ApiEnvelope<WalletState>>("/admin/wallet"),
  topup: (body: { amount: number; notes?: string; reference?: string }) =>
    apiFetch<ApiEnvelope<WalletState>>("/admin/wallet/topup", { method: "POST", body: JSON.stringify(body) }),
  transactions: (limit = 200) =>
    apiFetch<ApiEnvelope<WalletTransaction[]>>(`/admin/wallet/transactions?limit=${limit}`),
};
