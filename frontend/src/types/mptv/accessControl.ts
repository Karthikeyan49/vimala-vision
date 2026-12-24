// ── Access control (req.md §5.1) ─────────────────────────────────────────────

export interface AccessModule {
  key: string;
  label: string;
  section: string;
  /** Shown when the box is ticked — grants that hand over more than they look. */
  warning: string | null;
  /**
   * The module whose records this page draws, when it has none of its own —
   * StaffAccess::PAGE_OF. The Work Board reads the ticket queue, Stock reads
   * the item catalogue. A page can never be more open than its records, so the
   * server caps this grant at that one and the picker says which it is.
   *
   * `null` for a module that owns what it shows, which is most of them.
   */
  needs: string | null;
  needs_label: string | null;
}

/**
 * What a role may do with a module — migration 137.
 *
 * Hidden is the absence of a grant rather than a stored value, so it never
 * appears in `levels`; it is what a missing key means.
 */
export type AccessLevel = "hidden" | "view" | "edit";

export interface AccessRole {
  role: string;
  label: string;
  /** Every module granted at any level — this is what decides a page opens. */
  modules: string[];
  /** module_key => view | edit. Absent key = hidden. */
  levels: Record<string, Exclude<AccessLevel, "hidden">>;
}

export interface AccessControl {
  modules: AccessModule[];
  roles: AccessRole[];
  /** Roles the owner cannot edit, each with the reason why. */
  fixed: Array<{ role: string; label: string; reason: string }>;
}

/**
 * One staff login and the modules it may open — migration 138.
 *
 * `permissions` is what this person actually has: their own map when the owner
 * has set one, otherwise their role's. `custom` says which of the two it is,
 * because "why can she open Payroll when he cannot" is the question the page
 * exists to answer, and the two people may hold the same role.
 */
export interface StaffLogin {
  user_id: number;
  employee_id: number;
  name: string;
  /** What they type into the login box — the email, or the phone when there is none. */
  login_id: string;
  login_via: "email" | "phone";
  /** null when the account has no real address and signs in by phone. */
  email: string | null;
  phone: string;
  designation: string | null;
  department: string | null;
  hub_name: string | null;
  staff_role: string;
  role_label: string;
  status: string;
  is_active: boolean;
  permissions: Record<string, Exclude<AccessLevel, "hidden">>;
  custom: boolean;
  /** False for a Field Technician — the phone portal is fixed, so no map applies. */
  configurable: boolean;
  /** True for an admin login — the owner-level bypass with full access, no map. */
  full_access?: boolean;
}

/** GET /admin/staff-access/roles — the role-level module matrix. */
export interface StaffRoleMatrixResponse {
  modules: AccessModule[];
  roles: Array<{ value: string; label: string; configurable: boolean }>;
  /** staff_role => module_key => level. A module absent from a role is hidden. */
  levels: Record<string, Record<string, AccessLevel>>;
}

export interface StaffAccessResponse {
  staff: StaffLogin[];
  /** Seats — at most `limit` staff logins per company (StaffAccess::LOGIN_LIMIT). */
  login_limit?: { limit: number; used: number };
  modules: AccessModule[];
  roles: Array<{ value: string; label: string; configurable: boolean; phone_only?: boolean; full_access?: boolean }>;
}

/** What the staff form sends. `permissions` carries Hidden explicitly. */
export interface StaffLoginPayload {
  employee_id?: number;
  staff_role?: string;
  email?: string;
  phone?: string;
  password?: string;
  is_active?: boolean;
  permissions?: Record<string, AccessLevel>;
}
