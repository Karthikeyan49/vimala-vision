import { apiFetch } from "@/lib/api/client";

type Envelope<T> = { data: T; message?: string };

export type LeaveStatus = "submitted" | "approved" | "rejected";

export type LeaveEmployee = {
  id: string;
  name: string;
  department?: string;
  designation?: string;
  active: boolean;
};

export type LeaveType = {
  leave_type_id: number;
  name: string;
  annual_quota: number;
  is_paid: boolean;
  is_active: boolean;
  created_at: string;
  updated_at?: string | null;
};

export type LeaveRequest = {
  leave_request_id: number;
  employee_key: string;
  employee_name?: string | null;
  department?: string | null;
  leave_type_id: number;
  leave_type_name?: string | null;
  is_paid?: boolean | null;
  start_date: string;
  end_date: string;
  requested_days: number;
  /**
   * How this request is measured.
   *
   * `day` is leave — whole days off, deducted from a quota. `hour` is a
   * permission: a few hours excused on one day, spending no quota, with the
   * person at work either side of it. Everything filed before permissions
   * existed reads back as `day`, which is what it was.
   */
  duration_unit: "day" | "hour";
  /** Hours excused. Set only when `duration_unit` is `hour`. */
  requested_hours?: number | null;
  balance_year: number;
  reason?: string | null;
  status: LeaveStatus;
  submitted_at: string;
  submitted_by_name?: string | null;
  approved_at?: string | null;
  /**
   * Who accepted it, by name.
   *
   * The id has always been stored; the name is joined on read so the register
   * can say who signed something off. Null when the deciding user has since
   * been removed — an approved request outlives its approver.
   */
  approved_by_name?: string | null;
  rejected_at?: string | null;
  rejected_by_name?: string | null;
  rejection_reason?: string | null;
};

export type LeaveBalance = {
  balance_id?: number | null;
  employee_key: string;
  employee_name: string;
  department?: string | null;
  leave_type_id: number;
  leave_type_name: string;
  annual_quota: number;
  is_paid: boolean;
  balance_year: number;
  opening_balance: number;
  accrued_days: number;
  adjusted_days: number;
  used_days: number;
  available_days: number;
  last_accrual_at?: string | null;
};

export type LeaveRegisterType = {
  leave_type_id: number;
  leave_type_name: string;
  is_paid: boolean;
  opening: number;
  accrued: number;
  adjusted: number;
  taken: number;
  pending: number;
  closing: number;
  transaction_count: number;
};

export type LeaveRegisterEmployee = {
  employee_key: string;
  employee_name: string;
  department?: string | null;
  designation?: string | null;
  attendance_leave_days: number;
  attendance_conflicts: number;
  payroll_months: string[];
  payroll_leave_days: number;
  types: LeaveRegisterType[];
  requests: LeaveRequest[];
};

export type LeaveRegister = {
  year: number;
  from: string;
  to: string;
  employees: LeaveRegisterEmployee[];
};

export type LeaveRequestPayload = {
  employeeId: string;
  leaveTypeId: number;
  startDate: string;
  endDate: string;
  reason?: string;
  /** Omit for leave. `hour` files a permission and requires `hours`. */
  durationUnit?: "day" | "hour";
  /** Hours excused, 0.25–8. Ignored unless `durationUnit` is `hour`. */
  hours?: number;
};

export type LeaveTypePayload = {
  name: string;
  annualQuota: number;
  isPaid: boolean;
  isActive?: boolean;
};

const queryString = (params: Record<string, string | number | undefined>) => {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== "") query.set(key, String(value));
  });
  const value = query.toString();
  return value ? `?${value}` : "";
};

export const leaveApi = {
  employees: async (): Promise<LeaveEmployee[]> =>
    // per_page=all — this is the leave form's employee picker, not a list page.
    (await apiFetch<Envelope<LeaveEmployee[]>>("/admin/employees?active=1&per_page=all")).data ?? [],

  types: async (activeOnly = false): Promise<LeaveType[]> =>
    (await apiFetch<Envelope<LeaveType[]>>(`/admin/leave/types${activeOnly ? "?active=1" : ""}`)).data ?? [],

  createType: async (payload: LeaveTypePayload): Promise<LeaveType> =>
    (await apiFetch<Envelope<LeaveType>>("/admin/leave/types", {
      method: "POST",
      body: JSON.stringify(payload),
    })).data,

  updateType: async (id: number, payload: Partial<LeaveTypePayload>): Promise<LeaveType> =>
    (await apiFetch<Envelope<LeaveType>>(`/admin/leave/types/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })).data,

  requests: async (params: {
    status?: LeaveStatus | "";
    employeeId?: string;
    from?: string;
    to?: string;
  } = {}): Promise<LeaveRequest[]> =>
    (await apiFetch<Envelope<LeaveRequest[]>>(`/admin/leave/requests${queryString(params)}`)).data ?? [],

  submitRequest: async (payload: LeaveRequestPayload): Promise<LeaveRequest> =>
    (await apiFetch<Envelope<LeaveRequest>>("/admin/leave/requests", {
      method: "POST",
      body: JSON.stringify(payload),
    })).data,

  approveRequest: async (id: number): Promise<LeaveRequest> =>
    (await apiFetch<Envelope<LeaveRequest>>(`/admin/leave/requests/${id}/approve`, {
      method: "POST",
      body: JSON.stringify({}),
    })).data,

  rejectRequest: async (id: number, reason: string): Promise<LeaveRequest> =>
    (await apiFetch<Envelope<LeaveRequest>>(`/admin/leave/requests/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    })).data,

  balances: async (year: number, employeeId = ""): Promise<LeaveBalance[]> =>
    (await apiFetch<Envelope<LeaveBalance[]>>(
      `/admin/leave/balances${queryString({ year, employeeId })}`,
    )).data ?? [],

  register: async (params: { year: number; from?: string; to?: string }): Promise<LeaveRegister> =>
    (await apiFetch<Envelope<LeaveRegister>>(
      `/admin/leave/register${queryString(params)}`,
    )).data,

  accrue: async (payload: {
    employeeId: string;
    leaveTypeId: number;
    year: number;
    days: number;
    notes?: string;
  }): Promise<LeaveBalance> =>
    (await apiFetch<Envelope<LeaveBalance>>("/admin/leave/balances/accrue", {
      method: "POST",
      body: JSON.stringify(payload),
    })).data,

  calendar: async (from: string, to: string): Promise<LeaveRequest[]> =>
    (await apiFetch<Envelope<LeaveRequest[]>>(
      `/admin/leave/calendar${queryString({ from, to })}`,
    )).data ?? [],

  /** The signed-in staff member's own requests plus the active type list. */
  myLeave: async (): Promise<{ linked?: boolean; requests: LeaveRequest[]; types: LeaveType[] }> =>
    (await apiFetch<Envelope<{ linked?: boolean; requests: LeaveRequest[]; types: LeaveType[] }>>(
      "/admin/leave/mine",
    )).data ?? { linked: false, requests: [], types: [] },

  /** Apply for your OWN leave — the employee is taken from the login. */
  applyMine: async (payload: Omit<LeaveRequestPayload, "employeeId">): Promise<LeaveRequest> =>
    (await apiFetch<Envelope<LeaveRequest>>("/admin/leave/mine", {
      method: "POST",
      body: JSON.stringify(payload),
    })).data,
};
