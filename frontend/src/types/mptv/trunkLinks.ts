// ── Hub (req.md §9) ──────────────────────────────────────────────────────────

/**
 * A named fibre run between two hubs — "Nemili to Senthamangalam Trunk".
 *
 * Backbone faults are raised against the link rather than by re-picking the same
 * two hubs every time. The ticket still stores from_hub_id / to_hub_id (copied
 * from the link), so every existing hub-based query keeps working.
 */
export interface TrunkLink {
  id: number;
  link_code: string;
  name: string;
  from_hub_id: number;
  to_hub_id: number;
  from_hub_name: string | null;
  to_hub_name: string | null;
  from_hub_code: string | null;
  to_hub_code: string | null;
  /** Where each end sits, and the district the run is filed under — taken
   *  from the FROM hub, since a cross-district trunk has to belong to one. */
  from_hub_area: string | null;
  to_hub_area: string | null;
  hub_district: string | null;
  fibre_type: string;
  length_km: number | null;
  status: "active" | "inactive";
  notes: string | null;
  /** How many faults have been raised on this trunk. */
  ticket_count: number;
  created_at: string | null;
  updated_at: string | null;
}

/** One fault raised on a trunk, as the detail page lists it. */
export interface TrunkLinkFault {
  id: number;
  ticket_number: string;
  title: string;
  /** Settings-backed intake classification (migration 194). */
  ticket_type?: string | null;
  /** The work requested; users can add reusable choices. */
  work_type?: string | null;
  priority: string;
  status: string;
  line_category: string | null;
  operator_name: string | null;
  created_at: string | null;
  resolved_at: string | null;
}

/**
 * What `GET /admin/mptv-trunk-links/{id}` returns — the row plus its faults.
 *
 * `fault_stats` is counted over every fault, while `tickets` is capped at the
 * most recent fifty, so the two are deliberately allowed to disagree in length.
 */
export interface TrunkLinkDetail extends TrunkLink {
  tickets: TrunkLinkFault[];
  fault_stats: {
    total: number;
    open: number;
    resolved: number;
    last_raised: string | null;
    last_resolved: string | null;
  };
}
