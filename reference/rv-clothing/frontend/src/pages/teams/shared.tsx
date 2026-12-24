import { useEffect, useRef, useState, type ReactNode } from "react";
import { pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { MapPin } from "lucide-react";
import { RecordCombobox } from "@/components/RecordCombobox";
import { api } from "@/lib/api/admin";
import { cn } from "@/lib/utils";

/*
 * Types and small helpers shared by the Teams screens (desktop TM-01..TM-04) and the Staff phone app.
 * Words and shapes come from backend/controllers/{Checklist,Field,Lead,Quotation,ProductDev}Controller.php.
 */

// ── Checklists ────────────────────────────────────────────────────────────────

export type RunStatus = "pending" | "in_progress" | "done" | "verified" | "returned" | "missed";
export type ChecklistKind = "opening" | "closing" | "daily" | "weekly";

export interface RunItem {
  id: number; run_id: number; template_item_id: number | null; task: string; sort_order: number;
  needs_photo: boolean; done: boolean; done_at: string | null; note: string | null; file_id?: number | null;
  done_by_staff_id?: number | null; done_by_name?: string | null;
  helper_staff_ids?: string | null; carried_from_item_id?: number | null; carry_reason?: string | null;
}
export interface RunRow {
  id: number; template_id: number; staff_id: number; run_date: string; status: RunStatus; done_at: string | null; verified_by: number | null; verified_at: string | null; verify_note: string | null;
  template_name: string; kind: ChecklistKind; weekday: number | null; due_time?: string | null; late?: boolean; staff_name: string; staff_code: string; role_title: string | null; supervisor_id: number | null;
  location_id: number | null; location_name: string | null; supervisor_name: string | null; verified_by_name: string | null; total_count: number; done_count: number;
  items?: RunItem[];
}

export type Department = "sales" | "operations" | "production" | "marketing" | "design" | "accounts" | "other";
export const DEPARTMENTS: { value: Department; label: string }[] = [
  { value: "sales", label: "Sales" },
  { value: "operations", label: "Operations" },
  { value: "production", label: "Production" },
  { value: "marketing", label: "Marketing" },
  { value: "design", label: "Design" },
  { value: "accounts", label: "Accounts" },
  { value: "other", label: "Other" },
];

export type TaskStatus = "pending" | "in_progress" | "reported_done" | "verified" | "returned" | "cancelled";
export type TaskPriority = "low" | "normal" | "high" | "urgent";
export type TaskRefType = "school" | "lead" | "order" | "job_card" | "sample_kit" | "campaign" | "meeting";

export const TASK_PRIORITIES: { value: TaskPriority; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

export const TASK_REFS: { value: TaskRefType; label: string }[] = [
  { value: "school", label: "School" },
  { value: "lead", label: "Lead" },
  { value: "order", label: "Order" },
  { value: "job_card", label: "Work card" },
  { value: "sample_kit", label: "Sample kit" },
  { value: "campaign", label: "Campaign" },
  { value: "meeting", label: "Meeting" },
];

export interface TaskRow {
  id: number;
  task_no: string;
  title: string;
  expected_result: string | null;
  department: Department | null;
  head_staff_id: number | null;
  head_name?: string | null;
  worker_staff_id: number;
  worker_name: string | null;
  reviewer_staff_id: number | null;
  reviewer_name: string | null;
  priority: TaskPriority;
  start_date: string | null;
  due_date: string | null;
  parent_task_id: number | null;
  ref_type: TaskRefType | null;
  ref_id: number | null;
  status: TaskStatus;
  reported_at: string | null;
  verified_at: string | null;
  verified_by: number | null;
  verified_by_name?: string | null;
  return_reason: string | null;
  returned_count: number;
  created_by?: number | null;
  subtask_count?: number;
  subtasks_done?: number;
  helper_names?: string | null;
  overdue?: boolean;
  blocked?: boolean;
  version: number;
  created_at: string;
  updated_at?: string | null;
}

export type RequestType = "manpower" | "material" | "equipment" | "information" | "permission";
export type RequestStatus = "pending" | "approved" | "declined" | "resolved" | "cancelled";

export const REQUEST_TYPES: { value: RequestType; label: string }[] = [
  { value: "manpower", label: "Extra hands" },
  { value: "material", label: "Material / stock" },
  { value: "equipment", label: "Tool / repair" },
  { value: "information", label: "Information" },
  { value: "permission", label: "Permission" },
];

export interface WorkRequestRow {
  created_by?: number | null;
  id: number;
  request_no: string;
  type: RequestType;
  type_label: string;
  title: string;
  reason: string | null;
  impact: string | null;
  task_id: number | null;
  task_no?: string | null;
  task_title?: string | null;
  work_order_id?: number | null;
  job_card_no?: string | null;
  raised_by_staff_id: number | null;
  raised_by_name: string | null;
  decision_staff_id: number | null;
  decision_name: string | null;
  escalated: boolean;
  required_by: string | null;
  status: RequestStatus;
  with?: string | null;
  decision_note: string | null;
  decided_by: number | null;
  decided_by_name?: string | null;
  decided_at: string | null;
  actions_taken: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface TaskDetail extends TaskRow {
  worker_supervisor_id?: number | null;
  helpers: { staff_id: number; name: string }[];
  subtasks: TaskRow[];
  updates: {
    id: number; task_id: number; kind: string; note: string | null;
    old_value: string | null; new_value: string | null; file_id: number | null;
    user_id: number | null; user_name: string | null; created_at: string;
  }[];
  requests: WorkRequestRow[];
  parent: { id: number; task_no: string; title: string; status: TaskStatus } | null;
}

export interface MyWorkChecklist {
  id: number; run_date: string; status: RunStatus; template_name: string;
  total_count: number; done_count: number; carried_count?: number;
}

export interface MyWorkData {
  me: { id: number; name: string; department: Department | null } | null;
  checklists: MyWorkChecklist[];
  tasks: TaskRow[];
  to_check: TaskRow[];
  requests: WorkRequestRow[];
  to_decide: WorkRequestRow[];
}

export interface TaskBoardData {
  people: {
    staff_id: number; name: string; department: Department | null;
    open_tasks: number; in_progress: number; to_check: number;
    returned: number; overdue: number; blocked: number; helping: number;
  }[];
  to_check: TaskRow[];
  blocked: TaskRow[];
  overdue: TaskRow[];
}

export type ReportPeriod = "day" | "week" | "month";
export type ReportStatus = "draft" | "submitted" | "reviewed";

export interface TeamReportFacts {
  people?: number;
  checklists?: { runs: number; done: number; verified: number; missed: number; returned: number; carried: number; done_pct: number | null; verified_pct: number | null };
  tasks?: { done: number; overdue: number; carried: number; waiting_check: number; corrected: number; given: number };
  requests?: { raised: number; pending: number; approved: number; declined: number; resolved: number };
  figures?: { counter_sales?: number; orders_value?: number; pieces_made?: number; job_cards_closed?: number };
  pulled_at?: string;
}

export interface TeamReportRow {
  id: number; report_no: string; department: Department; period: ReportPeriod;
  period_start: string; period_end: string; status: ReportStatus;
  submitted_at: string | null; reviewed_at: string | null; head_name: string | null;
}

export interface TeamReportDetail extends TeamReportRow {
  can_edit?: boolean;
  created_by?: number | null;
  head_staff_id: number | null;
  facts: TeamReportFacts;
  comments: string | null;
  review_note: string | null;
  reviewed_by_name: string | null;
}

export interface MeetingActionRow {
  id: number; meeting_id: number; decision: string;
  owner_staff_id: number; owner_name: string | null;
  due_date: string | null; task_id: number | null;
  task_no: string | null; task_status: TaskStatus | null;
  task_due: string | null; overdue?: boolean;
}

export interface MeetingRow {
  id: number; meeting_no: string; title: string; department: Department | null;
  held_on: string; status: "open" | "closed"; chair_name: string | null;
  actions: number; actions_done: number;
}

export interface MeetingDetail extends Omit<MeetingRow, "actions" | "actions_done"> {
  can_edit?: boolean;
  chair_staff_id: number | null;
  notes: string | null;
  attendees: { id: number; name: string }[];
  actions: MeetingActionRow[];
  previous: { id: number; meeting_no: string; actions: MeetingActionRow[] } | null;
}

export interface WorkShiftRow {
  id: number; name: string; start_time: string; end_time: string;
  grace_minutes: number; is_active: boolean; version: number;
  staff_count: number; staff_names: string | null;
}

export type ApprovalKind = "leave" | "overtime" | "payroll" | "exception";
export const APPROVAL_KINDS: { value: ApprovalKind; label: string }[] = [
  { value: "leave", label: "Leave" },
  { value: "overtime", label: "Overtime" },
  { value: "payroll", label: "Payroll" },
  { value: "exception", label: "Attendance / exception" },
];

export interface ApprovalRouteRow {
  id: number; department: string; kind: ApprovalKind;
  user_id: number; user_name: string; role: string;
}
export interface Person { id: number; code: string; name: string; role_title: string | null; department: string; location_id: number | null; location_name: string | null; supervisor_id: number | null; supervisor_name: string | null }
export interface TodayData {
  date: string; is_today: boolean; me: Person | null; mine: RunRow[]; board: RunRow[]; to_verify: RunRow[];
  summary: { counts: Record<RunStatus | "total", number>; to_verify: number };
}
export interface StaffOption { id: number; code: string; name: string; role_title: string | null; department: string; location_id: number | null; user_id: number | null; work_shift_id?: number | null }

export const KIND_LABEL: Record<ChecklistKind, string> = { opening: "Opening", closing: "Closing", daily: "Daily", weekly: "Weekly" };
export const WEEKDAYS: { value: string; label: string }[] = [
  { value: "1", label: "Mon" }, { value: "2", label: "Tue" }, { value: "3", label: "Wed" }, { value: "4", label: "Thu" },
  { value: "5", label: "Fri" }, { value: "6", label: "Sat" }, { value: "7", label: "Sun" },
];

/** "3 of 5" as a percentage, safe for an empty list. */
export function pct(done: number, total: number): number {
  return total > 0 ? Math.round((done * 100) / total) : 0;
}

// ── Field marketing ───────────────────────────────────────────────────────────

export interface Trip {
  id: number; staff_id: number; trip_date: string; start_at: string; start_km: number; start_lat: number | null; start_lng: number | null;
  end_at: string | null; end_km: number | null; end_lat: number | null; end_lng: number | null; total_km: number | null; gps_km: number;
  vehicle: string | null; purpose: string | null; status: "open" | "closed"; visits_count: number;
  visits?: Visit[];
}
export interface Visit {
  id: number; trip_id: number; staff_id: number; lead_id: number | null; party_id: number | null; school_id: number | null; place_name: string;
  lat: number | null; lng: number | null; accuracy_m: number | null; visited_at: string; purpose: string | null; met_with?: string | null; outcome: string | null; notes: string | null;
  next_followup: string | null; lead_name?: string | null; lead_no?: string | null; lead_stage?: string | null; photo_ids?: number[];
}

/** "Open in Maps" — a plain link, no map library. */
export const mapsUrl = (lat: number, lng: number) => `https://maps.google.com/?q=${lat},${lng}`;

export function MapsLink({ lat, lng, label = "Open in Maps", className }: { lat: number | null | undefined; lng: number | null | undefined; label?: string; className?: string }) {
  if (lat === null || lat === undefined || lng === null || lng === undefined) return <span className="text-xs text-muted-foreground">No GPS</span>;
  return (
    <a href={mapsUrl(lat, lng)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}
      className={cn("inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline", className)}>
      <MapPin className="h-3.5 w-3.5" />{label}
    </a>
  );
}

/** Odometer / distance for display: 78.5 km, 1,240 km. */
export function km(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 }).format(v)} km`;
}

// ── Leads & quotations ────────────────────────────────────────────────────────

export type LeadStage = "new" | "contacted" | "visited" | "quoted" | "negotiation" | "won" | "lost";
export const LEAD_STAGES: LeadStage[] = ["new", "contacted", "visited", "quoted", "negotiation", "won", "lost"];
/** The path a lead normally takes; lost is a side exit. */
export const LEAD_PATH: LeadStage[] = ["new", "contacted", "visited", "quoted", "negotiation", "won"];
export const nextStage = (s: LeadStage): LeadStage | null => { const i = LEAD_PATH.indexOf(s); return i >= 0 && i < LEAD_PATH.length - 1 ? LEAD_PATH[i + 1] : null; };
export const prevStage = (s: LeadStage): LeadStage | null => { const i = LEAD_PATH.indexOf(s); return i > 0 && s !== "won" ? LEAD_PATH[i - 1] : null; };

export const ORG_TYPES = [
  { value: "school", label: "School" }, { value: "college", label: "College" }, { value: "hospital", label: "Hospital" },
  { value: "hostel", label: "Hostel" }, { value: "company", label: "Company" }, { value: "other", label: "Other" },
] as const;
export const LEAD_SOURCES = [
  { value: "field_visit", label: "Field visit" }, { value: "website", label: "Website" }, { value: "referral", label: "Referral" },
  { value: "walk_in", label: "Walk-in" }, { value: "bulk_inquiry", label: "Bulk inquiry" },
] as const;
export const orgLabel = (v: string) => ORG_TYPES.find((o) => o.value === v)?.label ?? v;
export const sourceLabel = (v: string) => LEAD_SOURCES.find((o) => o.value === v)?.label ?? v;

export interface Lead {
  id: number; lead_no: string; name: string; org_type: string; contact_person: string | null; contact_designation?: string | null; phone: string | null; city: string | null; source: string; stage: LeadStage;
  owner_user_id: number | null; owner_name: string | null; est_value: number | null; est_qty: number | null; next_followup: string | null; lost_reason: string | null; notes: string | null;
  party_id: number | null; party_name: string | null; party_code: string | null; quote_count: number; last_quote_total: number | null; last_visit_at: string | null; overdue: boolean;
  stage_changed_at: string; version: number; created_at: string;
  visits?: { id: number; visited_at: string; place_name: string; purpose: string | null; outcome: string | null; notes: string | null; next_followup: string | null; lat: number | null; lng: number | null; agent_name: string }[];
  quotations?: { id: number; quote_no: string; quote_date: string; valid_until: string; status: string; total: number }[];
}
export interface LeadSummary { counts: Record<string, number>; value: Record<string, string | number> }

export interface QuoteLine { id?: number; variant_id: number | null; item_id: number | null; description: string; uom: string | null; qty: number; rate: number; tax_rate: number; amount: number }
export interface Quotation {
  id: number; quote_no: string; lead_id: number | null; party_id: number | null; quote_date: string; valid_until: string; status: "draft" | "sent" | "won" | "declined" | "expired";
  subtotal: number; tax: number; total: number; terms: string | null; notes: string | null; version: number; lead_no: string | null; lead_name: string | null; party_name: string | null;
  customer_name: string; customer_contact: string | null; customer_phone: string | null; customer_address: string | null; customer_city: string | null; party_gstin: string | null;
  created_by_name: string | null; lines: QuoteLine[]; expired: boolean;
}

/**
 * The same split Pricing::line makes on the server, for the totals shown while typing: the rate already
 * includes GST, so the tax is backed out of the amount, never added on top. The server's figures are the ones saved.
 */
export function gstSplit(qty: number, rate: number, taxRate: number): { total: number; tax: number; taxable: number } {
  const total = Math.round(qty * rate * 100) / 100;
  const taxable = taxRate > 0 ? Math.round(((total * 100) / (100 + taxRate)) * 100) / 100 : total;
  return { total, taxable, tax: Math.round((total - taxable) * 100) / 100 };
}
export function quoteTotals(lines: { qty: number; rate: number; tax_rate: number }[]): { subtotal: number; tax: number; total: number } {
  let subtotal = 0; let tax = 0; let total = 0;
  for (const l of lines) { const s = gstSplit(l.qty || 0, l.rate || 0, l.tax_rate || 0); subtotal += s.taxable; tax += s.tax; total += s.total; }
  const r = (n: number) => Math.round(n * 100) / 100;
  return { subtotal: r(subtotal), tax: r(tax), total: r(total) };
}

// ── Product development ───────────────────────────────────────────────────────

export type DevStage = "idea" | "sampling" | "sample_approved" | "catalogued" | "bulk_inquiry" | "in_production" | "dropped";
export const DEV_STAGES: DevStage[] = ["idea", "sampling", "sample_approved", "catalogued", "bulk_inquiry", "in_production", "dropped"];
export const DEV_PATH: DevStage[] = ["idea", "sampling", "sample_approved", "catalogued", "bulk_inquiry", "in_production"];
export const DEV_CATEGORIES = [{ value: "uniform", label: "Uniform" }, { value: "medical", label: "Medical" }, { value: "hostel", label: "Hostel" }, { value: "other", label: "Other" }] as const;
export interface DevItem {
  id: number; dev_no: string; title: string; category: string; school_id: number | null; school_name: string | null; party_id: number | null; party_name: string | null; stage: DevStage;
  owner_user_id: number | null; owner_name: string | null; target_date: string | null; sample_cost: number | null; item_id: number | null; item_sku: string | null; item_name: string | null;
  website_url: string | null; notes: string | null; overdue: boolean; version: number; created_at: string;
  events?: { id: number; from_stage: string | null; to_stage: string; note: string | null; at: string; by_name: string | null }[];
}
export const devNext = (s: DevStage): DevStage | null => { const i = DEV_PATH.indexOf(s); return i >= 0 && i < DEV_PATH.length - 1 ? DEV_PATH[i + 1] : null; };

export interface Owner { user_id: number; name: string; role: string }

// ── Pickers ───────────────────────────────────────────────────────────────────

/** Find a lead by name, number or phone (server search). */
export function LeadPicker({ value, onChange, selectedLabel, placeholder = "Search lead…", disabled, action }: {
  value: number | null | undefined;
  onChange: (lead: Lead | null) => void;
  selectedLabel?: string | null;
  placeholder?: string;
  disabled?: boolean;
  action?: { label: string; icon?: ReactNode; onSelect: (term: string) => void; needsTerm?: boolean };
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<Lead>(
    (search, page) => pickerPage<Lead>("/leads", { search, stage: "open" }, page), [],
  );
  const [picked, setPicked] = useState<Lead | null>(null);
  const current = value ? String(value) : "";
  const selectedOption = picked && String(picked.id) === current ? { value: current, label: picked.name, hint: picked.lead_no } : selectedLabel && current ? { value: current, label: selectedLabel } : null;
  return (
    <RecordCombobox value={current} onSearch={search} loading={loading} onLoadMore={loadMore} hasMore={hasMore} total={total} selectedOption={selectedOption} placeholder={placeholder} disabled={disabled} action={action}
      options={rows.map((l) => ({ value: String(l.id), label: l.name, hint: l.lead_no, meta: [orgLabel(l.org_type), l.city, l.phone].filter(Boolean).join(" · ") }))}
      onChange={(v) => { const hit = rows.find((r) => String(r.id) === v) ?? null; setPicked(hit); onChange(hit); }} />
  );
}

/** Next-follow-up quick picks for a phone: tomorrow, in 3 days, in a week. */
export const FOLLOWUP_DAYS = [{ value: "1", label: "Tomorrow" }, { value: "3", label: "3 days" }, { value: "7", label: "1 week" }, { value: "14", label: "2 weeks" }] as const;
