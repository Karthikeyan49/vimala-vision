import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  Vehicle,
  VehicleDetail,
  VehicleMaintenance,
  VehicleMovement,
  VehicleServiceType,
} from "@/types/mptv/vehicles";
import { type Params, qs } from "./shared";

// ── v2 §3.5 — Vehicles ───────────────────────────────────────────────────────

export const vehicleApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<Vehicle[]>>(`/admin/vehicles${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<VehicleDetail>>(`/admin/vehicles/${id}`),
  // `awaiting_receipt` marks a vehicle ordered but not yet received — no
  // registration, an auto-allocated code, status on_order.
  create: (body: Partial<Vehicle> & { awaiting_receipt?: boolean }) =>
    apiFetch<ApiEnvelope<Vehicle>>("/admin/vehicles", { method: "POST", body: JSON.stringify(body) }),
  update: (id: string | number, body: Partial<Vehicle>) =>
    apiFetch<ApiEnvelope<Vehicle>>(`/admin/vehicles/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  recordInsurance: (id: string | number, body: {
    insurance_provider?: string; insurance_company?: string; insurance_policy_no?: string; insurance_expiry: string;
  }) => apiFetch<ApiEnvelope<Vehicle>>(`/admin/vehicles/${id}/insurance`, { method: "POST", body: JSON.stringify(body) }),
  recordFitness: (id: string | number, body: { fitness_expiry: string }) =>
    apiFetch<ApiEnvelope<Vehicle>>(`/admin/vehicles/${id}/fitness`, { method: "POST", body: JSON.stringify(body) }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/vehicles/${id}`, { method: "DELETE" }),

  movements: (params?: Params) =>
    apiFetch<ApiEnvelope<VehicleMovement[]>>(`/admin/vehicles/movements${qs(params)}`),
  takeOut: (body: {
    vehicle_id: number; employee_id: number; ticket_id?: number;
    purpose?: string; destination?: string; odometer_start?: number; notes?: string;
  }) => apiFetch<ApiEnvelope<VehicleMovement>>("/admin/vehicles/movements", { method: "POST", body: JSON.stringify(body) }),
  bringBack: (id: string | number, body: { odometer_end?: number; notes?: string }) =>
    apiFetch<ApiEnvelope<VehicleMovement>>(`/admin/vehicles/movements/${id}/return`, { method: "POST", body: JSON.stringify(body) }),

  /** Every service this vehicle has had. Newest first from the server. */
  maintenance: (id: string | number) =>
    apiFetch<ApiEnvelope<VehicleMaintenance[]>>(`/admin/vehicles/${id}/maintenance`),
  /**
   * Record a service. The server files the visit AND moves the schedule on in
   * one transaction, so whatever is showing `next_maintenance_date` — the due
   * badge on the list, the dates on the record — is stale until it is reloaded.
   */
  addMaintenance: (id: string | number, body: {
    service_date: string; service_type?: VehicleServiceType;
    odometer?: number; garage?: string; cost?: number; notes?: string;
  }) => apiFetch<ApiEnvelope<VehicleMaintenance>>(`/admin/vehicles/${id}/maintenance`, { method: "POST", body: JSON.stringify(body) }),
};
