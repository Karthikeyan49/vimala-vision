/**
 * Phase 5 CRM, Sample Kits & Campaigns — types, constants and pure helpers.
 * Separate from shared.tsx so it stays isolated from HR changes and pure helpers can run in unit tests.
 */

export type OppStage =
  | "new"
  | "contacted"
  | "meeting_planned"
  | "samples_presented"
  | "quotation"
  | "interested"
  | "won"
  | "lost";

export const OPP_STAGES: OppStage[] = [
  "new",
  "contacted",
  "meeting_planned",
  "samples_presented",
  "quotation",
  "interested",
  "won",
  "lost",
];

/** Normal progression before losing; won requires D11 confirmed SO or active school agreement. */
export const OPP_PATH: OppStage[] = [
  "new",
  "contacted",
  "meeting_planned",
  "samples_presented",
  "quotation",
  "interested",
  "won",
];

export const oppNext = (s: OppStage): OppStage | null => {
  const i = OPP_PATH.indexOf(s);
  return i >= 0 && i < OPP_PATH.length - 1 ? OPP_PATH[i + 1] : null;
};

export interface OpportunityRow {
  id: number;
  opp_no: string;
  lead_id: number;
  lead_no: string;
  lead_name: string;
  org_type: string;
  contact_person: string | null;
  phone: string | null;
  city: string | null;
  party_id: number | null;
  season: string;
  stage: OppStage;
  expected_value: number | null;
  expected_qty: number | null;
  owner_user_id: number | null;
  owner_name: string | null;
  location_id: number | null;
  location_name: string | null;
  next_action: string | null;
  next_action_date: string | null;
  quotation_id: number | null;
  quote_no: string | null;
  quote_status: string | null;
  quote_total: number | null;
  sales_order_id: number | null;
  so_no: string | null;
  school_agreement_id: number | null;
  agreement_no: string | null;
  lost_reason: string | null;
  notes: string | null;
  stage_changed_at: string;
  closed_at: string | null;
  days_in_stage: number;
  overdue: boolean;
  quote_count: number;
  visit_count: number;
  showing_count: number;
  version: number;
  created_at: string;
}

export interface OpportunityEvent {
  id: number;
  event_type: string;
  from_stage: string | null;
  to_stage: string | null;
  seconds_in_from: number | null;
  note: string | null;
  ref_type: string | null;
  ref_id: number | null;
  by_name: string | null;
  at: string;
}

export interface OpportunityDetail extends OpportunityRow {
  party_name: string | null;
  party_code: string | null;
  school_id?: number | null;
  events: OpportunityEvent[];
  quotations: { id: number; quote_no: string; quote_date: string; valid_until: string; status: string; total: number }[];
  visits: { id: number; visited_at: string; place_name: string; purpose: string | null; outcome: string | null; notes: string | null; next_followup: string | null; lat: number | null; lng: number | null; agent_name: string }[];
  showings: DevShowing[];
  sample_kits: { id: number; kit_no: string; name: string; status: string; issued_at: string | null; expected_return_date: string | null; returned_at: string | null }[];
  other_seasons: { id: number; opp_no: string; season: string; stage: OppStage; expected_value: number | null; created_at: string }[];
  contact_attempts: LeadAttemptRow[];
}

export interface OpportunityLinkables {
  sales_orders: { id: number; so_no: string; order_date: string; status: string; total: number; party_name: string | null; school_name: string | null }[];
  school_agreements: { id: number; agreement_no: string; school_id: number; school_name: string; start_date: string; end_date: string; status: string }[];
}

export interface OppSummary {
  counts: Record<string, number>;
  value: Record<string, string | number>;
}

export interface LeadAttemptRow {
  id: number;
  channel: string;
  result: string;
  prefers: string | null;
  note: string | null;
  next_call_at: string | null;
  phone: string | null;
  by_name: string | null;
  created_at: string;
}

export type DevVersionStatus = "draft" | "ready" | "approved" | "superseded" | "rejected";
export type ShowingOutcome = "pending" | "liked" | "changes_requested" | "rejected";

export interface DevVersion {
  id: number;
  dev_item_id: number;
  version_no: number;
  version_label: string;
  variant_id: number | null;
  variant_sku: string | null;
  size: string | null;
  colour: string | null;
  item_name: string | null;
  spec_notes: string | null;
  sample_cost: number | null;
  status: DevVersionStatus;
  made_by_staff_id: number | null;
  made_by_name: string | null;
  created_at: string;
}

export interface DevShowing {
  id: number;
  dev_item_id: number;
  version_id: number;
  version_no?: number;
  version_label?: string;
  school_id: number | null;
  school_name: string | null;
  lead_id: number | null;
  lead_name: string | null;
  opportunity_id: number | null;
  opp_no: string | null;
  visit_id: number | null;
  shown_on: string;
  shown_by_staff_id: number | null;
  shown_by_name: string | null;
  feedback: string | null;
  outcome: ShowingOutcome;
  created_at: string;
}

export type SampleKitStatus = "ready" | "out" | "returned" | "closed";

export interface SampleKitRow {
  id: number;
  kit_no: string;
  name: string;
  status: SampleKitStatus;
  location_id: number;
  location_code: string;
  location_name: string;
  custodian_staff_id: number | null;
  custodian_name: string | null;
  all_ready: boolean;
  current_visit_id: number | null;
  current_lead_id: number | null;
  current_lead_name: string | null;
  current_opportunity_id: number | null;
  current_opp_no: string | null;
  current_school_id: number | null;
  current_school_name: string | null;
  issued_at: string | null;
  expected_return_date: string | null;
  returned_at: string | null;
  notes: string | null;
  item_count: number;
  total_qty: number;
  kept_qty: number;
  written_off_qty: number;
  pending_approvals: number;
  overdue_return: boolean;
  version: number;
  created_at: string;
}

export interface SampleKitSummary {
  counts: Record<string, number>;
}

export interface SampleKitItem {
  id: number;
  kit_id: number;
  variant_id: number | null;
  dev_version_id: number | null;
  description: string;
  qty: number;
  kept_qty: number;
  written_off_qty: number;
  remaining_qty: number;
  pending_write_off_qty: number;
  is_ready: boolean;
  ready_note: string | null;
  checked_by_name: string | null;
  checked_at: string | null;
  version_no: number | null;
  version_label: string | null;
  dev_no: string | null;
  dev_title: string | null;
  variant_sku: string | null;
  size: string | null;
  colour: string | null;
  item_name: string | null;
}

export interface SampleKitMove {
  id: number;
  kit_id: number;
  kit_item_id: number | null;
  move_type: "issued" | "returned" | "kept_by_school" | "written_off";
  qty: number;
  approval_status: "posted" | "pending_approval" | "approved" | "rejected";
  reason: string | null;
  staff_id: number | null;
  staff_name: string | null;
  school_id: number | null;
  school_name: string | null;
  lead_id: number | null;
  lead_name: string | null;
  opportunity_id: number | null;
  visit_id: number | null;
  requested_by: number | null;
  requested_by_name: string | null;
  approved_by: number | null;
  approved_by_name: string | null;
  approved_at: string | null;
  decision_note: string | null;
  moved_at: string;
  item_description: string | null;
}

export interface SampleKitDetail extends SampleKitRow {
  items: SampleKitItem[];
  moves: SampleKitMove[];
  tasks: { id: number; task_no: string; title: string; status: string; due_date: string | null; worker_name: string | null; head_name: string | null }[];
}

export interface SampleStockResponse {
  locations: { id: number; code: string; name: string; type: string; tracks_stock: boolean; pos_enabled: boolean; is_active: boolean }[];
  balances: {
    id: number;
    location_id: number;
    location_code: string;
    location_name: string;
    variant_id: number;
    lot_no: string | null;
    on_hand: number;
    reserved: number;
    in_transit: number;
    available: number;
    variant_sku: string;
    size: string | null;
    colour: string | null;
    sku: string;
    item_name: string;
    uom: string;
    label: string;
  }[];
}

export interface ContactPrefRow {
  id: number;
  phone: string;
  person_name: string | null;
  party_id: number | null;
  party_name: string | null;
  student_id: number | null;
  student_name: string | null;
  school_id: number | null;
  school_name: string | null;
  marketing_opt_in: boolean;
  service_opt_in: boolean;
  opted_in_at: string | null;
  opted_out_at: string | null;
  source: string;
  note: string | null;
  version: number;
  updated_at: string;
}

export type CampaignStatus = "draft" | "pending_approval" | "approved" | "sending" | "sent" | "cancelled";

export interface CampaignFilters {
  school_id?: number | null;
  school_group_id?: number | null;
  class_name?: string | null;
  gender?: string | null;
  bought_item_id?: number | null;
  season?: string | null;
  last_bought_after?: string | null;
  last_bought_before?: string | null;
}

export interface CampaignRow {
  id: number;
  campaign_no: string;
  name: string;
  channel: "whatsapp" | "sms";
  template_name: string | null;
  template_body: string;
  filters: CampaignFilters;
  status: CampaignStatus;
  created_by: number;
  created_by_name: string | null;
  submitted_at: string | null;
  approved_by: number | null;
  approved_by_name: string | null;
  approved_at: string | null;
  sent_at: string | null;
  matched_count: number;
  eligible_count: number;
  skipped_no_consent: number;
  skipped_duplicate: number;
  sent_count: number;
  delivered_count: number;
  failed_count: number;
  queued_count: number;
  notes: string | null;
  version: number;
  created_at: string;
}

export interface CampaignRecipient {
  id?: number;
  phone: string;
  person_name: string | null;
  student_id: number | null;
  party_id: number | null;
  school_id: number | null;
  school_name: string | null;
  class_name: string | null;
  season: string | null;
  rendered_body: string;
  status: string;
  skip_reason: string | null;
  outbox_id?: number | null;
  outbox_status?: string | null;
  sent_at?: string | null;
  delivered_at?: string | null;
  error?: string | null;
}

export interface CampaignDetail extends CampaignRow {
  recipients: CampaignRecipient[];
  recipient_counts: Record<string, number>;
}

export interface CampaignPreview {
  campaign_id: number;
  campaign_no: string;
  channel: "whatsapp" | "sms";
  recipients: CampaignRecipient[];
  summary: {
    matched: number;
    eligible: number;
    skipped_no_consent: number;
    skipped_duplicate: number;
  };
}

/** Format elapsed seconds between stages (e.g. "2d 4h", "45m", "< 1m"). */
export function durationLabel(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds < 0) return "";
  if (seconds < 60) return "< 1m";
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`.replace(" 0m", "");
  const days = Math.floor(hrs / 24);
  const remH = hrs % 24;
  return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
}

export const CAMPAIGN_VARS = ["name", "school", "class", "season"] as const;

/** Render a live sample message preview matching server placeholder substitution (`{name}`, `{school}`, `{class}`, `{season}`). */
export function renderCampaignPreview(
  templateBody: string,
  sample: Partial<Record<(typeof CAMPAIGN_VARS)[number], string>> = {},
): string {
  const vars: Record<string, string> = {
    name: sample.name || "Aarav Kumar",
    school: sample.school || "St. Mary's School",
    class: sample.class || "Class 6",
    season: sample.season || "2026-27",
  };
  return templateBody.replace(/\{(name|school|class|season)\}/g, (_, k: string) => vars[k] ?? "");
}

export const SHOWING_OUTCOMES: { value: ShowingOutcome; label: string }[] = [
  { value: "pending", label: "Pending feedback" },
  { value: "liked", label: "Liked" },
  { value: "changes_requested", label: "Changes requested" },
  { value: "rejected", label: "Rejected" },
];

export const DEV_VERSION_STATUSES: { value: DevVersionStatus; label: string }[] = [
  { value: "draft", label: "Draft" },
  { value: "ready", label: "Ready to show" },
  { value: "approved", label: "Approved" },
  { value: "superseded", label: "Superseded" },
  { value: "rejected", label: "Rejected" },
];
