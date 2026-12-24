/**
 * Shared types for the RV Clothing frontend.
 *
 * The schema (`database/001_schema.sql`) and the PHP API are the source of
 * truth — the unions below mirror their ENUMs exactly.
 */
import type { PermissionKey } from "@/lib/permissions";

export type { ApiErrorCode, FieldErrors } from "@/lib/api/errors";

// ── API envelope ───────────────────────────────────────────────────────────

export type SortDir = "asc" | "desc";

/** What `Response::paginated()` sends beside the rows. */
export interface PaginationMeta {
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
  sort: string;
  dir: SortDir;
}

/** `{ success, message, data }` — plus `pagination` on list endpoints. */
export interface ApiEnvelope<T> {
  success: boolean;
  message?: string;
  data: T;
  pagination?: PaginationMeta;
  total?: number;
}

/** A list endpoint's envelope; `summary` carries tab counts and totals for the same filters. */
export interface ApiListEnvelope<T, S = unknown> {
  success: boolean;
  message?: string;
  data: T[];
  pagination: PaginationMeta;
  summary?: S;
}

/** Most lists return the counts for their status tabs. */
export interface CountsSummary {
  counts?: Record<string, number>;
}

export const PAGE_SIZES = [25, 50, 75, 100, 200] as const;
export const DEFAULT_PAGE_SIZE = 25;
export const CARD_PAGE_SIZES = [5, 10, 25] as const;

// ── Auth ───────────────────────────────────────────────────────────────────

/** users.role — the nine roles of SRS §10. */
export type Role = "owner" | "purchase" | "warehouse" | "production" | "job_worker" | "cashier" | "store_manager" | "sales" | "accounts";

export interface UserLocation {
  id: number;
  code: string;
  name: string;
  type: LocationType;
  pos_enabled: boolean;
}

/** The signed-in user, exactly as /auth/login, /auth/refresh and /auth/me return it. */
export interface User {
  user_id: number;
  name: string;
  email: string | null;
  phone: string | null;
  role: Role;
  role_label: string;
  all_locations: boolean;
  pos_allowed: boolean;
  approver_level: number;
  /** Where this user may act (every active location for all_locations). */
  locations: UserLocation[];
  permissions: PermissionKey[];
}

export interface AuthPayload {
  token: string;
  refresh_token: string;
  user: User;
}

// ── Domain unions ──────────────────────────────────────────────────────────

export type ItemType = "fabric" | "garment" | "cut_kit" | "accessory" | "essential";
export type Uom = "m" | "pc" | "set";
export type LocationType = "warehouse" | "shop" | "stall" | "unit" | "online" | "school" | "samples";
export type OrderChannel = "school" | "wholesale" | "institution" | "website" | "retail";
export type PriceChannel = "all" | "retail" | "stall" | "b2b" | "school" | "online";

// ── Files ──────────────────────────────────────────────────────────────────

export type FileEntityType = "school_agreement" | "purchase_order" | "goods_receipt" | "supplier_bill" | "stock_transfer" | "work_order" | "sales_order" | "sales_order_line" | "dispatch" | "sales_return"
  | "party" | "requisition" | "rfq" | "rfq_sample" | "purchase_return" | "debit_note" | "stock_count" | "jw_challan" | "expense" | "cheque" | "staff" | "leave_request" | "attendance" | "field_visit";
export type FileKind = "logo" | "proof" | "photo" | "document" | "voucher";
export type FileVariant = "thumb" | "full";

export interface FileRow {
  id: number;
  entity_type: FileEntityType;
  entity_id: number;
  kind: FileKind;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  has_thumb: boolean;
  caption: string | null;
  created_at: string;
}

// ── Reference data (GET /reference) ────────────────────────────────────────

export interface RefOption {
  value: string;
  label: string;
}

export interface RefLocation {
  id: number;
  code: string;
  name: string;
  type: LocationType;
  parent_id: number | null;
  party_id?: number | null;
  school_id?: number | null;
  tracks_stock: boolean;
  pos_enabled: boolean;
  is_active: boolean;
  stall_start: string | null;
  stall_end: string | null;
}

export interface RefSchool {
  id: number;
  code: string;
  name: string;
  season: string;
  party_id: number | null;
  is_active: boolean;
}

export interface ReferenceData {
  locations: RefLocation[];
  schools: RefSchool[];
  item_categories: string[];
  sizes: string[];
  item_types: (RefOption & { uom: Uom })[];
  uoms: RefOption[];
  location_types: RefOption[];
  price_channels: RefOption[];
  order_channels: RefOption[];
  payment_methods: RefOption[];
  movement_types: RefOption[];
  adjustment_reasons: RefOption[];
  return_reasons: RefOption[];
  roles: RefOption[];
  business: { name: string | null; address: string | null; phone: string | null; gstin: string | null; footer: string | null; logo?: string | null };
  policy: {
    default_low_stock_pcs: number;
    default_low_stock_m: number;
    default_lead_days: number;
    default_buffer_days: number;
    production_min_days?: number;
    offline_oversell: string;
    allow_split_tender: boolean;
  };
  version: string;
}
