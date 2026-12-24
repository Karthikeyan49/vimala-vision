/* eslint-disable react-refresh/only-export-components -- This shared module intentionally supplies stage constants, types and display helpers to all work-card screens. */
import type { ReactNode } from "react";
import { Check } from "lucide-react";
import type { ExportSpec } from "@/lib/exportColumns";
import { formatDate, formatQty } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { cn } from "@/lib/utils";

/*
 * What the job-card screens share: the stages a card passes through, how old a card is, the
 * shapes the API returns, and the pieces drawn on more than one screen (the ERP list and drawer,
 * the print and the unit's phone app).
 */

/** The processes a job card passes through, in order. The card is IN the stage it shows. */
export const STAGES = ["cutting", "stitching", "finishing", "qc", "packed", "done"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = { cutting: "Cutting", stitching: "Stitching", finishing: "Finishing", qc: "QC", packed: "Packed", done: "Done" };
export const stageLabel = (s: string | null | undefined) => (s && s in STAGE_LABEL ? STAGE_LABEL[s as Stage] : "—");
/** Pieces of a size still to be received for the first time. A piece at the unit for rework comes back through Receive rework, so it is not counted here. */
export const stillToCome = (wo: Pick<JobDetail, "rework">, l: { variant_id: number; planned_qty: number; good_qty: number }) =>
  Math.max(0, l.planned_qty - l.good_qty - (wo.rework?.lines.find((r) => r.variant_id === l.variant_id)?.pending ?? 0));

/** A piece typed as rejected is no longer a good one: while Good and Rejected add up to the pieces expected, Good goes down with it. */
export const goodAfterReject = (expected: number, good: string | undefined, rejected: string | undefined, next: string | undefined) =>
  Number(good || 0) + Number(rejected || 0) === expected ? String(Math.max(0, expected - Number(next || 0))) : good ?? "";

/**
 * Why issuing the card's main material now would be EXTRA (a re-cut, a shortage), or null while it is still due:
 * a fabric card whose cutting stage is over, or a card whose planned fabric / cut pieces / goods are all out.
 * The server asks for a reason in the same cases (WorkOrderController::extraIssue).
 */
export function extraIssueReason(wo: { wo_no: string; issue_kind: string; current_stage: string | null; planned_metres: number; planned_pcs: number; reconciliation: { issued_metres: number; issued_sets: number } }): string | null {
  if (wo.issue_kind === "fabric") {
    if ((wo.current_stage ?? "cutting") !== "cutting") return `Cutting is already finished on ${wo.wo_no}.`;
    if (wo.planned_metres > 0 && wo.reconciliation.issued_metres >= wo.planned_metres - 0.0005) return `The planned ${+wo.planned_metres.toFixed(3)} m has already been issued.`;
    return null;
  }
  if (wo.planned_pcs > 0 && wo.reconciliation.issued_sets >= wo.planned_pcs - 0.0005) return `All ${+wo.planned_pcs.toFixed(3)} planned ${wo.issue_kind === "goods" ? "pieces" : "sets"} have already been issued.`;
  return null;
}

export const nextStageOf = (s: string | null | undefined): Stage | null => {
  const i = STAGES.indexOf((s ?? "cutting") as Stage);
  return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1] : null;
};

/** Job cards still open: the unit has them, or is waiting for the material. */
export const OPEN_STATUSES = ["released", "fabric_issued", "in_progress", "part_received"];
/** A unit may move the stage once it holds material, until the card is closed. */
export const STAGEABLE = ["fabric_issued", "in_progress", "part_received", "completed"];

export type AgeTone = "ok" | "warn" | "late";

export interface AgeInfo {
  age_days: number | null;
  expected_days: number | null;
  days_left: number | null;
  age_pct: number | null;
  overdue: boolean;
  age_tone: AgeTone | null;
}

/** Summary of the latest stage with recorded sizes, returned on the Work Cards list. */
export interface JobRowStageProgress {
  stage: Stage;
  label: string;
  done: number;
  expected: number;
}

/** Edit state of a work card, matching WorkOrderController::editMeta. */
export type WorkCardEditMode = "full" | "details" | "none";

export function workCardEditState(wo: { status: string; edit_mode?: WorkCardEditMode; edit_reason?: string | null }): { mode: WorkCardEditMode; reason: string | null } {
  if (wo.edit_mode) return { mode: wo.edit_mode, reason: wo.edit_reason ?? null };
  if (wo.status === "completed") return { mode: "none", reason: "Completed work cards cannot be edited." };
  if (wo.status === "closed") return { mode: "none", reason: "Closed work cards cannot be edited." };
  if (wo.status === "cancelled") return { mode: "none", reason: "Cancelled work cards cannot be edited." };
  if (wo.status === "draft" || wo.status === "released") return { mode: "full", reason: null };
  return { mode: "details", reason: "Material is issued or work has started — garment, sizes, quantities and fabric cannot be changed." };
}

/** A job card as the list returns it. */
export interface JobRow extends AgeInfo {
  id: number; wo_no: string; work_type: string; issue_kind: "fabric" | "cut_pieces" | "goods"; status: string; priority: string; due_date: string; start_date: string; planned_pcs: number; planned_metres: number;
  variance_status: string; current_stage: Stage | null; stage_progress?: JobRowStageProgress | null; expected_return_date: string | null; first_issued_on: string | null; pattern_name: string | null; school_id: number | null; school_name: string | null;
  batch_id: number | null; batch_no: string | null; unit_location_id: number; unit_name: string; style_name: string; style_sku: string; so_no: string | null; size_mix: string | null;
  issued_m: number; issued_sets: number; good_pcs: number; pending_pcs: number; late: boolean;
  edit_mode?: WorkCardEditMode; edit_reason?: string | null;
}

export interface Reconciliation {
  material_difference_m?: number; material_difference_sets?: number;
  issued_metres: number; used_metres: number; returned_metres: number; scrap_metres: number; remaining_metres: number; good_pcs: number; rejected_pcs: number; actual_m_per_pc: number | null;
  issued_sets: number; used_sets: number; returned_sets: number; lost_sets: number; remaining_sets: number;
}

export interface JobWorkAdjustment {
  id: number;
  wo_id: number;
  variant_id: number;
  size: string | null;
  variant_sku: string;
  rework_event_id: number;
  event: string;
  event_date: string;
  note?: string | null;
  pcs: number;
  rate: number | null;
  amount: number | null;
  bill_id: number | null;
  bill_no: string | null;
  bill_date: string | null;
}

export interface StageProgress {
  stage: Stage; label: string; expected_total: number; done_total: number | null; short: number | null;
  remaining_total?: number | null;
  finished_at: string | null; by_name: string | null; finished: boolean; per_size: boolean;
  lines: { variant_id: number; size: string; expected: number; done: number | null; remaining?: number | null; expected_from_stage?: Stage | null }[];
}

/** One job card in full (GET /work-orders/{id}). */
export interface JobDetail extends AgeInfo {
  delay_reason?: string | null; next_step?: string | null; followed_up_at?: string | null; missing_pcs?: number | null; missing_action?: "charge" | "forgive" | null;
  acknowledgment?: { created_at: string; by_name: string | null } | null;
  stage_started_at?: string | null; stage_age_days?: number | null;
  plan_id?: number | null; plan_no?: string | null; pattern_id?: number | null;
  variance_approval_id?: number | null; variance_recount?: boolean; variance_requested_by?: number | null; variance_requested_by_name?: string | null;
  pending_terms_approval?: { id: number; request_no: string; reason: string; requested_by: number; requested_by_name: string | null; payload: { previous_rate?: number | null; job_rate?: number } } | null;
  split_from_id?: number | null; split_from_no?: string | null;
  split_children?: { id: number; wo_no: string; status: string; unit_name: string; planned_pcs: number }[];
  reservations?: { variant_id: number; location_id: number; kind: string; qty: number; open_qty: number; location_name: string; label: string }[];
  cuts?: { id: number; cut_no: string; cut_date: string; status: string; pieces_sets?: number; metres_used?: number; metres_wastage?: number; output_name?: string }[];
  remaining_variants?: { variant_id: number; size: string | null; variant_sku: string; planned_qty: number; good_qty: number }[];
  unit_notices?: { id: number; kind: "dispatch" | "material_request"; notice_date: string; note: string | null; receipt_id: number | null; created_at: string; created_by_name: string | null; lines: { variant_id: number; size: string | null; variant_sku: string; qty: number }[] }[];
  unclassified_rejects?: { variant_id: number; size: string | null; qty: number }[];
  job_worker_id?: number | null; billed_job_charge?: number; unbilled_job_charge?: number | null; job_billing_difference?: number | null;
  job_adjustments?: JobWorkAdjustment[];
  job_bills?: { id: number; bill_no: string; bill_date: string; status: string; card_amount: number; total: number; paid: number; bill_due: number }[];
  id: number; wo_no: string; work_type: string; issue_kind: "fabric" | "cut_pieces" | "goods"; status: string; priority: string; unit_location_id: number; unit_name: string; job_worker_name: string | null;
  output_item_id: number; style_name: string; style_sku: string; needs_labelling?: boolean; barcode_per_piece?: boolean; school_id: number | null; school_name: string | null; batch_id: number | null; batch_no: string | null; batch_season: string | null;
  pattern_name: string | null; current_stage: Stage | null; next_stage: Stage | null; first_issued_on: string | null; expected_return_date: string | null;
  fabric_variant_id: number | null; fabric_name: string | null; fabric_sku: string | null; fabric_source_location_id: number; source_name: string; receipt_location_id: number; receipt_location_name: string;
  bom_version: number | null; metres_per_pc: number; planned_pcs: number; planned_metres: number; pending_pcs: number; start_date: string; due_date: string; buffer_days: number; instructions: string | null;
  job_rate: number | null; job_charge: number | null; so_no: string | null; sales_order_id: number | null; variance_status: string; variance_note: string | null; variance_approved_by_name: string | null;
  close_note: string | null; created_by_name: string | null; late: boolean;
  edit_mode?: WorkCardEditMode; edit_reason?: string | null;
  /** Who has the card (requiremt2.md 6.3 §5) and the people of the linked order whose sizes it makes. */
  assigned_staff_id: number | null; assigned_name: string | null; department: string | null;
  measurements?: { id: number; record_no: string; person_name: string; class_name: string | null; final_size: string | null; fit_type: string; qty: number; measurement_text: string; instructions: string | null }[];
  lines: { id: number; variant_id: number; variant_sku: string; size: string | null; planned_qty: number; good_qty: number; rejected_qty: number; staged_qty?: number | null; pending_qty?: number; rework_qty?: number; rework_done?: number; seconds_qty?: number; seconds_cleared?: number; scrap_pcs?: number }[];
  issues: { id: number; issue_no: string; kind: "fabric" | "cut_pieces" | "goods"; variant_label: string; variant_size: string | null; lot_no: string; from_name: string; metres: number; sets: number; issue_date: string; challan: string | null; created_by_name: string | null; lots?: { lot_no: string; qty: number; roll_id: number | null; roll_no: string | null; width_in: number | null; shade: string | null; supplier_lot: string | null }[] }[];
  receipts: { id: number; receipt_no: string; received_date: string; location_name: string; created_by_name?: string | null; good_pcs: number; rejected_pcs: number; used_metres: number; returned_metres: number; scrap_metres: number; used_sets: number; returned_sets: number; scrap_reason: string | null; variance_reason: string | null; return_challan_no?: string | null; return_challan_date?: string | null; job_rate_snapshot?: number | null; lines?: { variant_id: number; size: string | null; variant_sku: string; good_qty: number; rejected_qty: number; rework_qty: number; seconds_qty: number; scrap_pcs: number }[] }[];
  stage_progress?: StageProgress[];
  /** Omitted by the API without costing.view; never shown by the unit phone app. */
  wages?: { stages: { stage: Stage; label: string; pieces: number | null; rate: number | null; amount: number }[]; total: number };
  wage_events?: { event_id: number; stage: Stage; label: string; is_batch: boolean; worker_id: number | null; worker_name: string | null; pieces: number; rate: number | null; amount: number; created_at: string }[];
  unrecorded_wage_stages?: string[];
  paid_stages?: Stage[];
  stages: { id: number; stage: Stage; finished_stage?: Stage; is_batch?: boolean; worker_id?: number | null; worker_name?: string | null; warning_note?: string | null; warning_reason?: string | null; qty: number | null; note: string | null; created_at: string; updated_by_name: string | null; lines?: { variant_id: number; size: string | null; qty: number; stage: Stage }[] }[];
  reconciliation: Reconciliation;
  trims?: {
    lines: { variant_id: number; label: string; uom: string; required: number; issued: number; returned: number; consumed: number; at_unit: number; to_issue: number; available: number; short: number }[];
    source_location_id: number;
    short: number;
    outstanding: number;
  };
  trim_events?: { id: number; variant_id: number; event: string; qty: number; event_date: string; note: string | null; location_name: string | null; created_by_name: string | null; label: string }[];
  challans?: { id: number; challan_no: string; issue_date: string; value: number; status: string; purpose: "job_work" | "rework"; source?: "own_stock" | "supplier_direct"; grn_id?: number | null; grn_no?: string | null; supplier_name?: string | null; supplier_doc_no?: string | null; supplier_doc_date?: string | null; ewb_no: string | null; pending_qty: number; age_days: number | null; days_left: number | null; flag: "ok" | "warn" | "late" | null; needs_ewb: boolean }[];
  rework?: {
    lines: { variant_id: number; size: string | null; variant_sku: string; pending: number; rework_qty: number; rework_done: number; seconds_qty: number; seconds_cleared: number; scrap_pcs: number; seconds_variant_id?: number | null; seconds_sku?: string | null; seconds_grade?: string | null }[];
    pending: number;
    seconds_pending: number;
    events: { id: number; variant_id: number; event: string; qty: number; event_date: string; note: string | null; challan_id: number | null; location_name: string | null; created_by_name: string | null; label: string }[];
  };
}

export interface UnitSummary { id: number; code: string; name: string; party_id: number | null; worker_name: string | null; worker_mobile: string | null; open_cards: number; overdue_cards: number; pending_pcs: number; fabric_m: number; cut_sets: number }

export interface BatchRow { id: number; batch_no: string; school_id: number; school_name: string; season: string | null; title: string | null; status: string; created_at: string; cards: number; open_cards: number; overdue_cards: number; planned_pcs: number; good_pcs: number; expected_return_date: string | null }

/** The age pill's colours: calm until 75 % of the expected time, amber after, red once it is overdue. */
export const TONE_CLASS: Record<AgeTone, string> = {
  ok: "bg-success/10 text-success border-success/40",
  warn: "bg-warning/10 text-warning border-warning/50",
  late: "bg-destructive/10 text-destructive border-destructive/40",
};

/** "65 d" for an open card that has been issued material; "—" before that. */
export const ageText = (r: AgeInfo) => (r.age_days === null ? "—" : `${r.age_days} d`);

/** "5 days left" / "3 days late" / "due today". */
export function dueText(r: Pick<AgeInfo, "days_left">): string {
  if (r.days_left === null) return "";
  if (r.days_left === 0) return "due today";
  return r.days_left > 0 ? `${r.days_left} day${r.days_left === 1 ? "" : "s"} left` : `${-r.days_left} day${r.days_left === -1 ? "" : "s"} late`;
}

/** Age of an open card as a small coloured pill. */
export function AgePill({ r, long = false }: { r: AgeInfo & { expected_return_date: string | null }; long?: boolean }) {
  if (r.age_tone === null) return <span className="text-muted-foreground">—</span>;
  return (
    <span title={r.expected_return_date ? `Back by ${formatDate(r.expected_return_date)}` : undefined}
      className={cn("inline-flex items-center rounded border px-1.5 py-0.5 text-xs font-medium tabular-nums", TONE_CLASS[r.age_tone])}>
      {ageText(r)}{long && r.expected_days ? ` of ${r.expected_days}` : ""}
    </span>
  );
}

/**
 * The stages as a row of steps: finished ones ticked, the current one filled, the rest hollow. With
 * `onPick`, a step ahead can be tapped (the unit moves the card forward, never back).
 */
export function StageStepper({ current, progress, onPick, busy = false, className }: { current: string | null | undefined; progress?: StageProgress[]; onPick?: (s: Stage) => void; busy?: boolean; className?: string }) {
  const at = STAGES.indexOf((current ?? "cutting") as Stage);
  return (
    <ol className={cn("flex items-start", className)} aria-label="Process stage">
      {STAGES.map((s, i) => {
        const passed = i < at || (current === "done" && i === at);
        const here = i === at && current !== "done";
        const canPick = !!onPick && i > at && !busy;
        const counts = progress?.find((p) => p.stage === s);
        const dot = (
          <span className={cn("flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-semibold",
            passed ? "border-success bg-success text-success-foreground" : here ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/30 bg-card text-muted-foreground")}>
            {passed ? <Check className="h-4 w-4" /> : i + 1}
          </span>
        );
        return (
          <li key={s} className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center">
            <div className="flex w-full items-center">
              <span className={cn("h-0.5 flex-1", i === 0 ? "bg-transparent" : i <= at ? "bg-success" : "bg-muted-foreground/20")} />
              {canPick ? <button type="button" onClick={() => onPick?.(s)} aria-label={`Move to ${STAGE_LABEL[s]}`} className="cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{dot}</button> : dot}
              <span className={cn("h-0.5 flex-1", i === STAGES.length - 1 ? "bg-transparent" : i < at ? "bg-success" : "bg-muted-foreground/20")} />
            </div>
            <span className={cn("text-[11px] leading-tight", here ? "font-semibold text-foreground" : "text-muted-foreground")}>{STAGE_LABEL[s]}</span>
            {counts && <span className={cn("text-[10px] tabular-nums", counts.finished && (counts.short ?? 0) > 0 ? "font-semibold text-warning" : "text-muted-foreground")} aria-label={`${STAGE_LABEL[s]}: ${counts.done_total === null ? "unrecorded" : formatQty(counts.done_total)} of ${formatQty(counts.expected_total)} expected`}>
              {counts.done_total === null ? "—" : formatQty(counts.done_total)} / {formatQty(counts.expected_total)}
            </span>}
          </li>
        );
      })}
    </ol>
  );
}

/** A figure with its label, for the drawer's planned-vs-actual row. */
export function Tile({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "red" | "green" | "amber" | "violet" }) {
  const c = tone === "red" ? "text-destructive" : tone === "green" ? "text-success" : tone === "amber" ? "text-warning" : tone === "violet" ? "text-primary" : "";
  return <div className="rounded-lg border bg-card p-3"><p className="text-xs text-muted-foreground">{label}</p><p className={`text-lg font-semibold tabular-nums ${c}`}>{value}</p>{hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}</div>;
}

/** What was issued to the card, in the words of the shop: "200 m" · "40 sets" · both. */
export function issuedText(r: { issued_m: number; issued_sets: number }): string {
  const parts: string[] = [];
  if (r.issued_m > 0) parts.push(`${+r.issued_m.toFixed(2)} m`);
  if (r.issued_sets > 0) parts.push(`${+r.issued_sets.toFixed(2)} sets`);
  return parts.join(" + ") || "—";
}

const num = (key: string, label: string) => ({ key, label, value: (row: unknown) => Number((row as Record<string, unknown>)[key] ?? 0) });
const txt = (key: string, label: string, fmt: (v: string) => string = (v) => v) => ({ key, label, value: (row: unknown) => { const v = (row as Record<string, unknown>)[key]; return v === null || v === undefined || v === "" ? "" : fmt(String(v)); } });

/** The job-card list's Excel export (lib/exportColumns.ts belongs to the foundation, so the spec lives here). */
export const JOB_CARD_EXPORT: ExportSpec = {
  key: "job-cards", title: "Work Cards", date: { label: "Expected back", key: "expected_return_date" },
  columns: [
    txt("wo_no", "Work card"), txt("school_name", "School"), txt("batch_no", "Batch"), txt("style_name", "Garment"), txt("pattern_name", "Pattern"), txt("size_mix", "Sizes"), txt("unit_name", "Unit"),
    txt("current_stage", "Stage", statusLabel),
    { key: "stage_progress", label: "Stage progress", value: (row: unknown) => { const p = (row as JobRow).stage_progress; return p ? `${p.label} ${formatQty(p.done)} / ${formatQty(p.expected)}` : ""; } },
    num("planned_pcs", "Planned pcs"), num("good_pcs", "Received pcs"), num("pending_pcs", "Pending pcs"), num("issued_m", "Fabric issued m"), num("issued_sets", "Cut sets issued"),
    txt("first_issued_on", "First issued", formatDate), txt("expected_return_date", "Expected back", formatDate), num("age_days", "Age (days)"), txt("status", "Status", statusLabel),
  ],
};
