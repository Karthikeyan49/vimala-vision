import type { ActiveStatus, MachineStatus } from "./common";
import type { BoxReplacement } from "./sales";

// ── Operator (req.md §1) ─────────────────────────────────────────────────────

/** One provider's share of an operator's internet lines. */
export interface OperatorInternetCount {
  provider: string;
  count: number;
}

export interface Operator {
  id: number;
  operator_code: string;
  name: string;
  /*
   * What they hold and what has been done for them.
   *
   * Present on a LIST row, absent on a single record — `show()` answers these
   * with the rows themselves (units held, the ticket stats) rather than a
   * count. Optional and nullable so a caller cannot mistake "not fetched" for
   * "none": an export printing a confident 0 for a number it never asked for
   * is worse than printing a blank.
   */
  /** The hub's district, from the join — not the operator's own `district`. */
  hub_district?: string | null;
  /** On the record and never formatted until now, so nothing could show them. */
  olt_count?: number | null;
  pon_amount?: number | null;
  boxes_held?: number | null;
  box_adjustments?: number | null;
  service_calls?: number | null;
  service_calls_open?: number | null;
  last_service_call?: string | null;
  contact_person: string | null;
  phone: string;
  email: string | null;
  /** TCCL ID NO — the client's own operator ID, filled on every sheet row. */
  code: string;
  area: string;
  hub_id: number;
  hub_name: string | null;
  latitude: number;
  longitude: number;
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
  /**
   * `draft` is an operator somebody started and could not finish — see
   * AdminOperatorController::DRAFT. It is deliberately NOT part of
   * ActiveStatus: a draft is not one of the two states an operator toggles
   * between, and every picker asks for `status=active`, so widening the
   * shared alias would have quietly let drafts into all of them.
   */
  status: ActiveStatus | "draft";
  notes: string | null;
  created_at: string;
  updated_at?: string | null;

  // ── Operator sheet fields (migration 125) ─────────────────────────────────
  /** The operator's ID on each of the other networks they also carry. */
  tcoa_id: string;
  tic_id: string;
  railwire_id: string;
  bsnl_id: string;
  network_name: string;
  /** Full 12 digits. Rendered masked everywhere except the detail page. */
  aadhaar_no: string;
  pan_no: string;
  /** Migration 160. Blank means unregistered, which is a valid B2C sale. */
  gstin: string;
  date_of_birth: string | null;
  blood_group: string;
  /** Sits below district in the Tamil Nadu hierarchy. */
  taluk: string;
  /** employees.id of the staff member servicing them. 0 = unassigned. */
  service_incharge_id: number;
  service_incharge_name: string | null;
  /** The size of the operator's own network — descriptive, never billed (§8.1). */
  stb_count: number;
  /** Migration 153 — asked for alongside stb_count as its own figure. */
  setup_box_count: number;
  /** The sum of `internet_breakdown`, stored on the row for the reports. */
  internet_count: number;
  /**
   * How many connections are running, and how many have been switched off —
   * migration 162. Typed by the desk, like `stb_count`.
   *
   * NOT `activation_date` / `deactivation_date`, which are the days this
   * operator went on and off. The detail page used to print those two dates
   * under "Internet connections" labelled "Activated" and "Deactivated", which
   * read as counts sitting beside the Total. These are the counts.
   */
  activated_count: number;
  deactivated_count: number;
  /**
   * Internet lines per provider — migration 153.
   *
   * `null` on list reads, where it is not fetched: absent, not empty. A page
   * must not draw "none on any provider" from a figure nobody asked for.
   */
  internet_breakdown: OperatorInternetCount[] | null;
  /** Whatever sits against RailWire in the breakdown. Derived server-side. */
  railwire_count: number;
  // pon_amount is gone from the operator record. The column survives and the
  // operators report still reads it, so historical figures are not lost — it
  // is simply no longer part of what an operator is.

  /** Which internet line they carry — TIC, RailWire, BSNL, or one added since. */
  line_provider: string;
  /**
   * What happened, as opposed to `status`, which is the switch somebody flips.
   * The two are independent: an operator suspended today keeps the date they
   * were originally activated.
   */
  activation_date: string | null;
  deactivation_date: string | null;
  /** When they are next due a service visit. */
  service_date: string | null;
}

/**
 * Nothing points at an operator any more: migration 116 severed customers and
 * tickets, migration 128 removed operator recharge. The detail response is the
 * record itself.
 */
/** What an operator is holding, and what has been done for them. */
export interface OperatorHeldUnit {
  id: number;
  machine_id: string;
  name: string;
  make: string;
  item_type: string;
  model: string;
  serial_no: string;
  mac_address: string;
  status: MachineStatus;
  warranty_expiry: string | null;
  sale_code: string | null;
  sold_on: string | null;
}

export interface OperatorServiceStats {
  total: number;
  resolved: number;
  open: number;
  last_raised: string | null;
}

export interface OperatorDetail extends Operator {
  /** Numbered units currently with them, traced through the sale that put them there. */
  units: OperatorHeldUnit[];
  /** Their rows out of the box-adjustment register. */
  replacements: BoxReplacement[];
  service_stats: OperatorServiceStats;
}
