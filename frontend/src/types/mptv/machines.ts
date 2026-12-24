import type {
  InventoryClass,
  MachineStatus,
  MaintenanceFrequency,
  MovementDirection,
  TicketPriority,
  TicketStatus,
} from "./common";

// ── Machine / Inventory (req.md §6) ──────────────────────────────────────────

export interface Machine {
  id: number;
  machine_id: string;
  /**
   * The ITEM this unit is one of — ITM-0002 — shared by every sibling.
   *
   * Migration 183. Empty string on a server that has not run it, which is why
   * the Items page falls back to the per-unit code.
   */
  item_code?: string;

  /**
   * Who this unit was sold to — only when the list was asked with
   * `with_sale=1`, and null on such a list when it has not been sold.
   *
   * ABSENT, rather than null, on every other list: "nobody asked" and "never
   * sold" are different answers, and a page that could not tell them apart
   * would report a whole shelf as unsold.
   */
  sold_to?: UnitSale | null;

  /** §6.7 — compulsory on inward entry. */
  make: string;
  /** §6.7 — compulsory on inward entry. */
  serial_no: string;
  model: string;
  category: string | null;
  customer_id: number | null;
  customer_name: string | null;
  hub_id: number;
  hub_name: string | null;
  location_name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_m: number;
  installed_date: string | null;
  warranty_expiry: string | null;
  /**
   * The warranty as sold, in months (migration 158). `warranty_expiry` is
   * derived from it and stays editable — a vendor who counts from the invoice
   * rather than the install is common enough that the date has to win.
   */
  warranty_months: number | null;
  expiry_date: string | null;
  maintenance_required: boolean;
  /** v2 §6.3 — the interval, so the due date can always be recomputed. */
  maintenance_frequency: MaintenanceFrequency;
  /** v2 §6.10 — Assets / Stocks / Spares. */
  inventory_class: InventoryClass;
  /** Migration 146. Empty when the migration has not run yet. */
  brand: string;
  /** The variant within a type — only Transmitter uses it today. */
  item_subtype: string;
  /** When the unit came on. Not `purchased_on` (bought) or `inwarded_at`
   *  (reached the store): a unit can be bought in March and put on in May. */
  on_date: string | null;
  /** ONT only — what support asks for first. Stored upper-case, colon-separated. */
  mac_address: string;
  /** Migration 170 — what the desk calls it; blank falls back to make + model. */
  name?: string;
  /** Migration 170 — the unit it is bought in: nos, set, box. */
  unit?: string;
  /** Migration 168 — indicative cost per unit. 0 means nobody has recorded one. */
  unit_price?: number;
  /** Migration 160 — printed on a tax invoice when this unit is sold. */
  hsn_code: string;
  /** Per cent. `null` means unset and the tenant default answers; 0 is nil-rated. */
  gst_rate: number | null;
  /** Migration 187 — what this unit cost to buy (the sell figure is `unit_price`). 0 = unrecorded. */
  buy_price?: number;
  /** Migration 187 — the GST the supplier charged. `null` = tenant default; 0 = nil-rated. */
  buy_gst_rate?: number | null;
  /** v2 §6.6 — ONT, EDL, battery, transformer… beyond `category`. */
  item_type: string;
  last_maintenance_date: string | null;
  next_maintenance_date: string | null;
  purchase_request_id: number | null;
  /** The delivery that brought this unit in (migration 141). */
  goods_receipt_id?: number | null;
  /**
   * When the operational inward was completed — where it is, who has it, when
   * it is next serviced. Null means it was bought and is waiting to be placed.
   */
  inwarded_at?: string | null;
  status: MachineStatus;
  notes: string | null;
  created_at: string;
  updated_at?: string | null;
}

/**
 * The sale a unit left on, or null while it is still ours.
 *
 * A sale names either an operator or a customer, never both (migration 174),
 * so the buyer arrives as one party rather than two fields to choose between.
 */
export interface UnitSale {
  sale_id: number;
  sale_code: string;
  sold_on: string | null;
  payment_mode: string;
  party_type: "customer" | "operator";
  party_id: number;
  party_name: string;
}

export interface MachineDetail extends Machine {
  /** Null while the unit is still on the books; set once it has been sold. */
  sold_to: UnitSale | null;
  movements: MachineMovement[];
  /**
   * The unit's whole life on one timeline — received, sold, swapped back into
   * stock, re-issued as a replacement, taken out on a job. Derived server-side
   * from the tables that own each event; the detail page merges it with the
   * technician `movements` ledger.
   */
  history?: MachineHistoryEvent[];
  tickets: Array<{
    id: number; ticket_number: string; title: string;
    status: TicketStatus; priority: TicketPriority; created_at: string;
  }>;
}

/** One maintenance/expiry marking from migration 188. */
export interface MachineMaintenanceRecord {
  id: number;
  machine_id: number;
  maintenance_recorded: boolean;
  expiry_recorded: boolean;
  maintenance_date: string | null;
  expiry_date: string | null;
  next_maintenance_date: string | null;
  maintenance_frequency: MaintenanceFrequency;
  notes: string | null;
  created_by: number | null;
  created_at: string;
}

export interface MachineHistoryEvent {
  at: string;
  /** Precise operation time used for ordering when `at` is only a business date. */
  sort_at?: string;
  kind: "received" | "sold" | "issued_replacement" | "returned" | "returned_repair" | "consumed" | string;
  title: string;
  detail: string | null;
}

export interface MachineAlerts {
  within_days: number;
  expiring: Array<{
    id: number; machine_id: string; make: string; serial_no: string; model: string;
    category: string | null; expiry_date: string; status: MachineStatus;
    customer_name: string | null; days_to_expiry: number;
  }>;
  maintenance_due: Array<{
    id: number; machine_id: string; make: string; serial_no: string; model: string;
    category: string | null; last_maintenance_date: string | null;
    next_maintenance_date: string | null; status: MachineStatus;
    customer_name: string | null; days_overdue: number | null;
  }>;
  expiring_count: number;
  maintenance_due_count: number;
}

export interface MachineMovement {
  id: number;
  machine_id: number;
  machine_code: string | null;
  make: string | null;
  serial_no: string | null;
  model: string | null;
  direction: MovementDirection;
  employee_id: number;
  employee_name: string | null;
  ticket_id: number | null;
  ticket_number: string | null;
  purpose: string;
  moved_at: string;
  notes: string | null;
  created_at: string;
  /** Only on /outstanding. */
  hours_out?: number;
  /** Only meaningful on an `out` row — has this unit come back yet. */
  still_out?: boolean;
  /**
   * True when this row is the machine's most recent movement, and so the only
   * one that may be reversed. Decided by the server: with the ledger paged and
   * sortable, the page cannot work it out from the rows it happens to hold.
   */
  is_latest?: boolean;
  /** v2 §6.5 — make/serial as read off the unit at this movement. */
  verified_make: string;
  verified_serial_no: string;
  /** false when what came back did not match the machine record. */
  serial_matched: boolean;
  /**
   * v2 §6.5 — on an `in` row, does the unit read the same as it did on the way
   * out. Tri-state: null means the question could not be asked, because one end
   * of the trip recorded nothing. Distinct from `serial_matched`, which
   * compares against the machine record rather than against the same trip.
   */
  return_matched?: boolean | null;
}
// ── Product (sales items, req.md §7) ─────────────────────────────────────────

/**
 * GET /admin/machine-movements/{id} — one movement plus the ones either side.
 *
 * An `out` on its own says nothing useful; whether an `in` followed it is the
 * whole question, so the endpoint answers it rather than making the page fetch
 * the ledger and work it out.
 */
export interface MachineMovementDetail extends MachineMovement {
  previous: MachineMovement | null;
  next: MachineMovement | null;
  still_out: boolean;
}
