import type { ActiveStatus, StaffRole } from "./common";

export interface Hub {
  id: number;
  hub_code: string;
  name: string;
  area: string;
  latitude: number;
  longitude: number;
  radius_km: number;
  status: ActiveStatus;
  notes: string | null;
  created_at: string;
  updated_at?: string | null;

  // ── Hub sheet fields (migration 126) ──────────────────────────────────────
  address: string | null;
  taluk: string;
  district: string;
  state: string;
  /** employees.id of the hub's lead technician. 0 = unassigned. */
  technician_id: number;
  technician_name: string | null;
  /** Free text — TCOA is an outside association, not our staff. */
  tcoa_incharge: string;

  // ── The premises (migration 144) ───────────────────────────────────────
  /** How the electricity board identifies this building. */
  eb_service_number: string;
  /** The hub's own number, not whichever technician is posted there. */
  phone: string;
  rent_amount: number;
  /** Day of the month rent falls due. 0 = not set. */
  rent_due_day: number;
  landlord_name: string;
  landlord_phone: string;
  /** The unserialised odds and ends kept here. Anything worth counting
   *  belongs in Inventory with a serial instead. */
  other_materials: string;
}

export interface HubMapEntry extends Hub {
  customer_count: number;
  technician_count: number;
  open_ticket_count: number;
}

/** One customer plotted inside an area's coverage — §9.4. */
export interface CoveragePoint {
  id: number;
  kind: "customer";
  code: string;
  name: string;
  area: string;
  hub_id: number;
  status: ActiveStatus;
  latitude: number;
  longitude: number;
}

/** GET /admin/hubs/map — the areas AND what sits inside them. */
/** One locality an area covers, with how many customers sit in it. */
export interface HubAreaCoverage {
  hub_id: number;
  area: string;
  customer_count: number;
}

export interface HubMapData {
  hubs: HubMapEntry[];
  customers: CoveragePoint[];
  areas: HubAreaCoverage[];
  coverage: {
    customers_plotted: number;
    customers_total: number;
  };
}

export interface HubDetail extends Hub {
  technicians: Array<{ id: number; name: string; phone: string; staff_role: StaffRole; status: ActiveStatus }>;
  customer_count: number;
}

/** Result of GET /admin/hubs/nearest — req.md §9.3 shortest path in km. */
export interface HubDistance {
  id: number;
  hub_code: string;
  name: string;
  area: string;
  latitude: number;
  longitude: number;
  radius_km: number;
  distance_km: number;
  /** true when the point falls inside this hub's coverage radius */
  covers: boolean;
}
