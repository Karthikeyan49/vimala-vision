import type { MachineStatus } from "./common";

// ── Returns & Service (migration 204) ───────────────────────────────────────

export type ServiceCaseStatus  = "received" | "at_service" | "serviced" | "closed";
export type ServiceCaseOutcome = "delivered" | "restocked" | "old_stock" | "scrapped";
export type ServiceResult      = "repaired" | "replaced" | "not_repairable";
export type ServiceStep = "received" | "sent" | "back" | "replacement" | ServiceCaseOutcome;

/** A returned unit's case — one per return, from received to where it ends up. */
export interface ServiceCase {
  id: number;
  case_code: string;
  unit_id: number;
  unit_code: string | null;
  unit_status: MachineStatus | null;
  unit_class: string | null;
  unit_serial: string | null;
  item_name: string;
  /** `return` from a customer/operator, or `old_stock` off our own shelf. */
  source: "return" | "old_stock";
  party_type: "customer" | "operator" | null;
  customer_id: number | null;
  operator_id: number | null;
  party_name: string | null;
  party_code: string | null;
  sale_id: number | null;
  sale_code: string | null;
  problem: string | null;
  status: ServiceCaseStatus;
  outcome: ServiceCaseOutcome | null;
  service_centre: string;
  vendor_id: number | null;
  /** The serial the customer/operator had been given. */
  issued_serial: string | null;
  /** The serial noted at the latest turn — what the next turn is checked against. */
  current_serial: string | null;
  /** Any turn noted a different serial from the one expected. */
  serial_mismatch: boolean;
  replacement_unit_id: number | null;
  replacement_code: string | null;
  replacement_serial: string | null;
  received_on: string;
  sent_on: string | null;
  back_on: string | null;
  closed_on: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ServiceCaseEvent {
  id: number;
  step: ServiceStep;
  event_date: string;
  unit_id: number;
  unit_code: string | null;
  expected_serial: string | null;
  serial_no: string | null;
  /** true same box, false a different serial was noted, null not compared. */
  serial_matched: boolean | null;
  service_centre: string;
  result: ServiceResult | null;
  notes: string | null;
  recorded_by: string | null;
  created_at: string;
}

export interface ServiceCaseDetail extends ServiceCase {
  events: ServiceCaseEvent[];
}

/** Who has a unit now, as the server works it out. */
export interface UnitHolder {
  party_type: "customer" | "operator";
  customer_id: number | null;
  operator_id: number | null;
  party_name: string | null;
  sale_id: number | null;
  sale_code: string | null;
  via: "sale" | "box_adjustment" | "service_replacement";
}

/** A unit out with somebody, as offered on the return form. */
export interface ReturnableUnit {
  id: number;
  machine_id: string;
  item_name: string;
  serial_no: string | null;
  mac_address: string;
  status: MachineStatus;
  holder: UnitHolder | null;
}

/** One serial check at a turn: ticked "same", or the serial typed off the box. */
export interface SerialCheckPayload {
  serial_matches: boolean;
  serial_no?: string;
}

/** A box held in Old stock and where it came from. */
export interface OldStockUnit {
  id: number;
  machine_id: string;
  item_name: string;
  serial_no: string | null;
  mac_address: string;
  inventory_class: string;
  returned_on: string | null;
  returned_by_type: "customer" | "operator" | null;
  returned_by_id: number | null;
  returned_by: string | null;
  returned_by_code: string | null;
  source: "box_adjustment" | "service" | "other";
  reference: string | null;
  case_id: number | null;
  notes: string | null;
}
