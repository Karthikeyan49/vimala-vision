/**
 * MP TV domain types.
 * Field names mirror exactly what the PHP controllers return — see
 * client-briefs/BRIEF-MPTV.md for where each one comes from in req.md.
 */

export type ActiveStatus    = "active" | "inactive";
export type LineType        = "local_line" | "main_line" | "sub_line" | "internet";
export type ResolutionType  = "remote" | "in_person";
export type TicketStatus    = "open" | "assigned" | "accepted" | "in_progress" | "resolved" | "closed";
export type TicketPriority  = "low" | "medium" | "high" | "urgent";
export type RaisedBy        = "field_technician" | "operator" | "admin";
/**
 * The §5.2/§5.3 roles (migration 129). L1/L2/L3 are stages of the ticket flow,
 * not seniority tiers — L1 raises and cannot diagnose, L2 diagnoses and
 * resolves and cannot raise. `field_technician` is a separate login on /tech.
 */
export type StaffRole =
  | "l1_helpdesk"
  | "l2_technical"
  | "l3_lead"
  | "account_manager"
  | "field_technician"
  | "admin"
  /*
   * …and anything the owner has added (migration 185).
   *
   * `string & {}` rather than plain `string`: it widens the type to accept a
   * custom role key while keeping the six above as autocomplete suggestions,
   * which a bare `string` would collapse. The six are still the only ones the
   * code names — TICKET_ACTIONS and the /tech portal check them literally — so
   * they stay written out. A custom role matches none of those checks and is
   * governed entirely by its module grants, which is the intended behaviour.
   */
  | (string & {});

/** What a role may do to a ticket. Mirrors StaffAccess::TICKET_ACTIONS. */
export type TicketAction =
  | "raise" | "diagnose" | "assign" | "accept" | "resolve" | "close" | "delete" | "escalate" | "note";
/** `on_order` = bought and not yet arrived (migration 142). */
export type MachineStatus   = "on_order" | "in_stock" | "issued" | "active" | "under_repair" | "returned" | "scrapped";
export type MovementDirection = "out" | "in";
export type RechargeStatus  = "pending" | "paid";
export type RechargeMethod  = "cash" | "upi" | "bank" | "cheque" | "other";
export type PurchaseRequestStatus =
  | "draft" | "submitted" | "approved"
  /** Some of the goods have arrived; the request still owes the rest (migration 141). */
  | "partially_received"
  | "rejected" | "purchased";
export type AttendanceStatus = "present" | "absent" | "half_day" | "leave";
// ── v2 additions ─────────────────────────────────────────────────────────────
export type MaintenanceFrequency = "monthly" | "quarterly" | "half_yearly";
export type InventoryClass       = "asset" | "stock" | "spare";
export type VehicleType          = "bike" | "car" | "van" | "truck";
/** `on_order` = bought and not yet arrived (migration 142). */
export type VehicleStatus        = "on_order" | "active" | "in_service" | "retired";
export type PatrolStatus         = "planned" | "in_progress" | "completed" | "cancelled";
export type PatrolCondition      = "ok" | "attention" | "critical";

export const MAINTENANCE_FREQUENCY_LABELS: Record<MaintenanceFrequency, string> = {
  monthly:     "Monthly once",
  quarterly:   "Quarterly once",
  half_yearly: "Every 6 months",
};

export const INVENTORY_CLASS_LABELS: Record<InventoryClass, string> = {
  asset: "Asset",
  stock: "Stock",
  spare: "Spare",
};

/** Every list endpoint returns { success, data } — this is the shape of `data`. */
export interface ApiEnvelope<T> {
  success?: boolean;
  message?: string;
  data: T;
  /**
   * Present only on endpoints that went through the PHP `ListQuery` helper.
   * Optional so the many endpoints that still return everything keep type-checking.
   */
  pagination?: PaginationMeta;
}

/** What `Response::paginated()` sends alongside the rows. */
export interface PaginationMeta {
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
  sort: string;
  dir: SortDir;

  /**
   * Board-wide counts a page header states, which cannot be derived from one
   * page of rows. Only the Tickets list sends these.
   */
  open_total?: number;
  resolved_total?: number;
  escalated_total?: number;

  /**
   * Optional aggregate figures calculated over every row matching the current
   * list filters. Endpoints add only the keys their list-page cards need.
   */
  summary?: {
    total?: number;
    maintenance?: number;
    with_technicians?: number;
    /** Returns & Service register — case counts by stage (migration 204). */
    received?: number;
    at_service?: number;
    serviced?: number;
    closed?: number;
    mismatch_open?: number;
  };
}

export type SortDir = "asc" | "desc";

/** How a direct customer is billed — mirrors Mptv::BILLING_CYCLES. */
export type BillingCycle = "monthly_date" | "rolling_30";

/** Who a ticket is about — mirrors Mptv::TICKET_SUBJECTS. */
export type TicketSubject = "customer" | "operator";

export const BILLING_CYCLE_LABELS: Record<BillingCycle, string> = {
  monthly_date: "Same date every month",
  rolling_30:   "Every 30 days",
};

/** The page sizes the per-page dropdown offers — mirrors ListQuery::PAGE_SIZES. */
export const PAGE_SIZES = [25, 50, 75, 100, 200] as const;

export const DEFAULT_PAGE_SIZE = 25;

/**
 * The sizes a CARD on a detail page offers — smaller, and its own list.
 *
 * A record list is the page; a card is one panel among several, and twenty-five
 * rows of ledger inside it pushes everything else off the screen. Kept separate
 * from PAGE_SIZES because that one mirrors ListQuery::PAGE_SIZES on the server
 * and a size the server rejects has no business in a dropdown.
 */
export const CARD_PAGE_SIZES = [5, 10, 25] as const;

export const DEFAULT_CARD_PAGE_SIZE = 5;
