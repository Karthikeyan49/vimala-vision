import type { PlanReadiness, ReadinessIssue, UniformCoverage } from "./readinessHelpers";

/** GET /production-plans/{id} — a school production plan (docs/SCHOOL-PRODUCTION-PLAN.md). */

export type Gender = "boys" | "girls" | "both";
export type PlanStatus = "draft" | "pending_approval" | "approved" | "closed" | "cancelled";

export interface StageProgress {
  cutting: number;
  stitching: number;
  finishing: number;
  qc: number;
  packed: number;
}

export interface PlanCalc {
  formula: string; formula_name?: string; values: Record<string, number> | null; raw: number; result: number; error: string | null; history: string[]; wearer_note?: string | null;
}

export interface PlanLine {
  id: number; pattern_id: number; pattern_code: string; pattern_name: string; group_id: number; group_label: string | null; gender: Gender; item_id: number; variant_id: number; size: string | null;
  students: number; last_year: number; share: number; calc: PlanCalc | null;
  proposed_qty: number; adjusted_qty: number | null; adjust_reason: string | null; working_qty: number; approved_qty: number;
  stock_available: number; stock_allocated: number; stock_served?: number; stock_preparation?: number; stock_quarantine?: number; surplus: number; to_make: number;
  fabric_variant_id: number | null; metres_per_pc: number | null; required_m: number;
  fabrics?: { component_no: number; component: string | null; fabric_variant_id: number; bom_id: number | null; metres_per_pc: number; required_m: number }[];
  released_qty: number; completed_qty: number; pending_release: number; in_production: number;
  rejected_qty?: number; rework_pending_qty?: number; scrap_qty?: number; stage_progress?: StageProgress;
}

export interface PlanPo { po_line_id: number; po_id: number; po_no: string; status: string; expected_date: string; supplier_name: string; qty: number; received_qty: number; rate: number; open_qty: number }

export interface PlanRequisitionRef {
  req_line_id?: number;
  req_id: number;
  req_no: string;
  status: string;
  needed_by?: string | null;
  qty?: number;
  ordered_qty?: number;
  closed_qty?: number;
  covered_qty?: number;
  open_qty: number;
}

export interface PlanFabric {
  id: number; fabric_variant_id: number; label: string; sku: string;
  required_m: number; released_m: number; pending_m: number; held_m: number; holds: { location_id: number; location_name: string; metres: number }[];
  reserved_m: number; issued_m: number; on_requisition_m?: number; requisitions?: PlanRequisitionRef[]; on_order_m: number; received_m: number; to_purchase_m: number; over_ordered_m?: number; free_unheld_m: number;
  supplier_id: number | null; supplier_name: string | null; rate: number | null; po_location_id: number | null; po_location_name: string | null; expected_date: string | null;
  pos: PlanPo[]; other_open_pos: { po_line_id: number; po_id: number; po_no: string; status: string; expected_date: string; supplier_name: string; open_qty: number }[];
}

export interface PlanTrim {
  variant_id: number;
  label: string;
  sku: string;
  uom: string;
  required_qty: number;
  pending_qty: number;
  free_warehouse_qty: number;
  held_qty?: number;
  free_unheld_qty?: number;
  reserved_qty: number;
  issued_qty: number;
  on_order_qty: number;
  pending_approval_po_qty?: number;
  draft_po_qty: number;
  on_requisition_qty: number;
  submitted_req_qty: number;
  draft_req_qty?: number;
  usable_supply_qty?: number;
  awaiting_approval_qty?: number;
  draft_supply_qty?: number;
  short_qty: number;
  short_now_qty: number;
  over_ordered_qty?: number;
  by_warehouse?: { location_id: number; location_name: string; free?: number; qty?: number }[];
  pos?: { po_id: number; po_no: string; status: string; open_qty: number; plan_linked?: boolean }[];
  requisitions?: PlanRequisitionRef[];
}

export interface PlanCostGarmentRow {
  pattern_id: number;
  pattern_code: string;
  pattern_name: string;
  item_id: number;
  quota_pcs: number;
  to_make_pcs: number;
  good_pcs: number;
  planned_cost: number;
  planned_quota_cost: number;
  unpriced_pcs: number;
  actual_fabric_cost: number;
  actual_trim_cost: number;
  actual_consumed_trim_cost: number;
  actual_job_cost: number;
  actual_wage_cost: number;
  actual_overhead_cost: number;
  actual_other_cost: number;
  committed_cost: number;
  actual_cost: number;
  material_wip_cost: number;
  standard_total: number;
  variance_amount: number;
  actual_variance_amount: number;
  agreement_rate: number | null;
  agreement_revenue: number | null;
  agreement_gross_revenue?: number | null;
  projected_margin: number | null;
}

export interface PlanCostSummary {
  scoped: boolean;
  scoped_out_work_orders: number;
  planned: {
    to_make_cost: number;
    quota_cost: number;
    priced_to_make_pcs: number;
    unpriced_to_make_pcs: number;
    total_quota_pcs: number;
  };
  po_spend: { committed: number; received: number };
  actual: {
    fabric_cost: number;
    trim_cost: number;
    consumed_trim_cost: number;
    job_cost: number;
    wage_cost: number;
    overhead_cost: number;
    other_cost: number;
    committed_total_cost: number;
    actual_total_cost: number;
    material_wip_cost: number;
    good_pcs: number;
    cost_per_good_piece: number | null;
    standard_total: number | null;
    variance_amount: number | null;
    actual_variance_amount: number | null;
  };
  agreement: {
    agreement_id: number | null;
    estimated_revenue: number | null;
    estimated_gross_revenue?: number | null;
    revenue_basis?: "ex_gst" | string;
    covered_quota_pcs: number;
    projected_margin: number | null;
    projected_margin_pct: number | null;
  };
  by_garment: PlanCostGarmentRow[];
}

export interface PlanUnitKind {
  id: number;
  name: string;
  party_id: number | null;
  work_type: "in_house" | "job_work";
}

export interface PlanPatternFabric {
  fabric_variant_id: number;
  label: string;
  required_m: number;
}

export interface PlanPattern {
  id: number; pattern_id: number; code: string; name: string; item_id: number; item_name: string;
  sets: number; buffer_pct: number | null; growth_pct: number | null; extra_qty: number | null; priority: number; groups_count: number;
  default_unit_location_id?: number | null;
  groups_summary?: string;
  students?: number;
  garments?: number;
  in_stock?: number;
  in_stock_preparation?: number;
  to_cut?: number;
  fabric_m?: number | null;
  has_cutting_standard?: boolean;
  missing_standard_sizes?: string[];
  fabrics?: PlanPatternFabric[];
  cutting_standard_url?: string;
  sets_source?: "uniform" | "pattern";
  default_sets?: number;
}

export interface PlanPreviewPattern {
  pattern_id: number;
  code: string;
  name: string;
  item_id: number;
  item_name: string;
  sets: number;
  priority: number;
  groups_count: number;
  groups_summary: string;
  students: number;
  garments: number;
  in_stock: number;
  in_stock_preparation?: number;
  to_cut: number;
  fabric_m: number | null;
  has_cutting_standard: boolean;
  missing_standard_sizes: string[];
  fabrics: PlanPatternFabric[];
  cutting_standard_url: string;
  sets_source?: "uniform" | "pattern";
  default_sets?: number;
}

export interface PlanPreviewFabric {
  fabric_variant_id: number;
  label: string;
  sku: string;
  required_m: number;
}

export interface PlanPreview {
  school_id: number;
  season: string;
  formula_id: number;
  agreement_id: number | null;
  buffer_pct: number;
  growth_pct: number;
  extra_qty: number;
  stock_locations: { id: number; name: string }[];
  patterns: PlanPreviewPattern[];
  fabrics: PlanPreviewFabric[];
  /** Why the quota is what it is: students left out, counted once, or sizes split evenly. */
  notes?: string[];
  totals: {
    garments: number;
    in_stock: number;
    to_cut: number;
    fabric_m: number | null;
    missing_standards_count: number;
  };
}

export interface PlanWoSize { variant_id: number; size: string | null; planned_qty: number; good_qty: number; plan_line_id?: number | null; group_label?: string | null }

export interface PlanWo {
  id: number; wo_no: string; status: string; work_type?: "in_house" | "job_work"; job_rate?: number | null; is_overdue?: boolean;
  current_stage: string | null; planned_pcs: number; planned_metres: number; good_pcs: number;
  rejected_pcs?: number; rework_pending_pcs?: number; rework_total_pcs?: number; seconds_pcs?: number; scrap_pcs?: number;
  fabric_reserved: number; start_date: string; due_date: string; expected_return_date: string | null;
  pattern_id?: number | null; pattern_name: string | null; unit_location_id?: number | null; unit_name: string;
  sizes?: PlanWoSize[]; stage_progress?: StageProgress;
}

export interface PlanRevisionLine { id: number; pattern: string; group: string | null; gender: Gender; variant_id: number; size: string | null; students: number; last_year: number; proposed: number; adjusted: number | null; reason: string | null; approved: number; stock: number; to_make: number; metres: number }

export interface PlanRevision {
  id: number; revision: number; reason: string | null; total_qty: number; approved_at: string; approved_by_name: string | null; created_by_name: string | null;
  lines: PlanRevisionLine[]; inputs: { formula?: { name: string; expression: string }; buffer_pct?: number; growth_pct?: number; extra_qty?: number; history?: { season: string | null; from: string | null; to: string | null } };
}

export interface PlanTotals {
  students: number; last_year: number; proposed: number; working: number; approved: number; from_stock: number; served?: number; from_stock_preparation?: number; quarantine_total?: number; surplus: number; to_make: number; released: number; completed: number; pending_release: number; in_production: number;
  fabric_required: number; fabric_held: number; fabric_on_requisition?: number; fabric_on_order: number; fabric_received: number; fabric_to_purchase: number; fabric_reserved: number; fabric_issued: number;
  trims_short_count?: number; overdue_work_orders?: number; rejected_total?: number; rework_pending_total?: number;
}

export interface WearerQuotaAuditItem {
  wrong_gender: "boys" | "girls";
  garment_wearer: "boys" | "girls";
  extra_students: number;
  message: string;
}

/** A uniform item bought ready-made (socks, belts): one row per size. */
export interface PlanBoughtItem {
  item_id: number; variant_id: number; label: string; sku: string; uom: string; size: string | null; students: number; sets: number; buy_pct: number;
  required_qty: number; given_qty: number; in_hand_qty: number; on_order_qty: number; on_requisition_qty: number; short_qty: number; even_split: boolean; kept_for_others?: number;
}

export interface PlanDetail {
  bought_items?: PlanBoughtItem[];
  sales_from?: string | null; sales_from_used?: string | null;
  release_ready?: { pieces: number; source_location_id: number | null; source_name: string | null };
  default_unit_by_pattern?: Record<number, number | null>;
  unallocated_completed?: number;
  id: number; plan_no: string; school_id: number; school_name: string; school_code: string; season: string; title: string | null;
  agreement_id: number | null; agreement_no: string | null; agreement_start_date?: string | null; agreement_end_date?: string | null;
  formula_id: number; formula_name: string; formula_expression: string; buffer_pct: number; growth_pct: number; extra_qty: number; extra_students?: number; needed_by?: string | null;
  history_season: string | null; history_from: string | null; history_to: string | null; stock_locations: { id: number; name: string }[]; stock_location_ids: number[];
  status: PlanStatus; revision: number; revision_reason: string | null; approval_id: number | null; submitted_by: number | null; submitted_by_name: string | null; submitted_at: string | null;
  approved_by_name: string | null; approved_at: string | null; reject_note: string | null; batch_id: number | null; batch_no: string | null; close_note: string | null; notes: string | null;
  version: number; created_by: number | null; created_by_name: string | null; created_at: string; calculated_at: string | null;
  stock_fingerprint?: string | null; current_stock_fingerprint?: string | null; stock_counted_at?: string | null; stock_stale?: boolean;
  recheck_summary?: string;
  patterns: PlanPattern[]; lines: PlanLine[]; fabrics: PlanFabric[]; trims?: PlanTrim[]; warnings: string[]; readiness?: PlanReadiness | null;
  uniform_coverage?: UniformCoverage | null;
  wearer_mismatches?: ReadinessIssue[];
  wearer_missing?: ReadinessIssue[];
  class_range_warnings?: ReadinessIssue[];
  fabric_mismatches?: ReadinessIssue[];
  wearer_quota_audit?: WearerQuotaAuditItem[];
  work_orders: PlanWo[]; revisions: PlanRevision[];
  requisitions?: { id: number; req_no: string; status: string; needed_by?: string | null }[];
  purchase_orders?: { id: number; po_no: string; status: string; expected_date?: string | null; supplier_name?: string | null }[];
  cost_summary?: PlanCostSummary | null;
  approval: { id: number; request_no: string; status: string; decided_at: string | null; decision_note: string | null } | null;
  strength: { rows: { class_label: string; class_name: string; boys: number; girls: number }[]; totals: { boys: number; girls: number; students: number } };
  totals: PlanTotals; steps: { key: string; label: string; state: "done" | "current" | "todo"; note: string }[];
}

export interface PlanListRow {
  id: number; plan_no: string; title: string | null; school_name: string; season: string; status: PlanStatus; revision: number; formula_name: string;
  quota: number; from_stock: number; to_make: number; released: number; completed: number; created_by_name: string | null; created_at: string;
}

export const GENDER_LABEL: Record<Gender, string> = { boys: "Boys", girls: "Girls", both: "Boys & girls" };
