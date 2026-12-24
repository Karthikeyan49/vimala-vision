import type { MaintenanceFrequency, VehicleStatus, VehicleType } from "./common";
import type { OperatorDocuments } from "./documents";

// ── v2 §3.5 — Vehicles ───────────────────────────────────────────────────────

export interface Vehicle {
  id: number;
  vehicle_code: string;
  /**
   * The ITEM this unit is one of — ITM-0002 — shared by every sibling.
   *
   * Migration 183. Empty string on a server that has not run it, which is why
   * the Items page falls back to the per-unit code.
   */
  item_code?: string;

  registration: string;
  make: string;
  model: string;
  vehicle_type: VehicleType;
  hub_id: number;
  hub_name: string | null;
  status: VehicleStatus;
  notes: string | null;
  /** Migration 142 — the same schedule machines have, on the same scale. */
  maintenance_required?: boolean;
  maintenance_frequency?: MaintenanceFrequency;
  last_maintenance_date?: string | null;
  /** last + the frequency. Stamped by the server, never typed. */
  next_maintenance_date?: string | null;
  /** The purchase it came in against, and the day it arrived. */
  purchase_request_id?: number | null;
  purchased_on?: string | null;
  /** When somebody completed its operational set-up. Null = bought, not yet set up. */
  inwarded_at?: string | null;
  /** Migration 168 — price and tax, the same two questions the other kinds answer. */
  unit_price?: number;
  hsn_code?: string;
  /** Per cent. `null` means unset and the tenant default answers; 0 is nil-rated. */
  gst_rate?: number | null;
  /** Migration 161 — the papers, and the dates that make them matter. */
  insurance_provider?: string;
  /** Migration 197 — the company the policy is held under. */
  insurance_company?: string;
  insurance_policy_no?: string;
  /** The renewal date. Null means nobody has recorded one, not "no insurance". */
  insurance_expiry?: string | null;
  fitness_expiry?: string | null;
  /** Derived from the open trip — never a stored flag. */
  is_out: boolean;
  driver_name: string | null;
  out_since: string | null;
  created_at: string;
}

export interface VehicleMovement {
  id: number;
  vehicle_id: number;
  registration: string | null;
  vehicle_code: string | null;
  employee_id: number;
  employee_name: string | null;
  ticket_id: number | null;
  ticket_number: string | null;
  purpose: string;
  destination: string;
  taken_at: string;
  returned_at: string | null;
  odometer_start: number | null;
  odometer_end: number | null;
  /** Computed server-side; null until both readings exist. */
  distance_km: number | null;
  is_open: boolean;
  notes: string | null;
}

export interface VehicleDetail extends Vehicle {
  movements: VehicleMovement[];
  /** Summed from the movement odometer readings — never a stored column. */
  usage: VehicleUsage;
  documents: OperatorDocuments;
}

/**
 * How far a vehicle has run, and how much of that is actually measured.
 *
 * `unmeasured_trips` is not a footnote: a fleet where half the trips were
 * logged without odometer readings should say so, rather than reporting half
 * the kilometres as if they were the total.
 */
export interface VehicleUsage {
  trips: number;
  km: number;
  unmeasured_trips: number;
  /** The last odometer reading anybody wrote down. */
  highest_reading: number | null;
  km_30d: number;
  last_taken: string | null;
}

/**
 * What kind of visit it was.
 *
 * `routine` is a service that was due, `repair` is one that was not, and
 * `inspection` is an FC or pollution check — a visit that produces a
 * certificate and no work.
 */
export type VehicleServiceType = "routine" | "repair" | "inspection";

/**
 * One visit to the garage — migration 182.
 *
 * `vehicles.last_maintenance_date` is a single date that the next service
 * overwrites: it says a van was serviced in March and nothing about the two
 * services before it. This is the record; the schedule columns above stay the
 * schedule.
 */
export interface VehicleMaintenance {
  id: number;
  vehicle_id: number;
  service_date: string;
  service_type: VehicleServiceType;
  /** km on the clock at the service. Null means nobody wrote it down — never 0. */
  odometer: number | null;
  garage: string;
  cost: number;
  notes: string | null;
  created_by: number | null;
  created_at: string;
}
