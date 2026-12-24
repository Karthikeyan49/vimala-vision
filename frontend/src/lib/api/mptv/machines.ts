import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  Machine,
  MachineAlerts,
  MachineDetail,
  MachineMaintenanceRecord,
  MachineMovement,
  MachineMovementDetail,
} from "@/types/mptv/machines";
import type { OldStockUnit } from "@/types/mptv/serviceCases";
import { type Params, qs } from "./shared";

// ── Machines / Inventory (req.md §6) ─────────────────────────────────────────

export const machineApi = {
  list:   (params?: Params) => apiFetch<ApiEnvelope<Machine[]>>(`/admin/machines${qs(params)}`),
  get:    (id: string | number) => apiFetch<ApiEnvelope<MachineDetail>>(`/admin/machines/${id}`),
  /** §6.1 expiring + §6.4 overdue maintenance. */
  alerts: (withinDays?: number) =>
    apiFetch<ApiEnvelope<MachineAlerts>>(`/admin/machines/alerts${qs({ within_days: withinDays })}`),
  maintenance: (id: string | number) =>
    apiFetch<ApiEnvelope<MachineMaintenanceRecord[]>>(`/admin/machines/${id}/maintenance`),
  recordMaintenance: (id: string | number, body: {
    maintenance_date?: string | null;
    expiry_date?: string | null;
    maintenance_frequency?: Machine["maintenance_frequency"];
    notes?: string;
  }) => apiFetch<ApiEnvelope<MachineMaintenanceRecord>>(`/admin/machines/${id}/maintenance`, {
    method: "POST", body: JSON.stringify(body),
  }),
  // `awaiting_receipt` marks a unit ordered but not yet received — no serial, an
  // auto-allocated code — as opposed to the real §6.7 inward from the Machines page.
  create: (body: Partial<Machine> & { awaiting_receipt?: boolean }) =>
    apiFetch<ApiEnvelope<Machine>>("/admin/machines", { method: "POST", body: JSON.stringify(body) }),
  /** Add quantity to an existing stock item without creating a purchase. */
  addManualStock: (body: {
    product_id: number;
    quantity: number;
    serial_numbers?: string[];
    notes?: string;
  }) => apiFetch<ApiEnvelope<{
    product_id: number;
    quantity_added: number;
    serialised: boolean;
    unit_ids: number[];
    unit_codes: string[];
  }>>("/admin/machines/manual-stock", { method: "POST", body: JSON.stringify(body) }),
  /** Boxes handed back and held off the shelf — the Stock page's Old stock panel. */
  oldStock: () => apiFetch<ApiEnvelope<OldStockUnit[]>>("/admin/machines/old-stock"),
  /** Which of these serials are already on a unit — the bulk-upload pre-check. */
  checkSerials: (serials: string[]) =>
    apiFetch<ApiEnvelope<{ taken: Array<{ serial_no: string; machine_id: string }> }>>(
      "/admin/machines/serials/check", { method: "POST", body: JSON.stringify({ serials }) },
    ),
  update: (id: string | number, body: Partial<Machine>) =>
    apiFetch<ApiEnvelope<Machine>>(`/admin/machines/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  assignHub: (id: string | number, hubId: number, onlyIfUnassigned = false) =>
    apiFetch<ApiEnvelope<Machine>>(`/admin/machines/${id}/hub`, {
      method: "POST", body: JSON.stringify({ hub_id: hubId, only_if_unassigned: onlyIfUnassigned }),
    }),
  remove: (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/machines/${id}`, { method: "DELETE" }),
};

export const machineMovementApi = {
  list:        (params?: Params) => apiFetch<ApiEnvelope<MachineMovement[]>>(`/admin/machine-movements${qs(params)}`),
  get:         (id: string | number) => apiFetch<ApiEnvelope<MachineMovementDetail>>(`/admin/machine-movements/${id}`),
  /** Machines currently in a technician's hands. */
  outstanding: () => apiFetch<ApiEnvelope<MachineMovement[]>>("/admin/machine-movements/outstanding"),
  create:      (body: Partial<MachineMovement>) =>
    apiFetch<ApiEnvelope<MachineMovement>>("/admin/machine-movements", { method: "POST", body: JSON.stringify(body) }),
  /** Reverses the movement. Only the most recent one for a machine can be undone. */
  remove:      (id: string | number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/machine-movements/${id}`, { method: "DELETE" }),
};
