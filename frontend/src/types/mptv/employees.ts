import type { AttendanceLog } from "./attendance";
import type { ActiveStatus, MachineStatus, StaffRole } from "./common";
import type { OperatorDocuments } from "./documents";

// ── Employee (req.md §2, §9.2) ───────────────────────────────────────────────

export interface Employee {
  id: number;
  name: string;
  email: string;
  phone: string;
  designation: string | null;
  department: string | null;
  staff_role: StaffRole;
  /**
   * The role written out, from the server.
   *
   * A custom role has no entry in the frontend's STAFF_ROLE_LABELS mirror, and
   * un-slugging its key does not round-trip — "QC Auditor" would be drawn as
   * "Qc Auditor" everywhere. So the label travels with the record. Optional
   * because an older build's cached response will not carry it; every reader
   * falls back to the mirror, then to the humanised key.
   */
  role_label?: string;
  // Salary terms were removed with migration 149, along with Payroll and the
  // columns themselves.

  // ── KYC and bank (migration 145) ────────────────────────────────────────
  /** All of these are allowed to be empty: they arrive weeks after the hire. */
  date_of_birth: string | null;
  date_of_joining: string | null;
  pan_no: string;
  /** Full value. Masked where it is drawn, not here, or the employee's own
   *  edit form could not show what it is about to save back. */
  aadhaar_no: string;
  epf_no: string;
  bank_account_no: string;
  bank_ifsc: string;
  bank_name: string;
  /** Held separately from `name`: a transfer fails on the mismatch when the
   *  account is in a slightly different spelling, which is the normal case. */
  bank_account_name: string;
  /** Postal address + blood group (migration 203). Both allowed to be empty. */
  address: string | null;
  blood_group: string;

  /** Primary hub — drives §9.3 suggestion and same-hub grouping. */
  hub_id: number;
  hub_name: string | null;
  /** Every hub this person serves (migration 151). Primary first; field
   *  technicians may have several, other roles one or none. */
  hub_ids?: number[];
  status: ActiveStatus;
  notes: string | null;
  user_id: number | null;
  created_at: string;
  updated_at?: string | null;
}

/** One hub an employee covers, as the record page draws it. */
export interface EmployeeHub {
  id: number;
  hub_code: string;
  name: string;
  area: string;
  status: string;
  /** The one `hub_name` means, and the one the header shows before "+2 more". */
  primary: boolean;
}

export interface EmployeeDetail extends Employee {
  /**
   * Every hub this person covers, primary first.
   *
   * A field technician may be mapped to several (employee_hubs); everybody else
   * has one or none. Empty on a build talking to an older server.
   */
  hubs?: EmployeeHub[];
  open_tickets: number;
  resolved_tickets: number;
  machines_out: Array<{
    /** The open movement row. */
    id: number;
    /** machines.id — used to open the asset record. */
    machine_id: number;
    moved_at: string;
    purpose: string;
    machine_code: string;
    asset_name: string | null;
    make: string | null;
    model: string | null;
    serial_no: string | null;
    status: MachineStatus;
    hub_id: number | null;
    hub_name: string | null;
  }>;
  recent_attendance: AttendanceLog[];
  documents?: OperatorDocuments;
  /** How this person is actually working — the technician half of the page. */
  field_work?: EmployeeFieldWork;
}

export interface EmployeeFieldWork {
  /** What is still on their van, from the open stock issues. */
  stock_outstanding: Array<{
    product_id: number;
    product_name: string;
    sku: string;
    uom: string;
    outstanding: number;
    oldest: string | null;
  }>;
  /** Approved material used on jobs in the last 30 days. Pending claims excluded. */
  materials_30d: { lines: number; value: number };
  /** Mean hours from raised to resolved, over every ticket they have closed. */
  avg_fix_hours: number | null;
  visits_30d: number;
  /** Operators reached through tickets assigned to this technician. */
  operators_served: Array<{ id: number; name: string; operator_code: string; tickets: number; last_ticket_at: string | null }>;
}
