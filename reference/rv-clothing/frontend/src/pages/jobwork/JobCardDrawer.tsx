import { RowActionsMenu } from "@/components/RowActionsMenu";
import { confirmAction } from "@/lib/confirm";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, generatePath } from "react-router-dom";
import { Ban, CalendarDays, CheckCircle2, ChevronsRight, Clock, ExternalLink, Factory, GitFork, GraduationCap, IndianRupee, Lock, PackageCheck, Pencil, Phone, Play, Printer, RotateCcw, Route, ScanBarcode, Scissors, Send, ShieldCheck, Shirt, ShoppingBag, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { workCardNextStep, workCardPipeline } from "@/pages/production/manufacturingSteps";
import { DetailTabs } from "@/components/DetailTabs";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, StaffSelect, VariantPicker } from "@/components/erp/Pickers";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { MiniTable } from "@/components/erp/MiniTable";
import { DateInput, FieldGroup, MoneyInput, NumberStepper, SegmentedControl, SizeQtyGrid, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { days, formatDate, formatDateTime, formatQty, humanise, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import { AttachmentsPanel } from "@/pages/purchase/AttachmentsPanel";
import { CutPiecesPicker, EMPTY_CUT, UnitSelect, cutLines, type CutPick } from "./JobPickers";
import { AgePill, STAGEABLE, STAGES, STAGE_LABEL, StageStepper, Tile, dueText, extraIssueReason, goodAfterReject, stageLabel, stillToCome, workCardEditState, type JobDetail, type Stage } from "./jobwork";
import { StageProgressTables, StageSizeEntry } from "./StageProgress";
import { currentStageProgress, expectedQuantities, stageDoneTotal, stageOverruns, stagePayloadLines, validStageQuantities, type StageQuantities } from "./stageQuantities";
import { WorkCardWages } from "./WorkCardWages";

interface WoCostData {
  actual_variance_amount?: number | null;
  actual_variance_pct?: number | null;
  actual_total_cost?: number;
  actual_cost_per_piece?: number | null;
  material_wip_cost?: number;
  consumed_trim_cost?: number;
  provisional_trim_cost?: number;
  overhead_cost?: number;
  other_cost?: number;
  actual_cost_note?: string | null;
  work_order_id: number;
  wo_no: string;
  style_name: string;
  good_pcs: number;
  lines: { component: string; label: string; qty: number; uom: string; rate: number | null; amount: number }[];
  fabric_cost: number;
  trim_cost: number;
  job_cost: number;
  wage_cost?: number;
  total_cost: number;
  cost_per_piece: number | null;
  standard_per_piece: number | null;
  standard_total: number | null;
  standard_source: string | null;
  variance_amount: number | null;
  variance_pct: number | null;
}

type DrawerMode =
  | "release"
  | "issue"
  | "issue_extra"
  | "receive"
  | "variance"
  | "recount"
  | "close"
  | "cancel"
  | "trims_issue"
  | "trims_return"
  | "rework_receive"
  | "seconds_resolve"
  | "rework_send_back"
  | "assign"
  | "follow_up"
  | "reconcile"
  | "rejects"
  | "actual_cost"
  | "terms"
  | "split"
  | "unit_dispatch"
  | "unit_request"
  | null;

/** The job card's drawer: the stage stepper, ageing, what was issued, trims, challans, rework/seconds, cost, and the next step. */
export function JobCardDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { user, can } = useAuth();
  const isUnit = user?.role === "job_worker";
  const canCost = !isUnit && can("costing.view");
  const canCommercial = !isUnit && can(["costing.view", "accounts.view"]);
  const [tab, setTab] = useState("summary");
  const { data: wo, loading, error, reload } = useRecord<JobDetail>("/work-orders", id);
  const cost = useFetch<WoCostData>(id && canCost ? `/work-orders/${id}/cost` : null);
  const [mode, setMode] = useState<DrawerMode>(null);
  const [stageTo, setStageTo] = useState<Stage | null>(null);
  const [stageBatch, setStageBatch] = useState(false);
  const [noticeForReceive, setNoticeForReceive] = useState<number | null>(null);
  const refresh = () => {
    void reload();
    if (canCost) void cost.reload();
    onChanged();
  };
  const post = async (path: string, body: object = {}) => {
    const action = path.endsWith("/release") ? "Release work card" : "Acknowledge and start";
    if (!(await confirmAction({ title: `${action} ${wo?.wo_no ?? ""}?`, body: "This advances the work order and its material commitments for the production unit.", confirmLabel: action }))) return;
    try {
      const r = await api.post(path, body);
      toast.success(r.message ?? "Done");
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const open = wo && ["fabric_issued", "in_progress", "part_received"].includes(wo.status);
  const rec = wo?.reconciliation;
  const canStage = !!wo && can(["production.stage", "production.manage"]) && STAGEABLE.includes(wo.status) && wo.next_stage !== null;
  const canBatch = !!wo && can(["production.stage", "production.manage"]) && STAGEABLE.includes(wo.status) && wo.current_stage !== "done";
  const canEditTerms = !!wo && !isUnit && can("production.manage") && !["draft", "closed", "cancelled"].includes(wo.status);
  const costVariance = cost.data?.actual_variance_amount === undefined ? cost.data?.variance_amount : cost.data.actual_variance_amount;
  const costVariancePct = cost.data?.actual_variance_pct === undefined ? cost.data?.variance_pct : cost.data.actual_variance_pct;
  const rawStep = wo ? workCardNextStep(wo) : null;
  const step = rawStep && isUnit && ["receive", "reconcile", "variance", "recount", "rejects", "rework_receive", "close"].includes(rawStep.action ?? "")
    ? (open ? { title: `Send dispatch notice from ${wo!.unit_name}`, detail: "Report finished pieces dispatched to the warehouse. Warehouse staff post stock after counting and QC.", action: "unit_dispatch" }
      : { title: "Waiting for warehouse verification", detail: "Warehouse staff handle stock receipt, quality classification and closure.", action: null })
    : rawStep;
  const stepAction = wo && step && (
    step.action === "release" && !isUnit && can("production.manage") ? <Button onClick={() => setMode("release")}>Release</Button> :
    step.action === "issue" && !isUnit && can("production.issue") ? <Button onClick={() => setMode("issue")}>Issue material</Button> :
    step.action === "start" && can(["production.issue", "production.receive", "production.stage"]) ? <Button onClick={() => void post(`/work-orders/${wo.id}/start`)}>Acknowledge and start</Button> :
    step.action === "stage" && canStage ? <Button onClick={() => setStageTo(wo.next_stage)}>Update stage</Button> :
    step.action === "unit_dispatch" && isUnit && open ? <Button onClick={() => setMode("unit_dispatch")}>Send dispatch notice</Button> :
    step.action === "receive" && !isUnit && can("production.receive") ? <Button onClick={() => { setNoticeForReceive(null); setMode("receive"); }}>Receive finished</Button> :
    step.action === "reconcile" && !isUnit && can("production.receive") ? <Button onClick={() => { setNoticeForReceive(null); setMode("reconcile"); }}>Reconcile material</Button> :
    step.action === "variance" && !isUnit && can("production.approve") ? <Button onClick={() => setMode("variance")}>Approve variance</Button> :
    step.action === "recount" && !isUnit && can("production.receive") ? <Button onClick={() => setMode("recount")}>Submit recount</Button> :
    step.action === "rejects" && !isUnit && can(["production.receive", "production.approve"]) ? <Button onClick={() => setMode("rejects")}>Classify rejects</Button> :
    step.action === "rework_receive" && !isUnit && can("production.receive") ? <Button onClick={() => setMode("rework_receive")}>Receive rework</Button> :
    step.action === "history" ? <Button variant="outline" onClick={() => setTab("receipts")}>Review history</Button> :
    step.action === "close" && !isUnit && can("production.approve") ? <Button onClick={() => setMode("close")}>Close work card</Button> : null
  );

  const atUnit = rec ? [rec.remaining_metres > 0 ? qty(rec.remaining_metres, "m") : null, rec.remaining_sets > 0 ? qty(rec.remaining_sets, wo.issue_kind === "goods" ? "pc" : "set") : null].filter(Boolean).join(" + ") : "";
  const given = rec ? [rec.issued_metres > 0 ? qty(rec.issued_metres, "m") : null, rec.issued_sets > 0 ? qty(rec.issued_sets, wo.issue_kind === "goods" ? "pc" : "set") : null].filter(Boolean).join(" + ") : "";
  const perPiece = cost.data?.actual_cost_per_piece ?? cost.data?.cost_per_piece ?? null;
  /** A size column that is there only when some size has it. */
  const sizeColumn = (label: string, of: (l: JobDetail["lines"][number]) => number) => (wo?.lines.some((l) => of(l) > 0)
    ? [{ label, align: "right" as const, render: (l: JobDetail["lines"][number]) => Math.max(0, of(l)) || "—" }] : []);

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      loading={loading}
      error={error}
      wide
      title={wo?.wo_no ?? "Work card"}
      badge={
        wo && (
          <>
            <StatusBadge value={wo.status} />
            {wo.variance_status === "pending" && <StatusBadge value="pending" label="Yield approval needed" />}
            {(wo.rework?.pending ?? 0) > 0 && <StatusBadge value="in_progress" label={`${wo.rework?.pending} rework pending`} />}
            {(wo.rework?.seconds_pending ?? 0) > 0 && <StatusBadge value="pending" label={`${wo.rework?.seconds_pending} seconds in quarantine`} />}
          </>
        )
      }
      subtitle={
        wo &&
        [wo.style_name, wo.school_name].filter(Boolean).join(" · ")
      }
      eyebrow={wo?.created_by_name ? `Made by ${wo.created_by_name}` : undefined}
      facts={wo ? [
        { icon: Factory, label: wo.work_type === "job_work" ? "Job-work unit" : "Unit", value: `${wo.unit_name}${wo.job_worker_name ? ` (${wo.job_worker_name})` : ""}`, href: !isUnit ? `/inventory/locations/${wo.unit_location_id}` : undefined },
        { icon: CalendarDays, label: "Expected back", value: <span className={wo.overdue ? "text-destructive" : undefined}>{formatDate(wo.expected_return_date)}</span> },
        wo.plan_id
          ? { icon: GraduationCap, label: "School job card", value: wo.plan_no, href: `/production/plans/${wo.plan_id}` }
          : { icon: ShoppingBag, label: "Sales order", value: wo.so_no ?? "Not for an order", href: wo.sales_order_id ? `/sales/orders/${wo.sales_order_id}` : undefined },
      ] : undefined}
      figures={wo && rec ? [
        { label: "Pieces back", icon: Shirt, value: `${formatQty(rec.good_pcs)} of ${formatQty(wo.planned_pcs)}`, sub: rec.good_pcs > wo.planned_pcs ? `${formatQty(rec.good_pcs - wo.planned_pcs)} over the plan` : [`${formatQty(wo.pending_pcs)} to come`, rec.rejected_pcs ? `${formatQty(rec.rejected_pcs)} rejected` : null].filter(Boolean).join(" · ") },
        { label: "Material at the unit", icon: Scissors, value: atUnit || "Nothing", sub: given ? `${given} given` : "nothing given yet" },
        { label: "Time with the unit", icon: Clock, value: wo.age_days === null ? "—" : days(wo.age_days), tone: wo.overdue ? "warn" : undefined, sub: wo.age_days === null ? "starts when material is given" : [wo.expected_days ? `of ${wo.expected_days} (${wo.age_pct ?? 0}%)` : null, dueText(wo)].filter(Boolean).join(" · ") },
        canCost && cost.data
          ? { label: "Cost so far", icon: IndianRupee, value: inr(cost.data.actual_total_cost ?? cost.data.total_cost), sub: perPiece != null ? `${inr(perPiece)} a good piece` : "no good pieces yet" }
          : { label: "Stage", icon: Route, value: stageLabel(wo.current_stage), sub: wo.stage_age_days != null ? `for ${days(wo.stage_age_days)}` : "" },
      ] : undefined}
      side={wo && rec && (
        <>
          <Panel title="Details">
            <Facts
              cols={2}
              items={[
              // The batch's job cards together (and its "Close batch") are the Job Cards list filtered by the batch.
              ["Batch", wo.batch_no ? <Link key="b" className="text-primary hover:underline" to={`/production/work-orders?batch_id=${wo.batch_id}`}>{wo.batch_no}{wo.batch_season ? ` · ${wo.batch_season}` : ""}</Link> : null],
              ["Pattern", wo.pattern_name],
              ["Garment", <Link className="text-primary hover:underline" to={`/inventory/items/${wo.output_item_id}`}>{wo.style_name} ({wo.style_sku})</Link>],
              ["Start", formatDate(wo.start_date)],
              ["Material first given", formatDate(wo.first_issued_on)],
              ["Acknowledged at unit", wo.acknowledgment ? `${formatDateTime(wo.acknowledgment.created_at)}${wo.acknowledgment.by_name ? ` · ${wo.acknowledgment.by_name}` : ""}` : "Waiting for acknowledgment"],
              ["Current stage since", wo.stage_started_at ? `${formatDateTime(wo.stage_started_at)}${wo.stage_age_days != null ? ` · ${wo.stage_age_days} days` : ""}` : null],
              ["Split from", wo.split_from_id ? <Link className="text-primary hover:underline" to={`/production/work-orders/${wo.split_from_id}`}>{wo.split_from_no ?? `WO #${wo.split_from_id}`}</Link> : null],
              ["Split into", wo.split_children?.length ? <span key="sc" className="flex flex-wrap gap-2">{wo.split_children.map((ch) => <Link key={ch.id} className="text-primary hover:underline" to={`/production/work-orders/${ch.id}`}>{ch.wo_no} ({ch.unit_name})</Link>)}</span> : null],
              ...(Number(wo.missing_pcs) > 0 ? [["Pieces lost", `${Number(wo.missing_pcs)} · ${wo.missing_action === "charge" ? "charged to the unit" : "not charged"}`] as [string, React.ReactNode]] : []),
              ["Priority", humanise(wo.priority)],
              ["Material from", !isUnit ? <Link className="text-primary hover:underline" to={`/inventory/locations/${wo.fabric_source_location_id}`}>{wo.source_name}</Link> : wo.source_name],
              ["Finished pieces go to", !isUnit ? <Link className="text-primary hover:underline" to={`/inventory/locations/${wo.receipt_location_id}`}>{wo.receipt_location_name}</Link> : wo.receipt_location_name],
              ["Linked order", !wo.plan_id ? null : wo.sales_order_id ? <Link className="text-primary hover:underline" to={`/sales/orders/${wo.sales_order_id}`}>{wo.so_no}</Link> : wo.so_no],
              ["With", <span key="w">{[wo.assigned_name, wo.department].filter(Boolean).join(" · ") || "—"}{!["closed", "cancelled"].includes(wo.status) && can(["production.manage", "production.stage"]) && <Button type="button" size="sm" variant="outline" className="ml-2 h-6 px-2 text-xs" onClick={() => setMode("assign")}>change</Button>}</span>],
              ["Cutting standard", wo.bom_version ? `v${wo.bom_version}` : wo.issue_kind === "cut_pieces" ? "Cut pieces" : "Manual"],
              ...(canCommercial ? [
                ["Job rate", <span key="jr">{wo.job_rate != null ? inr(wo.job_rate) : "—"}{canEditTerms && wo.work_type === "job_work" && <Button type="button" size="sm" variant="outline" className="ml-2 h-6 px-2 text-xs" onClick={() => setMode("terms")}>edit</Button>}</span>],
                ["Job charge so far", wo.job_charge != null ? inr(wo.job_charge) : "—"],
              ] as [string, React.ReactNode][] : []),
              ["Extra days", `${wo.buffer_days} days`],
            ]}
          />
          </Panel>
          {!["draft", "cancelled"].includes(wo.status) && (
            <Panel title="Last call to the unit" icon={Phone} action={!isUnit && !["closed", "cancelled"].includes(wo.status) && can(["production.manage", "production.stage"]) && <Button type="button" size="sm" variant="outline" onClick={() => setMode("follow_up")}>Write follow-up</Button>}>
              {wo.followed_up_at
                ? <Facts cols={2} items={[["When", formatDateTime(wo.followed_up_at)], ["Late because", wo.delay_reason], ["Next", wo.next_step]]} />
                : <p className="text-sm text-muted-foreground">No call written yet.</p>}
            </Panel>
          )}
          {(wo.variance_note || wo.close_note || wo.instructions) && (
            <Panel title="Notes">
              <Facts
                cols={2}
                items={[
                  ["Instructions", wo.instructions],
                  ["Variance", wo.variance_note ? `${wo.variance_note}${wo.variance_approved_by_name ? ` (approved by ${wo.variance_approved_by_name})` : ""}` : null],
                  ["Close note", wo.close_note],
                ].filter(([, v]) => v) as [string, React.ReactNode][]}
              />
            </Panel>
          )}
          <Checks
            items={[
              "More good pieces than planned needs an approval.",
              "Material given must add up: used, returned or written off as lost.",
              "A part receipt leaves the card open for the rest.",
              "A unit moves only its own cards, and only forward.",
            ]}
          />
        </>
      )}
      actions={<>
{wo && !isUnit && can("production.manage") && (() => {
  const edit = workCardEditState(wo);
  return edit.mode !== "none" ? (
    <Button size="sm" variant="outline" asChild><Link to={`/production/work-orders/${wo.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button>
  ) : (
    <Button size="sm" variant="outline" disabled title={edit.reason ?? "This work card cannot be edited."}><Pencil className="h-4 w-4" /> Edit</Button>
  );
})()}
{wo && (<>{wo.status === "draft" && !isUnit && can("production.manage") && step?.action !== "release" && (<Button size="sm" variant="outline" onClick={() => setMode("release")}>
                <Play className="h-4 w-4" /> Release
              </Button>)}
{!isUnit && ["released", "fabric_issued", "in_progress", "part_received"].includes(wo.status) && can("production.issue") && !extraIssueReason(wo) && step?.action !== "issue" && (<Button size="sm" variant="outline" onClick={() => setMode("issue")}>
                <Scissors className="h-4 w-4" /> Issue material
              </Button>)}
{open && !isUnit && can("production.receive") && step?.action !== "receive" && (<Button size="sm" variant="outline" onClick={() => { setNoticeForReceive(null); setMode("receive"); }}>
                <PackageCheck className="h-4 w-4" /> Receive finished
              </Button>)}
{open && isUnit && can("production.stage") && step?.action !== "unit_dispatch" && (<Button size="sm" variant="outline" onClick={() => setMode("unit_dispatch")}>
                <Send className="h-4 w-4" /> Send dispatch notice
              </Button>)}</>)}
{(wo) && <RowActionsMenu ariaLabel="Record actions">{wo && (<>{!isUnit && ["released", "fabric_issued", "in_progress", "part_received"].includes(wo.status) && can("production.issue") && !!extraIssueReason(wo) && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("issue_extra")}>
                <Scissors className="h-4 w-4" /> Issue extra material (re-cut, shortage)
              </Button></DropdownMenuItem>)}
{wo.status === "fabric_issued" && can(["production.issue", "production.receive", "production.stage"]) && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => post(`/work-orders/${wo.id}/start`)}>
                <Play className="h-4 w-4" /> Mark in progress
              </Button></DropdownMenuItem>)}
{isUnit && ["released", "fabric_issued", "in_progress", "part_received"].includes(wo.status) && can("production.stage") && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("unit_request")}>
                <Send className="h-4 w-4" /> Request extra material
              </Button></DropdownMenuItem>)}
{canEditTerms && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("terms")}>
                <Pencil className="h-4 w-4" /> Edit rate / terms
              </Button></DropdownMenuItem>)}
{!isUnit && ["released", "fabric_issued", "in_progress", "part_received"].includes(wo.status) && wo.variance_status !== "pending" && can("production.manage") && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("split")}>
                <GitFork className="h-4 w-4" /> Split / reassign unit
              </Button></DropdownMenuItem>)}
{!isUnit && (wo.rework?.pending ?? 0) > 0 && can("production.receive") && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("rework_receive")}>
                <RotateCcw className="h-4 w-4" /> Receive rework ({wo.rework?.pending})
              </Button></DropdownMenuItem>)}
{!isUnit && (wo.rework?.seconds_pending ?? 0) > 0 && can(["production.receive", "production.approve"]) && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("seconds_resolve")}>
                <ShieldCheck className="h-4 w-4" /> Resolve seconds ({wo.rework?.seconds_pending})
              </Button></DropdownMenuItem>)}
{!isUnit && (rec?.good_pcs ?? 0) > 0 && !["draft", "released", "cancelled"].includes(wo.status) && can(["production.manage", "production.approve"]) && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("rework_send_back")}>
                <Undo2 className="h-4 w-4" /> Send back for rework
              </Button></DropdownMenuItem>)}
{!isUnit && wo.variance_status === "pending" && !wo.variance_recount && can("production.approve") && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("variance")}>
                <ShieldCheck className="h-4 w-4" /> Approve variance
              </Button></DropdownMenuItem>)}
{!isUnit && wo.variance_recount && can("production.receive") && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("recount")}>
                <RotateCcw className="h-4 w-4" /> Submit variance recount
              </Button></DropdownMenuItem>)}
{!isUnit && ["completed", "part_received", "fabric_issued", "in_progress"].includes(wo.status) && can("production.approve") && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("close")}>
                <Lock className="h-4 w-4" /> Close work card
              </Button></DropdownMenuItem>)}
{!isUnit && !["closed", "cancelled"].includes(wo.status) && can("production.manage") && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("cancel")}>
                <Ban className="h-4 w-4" /> Cancel
              </Button></DropdownMenuItem>)}
<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => openPrintPreview(`/print/job-cards/${wo.id}`, `Work card ${wo.wo_no}`)}>
              <Printer className="h-4 w-4" /> Print work card
            </Button></DropdownMenuItem></>)}</RowActionsMenu>}
</>}
    >
      {wo && rec && (
        <>
          {step && <NextStepBanner step={step} action={stepAction} />}
          {!isUnit && wo.pending_terms_approval && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
              <span>Job rate change ({wo.pending_terms_approval.payload.previous_rate == null ? "none" : inr(wo.pending_terms_approval.payload.previous_rate)} → {inr(wo.pending_terms_approval.payload.job_rate ?? 0)}) waiting for owner approval ({wo.pending_terms_approval.request_no}).</span>
              <Link className="font-semibold text-primary underline" to={generatePath("/settings/approvals/:id", { id: String(wo.pending_terms_approval.id) })}>Review approval</Link>
            </div>
          )}
          <Pipeline title="Work card progress" label="Work card pipeline" steps={workCardPipeline(wo)} />
          <DetailTabs value={tab} onValueChange={setTab} tabs={[{ value: "summary", label: "Summary" }, { value: "progress", label: "Materials & progress" }, { value: "receipts", label: "Costs & receipts" }, { value: "timeline", label: "Timeline & files" }]} />
          {tab === "summary" && <>
          {!!wo.unclassified_rejects?.length && <DrawerSection title="Rejected pieces awaiting classification" action={!isUnit && can(["production.receive", "production.approve"]) && <Button size="sm" onClick={() => setMode("rejects")}>Classify rejects</Button>}>
            <MiniTable rows={wo.unclassified_rejects} columns={[{ label: "Size", render: (r) => r.size ?? "—" }, { label: "Unclassified", align: "right", render: (r) => qty(r.qty, "pc") }]} />
          </DrawerSection>}
          <DrawerSection title="Sizes">
            <MiniTable
              rows={wo.lines}
              columns={[
                { label: "Size", render: (l) => <strong>{l.size ?? l.variant_sku}</strong> },
                { label: "Planned", align: "right", render: (l) => l.planned_qty },
                ...(wo.lines.some((l) => l.staged_qty != null) ? [{ label: "At this stage", align: "right" as const, render: (l: JobDetail["lines"][number]) => l.staged_qty ?? "—" }] : []),
                { label: "Good", align: "right", render: (l) => l.good_qty },
                ...sizeColumn("Rejected", (l) => l.rejected_qty),
                ...sizeColumn("Rework pending", (l) => (l.rework_qty ?? 0) - (l.rework_done ?? 0)),
                ...sizeColumn("Seconds", (l) => (l.seconds_qty ?? 0) - (l.seconds_cleared ?? 0)),
                ...sizeColumn("Scrap", (l) => l.scrap_pcs ?? 0),
                { label: "Pending", align: "right", render: (l) => <strong>{Math.max(0, l.planned_qty - l.good_qty)}</strong> },
              ]}
            />
          </DrawerSection>

          {wo.current_stage && STAGEABLE.includes(wo.status) && (
            <DrawerSection
              title="Process stage"
              action={
                <div className="flex flex-wrap gap-2">
                  {canBatch && (
                    <Button size="sm" variant="outline" onClick={() => setStageBatch(true)}>
                      Record batch
                    </Button>
                  )}
                  {canStage && (
                    <Button size="sm" variant="outline" onClick={() => setStageTo(wo.next_stage)}>
                      <ChevronsRight className="h-4 w-4" /> Mark {stageLabel(wo.current_stage).toLowerCase()} done
                    </Button>
                  )}
                </div>
              }
            >
              <StageStepper current={wo.current_stage} progress={wo.stage_progress} onPick={canStage ? setStageTo : undefined} />
              {wo.stages.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Last: {stageLabel(wo.stages[wo.stages.length - 1].stage)} on {formatDateTime(wo.stages[wo.stages.length - 1].created_at)}
                  {wo.stages[wo.stages.length - 1].updated_by_name ? ` by ${wo.stages[wo.stages.length - 1].updated_by_name}` : ""}
                </p>
              )}
            </DrawerSection>
          )}
          {!!wo.measurements?.length && (
            <DrawerSection title={`People on this card (${wo.so_no})`}>
              <MiniTable rows={wo.measurements} columns={[
                { label: "Person", render: (m) => <span><strong>{m.person_name}</strong>{m.class_name && <span className="block text-[11px] text-muted-foreground">Class {m.class_name}</span>}</span> },
                { label: "Size", render: (m) => m.final_size ?? "—" }, { label: "Fit", render: (m) => <StatusBadge value={m.fit_type} /> },
                { label: "Measurements", render: (m) => <span className="text-xs">{m.measurement_text || "—"}</span> }, { label: "Instructions", render: (m) => <span className="text-xs">{m.instructions ?? "—"}</span> },
              ]} />
            </DrawerSection>
          )}
          </>}
          {tab === "progress" && <>
          <DrawerSection title="Material account">
            <Facts
              cols={3}
              items={[
                ...(rec.issued_metres > 0 || wo.issue_kind === "fabric" ? [
                  ["Fabric given", `${qty(rec.issued_metres, "m")} of ${qty(wo.planned_metres, "m")} planned`],
                  ["Used", qty(rec.used_metres, "m")],
                  ["Returned", qty(rec.returned_metres, "m")],
                  ["Scrap", qty(rec.scrap_metres, "m")],
                  ["Metres per piece", <span key="mpp" className={rec.actual_m_per_pc !== null && rec.actual_m_per_pc > wo.metres_per_pc ? "font-semibold text-destructive" : rec.actual_m_per_pc !== null ? "text-success" : ""}>{rec.actual_m_per_pc !== null ? qty(rec.actual_m_per_pc, "m") : "—"} <span className="text-muted-foreground">(plan {qty(wo.metres_per_pc, "m")})</span></span>],
                ] as [string, React.ReactNode][] : []),
                ...(rec.issued_sets > 0 ? [
                  ["Cut sets given", qty(rec.issued_sets, "set")],
                  ["Sets used", qty(rec.used_sets, "set")],
                  ["Sets sent back", `${qty(rec.returned_sets + rec.lost_sets, "set")}${rec.lost_sets ? ` · ${qty(rec.lost_sets, "set")} written off` : ""}`],
                ] as [string, React.ReactNode][] : []),
                ["Still at the unit", <strong key="left" className={atUnit ? "text-warning" : "text-success"}>{atUnit || "Nothing"}</strong>],
              ]}
            />
          </DrawerSection>
          <DrawerSection title="Material issued">
            <MiniTable
              rows={wo.issues}
              defaultSort="issue_date"
              defaultDir="desc"
              empty={wo.issue_kind === "cut_pieces" ? "No cut pieces issued yet" : wo.issue_kind === "goods" ? "No goods sent yet" : "No fabric issued yet"}
              columns={[
                { label: "Issue", render: (i) => i.issue_no },
                { label: "Date", sortKey: "issue_date", render: (i) => formatDate(i.issue_date) },
                { label: "From", render: (i) => i.from_name },
                { label: "Item", render: (i) => (i.kind === "fabric" ? "Fabric" : i.variant_label) },
                {
                  label: "Lot / rolls",
                  render: (i) =>
                    i.lots && i.lots.length > 0 ? (
                      <div className="space-y-0.5 text-xs">
                        {i.lots.map((l, idx) => (
                          <div key={`${l.lot_no}-${idx}`}>
                            {l.roll_id ? <Link className="font-mono text-primary hover:underline" to={`/inventory/rolls/${l.roll_id}`}>{l.roll_no ?? l.lot_no}</Link> : <span className="font-mono">{l.lot_no || "Loose"}</span>}
                            <span className="text-muted-foreground"> ({qty(l.qty, i.kind === "fabric" ? "m" : i.kind === "goods" ? "pc" : "set")}{[l.shade, l.width_in ? `${l.width_in}"` : null, l.supplier_lot].filter(Boolean).length ? ` · ${[l.shade, l.width_in ? `${l.width_in}"` : null, l.supplier_lot].filter(Boolean).join(" / ")}` : ""})</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      i.lot_no || "—"
                    ),
                },
                { label: "Quantity", align: "right", render: (i) => (i.kind === "cut_pieces" ? qty(i.sets, "set") : i.kind === "goods" ? qty(i.sets, "pc") : qty(i.metres, "m")) },
                { label: "Challan", render: (i) => i.challan ?? "—" },
              ]}
            />
          </DrawerSection>
          {!!wo.stage_progress?.length && <DrawerSection title="Stages"><StageProgressTables progress={wo.stage_progress} /></DrawerSection>}
          {!isUnit && !!wo.reservations?.length && (
            <DrawerSection title="Open material reservations">
              <MiniTable
                rows={wo.reservations}
                columns={[
                  { label: "Material", render: (r) => r.label },
                  { label: "Kind", render: (r) => humanise(r.kind) },
                  { label: "Location", render: (r) => <Link className="text-primary hover:underline" to={`/inventory/locations/${r.location_id}`}>{r.location_name}</Link> },
                  { label: "Reserved", align: "right", render: (r) => formatQty(r.qty) },
                  { label: "Open", align: "right", render: (r) => <strong>{formatQty(r.open_qty)}</strong> },
                ]}
              />
            </DrawerSection>
          )}

          {!isUnit && (!!wo.cuts?.length || (wo.issue_kind === "cut_pieces" && can("cutting.view"))) && (
            <DrawerSection
              title="Cut orders"
              action={can("cutting.view") && !["closed", "cancelled"].includes(wo.status) && (
                <Button size="sm" variant="outline" asChild>
                  <Link to={`/production/cutting/new?wo=${wo.id}${wo.school_id ? `&school=${wo.school_id}` : ""}`}>Plan a cut</Link>
                </Button>
              )}
            >
              <MiniTable
                rows={wo.cuts ?? []}
                empty="No linked cut orders yet"
                columns={[
                  { label: "Cut", render: (c) => <Link className="font-medium text-primary hover:underline" to={`/production/cutting/${c.id}`}>{c.cut_no}</Link> },
                  { label: "Date", render: (c) => formatDate(c.cut_date) },
                  { label: "Cut piece", render: (c) => c.output_name ?? "—" },
                  { label: "Sets", align: "right", render: (c) => c.pieces_sets != null ? qty(c.pieces_sets, "set") : "—" },
                  { label: "Used", align: "right", render: (c) => c.metres_used != null ? qty(c.metres_used, "m") : "—" },
                  { label: "Waste", align: "right", render: (c) => c.metres_wastage != null ? qty(c.metres_wastage, "m") : "—" },
                  { label: "Status", render: (c) => <StatusBadge value={c.status === "posted" ? "cut" : c.status} /> },
                ]}
              />
            </DrawerSection>
          )}

          {!!wo.unit_notices?.length && (
            <DrawerSection title="Messages from the unit">
              <MiniTable
                rows={wo.unit_notices}
                columns={[
                  { label: "Date", render: (n) => formatDate(n.notice_date) },
                  { label: "Type", render: (n) => <StatusBadge value={n.kind === "dispatch" ? "in_transit" : "pending"} label={n.kind === "dispatch" ? "Dispatch notice" : "Material request"} /> },
                  { label: "Details", render: (n) => n.kind === "dispatch" ? n.lines.map((l) => `${l.size ?? l.variant_sku} × ${l.qty}`).join(", ") : (n.note ?? "—") },
                  { label: "Note", render: (n) => n.kind === "dispatch" ? (n.note ?? "—") : (n.created_by_name ?? "—") },
                  { label: "Status", render: (n) => n.kind === "material_request" ? "Logged" : n.receipt_id ? <StatusBadge value="completed" label="Received" /> : <StatusBadge value="pending" label="Awaiting warehouse count" /> },
                  ...(!isUnit && open && can("production.receive") ? [{
                    label: "",
                    align: "right" as const,
                    render: (n: NonNullable<JobDetail["unit_notices"]>[number]) => n.kind === "dispatch" && !n.receipt_id ? (
                      <Button size="sm" variant="outline" onClick={() => { setNoticeForReceive(n.id); setMode("receive"); }}>Receive notice</Button>
                    ) : null,
                  }] : []),
                ]}
              />
            </DrawerSection>
          )}

          {wo.trims && (
            <DrawerSection
              title="Trims"
              action={
                <div className="flex flex-wrap gap-2">
                  {!isUnit && ["released", "fabric_issued", "in_progress", "part_received"].includes(wo.status) && can("production.issue") && (
                    <Button size="sm" variant="outline" onClick={() => setMode("trims_issue")}>
                      Issue trims
                    </Button>
                  )}
                  {!isUnit && wo.trims.lines.some((t) => t.at_unit > 0) && can(["production.issue", "production.receive"]) && (
                    <Button size="sm" variant="outline" onClick={() => setMode("trims_return")}>
                      Return unused trims
                    </Button>
                  )}
                </div>
              }
            >
              {wo.trims.short > 0 && (
                <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
                  {wo.trims.short} trim item{wo.trims.short === 1 ? " is" : "s are"} short at {wo.source_name}.
                </p>
              )}
              <MiniTable
                rows={wo.trims.lines}
                empty="No trims listed for this garment. Use Issue trims to send one."
                columns={[
                  { label: "Trim", render: (t) => <strong>{t.label}</strong> },
                  { label: "Required", align: "right", render: (t) => qty(t.required, t.uom) },
                  { label: "Issued", align: "right", render: (t) => (t.issued ? qty(t.issued, t.uom) : "—") },
                  { label: "Consumed", align: "right", render: (t) => (t.consumed ? qty(t.consumed, t.uom) : "—") },
                  { label: "Returned", align: "right", render: (t) => (t.returned ? qty(t.returned, t.uom) : "—") },
                  { label: "At unit", align: "right", render: (t) => (t.at_unit ? qty(t.at_unit, t.uom) : "—") },
                  { label: "Free at source", align: "right", render: (t) => qty(t.available, t.uom) },
                  {
                    label: "Short",
                    align: "right",
                    render: (t) => (t.short > 0 ? <strong className="text-destructive">{qty(t.short, t.uom)}</strong> : "—"),
                  },
                ]}
              />
              {!!wo.trim_events?.length && (
                <div className="space-y-1.5 pt-2">
                  <h4 className="text-xs font-medium text-muted-foreground">Trim issue & consumption log</h4>
                  <MiniTable
                    rows={wo.trim_events}
                    columns={[
                      { label: "Date", render: (e) => formatDate(e.event_date) },
                      { label: "Trim", render: (e) => e.label },
                      { label: "Event", render: (e) => <StatusBadge value={e.event} label={humanise(e.event)} /> },
                      { label: "Qty", align: "right", render: (e) => formatQty(e.qty) },
                      { label: "Where", render: (e) => e.location_name ?? "—" },
                      { label: "By", render: (e) => e.created_by_name ?? "—" },
                    ]}
                  />
                </div>
              )}
            </DrawerSection>
          )}

          {!isUnit && wo.challans && wo.challans.length > 0 && (
            <DrawerSection title="Job-work challans">
              <MiniTable
                rows={wo.challans}
                defaultSort="issue_date"
                defaultDir="desc"
                columns={[
                  {
                    label: "Challan",
                    render: (c) => (
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link to={`/production/challans/${c.id}`} className="inline-flex items-center gap-1 font-medium text-primary underline">
                            {c.challan_no} <ExternalLink className="h-3 w-3" />
                          </Link>
                          {c.source === "supplier_direct" && (
                            <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                              Direct from supplier
                            </span>
                          )}
                        </div>
                        {c.source === "supplier_direct" && c.grn_id && c.grn_no && (
                          <div className="text-[11px] text-muted-foreground">
                            Receipt{" "}
                            <Link to={`/purchase/receipts/${c.grn_id}`} className="font-medium text-primary underline">
                              {c.grn_no}
                            </Link>
                          </div>
                        )}
                      </div>
                    ),
                  },
                  { label: "Date", sortKey: "issue_date", render: (c) => formatDate(c.issue_date) },
                  { label: "For", render: (c) => (c.purpose === "rework" ? "Rework" : "Job work") },
                  ...(canCommercial ? [{ label: "Value", align: "right" as const, render: (c: NonNullable<JobDetail["challans"]>[number]) => inr(c.value) }] : []),
                  { label: "Pending qty", align: "right", render: (c) => (c.pending_qty > 0 ? formatQty(c.pending_qty) : "—") },
                  { label: "Status", render: (c) => <StatusBadge value={c.status} /> },
                  {
                    label: "Print",
                    align: "right",
                    render: (c) => (
                      <Button size="sm" variant="outline" aria-label={`Print challan ${c.challan_no}`} onClick={() => openPrintPreview(`/print/challans/${c.id}`, `Challan ${c.challan_no}`)}>
                        <Printer className="h-3.5 w-3.5" />
                      </Button>
                    ),
                  },
                ]}
              />
            </DrawerSection>
          )}

          {wo.rework && (wo.rework.lines.length > 0 || wo.rework.events.length > 0) && (
            <DrawerSection
              title="Rework, seconds and scrap"
              action={!isUnit && can("labels.print") && wo.rework.lines.some((l) => l.seconds_cleared > 0) ? (
                <Button size="sm" variant="outline" asChild>
                  <Link to={`/inventory/labels?tab=pieces&wo_id=${wo.id}`}><Printer className="h-3.5 w-3.5" /> Print seconds labels</Link>
                </Button>
              ) : undefined}
            >
              {wo.rework.lines.length > 0 && (
                <MiniTable
                  rows={wo.rework.lines}
                  columns={[
                    { label: "Size", render: (l) => l.size ?? l.variant_sku },
                    { label: "Rework pending", align: "right", render: (l) => l.pending || "—" },
                    { label: "Seconds pending", align: "right", render: (l) => Math.max(0, l.seconds_qty - l.seconds_cleared) || "—" },
                    { label: "Seconds cleared", align: "right", render: (l) => l.seconds_cleared || "—" },
                    { label: "Seconds SKU", render: (l) => l.seconds_sku ? <span className="font-mono text-xs">{l.seconds_sku}{l.seconds_grade ? ` (${l.seconds_grade})` : ""}</span> : "—" },
                    { label: "Scrap", align: "right", render: (l) => l.scrap_pcs || "—" },
                  ]}
                />
              )}
              {wo.rework.events.length > 0 && (
                <MiniTable
                  rows={wo.rework.events}
                  columns={[
                    { label: "Date", render: (e) => formatDate(e.event_date) },
                    { label: "Size / Item", render: (e) => e.label },
                    { label: "Event", render: (e) => <StatusBadge value={e.event} label={humanise(e.event)} /> },
                    { label: "Qty", align: "right", render: (e) => formatQty(e.qty) },
                    { label: "Location", render: (e) => e.location_name ?? "—" },
                    { label: "Note", render: (e) => e.note ?? "—" },
                  ]}
                />
              )}
            </DrawerSection>
          )}

          </>}
          {tab === "receipts" && <>
          <DrawerSection title="Finished-goods receipts">
            <MiniTable
              rows={wo.receipts}
              defaultSort="received_date"
              defaultDir="desc"
              empty="Nothing received yet"
              columns={[
                {
                  label: "Receipt",
                  render: (r) => (
                    <div>
                      <span className="font-medium">{r.receipt_no}</span>
                      {r.return_challan_no && <span className="block text-[11px] text-muted-foreground">Challan {r.return_challan_no}</span>}
                    </div>
                  ),
                },
                { label: "Date", sortKey: "received_date", render: (r) => <span>{formatDate(r.received_date)}{r.created_by_name ? <span className="block text-[11px] text-muted-foreground">by {r.created_by_name}</span> : null}</span> },
                { label: "To", render: (r) => r.location_name },
                {
                  label: "Good / sizes",
                  align: "right",
                  render: (r) => (
                    <div className="text-right">
                      <span className="font-semibold tabular-nums">{r.good_pcs}</span>
                      {!!r.lines?.length && (
                        <span className="block text-[11px] text-muted-foreground">
                          {r.lines.map((l) => `${l.size ?? l.variant_sku}:${l.good_qty}${l.rejected_qty ? `(${l.rejected_qty}r)` : ""}`).join(" · ")}
                        </span>
                      )}
                    </div>
                  ),
                },
                { label: "Rejected", align: "right", render: (r) => r.rejected_pcs || "—" },
                {
                  label: "Used",
                  align: "right",
                  render: (r) => [r.used_metres ? qty(r.used_metres, "m") : null, r.used_sets ? qty(r.used_sets, "set") : null].filter(Boolean).join(" · ") || "—",
                },
                {
                  label: "Returned",
                  align: "right",
                  render: (r) => [r.returned_metres ? qty(r.returned_metres, "m") : null, r.returned_sets ? qty(r.returned_sets, "set") : null].filter(Boolean).join(" · ") || "—",
                },
                { label: "Scrap m", align: "right", render: (r) => (r.scrap_metres ? `${r.scrap_metres} (${r.scrap_reason})` : "—") },
                {
                  label: "Note",
                  render: (r) => (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs">{r.variance_reason ?? ""}</span>
                      {!isUnit && can("labels.print") && wo.barcode_per_piece && r.good_pcs > 0 && (
                        <Link className="text-xs text-primary hover:underline" to={`/inventory/labels?tab=pieces&wo_receipt_id=${r.id}`}>Labels</Link>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </DrawerSection>
          {canCost && cost.data && (rec.good_pcs > 0 || cost.data.total_cost > 0) && (
            <DrawerSection title="Actual vs standard cost" action={can("costing.manage") && <Button size="sm" variant="outline" onClick={() => setMode("actual_cost")}>Record overhead & other cost</Button>}>
              <Facts
                cols={4}
                items={[
                  ["Fabric cost", inr(cost.data.fabric_cost)],
                  ["Trims committed", inr(cost.data.trim_cost)],
                  ["Job charge", inr(cost.data.job_cost)],
                  ["Stage wages", inr(cost.data.wage_cost ?? 0)],
                  ["Total actual cost", <strong key="tc">{inr(cost.data.actual_total_cost ?? cost.data.total_cost)}</strong>],
                  ["Actual / good piece", (cost.data.actual_cost_per_piece ?? cost.data.cost_per_piece) !== null ? <strong>{inr(cost.data.actual_cost_per_piece ?? cost.data.cost_per_piece)}</strong> : "—"],
                  ["Material still at the unit", inr(cost.data.material_wip_cost ?? 0)],
                  ["Trims actually consumed", inr(cost.data.consumed_trim_cost ?? cost.data.trim_cost)],
                  ["Unconsumed trims committed", inr(cost.data.provisional_trim_cost ?? 0)],
                  ["Overhead / other", `${inr(cost.data.overhead_cost ?? 0)} / ${inr(cost.data.other_cost ?? 0)}`],
                  ["Actual cost note", cost.data.actual_cost_note],
                  ["Standard / piece", cost.data.standard_per_piece !== null ? inr(cost.data.standard_per_piece) : "—"],
                  [
                    "Variance",
                    costVariance != null ? (
                      <span className={costVariance > 0 ? "font-semibold text-destructive" : "font-semibold text-success"}>
                        {costVariance > 0 ? "+" : ""}
                        {inr(costVariance)} ({costVariancePct ?? 0}%)
                      </span>
                    ) : (
                      "—"
                    ),
                  ],
                ]}
              />
              {cost.data.lines.length > 0 && (
                <>
                <p className="text-xs text-muted-foreground">The cost lines include trims issued and not returned. Trims not used yet are left out from total actual cost.</p>
                <MiniTable
                  rows={cost.data.lines}
                  columns={[
                    { label: "Component", render: (l) => humanise(l.component) },
                    { label: "Item", render: (l) => l.label },
                    { label: "Qty", align: "right", render: (l) => qty(l.qty, l.uom) },
                    { label: "Rate", align: "right", render: (l) => inr(l.rate) },
                    { label: "Amount", align: "right", render: (l) => inr(l.amount) },
                  ]}
                />
                </>
              )}
            </DrawerSection>
          )}

          {canCommercial && (
          <DrawerSection title="Job-work charges & bills">
            <Facts
              cols={3}
              items={[
                ["Earned on good pieces", wo.job_charge === null ? "No rate recorded" : inr(wo.job_charge)],
                ["Billed", inr(wo.billed_job_charge ?? 0)],
                [
                  "Unbilled",
                  wo.unbilled_job_charge == null ? (
                    "—"
                  ) : wo.unbilled_job_charge < 0 ? (
                    <span className="font-semibold text-destructive">{inr(wo.unbilled_job_charge)} (deduction pending)</span>
                  ) : (
                    inr(wo.unbilled_job_charge)
                  ),
                ],
              ]}
            />
            {!!wo.job_billing_difference && (
              <p className="text-sm text-warning">
                Before rework adjustments were tracked: {inr(wo.job_billing_difference)} differs from receipt-based billable charges after rework. Review the linked bills before billing again.
              </p>
            )}
            {(wo.work_type === "job_work" || (wo.job_adjustments?.length ?? 0) > 0) && (
              <div className="space-y-1.5">
                <h4 className="text-xs font-medium text-muted-foreground">Rework adjustments</h4>
                <MiniTable
                  rows={wo.job_adjustments ?? []}
                  empty="No rework billing adjustments yet"
                  columns={[
                    { label: "Date", render: (a) => formatDate(a.event_date) },
                    { label: "Size", render: (a) => a.size ?? a.variant_sku },
                    { label: "Event", render: (a) => <StatusBadge value={a.event} label={humanise(a.event)} /> },
                    {
                      label: "Pieces",
                      align: "right",
                      render: (a) => (
                        <span className={a.pcs < 0 ? "font-semibold text-destructive" : "font-semibold text-success"}>
                          {a.pcs > 0 ? `+${formatQty(a.pcs)}` : formatQty(a.pcs)}
                        </span>
                      ),
                    },
                    {
                      label: "Amount",
                      align: "right",
                      render: (a) =>
                        a.amount === null ? (
                          <span className="text-xs text-destructive">No rate</span>
                        ) : (
                          <span className={a.amount < 0 ? "font-semibold text-destructive" : "font-semibold text-success"}>
                            {a.amount > 0 ? `+${inr(a.amount)}` : inr(a.amount)}
                          </span>
                        ),
                    },
                    {
                      label: "Billed on",
                      render: (a) =>
                        a.bill_id && a.bill_no ? (
                          can("accounts.view") ? (
                            <Link className="text-primary hover:underline" to={`/accounts/invoices/bills/${a.bill_id}`}>{a.bill_no}</Link>
                          ) : (
                            a.bill_no
                          )
                        ) : (
                          <span className="text-xs text-muted-foreground">Pending</span>
                        ),
                    },
                  ]}
                />
              </div>
            )}
            {can("accounts.view") && <MiniTable rows={wo.job_bills ?? []} empty="No job-work bill linked yet" columns={[
              { label: "Bill", render: (b) => <Link className="text-primary hover:underline" to={`/accounts/invoices/bills/${b.id}`}>{b.bill_no}</Link> },
              { label: "Date", render: (b) => formatDate(b.bill_date) }, { label: "This card", align: "right", render: (b) => inr(b.card_amount) },
              { label: "Bill due", align: "right", render: (b) => inr(b.bill_due) },
            ]} />}
            {wo.job_worker_id && can("accounts.view") && <Link className="text-sm text-primary hover:underline" to={`/accounts/invoices?tab=bills&supplier_id=${wo.job_worker_id}`}>Open job worker bills →</Link>}
          </DrawerSection>
          )}

          {!isUnit && <WorkCardWages wo={wo} />}
          </>}
          {tab === "timeline" && <>
          {wo.stages.length > 0 && (
            <DrawerSection title="Stage history">
              <MiniTable
                rows={[...wo.stages].reverse()}
                defaultSort="created_at"
                defaultDir="desc"
                columns={[
                  { label: "Stage", render: (s) => <span>{stageLabel(s.finished_stage ?? s.stage)}{s.is_batch ? <span className="ml-1 text-xs text-muted-foreground">(batch)</span> : ` → ${stageLabel(s.stage)}`}</span> },
                  { label: "When", sortKey: "created_at", render: (s) => formatDateTime(s.created_at) },
                  { label: "Worker / by", render: (s) => [s.worker_name, s.updated_by_name].filter(Boolean).join(" · ") || "—" },
                  { label: "Pieces", align: "right", render: (s) => s.qty ?? "—" },
                  { label: "Note", render: (s) => <span className="text-xs">{[s.note, s.warning_note, s.warning_reason].filter(Boolean).join(" · ")}</span> },
                ]}
              />
            </DrawerSection>
          )}
          <WorkCardTimelineTab wo={wo} isUnit={isUnit} />
          </>}
        </>
      )}
      {wo && mode === "release" && <ReleaseDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && (mode === "issue" || mode === "issue_extra") && <IssueDialog wo={wo} extra={mode === "issue_extra" ? extraIssueReason(wo) : null} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "follow_up" && <FollowUpDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "assign" && <AssignDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "terms" && <TermsDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "split" && <SplitWorkCardDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "receive" && <ReceiveFinishedDialog wo={wo} initialNoticeId={noticeForReceive} onClose={() => { setMode(null); setNoticeForReceive(null); }} onDone={refresh} />}
      {wo && mode === "reconcile" && <ReceiveFinishedDialog wo={wo} materialOnly onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "unit_dispatch" && <UnitDispatchDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "unit_request" && <UnitMaterialRequestDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "rejects" && <ClassifyRejectsDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "actual_cost" && cost.data && <ActualCostDialog wo={wo} cost={cost.data} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "trims_issue" && <TrimsIssueDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "trims_return" && <TrimsReturnDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "rework_receive" && <ReworkReceiveDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "seconds_resolve" && <SecondsResolveDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "rework_send_back" && <ReworkSendBackDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "variance" && <VarianceDecisionDialog wo={wo} currentUserId={user?.user_id ?? null} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "recount" && <RecountVarianceDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />}
      {wo && mode === "cancel" && (
        <CancelDialog wo={wo} onClose={() => setMode(null)} onDone={refresh} />
      )}
      {wo && mode === "close" && <CloseDialog wo={wo} canCost={canCost} onClose={() => setMode(null)} onDone={refresh} onResolveSeconds={() => setMode("seconds_resolve")} />}
      {wo && stageTo && <StageDialog wo={wo} initial={stageTo} onClose={() => setStageTo(null)} onDone={refresh} />}
      {wo && stageBatch && <StageDialog wo={wo} initial={(wo.current_stage && wo.current_stage !== "done" ? wo.current_stage : "cutting") as Stage} initialBatch onClose={() => setStageBatch(false)} onDone={refresh} />}
    </RecordDrawer>
  );
}

/** Move the card to a later stage, or record a repeatable stage batch with optional worker & overrun reason. */
export function StageDialog({ wo, initial, initialBatch = false, onClose, onDone }: { wo: JobDetail; initial: Stage; initialBatch?: boolean; onClose: () => void; onDone: () => void }) {
  const { user } = useAuth();
  const isUnit = user?.role === "job_worker";
  const curIdx = STAGES.indexOf((wo.current_stage ?? "cutting") as Stage);
  const firstIdx = wo.issue_kind === "fabric" ? 0 : 1;
  const ahead = STAGES.slice(curIdx + 1);
  const batchStages = STAGES.slice(firstIdx, Math.max(firstIdx + 1, curIdx + 1)).filter((s) => s !== "done");
  const [batchMode, setBatchMode] = useState(initialBatch);
  const [f, setF] = useState({ stage: initial as string, batchStage: (wo.current_stage && wo.current_stage !== "done" ? wo.current_stage : batchStages[0] ?? "cutting") as Stage, note: "", warningReason: "", workerId: null as number | null });
  const activeStage = batchMode ? f.batchStage : (wo.current_stage ?? "cutting") as Stage;
  const progress = useMemo(() => {
    const found = wo.stage_progress?.find((p) => p.stage === activeStage);
    if (found) return found;
    return currentStageProgress({ ...wo, current_stage: activeStage });
  }, [wo, activeStage]);
  const [values, setValues] = useState<StageQuantities>(() => expectedQuantities(progress));
  const changeBatchMode = (next: boolean) => {
    setBatchMode(next);
    const st = next ? f.batchStage : (wo.current_stage ?? "cutting") as Stage;
    const p = wo.stage_progress?.find((x) => x.stage === st) ?? currentStageProgress({ ...wo, current_stage: st });
    setValues(expectedQuantities(p));
  };
  const changeBatchStage = (st: Stage) => {
    setF({ ...f, batchStage: st });
    const p = wo.stage_progress?.find((x) => x.stage === st) ?? currentStageProgress({ ...wo, current_stage: st });
    setValues(expectedQuantities(p));
  };
  const overruns = stageOverruns(progress, values);
  const short = stageDoneTotal(values) < progress.expected_total;
  const skippedStages = !batchMode ? STAGES.slice(curIdx + 1, STAGES.indexOf(f.stage as Stage)) : [];
  const skipsPaidStage = skippedStages.some((stage) => wo.paid_stages?.includes(stage));
  const valid = validStageQuantities(progress, values, { allowOverrun: overruns.length > 0 && !!f.warningReason.trim(), requirePositiveTotal: batchMode });

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={batchMode ? `Record ${progress.label.toLowerCase()} batch — ${wo.wo_no}` : `${progress.label} done — move ${wo.wo_no} to ${stageLabel(f.stage)}`}
      confirmSubmit={{
        title: (batchMode ? `Record ${progress.label.toLowerCase()} batch` : `Move ${wo.wo_no} forward`) + "?",
        body: batchMode
          ? `Records ${stageDoneTotal(values)} pieces in ${progress.label} without advancing the stage.`
          : `This records the sizes finished in ${progress.label} and advances the work card to the selected stage.`,
        confirmLabel: batchMode ? "Record batch" : `Move to ${stageLabel(f.stage)}`,
      }}
      size="md"
      disabled={!valid || (skipsPaidStage && !f.warningReason.trim())}
      submitLabel={batchMode ? "Record batch" : `Move to ${stageLabel(f.stage)}`}
      description={`Now at ${stageLabel(wo.current_stage)}. ${batchMode ? "Batches add to the station totals." : "A card only moves forward."}`}
      onSubmit={async ({ idempotencyKey }) => {
        const body: Record<string, unknown> = {
          stage: batchMode ? f.batchStage : f.stage,
          lines: stagePayloadLines(progress, values),
          note: f.note || null,
        };
        if (batchMode) body.record_batch = true;
        if (f.workerId != null) body.worker_id = f.workerId;
        if (f.warningReason.trim()) body.warning_reason = f.warningReason.trim();
        const r = await api.post(`/work-orders/${wo.id}/stage`, body, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      {batchStages.length > 0 && ahead.length > 0 && (
        <SegmentedControl
          value={batchMode ? "batch" : "move"}
          onChange={(v) => changeBatchMode(v === "batch")}
          ariaLabel="Stage action"
          options={[{ value: "move", label: "Advance stage" }, { value: "batch", label: "Record stage batch" }]}
        />
      )}
      {batchMode ? (
        <Field label="Station stage" required>
          {batchStages.length <= 5 ? (
            <SegmentedControl
              ariaLabel="Station stage"
              value={f.batchStage}
              onChange={(v) => changeBatchStage(v as Stage)}
              options={batchStages.map((s) => ({ value: s, label: STAGE_LABEL[s] }))}
            />
          ) : (
            <NativeSelect value={f.batchStage} onChange={(v) => changeBatchStage(v as Stage)} options={batchStages.map((s) => ({ value: s, label: STAGE_LABEL[s] }))} />
          )}
        </Field>
      ) : (
        <Field label="Moves into" required>
          {ahead.length <= 5 ? (
            <SegmentedControl
              ariaLabel="Moves into"
              value={f.stage}
              onChange={(v) => setF({ ...f, stage: v })}
              options={ahead.map((s) => ({ value: s, label: STAGE_LABEL[s] }))}
            />
          ) : (
            <NativeSelect value={f.stage} onChange={(v) => setF({ ...f, stage: v })} options={ahead.map((s) => ({ value: s, label: STAGE_LABEL[s] }))} />
          )}
        </Field>
      )}
      {skippedStages.length > 0 && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
          Skipping {skippedStages.map((s) => STAGE_LABEL[s]).join(", ")}.
        </p>
      )}
      {wo.work_type === "in_house" && !isUnit && (
        <Field label="Worker (optional)" hint="In-house staff attribution for stage wages">
          <StaffSelect value={f.workerId} onChange={(workerId) => setF({ ...f, workerId })} />
        </Field>
      )}
      <StageSizeEntry progress={progress} values={values} onChange={setValues} />
      {(overruns.length > 0 || skipsPaidStage) && (
        <Field label={skipsPaidStage ? (overruns.length ? "Reason for skipping wages and the extra pieces" : "Reason for skipping wages") : "Overrun reason"} required
          hint={skipsPaidStage ? "To record wages, move through each paid stage and enter its pieces." : "Cumulative stage output exceeds expected pieces"}>
          <Textarea rows={2} value={f.warningReason} onChange={(e) => setF({ ...f, warningReason: e.target.value })} />
        </Field>
      )}
      <Field label="Note" hint={short ? "Suggested: explain why fewer pieces were finished." : undefined}>
        <Textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Short of buttons, 5 pieces re-cut" />
      </Field>
    </FormDialog>
  );
}

interface RollChoice {
  id: number;
  roll_no: string;
  barcode?: string | null;
  lot_no: string;
  supplier_lot?: string | null;
  shade?: string | null;
  width_in?: number | null;
  metres_left: number;
  variant_id: number;
}

function IssueDialog({ wo, extra = null, onClose, onDone }: { wo: JobDetail; extra?: string | null; onClose: () => void; onDone: () => void }) {
  const remainingPlan = Math.max(0, wo.planned_metres - wo.reconciliation.issued_metres);
  const kind = wo.issue_kind as "fabric" | "cut_pieces" | "goods";
  const [reason, setReason] = useState("");
  const hasTrimsToIssue = (wo.trims?.lines ?? []).some((t) => t.to_issue > 0);
  const [f, setF] = useState({
    from: wo.fabric_source_location_id as number | null,
    fabricId: wo.fabric_variant_id as number | null,
    lot_no: "",
    metres: extra ? "" : String(+remainingPlan.toFixed(3)),
    issue_date: todayIso(),
    challan: "",
    with_trims: false,
  });
  const [cut, setCut] = useState<CutPick>(EMPTY_CUT);
  const [goods, setGoods] = useState<Record<string, string>>(() =>
    Object.fromEntries(wo.lines.map((l) => [String(l.variant_id), String(Math.max(0, l.planned_qty - l.good_qty))])),
  );
  const [scannedRolls, setScannedRolls] = useState<RollChoice[]>([]);
  const [rollQtys, setRollQtys] = useState<Record<number, string>>({});
  const [scanCode, setScanCode] = useState("");
  const [scanning, setScanning] = useState(false);

  const bal = useFetch<{ totals: { available: number }; lots: { lot_no: string; on_hand: number }[] }>(
    kind === "fabric" && f.fabricId && f.from ? "/stock/balance" : null,
    { variant_id: f.fabricId, location_id: f.from },
  );
  const rollsRes = useFetch<{ items: RollChoice[] }>(
    kind === "fabric" && f.fabricId && f.from ? "/rolls" : null,
    { variant_id: f.fabricId, location_id: f.from, status: "in_stock", per_page: 50 },
  );

  const rolls = useMemo(() => {
    const byId = new Map<number, RollChoice>();
    if (f.from && f.fabricId && !bal.loading && !rollsRes.loading) {
      const metresByLot = new Map(bal.data?.lots.map((lot) => [lot.lot_no, lot.on_hand]));
      for (const roll of rollsRes.data?.items ?? []) {
        const metres = metresByLot.get(roll.lot_no) ?? 0;
        if (metres > 0) byId.set(roll.id, { ...roll, metres_left: metres });
      }
    }
    for (const roll of scannedRolls) byId.set(roll.id, roll);
    return [...byId.values()];
  }, [bal.data, bal.loading, f.fabricId, f.from, rollsRes.data, rollsRes.loading, scannedRolls]);

  const reservedMetres = useMemo(
    () =>
      (wo.reservations ?? [])
        .filter((r) => r.variant_id === f.fabricId && r.location_id === f.from && r.open_qty > 0)
        .reduce((s, r) => s + r.open_qty, 0),
    [wo.reservations, f.fabricId, f.from],
  );

  const selectedRolls = useMemo(
    () =>
      rolls
        .filter((r) => Number(rollQtys[r.id] || 0) > 0)
        .map((r) => ({ roll_id: r.id, lot_no: r.lot_no, metres: Number(rollQtys[r.id]) })),
    [rolls, rollQtys],
  );
  const rollTotal = selectedRolls.reduce((s, r) => s + r.metres, 0);
  const planBySize = useMemo(
    () => Object.fromEntries(wo.lines.map((l) => [l.size ?? "", Math.max(0, l.planned_qty - l.good_qty)])),
    [wo.lines],
  );

  const handleScanRoll = async (raw = scanCode) => {
    const code = raw.trim();
    if (!code || !f.from || scanning) return;
    setScanning(true);
    try {
      const res = await api.get<RollChoice & { places: { location_id: number; on_hand: number }[] }>("/rolls/lookup", { code });
      const roll = res.data;
      if (f.fabricId && roll.variant_id !== f.fabricId) {
        toast.error(`Roll ${roll.roll_no} is for a different fabric variant`);
        return;
      }
      const metres = roll.places.find((place) => place.location_id === f.from)?.on_hand ?? 0;
      if (metres <= 0) {
        toast.error(`Roll ${roll.roll_no} has no metres at the issue location`);
        return;
      }
      const alreadyAdded = scannedRolls.some((x) => x.id === roll.id) || Number(rollQtys[roll.id] || 0) > 0;
      if (alreadyAdded) {
        toast.error(`Roll ${roll.roll_no} is already added to this issue`);
        setScanCode("");
        return;
      }
      setScannedRolls((prev) => (prev.some((x) => x.id === roll.id) ? prev : [...prev, { ...roll, metres_left: metres }]));
      setRollQtys((prev) => {
        if (Number(prev[roll.id] || 0) > 0) return prev;
        const needed = remainingPlan > rollTotal ? Math.min(metres, +(remainingPlan - rollTotal).toFixed(3)) : metres;
        return { ...prev, [roll.id]: String(needed) };
      });
      setScanCode("");
      toast.success(`Added roll ${roll.roll_no} (${qty(metres, "m")})`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setScanning(false);
    }
  };

  const invalidFabric = kind === "fabric" && selectedRolls.length === 0 && Number(f.metres || 0) <= 0;

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`${extra ? "Issue extra material" : "Issue material"} — ${wo.wo_no}`}
      disabled={(!!extra && !reason.trim()) || invalidFabric}
      confirmSubmit={{
        title: `${extra ? "Issue extra material" : "Issue material"} — ${wo.wo_no}?`,
        body: extra
          ? `This is more than the card was planned to get (${extra.replace(/\.$/, "")}). Reason: ${reason.trim()}.`
          : "The selected material quantities will leave the source and be issued to this unit.",
        confirmLabel: kind === "fabric" ? "Issue fabric" : kind === "goods" ? "Send the goods" : "Issue cut pieces",
      }}
      size="lg"
      submitLabel={kind === "fabric" ? "Issue fabric" : kind === "goods" ? "Send the goods" : "Issue cut pieces"}
      description={`To ${wo.unit_name}. The unit holds it as work in progress until it reports the output.`}
      onSubmit={async ({ idempotencyKey }) => {
        const common = {
          issue_date: f.issue_date,
          challan: f.challan || null,
          reason: extra ? reason.trim() : null,
          with_trims: f.with_trims,
          from_location_id: f.from && f.from !== wo.fabric_source_location_id ? f.from : null,
        };
        const body =
          kind === "fabric"
            ? selectedRolls.length > 0
              ? { ...common, kind: "fabric", rolls: selectedRolls, metres: +rollTotal.toFixed(3), variant_id: f.fabricId && f.fabricId !== wo.fabric_variant_id ? f.fabricId : null }
              : { ...common, kind: "fabric", lot_no: f.lot_no, metres: f.metres, variant_id: f.fabricId && f.fabricId !== wo.fabric_variant_id ? f.fabricId : null }
            : kind === "goods"
              ? { ...common, kind: "goods", lines: Object.entries(goods).filter(([, q]) => Number(q) > 0).map(([vid, q]) => ({ variant_id: Number(vid), qty: Number(q) })) }
              : { ...common, kind: "cut_pieces", lines: cutLines(cut) };
        const r = await api.post(`/work-orders/${wo.id}/issue`, body, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      {extra && (
        <div className="space-y-3 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground ">
          <p><strong>{extra}</strong> Issue more only for a re-cut or a shortage; the extra is recorded against this card and shows in its yield.</p>
          <Field label="Why is more needed?" required>
            <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. 6 shirts spoiled at cutting, re-cut needed" autoFocus />
          </Field>
        </div>
      )}
      <Facts
        cols={2}
        items={[
          ["Material", kind === "fabric" ? "Fabric (metres)" : kind === "goods" ? "Bought goods (pieces)" : "Cut pieces (sets)"],
          kind === "fabric" ? ["In stock", `${bal.data ? `${qty(bal.data.totals.available, "m")} free` : "—"}${reservedMetres > 0 ? ` · ${qty(reservedMetres, "m")} reserved for card` : ""}`] : ["Planned output", `${wo.planned_pcs} pcs`],
        ]}
      />
      <FieldGroup cols={2}>
        <Field label="Issue from" required>
          <LocationSelect value={f.from} onChange={(v) => { setF({ ...f, from: v, lot_no: "" }); setRollQtys({}); setScannedRolls([]); }} types={["warehouse", "shop", "stall", "unit"]} disabled={scanning} />
        </Field>
        <Field label="Issue date" required>
          <DateInput value={f.issue_date} onChange={(issue_date) => setF({ ...f, issue_date })} />
        </Field>
        {kind === "fabric" && !wo.fabric_variant_id && (
          <Field label="Fabric" required className="sm:col-span-2">
            <VariantPicker value={f.fabricId} onChange={(v) => { setF({ ...f, fabricId: v?.id ?? null, lot_no: "" }); setRollQtys({}); setScannedRolls([]); }} types={["fabric"]} locationId={f.from} disabled={scanning} />
          </Field>
        )}
        {kind === "fabric" && selectedRolls.length === 0 && (
          <>
            <Field label="Fabric lot" required={rolls.length === 0 && (bal.data?.lots ?? []).some((l) => l.lot_no)} hint={bal.data ? `${qty(bal.data.totals.available, "m")} free there` : undefined}>
              <NativeSelect
                value={f.lot_no}
                onChange={(v) => setF({ ...f, lot_no: v })}
                placeholder="Oldest roll first"
                options={(bal.data?.lots ?? []).filter((l) => l.on_hand > 0).map((l) => ({ value: l.lot_no, label: `${l.lot_no || "No lot"} — ${qty(l.on_hand, "m")}` }))}
              />
            </Field>
            <Field label="Metres issued" required hint={`Planned ${qty(wo.planned_metres, "m")}, issued so far ${qty(wo.reconciliation.issued_metres, "m")}`}>
              <NumberStepper uom="m" allowDecimal step={1} value={f.metres} onChange={(metres) => setF({ ...f, metres })} />
            </Field>
          </>
        )}
      </FieldGroup>
      {kind === "fabric" && (
        <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <Field label="Choose the rolls (left empty: the oldest first)" className="min-w-[14rem] flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <Input data-own-enter=""
                  className="min-w-0 flex-1"
                  value={scanCode}
                  onChange={(e) => setScanCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleScanRoll();
                    }
                  }}
                  placeholder={f.from ? "Scan or type roll barcode / RL-…" : "Choose issue location first"}
                  disabled={!f.from}
                />
                <CameraScanButton onScan={handleScanRoll} disabled={scanning || !f.from} />
                <Button type="button" variant="outline" size="sm" className="min-h-10" disabled={scanning || !f.from || !scanCode.trim()} onClick={() => void handleScanRoll()}>
                  <ScanBarcode className="mr-1.5 h-3.5 w-3.5" />Add roll
                </Button>
              </div>
            </Field>
            {selectedRolls.length > 0 && (
              <p className="text-sm font-medium text-success">
                Selected {selectedRolls.length} roll{selectedRolls.length === 1 ? "" : "s"}: {qty(rollTotal, "m")}
              </p>
            )}
          </div>
          {rolls.length > 0 && (
            <MiniTable
              rows={rolls}
              columns={[
                { label: "Roll", render: (r) => <strong>{r.roll_no}</strong> },
                { label: "Mill Lot", render: (r) => r.supplier_lot ?? "—" },
                { label: "Shade", render: (r) => r.shade ?? "—" },
                { label: "Width", render: (r) => (r.width_in ? `${r.width_in}"` : "—") },
                { label: "Left", align: "right", render: (r) => qty(r.metres_left, "m") },
                {
                  label: "Issue",
                  width: "w-36 min-w-[9rem]",
                  align: "right",
                  render: (r) => (
                    <NumberStepper
                      uom="m"
                      allowDecimal
                      min={0}
                      max={r.metres_left}
                      aria-label={`Issue metres for ${r.roll_no}`}
                      value={rollQtys[r.id] ?? ""}
                      onChange={(v) => setRollQtys((prev) => ({ ...prev, [r.id]: v }))}
                    />
                  ),
                },
              ]}
            />
          )}
        </div>
      )}
      <Field label="Challan / notes">
        <Textarea rows={2} value={f.challan} onChange={(e) => setF({ ...f, challan: e.target.value })} placeholder="e.g. DC-104, 2 rolls packed" />
      </Field>
      {kind === "cut_pieces" && <CutPiecesPicker locationId={f.from} value={cut} onChange={setCut} planBySize={planBySize} />}
      {kind === "goods" && (
        <Field label="Pieces sent for work" hint="Ready garments of the card's sizes: they come back worked (embroidery, printing, alteration)">
          <SizeQtyGrid
            sizes={wo.lines.map((l) => ({ key: String(l.variant_id), label: l.size ?? "Qty" }))}
            values={goods}
            onChange={setGoods}
          />
        </Field>
      )}
      {hasTrimsToIssue && (
        <SwitchRow
          label="Also give the trims it needs, on the same challan"
          checked={f.with_trims}
          onChange={(with_trims) => setF({ ...f, with_trims })}
        />
      )}
    </FormDialog>
  );
}

interface ReceiveLineRow {
  variant_id: number;
  variant_sku: string;
  size: string | null;
  planned_qty: number;
  staged_qty: number | null;
  good_qty: number;
  pending_qty: number;
}

function ReceiveFinishedDialog({ wo, materialOnly = false, initialNoticeId = null, onClose, onDone }: { wo: JobDetail; materialOnly?: boolean; initialNoticeId?: number | null; onClose: () => void; onDone: () => void }) {
  const navigate = useNavigate();
  const rec = wo.reconciliation;
  const hasFabric = rec.issued_metres > 0 || wo.issue_kind === "fabric";
  const openNotices = useMemo(() => (wo.unit_notices ?? []).filter((n) => n.kind === "dispatch" && !n.receipt_id), [wo.unit_notices]);
  const kits = useMemo(() => [...new Map(wo.issues.filter((i) => i.kind === "cut_pieces" || i.kind === "goods").map((i) => [(i as { variant_id?: number }).variant_id ?? 0, i.variant_label])).entries()], [wo.issues]);

  const [noticeId, setNoticeId] = useState<string>(() => (initialNoticeId ? String(initialNoticeId) : ""));
  const [extraLines, setExtraLines] = useState<ReceiveLineRow[]>(() => {
    if (!initialNoticeId) return [];
    const n = (wo.unit_notices ?? []).find((x) => x.id === initialNoticeId);
    if (!n) return [];
    return n.lines
      .filter((nl) => !wo.lines.some((l) => l.variant_id === nl.variant_id))
      .map((nl) => {
        const rv = wo.remaining_variants?.find((v) => v.variant_id === nl.variant_id);
        return { variant_id: nl.variant_id, variant_sku: nl.variant_sku, size: nl.size ?? rv?.size ?? null, planned_qty: rv?.planned_qty ?? 0, staged_qty: null, good_qty: rv?.good_qty ?? 0, pending_qty: 0 };
      });
  });

  const allLines: ReceiveLineRow[] = useMemo(
    () => [
      ...wo.lines.map((l) => ({
        variant_id: l.variant_id,
        variant_sku: l.variant_sku,
        size: l.size,
        planned_qty: l.planned_qty,
        staged_qty: l.staged_qty ?? null,
        good_qty: l.good_qty,
        pending_qty: l.pending_qty ?? Math.max(0, l.planned_qty - l.good_qty),
      })),
      ...extraLines,
    ],
    [wo.lines, extraLines],
  );

  const [good, setGood] = useState<Record<string, string>>(() => {
    if (materialOnly) return Object.fromEntries(wo.lines.map((l) => [String(l.variant_id), "0"]));
    if (initialNoticeId) {
      const n = (wo.unit_notices ?? []).find((x) => x.id === initialNoticeId);
      if (n) return Object.fromEntries(n.lines.map((nl) => [String(nl.variant_id), String(nl.qty)]));
    }
    return Object.fromEntries(wo.lines.map((l) => [String(l.variant_id), String(stillToCome(wo, l))]));
  });
  const [rej, setRej] = useState<Record<string, string>>({});
  const [reworkQty, setReworkQty] = useState<Record<string, string>>({});
  const [secondsQty, setSecondsQty] = useState<Record<string, string>>({});
  const [scrapQty, setScrapQty] = useState<Record<string, string>>({});
  const [back, setBack] = useState<Record<string, string>>({});
  const [usedTrims, setUsedTrims] = useState<Record<string, string>>({});
  const [extraVariantPick, setExtraVariantPick] = useState("");
  const [f, setF] = useState({
    received_date: todayIso(),
    location_id: wo.receipt_location_id as number | null,
    used_metres: materialOnly ? "0" : "",
    returned_metres: "",
    scrap_metres: "",
    scrap_reason: "",
    variance_reason: "",
    return_challan_no: "",
    return_challan_date: "",
  });

  const applyNotice = (nextNoticeId: string) => {
    setNoticeId(nextNoticeId);
    if (!nextNoticeId) return;
    const notice = openNotices.find((n) => n.id === Number(nextNoticeId));
    if (!notice) return;
    const missing = notice.lines
      .filter((nl) => !allLines.some((l) => l.variant_id === nl.variant_id))
      .map((nl) => {
        const rv = wo.remaining_variants?.find((v) => v.variant_id === nl.variant_id);
        return { variant_id: nl.variant_id, variant_sku: nl.variant_sku, size: nl.size ?? rv?.size ?? null, planned_qty: rv?.planned_qty ?? 0, staged_qty: null, good_qty: rv?.good_qty ?? 0, pending_qty: 0 };
      });
    if (missing.length > 0) setExtraLines((prev) => [...prev, ...missing]);
    setGood(Object.fromEntries([...allLines, ...missing].map((l) => [String(l.variant_id), String(notice.lines.find((nl) => nl.variant_id === l.variant_id)?.qty ?? 0)])));
    setRej({});
  };

  const availableExtra = (wo.remaining_variants ?? []).filter((v) => !allLines.some((l) => l.variant_id === v.variant_id));
  const addExtraVariant = () => {
    const pick = availableExtra.find((v) => String(v.variant_id) === extraVariantPick);
    if (!pick) return;
    setExtraLines((prev) => [...prev, { variant_id: pick.variant_id, variant_sku: pick.variant_sku, size: pick.size, planned_qty: pick.planned_qty, staged_qty: null, good_qty: pick.good_qty, pending_qty: 0 }]);
    setGood((prev) => ({ ...prev, [pick.variant_id]: prev[pick.variant_id] ?? "0" }));
    setExtraVariantPick("");
  };

  const goodTotal = allLines.reduce((s, l) => s + (Number(good[l.variant_id] || 0) || 0), 0);
  const rejTotal = allLines.reduce((s, l) => s + (Number(rej[l.variant_id] || 0) || 0), 0);
  const overSize = allLines.some((l) => Number(good[l.variant_id] || 0) > 0 && l.good_qty + Number(good[l.variant_id] || 0) > l.planned_qty + 0.0005);
  const overPiece = !materialOnly && goodTotal > 0 && (overSize || rec.good_pcs + goodTotal > wo.planned_pcs + 0.0005);
  const consumedBefore = rec.used_metres + rec.scrap_metres;
  const overFabric =
    hasFabric &&
    wo.planned_metres > 0 &&
    Number(f.used_metres || 0) + Number(f.scrap_metres || 0) > 0 &&
    consumedBefore + Number(f.used_metres || 0) + Number(f.scrap_metres || 0) > wo.planned_metres + 0.0005;
  const needsVarianceReason = overPiece || overFabric;
  const invalidDisposition = allLines.some((l) => {
    const r = Number(rej[l.variant_id] || 0);
    const d = Number(reworkQty[l.variant_id] || 0) + Number(secondsQty[l.variant_id] || 0) + Number(scrapQty[l.variant_id] || 0);
    return d > r + 0.0005;
  });
  const accounted = Number(f.used_metres || 0) + Number(f.returned_metres || 0) + Number(f.scrap_metres || 0);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Receive finished — ${wo.wo_no}`}
      confirmSubmit={{
        title: `Receive finished — ${wo.wo_no}?`,
        body: wo.needs_labelling
          ? "Good pieces will go into preparation (To prepare) until labelled and marked ready; the unit's work in progress will be reduced."
          : "The entered finished quantities will be received into stock and the unit's work in progress reduced.",
        confirmLabel: "Post receipt",
      }}
      size="lg"
      submitLabel="Post receipt"
      disabled={(hasFabric && f.used_metres.trim() === "") || invalidDisposition || (!materialOnly && needsVarianceReason && !f.variance_reason.trim())}
      description={`${[rec.remaining_metres > 0 ? `${qty(rec.remaining_metres, "m")} of fabric` : null, rec.remaining_sets > 0 ? `${qty(rec.remaining_sets, "set")} of cut pieces` : null].filter(Boolean).join(" and ") || "No material"} at ${wo.unit_name}. Record the real consumption — the system never invents it.`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/work-orders/${wo.id}/receive`,
          {
            received_date: f.received_date,
            location_id: f.location_id,
            used_metres: hasFabric ? f.used_metres : null,
            used_trims: Object.entries(usedTrims).filter(([, q]) => Number(q) > 0).map(([variant_id, q]) => ({ variant_id: Number(variant_id), qty: Number(q) })),
            returned_metres: f.returned_metres || 0,
            scrap_metres: f.scrap_metres || 0,
            scrap_reason: f.scrap_reason || null,
            variance_reason: f.variance_reason || null,
            dispatch_notice_id: !materialOnly && noticeId ? Number(noticeId) : null,
            return_challan_no: !materialOnly && wo.work_type === "job_work" && f.return_challan_no.trim() ? f.return_challan_no.trim() : null,
            return_challan_date: !materialOnly && wo.work_type === "job_work" && f.return_challan_date ? f.return_challan_date : null,
            returned_sets: Object.entries(back)
              .filter(([, q]) => Number(q) > 0)
              .map(([variant_id, q]) => ({ variant_id: Number(variant_id), sets: Number(q) })),
            lines: allLines.map((l) => ({
              variant_id: l.variant_id,
              good_qty: good[l.variant_id] || 0,
              rejected_qty: rej[l.variant_id] || 0,
              rework_qty: reworkQty[l.variant_id] || 0,
              seconds_qty: secondsQty[l.variant_id] || 0,
              scrap_qty: scrapQty[l.variant_id] || 0,
            })),
          },
          { idempotencyKey },
        );
        onDone();
        const totalGood = allLines.reduce((s, l) => s + (Number(good[l.variant_id]) || 0), 0);
        if (wo.needs_labelling && totalGood > 0) {
          toast.info(`${qty(totalGood, "pcs")} waiting in To prepare`, {
            action: { label: "To prepare / Queue labels", onClick: () => navigate("/inventory/labels?tab=queue") },
          });
        }
        return r;
      }}
    >
      {!materialOnly && openNotices.length > 0 && (
        <Field label="Unit dispatch notice (optional — prefills size counts)">
          <NativeSelect
            value={noticeId}
            onChange={applyNotice}
            placeholder="None (enter counts directly)"
            options={openNotices.map((n) => ({
              value: String(n.id),
              label: `${formatDate(n.notice_date)} — ${n.lines.reduce((s, l) => s + l.qty, 0)} pcs${n.note ? ` (${n.note})` : ""}`,
            }))}
          />
        </Field>
      )}
      {!materialOnly && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Piece counts by size</p>
          <MiniTable
            rows={allLines}
            columns={[
              { label: "Size", render: (l) => <strong>{l.size ?? l.variant_sku}</strong> },
              { label: "Planned", align: "right", render: (l) => l.planned_qty },
              { label: "Staged", align: "right", render: (l) => (l.staged_qty != null ? l.staged_qty : "—") },
              { label: "Received", align: "right", render: (l) => l.good_qty },
              { label: "Pending", align: "right", render: (l) => l.pending_qty },
              {
                label: "Good",
                width: "w-28 min-w-[7rem]",
                align: "right",
                render: (l) => (
                  <NumberStepper
                    min={0}
                    aria-label={`Good ${l.size ?? l.variant_sku}`}
                    value={good[l.variant_id] ?? ""}
                    onChange={(v) => setGood((prev) => ({ ...prev, [l.variant_id]: v }))}
                  />
                ),
              },
              {
                label: "Rejected",
                width: "w-28 min-w-[7rem]",
                align: "right",
                render: (l) => (
                  <NumberStepper
                    min={0}
                    aria-label={`Rejected ${l.size ?? l.variant_sku}`}
                    value={rej[l.variant_id] ?? ""}
                    onChange={(v) => {
                      const notice = openNotices.find((n) => String(n.id) === noticeId);
                      const expected = notice ? notice.lines.find((nl) => nl.variant_id === l.variant_id)?.qty ?? 0 : stillToCome(wo, l);
                      setGood((prev) => ({ ...prev, [l.variant_id]: goodAfterReject(expected, prev[l.variant_id], rej[l.variant_id], v) }));
                      setRej((prev) => ({ ...prev, [l.variant_id]: v }));
                    }}
                  />
                ),
              },
            ]}
          />
          {availableExtra.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-56">
                <NativeSelect
                  value={extraVariantPick}
                  onChange={setExtraVariantPick}
                  placeholder="Choose extra style size…"
                  options={availableExtra.map((v) => ({ value: String(v.variant_id), label: `${v.size ?? v.variant_sku} (${v.variant_sku})` }))}
                />
              </div>
              <Button type="button" size="sm" variant="outline" disabled={!extraVariantPick} onClick={addExtraVariant}>
                + Add extra size
              </Button>
            </div>
          )}
        </div>
      )}
      {!materialOnly && rejTotal > 0 && (
        <div className="space-y-2 rounded-lg border bg-warning/5 p-3">
          <p className="text-xs font-medium text-foreground">
            Disposition of the {rejTotal} rejected piece{rejTotal === 1 ? "" : "s"} (rework + seconds + scrap must not exceed rejected per size):
          </p>
          <MiniTable
            rows={allLines.filter((l) => Number(rej[l.variant_id] || 0) > 0)}
            columns={[
              { label: "Size", render: (l) => <strong>{l.size ?? l.variant_sku}</strong> },
              { label: "Rejected", align: "right", render: (l) => Number(rej[l.variant_id] || 0) },
              {
                label: "Rework (unit)",
                width: "w-28 min-w-[7rem]",
                align: "right",
                render: (l) => (
                  <NumberStepper
                    min={0}
                    aria-label={`Rework ${l.size ?? l.variant_sku}`}
                    value={reworkQty[l.variant_id] ?? ""}
                    onChange={(v) => setReworkQty((prev) => ({ ...prev, [l.variant_id]: v }))}
                  />
                ),
              },
              {
                label: "Seconds (quarantine)",
                width: "w-28 min-w-[7rem]",
                align: "right",
                render: (l) => (
                  <NumberStepper
                    min={0}
                    aria-label={`Seconds ${l.size ?? l.variant_sku}`}
                    value={secondsQty[l.variant_id] ?? ""}
                    onChange={(v) => setSecondsQty((prev) => ({ ...prev, [l.variant_id]: v }))}
                  />
                ),
              },
              {
                label: "Scrap",
                width: "w-28 min-w-[7rem]",
                align: "right",
                render: (l) => (
                  <NumberStepper
                    min={0}
                    aria-label={`Scrap ${l.size ?? l.variant_sku}`}
                    value={scrapQty[l.variant_id] ?? ""}
                    onChange={(v) => setScrapQty((prev) => ({ ...prev, [l.variant_id]: v }))}
                  />
                ),
              },
            ]}
          />
          {invalidDisposition && (
            <p className="text-xs font-medium text-destructive">Rework + seconds + scrap exceeds rejected pieces on one or more sizes.</p>
          )}
        </div>
      )}
      <FieldGroup cols={3}>
        <Field label="Received date" required>
          <DateInput value={f.received_date} onChange={(received_date) => setF({ ...f, received_date })} />
        </Field>
        <Field label="Finished pieces go to" required>
          <LocationSelect value={f.location_id} onChange={(v) => setF({ ...f, location_id: v })} types={["warehouse", "shop", "stall", "school", "unit"]} />
        </Field>
        {hasFabric && (
          <Field label="Actual used metres" required>
            <NumberStepper uom="m" allowDecimal step={1} value={f.used_metres} onChange={(used_metres) => setF({ ...f, used_metres })} />
          </Field>
        )}
        {hasFabric && (
          <Field label="Fabric returned metres" hint="Recoverable leftovers go back to the source">
            <NumberStepper uom="m" allowDecimal step={1} value={f.returned_metres} onChange={(returned_metres) => setF({ ...f, returned_metres })} />
          </Field>
        )}
        {hasFabric && (
          <Field label="Waste metres">
            <NumberStepper uom="m" allowDecimal step={0.5} value={f.scrap_metres} onChange={(scrap_metres) => setF({ ...f, scrap_metres })} />
          </Field>
        )}
        {hasFabric && Number(f.scrap_metres) > 0 && (
          <Field label="Scrap reason" required>
            <Textarea rows={2} value={f.scrap_reason} onChange={(e) => setF({ ...f, scrap_reason: e.target.value })} placeholder="e.g. End bit damage" />
          </Field>
        )}
      </FieldGroup>
      {!materialOnly && wo.work_type === "job_work" && (
        <FieldGroup cols={2}>
          <Field label="Job-worker return challan no.">
            <Input value={f.return_challan_no} onChange={(e) => setF({ ...f, return_challan_no: e.target.value })} placeholder="e.g. JW-RC-204" />
          </Field>
          <Field label="Return challan date">
            <DateInput value={f.return_challan_date} onChange={(return_challan_date) => setF({ ...f, return_challan_date })} />
          </Field>
        </FieldGroup>
      )}
      {hasFabric && (
        <p className="text-xs text-muted-foreground">
          Accounting for {qty(accounted, "m")} of {qty(rec.remaining_metres, "m")} at the unit
          {goodTotal > 0 && Number(f.used_metres) > 0 ? ` · ${qty(Number(f.used_metres) / goodTotal, "m")} per piece (plan ${qty(wo.metres_per_pc, "m")})` : ""}
        </p>
      )}
      {rec.remaining_sets > 0 && (
        <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
          <p className="text-sm">
            {qty(rec.remaining_sets, "set")} of cut pieces are at the unit. One set is used up for each piece reported (good or rejected) of the same size.
          </p>
          {kits.length > 0 && (
            <FieldGroup title="Sets the unit sends back unused" cols={3}>
              {kits.map(([vid, label]) => (
                <Field key={vid} label={label}>
                  <NumberStepper uom="set" value={back[vid] ?? ""} onChange={(v) => setBack({ ...back, [vid]: v })} />
                </Field>
              ))}
            </FieldGroup>
          )}
        </div>
      )}
      {needsVarianceReason && !materialOnly && (
        <Field
          label="Why above plan?"
          required
          hint={[
            overPiece ? `${rec.good_pcs + goodTotal} good against ${wo.planned_pcs} planned` : null,
            overFabric ? `cumulative fabric exceeds ${qty(wo.planned_metres, "m")} plan` : null,
          ].filter(Boolean).join(" · ") + " — needs yield-variance approval before closing"}
        >
          <Textarea rows={2} value={f.variance_reason} onChange={(e) => setF({ ...f, variance_reason: e.target.value })} placeholder="e.g. Extra yield from cloth roll" />
        </Field>
      )}
      {!!wo.trims?.lines.some((t) => t.at_unit > 0) && (
        <FieldGroup title="Actual trims used on this receipt" cols={3}>
          {wo.trims.lines
            .filter((t) => t.at_unit > 0)
            .map((t) => (
              <Field key={t.variant_id} label={t.label} hint={`${qty(t.at_unit, t.uom)} at unit`}>
                <NumberStepper uom={t.uom} allowDecimal={t.uom === "m" || t.uom === "kg"} value={usedTrims[t.variant_id] ?? ""} onChange={(v) => setUsedTrims({ ...usedTrims, [t.variant_id]: v })} />
              </Field>
            ))}
        </FieldGroup>
      )}
    </FormDialog>
  );
}

function TrimsIssueDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const baseLines = useMemo(() => wo.trims?.lines ?? [], [wo.trims?.lines]);
  const [fromId, setFromId] = useState<number | null>(wo.fabric_source_location_id);
  const [issueDate, setIssueDate] = useState(todayIso());
  const [qtys, setQtys] = useState<Record<number, string>>(() =>
    Object.fromEntries(baseLines.map((l) => [l.variant_id, String(Math.max(0, l.to_issue))])),
  );
  const [adHoc, setAdHoc] = useState<{ variant_id: number; label: string; uom: string; required: number; issued: number; returned: number; available: number }[]>([]);
  const [adHocPick, setAdHocPick] = useState<number | null>(null);
  const [liveAvail, setLiveAvail] = useState<Record<number, number>>({});

  const rows = useMemo(() => [...baseLines, ...adHoc], [baseLines, adHoc]);
  const variantIdsKey = rows.map((r) => r.variant_id).join(",");

  useEffect(() => {
    if (!fromId || rows.length === 0) return;
    let alive = true;
    void Promise.all(
      rows.map(async (r) => {
        try {
          const res = await api.get<{ totals?: { available?: number } }>("/stock/balance", { variant_id: r.variant_id, location_id: fromId });
          const free = res?.data?.totals?.available;
          if (typeof free === "number") {
            const ownReserved = (wo.reservations ?? [])
              .filter((x) => x.variant_id === r.variant_id && x.location_id === fromId && x.open_qty > 0)
              .reduce((s, x) => s + x.open_qty, 0);
            return [r.variant_id, +(free + ownReserved).toFixed(3)] as const;
          }
        } catch {
          // ignore if balance endpoint unavailable in partial mock
        }
        return null;
      }),
    ).then((pairs) => {
      if (!alive) return;
      const next: Record<number, number> = {};
      for (const p of pairs) if (p) next[p[0]] = p[1];
      if (Object.keys(next).length > 0) setLiveAvail(next);
    });
    return () => { alive = false; };
  }, [fromId, variantIdsKey, wo.reservations]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Issue trims — ${wo.wo_no}`}
      confirmSubmit={{ title: `Issue trims — ${wo.wo_no}?`, body: "The selected trim quantities will be issued to this unit.", confirmLabel: "Issue trims" }}
      submitLabel="Issue trims"
      size="lg"
      onSubmit={async ({ idempotencyKey }) => {
        const payloadLines = Object.entries(qtys)
          .filter(([, q]) => Number(q) > 0)
          .map(([vid, q]) => ({ variant_id: Number(vid), qty: Number(q) }));
        const r = await api.post(
          `/work-orders/${wo.id}/trims/issue`,
          {
            from_location_id: fromId,
            issue_date: issueDate,
            lines: payloadLines,
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <FieldGroup cols={2}>
        <Field label="Issue from" required>
          <LocationSelect value={fromId} onChange={setFromId} types={["warehouse", "shop"]} />
        </Field>
        <Field label="Issue date" required>
          <DateInput value={issueDate} onChange={setIssueDate} />
        </Field>
      </FieldGroup>
      <MiniTable
        rows={rows}
        columns={[
          { label: "Trim", render: (l) => <strong>{l.label}</strong> },
          { label: "Required", align: "right", render: (l) => qty(l.required, l.uom) },
          { label: "Issued so far", align: "right", render: (l) => qty(l.issued - l.returned, l.uom) },
          { label: "Available", align: "right", render: (l) => qty(liveAvail[l.variant_id] ?? l.available, l.uom) },
          {
            label: "Issue now",
            width: "w-36 min-w-[9rem]",
            align: "right",
            render: (l) => (
              <NumberStepper
                uom={l.uom}
                allowDecimal
                min={0}
                value={qtys[l.variant_id] ?? ""}
                onChange={(v) => setQtys({ ...qtys, [l.variant_id]: v })}
              />
            ),
          },
        ]}
      />
      <Field label="Add another trim" hint="For a trim that is not on the list">
        <VariantPicker
          value={adHocPick}
          onChange={(v) => {
            setAdHocPick(null);
            if (!v) return;
            if (!rows.some((r) => r.variant_id === v.id)) {
              setAdHoc((prev) => [...prev, { variant_id: v.id, label: v.label, uom: v.uom || "pc", required: 0, issued: 0, returned: 0, available: 0 }]);
            }
            setQtys((prev) => ({ ...prev, [v.id]: prev[v.id] ?? "1" }));
          }}
          types={["accessory"]}
          locationId={fromId}
        />
      </Field>
    </FormDialog>
  );
}

function TrimsReturnDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const lines = (wo.trims?.lines ?? []).filter((l) => l.at_unit > 0);
  const [toId, setToId] = useState<number | null>(wo.fabric_source_location_id);
  const [returnDate, setReturnDate] = useState(todayIso());
  const [qtys, setQtys] = useState<Record<number, string>>({});
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Return unused trims — ${wo.wo_no}`} confirmSubmit={{ title: (`Return unused trims — ${wo.wo_no}`) + "?", body: "The returned trim quantities will move back into stock.", confirmLabel: "Receive returned trims" }}
      submitLabel="Receive returned trims"
      size="lg"
      onSubmit={async ({ idempotencyKey }) => {
        const payloadLines = Object.entries(qtys)
          .filter(([, q]) => Number(q) > 0)
          .map(([vid, q]) => ({ variant_id: Number(vid), qty: Number(q) }));
        const r = await api.post(
          `/work-orders/${wo.id}/trims/return`,
          {
            to_location_id: toId,
            return_date: returnDate,
            lines: payloadLines,
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <FieldGroup cols={2}>
        <Field label="Return to location" required>
          <LocationSelect value={toId} onChange={setToId} types={["warehouse", "shop"]} />
        </Field>
        <Field label="Return date" required>
          <DateInput value={returnDate} onChange={setReturnDate} />
        </Field>
      </FieldGroup>
      <MiniTable
        rows={lines}
        columns={[
          { label: "Trim", render: (l) => <strong>{l.label}</strong> },
          { label: "At unit", align: "right", render: (l) => qty(l.at_unit, l.uom) },
          {
            label: "Returning now",
            width: "w-36 min-w-[9rem]",
            align: "right",
            render: (l) => (
              <NumberStepper
                uom={l.uom}
                allowDecimal
                min={0}
                max={l.at_unit}
                value={qtys[l.variant_id] ?? ""}
                onChange={(v) => setQtys({ ...qtys, [l.variant_id]: v })}
              />
            ),
          },
        ]}
      />
    </FormDialog>
  );
}

function ReworkReceiveDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const pendingLines = (wo.rework?.lines ?? []).filter((l) => l.pending > 0);
  const sizes = pendingLines.map((l) => ({ key: String(l.variant_id), label: `${l.size ?? l.variant_sku} (${l.pending} pending)` }));
  const [good, setGood] = useState<Record<string, string>>(() =>
    Object.fromEntries(pendingLines.map((l) => [String(l.variant_id), String(l.pending)])),
  );
  const [seconds, setSeconds] = useState<Record<string, string>>({});
  const [scrap, setScrap] = useState<Record<string, string>>({});
  const [date, setDate] = useState(todayIso());
  const [locId, setLocId] = useState<number | null>(wo.receipt_location_id);
  const [note, setNote] = useState("");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Receive reworked pieces — ${wo.wo_no}`}
      description={wo.needs_labelling ? "This item needs our label before sale — good pieces return to preparation (To prepare), not sellable stock yet." : undefined}
      confirmSubmit={{
        title: (`Receive reworked pieces — ${wo.wo_no}`) + "?",
        body: wo.needs_labelling
          ? "Good reworked pieces will return to preparation (To prepare) until labelled and marked ready."
          : "The entered reworked pieces will be received into stock.",
        confirmLabel: "Post rework receipt",
      }}
      submitLabel="Post rework receipt"
      size="lg"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/work-orders/${wo.id}/rework/receive`,
          {
            received_date: date,
            location_id: locId,
            note: note || null,
            lines: pendingLines.map((l) => ({
              variant_id: l.variant_id,
              good_qty: Number(good[l.variant_id] || 0),
              seconds_qty: Number(seconds[l.variant_id] || 0),
              scrap_qty: Number(scrap[l.variant_id] || 0),
            })),
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <Field
        label={wo.needs_labelling ? "Now good (into preparation)" : "Now good (into sellable stock)"}
        hint={wo.needs_labelling ? "Good pieces return to To prepare until labels are printed and marked ready." : undefined}
      >
        <SizeQtyGrid sizes={sizes} values={good} onChange={setGood} autoFocus />
      </Field>
      <Field label="Seconds (into quarantine)">
        <SizeQtyGrid sizes={sizes} values={seconds} onChange={setSeconds} />
      </Field>
      <Field label="Scrapped">
        <SizeQtyGrid sizes={sizes} values={scrap} onChange={setScrap} />
      </Field>
      <FieldGroup cols={3}>
        <Field label="Received date" required>
          <DateInput value={date} onChange={setDate} />
        </Field>
        <Field label="Receive at" required>
          <LocationSelect value={locId} onChange={setLocId} types={["warehouse", "shop", "stall"]} />
        </Field>
        <Field label="Note" className="sm:col-span-3">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Buttons restitched" />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

function SecondsResolveDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const secLines = (wo.rework?.lines ?? []).filter((l) => l.seconds_qty - l.seconds_cleared > 0);
  const sizes = secLines.map((l) => ({ key: String(l.variant_id), label: `${l.size ?? l.variant_sku} (${l.seconds_qty - l.seconds_cleared})` }));
  const [action, setAction] = useState<"restock" | "write_off">("restock");
  const [qtys, setQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries(secLines.map((l) => [String(l.variant_id), String(l.seconds_qty - l.seconds_cleared)])),
  );
  const [locId, setLocId] = useState<number | null>(wo.receipt_location_id);
  const [date, setDate] = useState(todayIso());
  const [reason, setReason] = useState("");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Resolve seconds in quarantine — ${wo.wo_no}`} confirmSubmit={{ title: (`Resolve seconds in quarantine — ${wo.wo_no}`) + "?", body: "The selected seconds will be restocked or permanently written off.", confirmLabel: action === "restock" ? "Restock seconds" : "Write off seconds" }}
      submitLabel={action === "restock" ? "Restock seconds" : "Write off seconds"}
      destructive={action === "write_off"}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/work-orders/${wo.id}/seconds/resolve`,
          {
            action,
            location_id: locId,
            date,
            reason: reason || null,
            lines: secLines.map((l) => ({ variant_id: l.variant_id, qty: Number(qtys[l.variant_id] || 0) })),
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <Field label="Action">
        <SegmentedControl
          value={action}
          onChange={setAction}
          options={[
            { value: "restock", label: "Restock into dedicated seconds SKU (grade seconds)" },
            { value: "write_off", label: "Write off from quarantine" },
          ]}
        />
      </Field>
      {action === "restock" && secLines.some((l) => l.seconds_sku) && (
        <p className="text-xs text-muted-foreground">
          Target seconds SKUs:{" "}
          {secLines.filter((l) => l.seconds_sku).map((l) => `${l.size ?? l.variant_sku} → ${l.seconds_sku}`).join(", ")}
        </p>
      )}
      <Field label="Pieces by size">
        <SizeQtyGrid sizes={sizes} values={qtys} onChange={setQtys} />
      </Field>
      <FieldGroup cols={2}>
        <Field label="Location holding seconds" required>
          <LocationSelect value={locId} onChange={setLocId} types={["warehouse", "shop", "stall"]} />
        </Field>
        <Field label="Date" required>
          <DateInput value={date} onChange={setDate} />
        </Field>
      </FieldGroup>
      <Field label="Reason / note" required={action === "write_off"}>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={action === "write_off" ? "e.g. Stained fabric cannot be sold" : "e.g. Moved to seconds shelf"} />
      </Field>
    </FormDialog>
  );
}

function ReworkSendBackDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const goodLines = wo.lines.filter((l) => l.good_qty > 0);
  const sizes = goodLines.map((l) => ({ key: String(l.variant_id), label: `${l.size ?? l.variant_sku} (${l.good_qty} good)` }));
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [fromId, setFromId] = useState<number | null>(wo.receipt_location_id);
  const [date, setDate] = useState(todayIso());
  const [reason, setReason] = useState("");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Send defective stock back for rework — ${wo.wo_no}`} confirmSubmit={{ title: (`Send defective stock back for rework — ${wo.wo_no}`) + "?", body: "The entered defective quantities will be sent back to this production unit for rework.", confirmLabel: "Send back to unit" }}
      submitLabel="Send back to unit"
      description={wo.work_type === "job_work" ? "Sends pieces back to the job worker and issues a rework delivery challan." : "Sends pieces back to the in-house unit for rework."}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/work-orders/${wo.id}/rework/send-back`,
          {
            from_location_id: fromId,
            date,
            reason,
            lines: goodLines.map((l) => ({ variant_id: l.variant_id, qty: Number(qtys[l.variant_id] || 0) })),
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <Field label="Defective pieces to send back" required>
        <SizeQtyGrid sizes={sizes} values={qtys} onChange={setQtys} autoFocus />
      </Field>
      <FieldGroup cols={2}>
        <Field label="From location" required>
          <LocationSelect value={fromId} onChange={setFromId} types={["warehouse", "shop", "stall"]} />
        </Field>
        <Field label="Date" required>
          <DateInput value={date} onChange={setDate} />
        </Field>
      </FieldGroup>
      <Field label="Defect / rework reason" required>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Collar stitching loose" />
      </Field>
    </FormDialog>
  );
}

function ClassifyRejectsDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const [values, setValues] = useState<Record<string, Record<string, string>>>({ rework: {}, seconds: {}, scrap: {} });
  const [note, setNote] = useState("");
  const rows = wo.unclassified_rejects ?? [];
  const sizes = rows.map((r) => ({ key: String(r.variant_id), label: `${r.size ?? "Size"} (${r.qty} pending)` }));
  return <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Classify rejects — ${wo.wo_no}`} submitLabel="Save QC decision" size="lg"
    description="These pieces were already reported as rejected. Classification does not consume material again."
    onSubmit={async ({ idempotencyKey }) => {
      const r = await api.post(`/work-orders/${wo.id}/rejects/resolve`, { note, lines: rows.map((l) => ({ variant_id: l.variant_id, rework_qty: values.rework[l.variant_id] || 0, seconds_qty: values.seconds[l.variant_id] || 0, scrap_qty: values.scrap[l.variant_id] || 0 })) }, { idempotencyKey });
      onDone(); return r;
    }}>
    {[["rework", "Keep at unit for rework"], ["seconds", "Receive as seconds"], ["scrap", "Scrap"]].map(([key, label]) => <Field key={key} label={label}><SizeQtyGrid sizes={sizes} values={values[key]} onChange={(v) => setValues({ ...values, [key]: v })} /></Field>)}
    <Field label="QC note" required><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
  </FormDialog>;
}

function ActualCostDialog({ wo, cost, onClose, onDone }: { wo: JobDetail; cost: WoCostData; onClose: () => void; onDone: () => void }) {
  const [overhead, setOverhead] = useState(String(cost.overhead_cost ?? 0));
  const [other, setOther] = useState(String(cost.other_cost ?? 0));
  const [note, setNote] = useState(cost.actual_cost_note ?? "");
  return <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Actual cost — ${wo.wo_no}`} size="md" submitLabel="Record actual cost"
    onSubmit={async ({ idempotencyKey }) => {
      const r = await api.put(`/work-orders/${wo.id}/cost`, { overhead_cost: overhead, other_cost: other, note }, { idempotencyKey });
      onDone(); return r;
    }}>
    <FieldGroup cols={2}><Field label="Actual overhead" required><MoneyInput value={overhead} onChange={setOverhead} /></Field><Field label="Other actual cost" required><MoneyInput value={other} onChange={setOther} /></Field></FieldGroup>
    <Field label="Cost note" required><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
  </FormDialog>;
}

function CloseDialog({ wo, canCost = false, onClose, onDone, onResolveSeconds }: {
  wo: JobDetail; canCost?: boolean; onClose: () => void; onDone: () => void; onResolveSeconds: () => void;
}) {
  const rec = wo.reconciliation;
  const [note, setNote] = useState("");
  const [writeOff, setWriteOff] = useState(false);
  const [returnRemaining, setReturnRemaining] = useState(false);
  const [keep, setKeep] = useState(false);
  const [missingAction, setMissingAction] = useState<"" | "not_made" | "forgive" | "charge">("");
  const [missingRate, setMissingRate] = useState("");
  const missing = Math.max(0, +(wo.planned_pcs - rec.good_pcs - rec.rejected_pcs).toFixed(3));
  const short = rec.good_pcs < wo.planned_pcs;
  const left = rec.remaining_metres > 0 || rec.remaining_sets > 0;
  const leftText = [rec.remaining_metres > 0 ? qty(rec.remaining_metres, "m") : null, rec.remaining_sets > 0 ? qty(rec.remaining_sets, "set") : null].filter(Boolean).join(" and ");
  const missingWages = wo.unrecorded_wage_stages ?? [];
  const seconds = wo.rework?.seconds_pending ?? 0;
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Close ${wo.wo_no}`} confirmSubmit={{ title: (`Close ${wo.wo_no}`) + "?", body: "This job will be closed and remaining production work can no longer be reported.", confirmLabel: "Close work card", destructive: true }}
      size="sm"
      submitLabel="Close work card"
      disabled={seconds > 0 || (missing > 0 && !missingAction)}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/work-orders/${wo.id}/close`, { note: note || null, write_off_remaining: writeOff, return_remaining: returnRemaining, ...(keep ? { keep_at_unit: true } : {}), ...(missing > 0 ? { missing_action: missingAction, ...(missingAction === "charge" && missingRate ? { missing_rate: Number(missingRate) } : {}) } : {}) }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      {seconds > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground">
          <span>{seconds} seconds are still in quarantine.</span>
          <Button type="button" variant="outline" size="sm" onClick={onResolveSeconds}>Resolve seconds</Button>
        </div>
      )}
      {canCost && missingWages.length > 0 && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
          Unrecorded in-house stage wages on: {missingWages.map((s) => stageLabel(s)).join(", ")}. Closing leaves skipped stages at ₹0 wages unless recorded before closing.
        </p>
      )}
      <Facts
        cols={2}
        items={[
          ["Fabric issued", qty(rec.issued_metres, "m")],
          ["Used / returned / scrap", `${qty(rec.used_metres, "m")} / ${qty(rec.returned_metres, "m")} / ${qty(rec.scrap_metres, "m")}`],
          ["Cut sets issued", qty(rec.issued_sets, "set")],
          ["Used / returned / lost", `${qty(rec.used_sets, "set")} / ${qty(rec.returned_sets, "set")} / ${qty(rec.lost_sets, "set")}`],
          ["Still at unit", <strong key="r" className={left ? "text-warning" : "text-success"}>{left ? leftText : "Nothing"}</strong>],
          ["Good pieces", `${rec.good_pcs} / ${wo.planned_pcs}`],
        ]}
      />
      {(left || wo.trims?.lines.some((t) => t.at_unit > 0)) && <SwitchRow label="Return all unused fabric, cut pieces and trims to the source" checked={returnRemaining} onChange={(v) => { setReturnRemaining(v); if (v) { setWriteOff(false); setKeep(false); } }} />}
      {(left || wo.trims?.lines.some((t) => t.at_unit > 0)) && <SwitchRow label={`Keep it at ${wo.unit_name} as spare for the next job`} checked={keep} onChange={(v) => { setKeep(v); if (v) { setWriteOff(false); setReturnRemaining(false); } }} />}
      {left && <SwitchRow label={`Write off the ${leftText} still at the unit as a recorded loss`} checked={writeOff} onChange={(v) => { setWriteOff(v); if (v) { setReturnRemaining(false); setKeep(false); } }} />}
      {!returnRemaining && !keep && wo.trims?.lines.some((t) => t.at_unit > 0) && <p className="text-xs text-muted-foreground">Remaining trims are recorded as consumed on close. Choose Return all unused if the unit has not used them.</p>}
      {!left && (
        <p className="flex items-center gap-1 text-sm text-success">
          <CheckCircle2 className="h-4 w-4" /> Material reconciles: consumed + returned + scrap = issued.
        </p>
      )}
      {missing > 0 && (
        <Field label={`${missing} pieces are neither received nor rejected. What happened?`} required>
          <SegmentedControl value={missingAction} onChange={setMissingAction} ariaLabel="Missing pieces" options={[{ value: "not_made", label: "Never made" }, { value: "forgive", label: "Lost, no charge" }, ...(wo.work_type === "job_work" ? [{ value: "charge" as const, label: "Lost, charge the unit" }] : [])]} />
        </Field>
      )}
      {missing > 0 && missingAction === "charge" && <Field label="Charge per piece" hint="Empty: the cloth cost of one piece"><MoneyInput value={missingRate} onChange={setMissingRate} /></Field>}
      <Field label="Close note" required={short || writeOff} hint={short ? "Fewer pieces than planned — say why the job closes short" : undefined}>
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. 2 pieces short due to cloth defect" />
      </Field>
    </FormDialog>
  );
}

/** Cancelling a card does not bring the lorry back: say where the cloth is. */
function CancelDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const left = wo.reconciliation.remaining_metres > 0 || wo.reconciliation.remaining_sets > 0 || !!wo.trims?.lines.some((t) => t.at_unit > 0);
  const [material, setMaterial] = useState<"at_unit" | "came_back">("at_unit");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Cancel ${wo.wo_no}`} size="sm" submitLabel="Cancel work card" destructive disabled={!reason.trim()}
      onSubmit={async () => { const r = await api.post(`/work-orders/${wo.id}/cancel`, { reason: reason.trim(), ...(left ? { material } : {}) }); onDone(); return r; }}>
      {left && (
        <Field label="Where is the unused material?">
          <SegmentedControl value={material} onChange={setMaterial} ariaLabel="Where is the unused material" options={[{ value: "at_unit", label: `Still at ${wo.unit_name}` }, { value: "came_back", label: "It came back" }]} />
        </Field>
      )}
      <Field label="Reason" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormDialog>
  );
}

/** What the unit said on the phone: why it is late, the new day, what to do next. */
function FollowUpDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const [why, setWhy] = useState(wo.delay_reason ?? "");
  const [next, setNext] = useState(wo.next_step ?? "");
  const [promise, setPromise] = useState(wo.expected_return_date ?? wo.due_date);
  const moved = promise !== (wo.expected_return_date ?? wo.due_date);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Follow-up · ${wo.wo_no}`} size="sm" submitLabel="Save follow-up" disabled={!why.trim() && !next.trim() && !moved}
      onSubmit={async () => { const r = await api.put(`/work-orders/${wo.id}/follow-up`, { delay_reason: why.trim() || null, next_step: next.trim() || null, ...(moved ? { expected_return_date: promise } : {}) }); onDone(); return r; }}>
      <Field label="Unit promises" hint={`Our due date is ${wo.buffer_days} days after this`}><DateInput value={promise} onChange={setPromise} presets={["+7", "+15"]} /></Field>
      <Field label="Why is it late?"><Input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Power cuts, two tailors on leave" /></Field>
      <Field label="Next step"><Input value={next} onChange={(e) => setNext(e.target.value)} placeholder="e.g. Call again on Monday" /></Field>
    </FormDialog>
  );
}

/** Who has the card now: a person (tailor, cutter) and / or a department. */
function AssignDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const [staff, setStaff] = useState<number | null>(wo.assigned_staff_id);
  const [dept, setDept] = useState(wo.department ?? "");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Who has ${wo.wo_no}`} size="sm" submitLabel="Save"
      onSubmit={async () => { const r = await api.put(`/work-orders/${wo.id}/assign`, { assigned_staff_id: staff, department: dept || null }); onDone(); return r; }}>
      <Field label="Person"><StaffSelect value={staff} onChange={setStaff} /></Field>
      <Field label="Department"><Input value={dept} onChange={(e) => setDept(e.target.value)} placeholder="e.g. Cutting, stitching, embroidery" /></Field>
    </FormDialog>
  );
}

function WorkCardTimelineTab({ wo, isUnit }: { wo: JobDetail; isUnit: boolean }) {
  const events = useMemo(() => {
    const rows: { id: string; when: string; kind: string; detail: string }[] = [];
    for (const i of wo.issues) {
      rows.push({
        id: `issue-${i.id}`,
        when: i.issue_date,
        kind: "Issue",
        detail: `${i.issue_no} · ${i.variant_label} (${i.kind === "fabric" ? qty(i.metres, "m") : qty(i.sets, i.kind === "cut_pieces" ? "set" : "pc")})${i.created_by_name ? ` by ${i.created_by_name}` : ""}`,
      });
    }
    for (const c of wo.cuts ?? []) {
      rows.push({
        id: `cut-${c.id}`,
        when: c.cut_date,
        kind: "Cut order",
        detail: `${c.cut_no} · ${humanise(c.status)}${c.pieces_sets ? ` · ${formatQty(c.pieces_sets)} sets` : ""}`,
      });
    }
    for (const t of wo.trim_events ?? []) {
      rows.push({
        id: `trim-${t.id}`,
        when: t.event_date,
        kind: "Trim",
        detail: `${humanise(t.event)} · ${t.label} (${formatQty(t.qty)})${t.note ? ` — ${t.note}` : ""}`,
      });
    }
    for (const s of wo.stages) {
      rows.push({
        id: `stage-${s.id}`,
        when: s.created_at,
        kind: s.is_batch ? "Stage batch" : "Stage move",
        detail: `${stageLabel(s.finished_stage ?? s.stage)}${s.is_batch ? "" : ` → ${stageLabel(s.stage)}`}${s.qty != null ? ` · ${s.qty} pcs` : ""}${s.worker_name ? ` · ${s.worker_name}` : ""}`,
      });
    }
    for (const n of wo.unit_notices ?? []) {
      rows.push({
        id: `notice-${n.id}`,
        when: n.notice_date,
        kind: "Unit notice",
        detail: `${humanise(n.kind)} · ${n.lines.reduce((acc, l) => acc + l.qty, 0)} pcs${n.receipt_id ? " (received)" : ""}${n.note ? ` — ${n.note}` : ""}`,
      });
    }
    if (!isUnit) {
      for (const r of wo.receipts) {
        rows.push({
          id: `rec-${r.id}`,
          when: r.received_date,
          kind: "Receipt",
          detail: `${r.receipt_no} · ${r.good_pcs} good${r.rejected_pcs ? `, ${r.rejected_pcs} rejected` : ""}${r.created_by_name ? ` by ${r.created_by_name}` : ""}`,
        });
      }
      for (const e of wo.rework?.events ?? []) {
        rows.push({
          id: `rw-${e.id}`,
          when: e.event_date,
          kind: "Rework",
          detail: `${humanise(e.event)} · ${e.label} (${formatQty(e.qty)})${e.note ? ` — ${e.note}` : ""}`,
        });
      }
    }
    return rows.sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0));
  }, [wo, isUnit]);

  return (
    <div className="space-y-4">
      <DrawerSection title="All events">
        <MiniTable
          rows={events}
          empty="No activity recorded yet"
          columns={[
            { label: "When", render: (e) => (e.when.length > 10 ? formatDateTime(e.when) : formatDate(e.when)) },
            { label: "Event", render: (e) => <StatusBadge value={e.kind.toLowerCase()} label={e.kind} /> },
            { label: "Details", render: (e) => e.detail },
          ]}
        />
      </DrawerSection>
      <DrawerSection title="Files">
        <AttachmentsPanel entityType="work_order" entityId={wo.id} />
      </DrawerSection>
    </div>
  );
}

function ReleaseDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const [reserve, setReserve] = useState(false);
  const trimNeedCount = (wo.trims?.lines ?? []).filter((l) => l.required > 0).length;
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Release ${wo.wo_no} to ${wo.unit_name}`}
      size="sm"
      submitLabel="Release card"
      description="Once released, material can be issued and the production unit can see the card."
      onSubmit={async () => {
        const r = await api.post(`/work-orders/${wo.id}/release`, { reserve_on_release: reserve });
        onDone();
        return r;
      }}
    >
      <Facts
        cols={2}
        items={[
          ["Planned output", `${wo.planned_pcs} pcs`],
          ["Fabric plan", wo.planned_metres > 0 ? qty(wo.planned_metres, "m") : "Cut pieces / goods"],
          ["Trims", `${trimNeedCount} line${trimNeedCount === 1 ? "" : "s"}`],
          ["Source location", wo.source_name],
        ]}
      />
      <SwitchRow
        label="Reserve required fabric and trims from source stock on release"
        checked={reserve}
        onChange={setReserve}
      />
    </FormDialog>
  );
}

function TermsDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const isJobWork = wo.work_type === "job_work";
  const hasBookedBills = (wo.billed_job_charge ?? 0) > 0;
  const [f, setF] = useState({
    job_rate: wo.job_rate !== null ? String(wo.job_rate) : "",
    due_date: wo.due_date,
    expected_return_date: wo.expected_return_date ?? wo.due_date,
    priority: wo.priority,
    instructions: wo.instructions ?? "",
    reason: "",
  });

  const rateChanged = isJobWork && f.job_rate.trim() !== "" && Number(f.job_rate) !== (wo.job_rate ?? -1);
  const dueChanged = f.due_date !== wo.due_date;
  const expChanged = f.expected_return_date !== (wo.expected_return_date ?? wo.due_date);
  const prioChanged = f.priority !== wo.priority;
  const instrChanged = f.instructions !== (wo.instructions ?? "");
  const anyChanged = rateChanged || dueChanged || expChanged || prioChanged || instrChanged;

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit terms — ${wo.wo_no}`}
      size="md"
      submitLabel="Save terms"
      disabled={!f.reason.trim() || !anyChanged || (isJobWork && rateChanged && Number(f.job_rate) <= 0)}
      onSubmit={async ({ idempotencyKey }) => {
        const body: Record<string, unknown> = { reason: f.reason.trim() };
        if (rateChanged) body.job_rate = Number(f.job_rate);
        if (dueChanged) body.due_date = f.due_date;
        if (expChanged) body.expected_return_date = f.expected_return_date;
        if (prioChanged) body.priority = f.priority;
        if (instrChanged) body.instructions = f.instructions || null;
        const r = await api.post(`/work-orders/${wo.id}/terms`, body, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      {isJobWork && hasBookedBills && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
          Bills are already booked ({inr(wo.billed_job_charge ?? 0)}). Changing the job rate sends a terms approval request and preserves already-booked bills.
        </p>
      )}
      {wo.pending_terms_approval && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
          Rate approval {wo.pending_terms_approval.request_no} is already pending owner decision.
        </p>
      )}
      <FieldGroup cols={2}>
        {isJobWork && (
          <Field label="Job rate (₹ / piece)" hint={wo.pending_terms_approval ? "Pending rate approval locks rate change" : undefined}>
            <MoneyInput value={f.job_rate} onChange={(job_rate) => setF({ ...f, job_rate })} disabled={!!wo.pending_terms_approval} />
          </Field>
        )}
        <Field label="Priority">
          <SegmentedControl
            value={f.priority}
            onChange={(priority) => setF({ ...f, priority })}
            ariaLabel="Priority"
            options={[
              { value: "normal", label: "Normal" },
              { value: "high", label: "High" },
              { value: "urgent", label: "Urgent" },
            ]}
          />
        </Field>
        <Field label="Due date" required>
          <DateInput value={f.due_date} onChange={(due_date) => setF({ ...f, due_date })} />
        </Field>
        <Field label="Expected back" required>
          <DateInput value={f.expected_return_date} onChange={(expected_return_date) => setF({ ...f, expected_return_date })} />
        </Field>
      </FieldGroup>
      <Field label="Instructions">
        <Textarea rows={2} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder="Stitching / packing instructions" />
      </Field>
      <Field label="Reason for term change" required>
        <Textarea rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Revised collar piping rate & extended delivery by 3 days" />
      </Field>
    </FormDialog>
  );
}

function SplitWorkCardDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const navigate = useNavigate();
  const [unitId, setUnitId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [outside, setOutside] = useState(false);
  const [rate, setRate] = useState("");
  const movableRows = useMemo(
    () =>
      wo.lines.map((l) => {
        const started = Math.max(l.staged_qty ?? 0, l.good_qty + l.rejected_qty);
        const maxMovable = Math.max(0, l.planned_qty - started);
        return { ...l, maxMovable };
      }),
    [wo.lines],
  );
  const [qtys, setQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries(movableRows.map((l) => [String(l.variant_id), l.maxMovable > 0 ? String(l.maxMovable) : "0"])),
  );
  const totalMove = movableRows.reduce((s, l) => s + (Number(qtys[l.variant_id] || 0) || 0), 0);
  // Our own unit hands its cloth straight on; an outside job worker's goes through the warehouse with its challan.
  const hasMaterialLeft = wo.reconciliation.remaining_sets > 0.0004 || (wo.reconciliation.remaining_metres > 0.0004 && !!wo.job_worker_id);
  const handsOver = !hasMaterialLeft && wo.reconciliation.remaining_metres > 0.0004;
  const exceedsMax = movableRows.some((l) => Number(qtys[l.variant_id] || 0) > l.maxMovable + 0.0004);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Split / reassign ${wo.wo_no}`}
      size="lg"
      submitLabel="Move remaining work"
      disabled={hasMaterialLeft || !unitId || unitId === wo.unit_location_id || !reason.trim() || totalMove <= 0 || exceedsMax}
      confirmSubmit={{
        title: `Move ${totalMove} pieces from ${wo.wo_no} to a new unit?`,
        body: "This reduces planned quantities on the current Work Card and creates a linked child Work Card.",
        confirmLabel: "Split Work Card",
      }}
      onSubmit={async ({ idempotencyKey }) => {
        const lines = movableRows
          .map((l) => ({ variant_id: l.variant_id, qty: Number(qtys[l.variant_id] || 0) }))
          .filter((l) => l.qty > 0);
        const r = await api.post<{ id: number; wo_no: string }>(
          `/work-orders/${wo.id}/split`,
          { unit_location_id: unitId, reason: reason.trim(), lines, ...(outside && rate ? { job_rate: rate } : {}) },
          { idempotencyKey },
        );
        onDone();
        const child = r.data;
        if (child?.id) {
          toast.success(`Created child Work Card ${child.wo_no}`);
          onClose();
          navigate(`/production/work-orders/${child.id}`);
        }
        return r;
      }}
    >
      {hasMaterialLeft && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
          Return remaining material through the warehouse and resolve pending rework before splitting this Work Card. Each job worker needs their own challan.
        </p>
      )}
      {handsOver && <p className="text-xs text-muted-foreground">The cloth for these pieces goes from {wo.unit_name} straight to the new unit. Issue it on the new Work Card.</p>}
      <Field label="New unit" required>
        <UnitSelect value={unitId} excludeIds={[wo.unit_location_id]} onChange={setUnitId} onSelectUnit={(unit) => {
          setOutside(!!unit?.party_id);
          setRate("");
        }} />
      </Field>
      {outside && <Field label="Job rate per piece" hint="Leave blank to use the last rate for this garment at the new unit.">
        <MoneyInput value={rate} onChange={setRate} />
      </Field>}
      {unitId === wo.unit_location_id && (
        <p className="text-xs font-medium text-destructive">Choose a different production unit than {wo.unit_name}.</p>
      )}
      <MiniTable
        rows={movableRows}
        columns={[
          { label: "Size", render: (l) => <strong>{l.size ?? l.variant_sku}</strong> },
          { label: "Planned", align: "right", render: (l) => l.planned_qty },
          { label: "Done / started", align: "right", render: (l) => Math.max(l.staged_qty ?? 0, l.good_qty + l.rejected_qty) },
          { label: "Movable", align: "right", render: (l) => l.maxMovable },
          {
            label: "Move qty",
            width: "w-32 min-w-[8rem]",
            align: "right",
            render: (l) => (
              <NumberStepper
                min={0}
                max={l.maxMovable}
                aria-label={`Move ${l.size ?? l.variant_sku}`}
                value={qtys[l.variant_id] ?? "0"}
                onChange={(v) => setQtys((prev) => ({ ...prev, [l.variant_id]: v }))}
              />
            ),
          },
        ]}
      />
      <Field label="Reason for split / reassignment" required>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Unit overloaded — shifting remaining sizes to Unit B" />
      </Field>
    </FormDialog>
  );
}

function VarianceDecisionDialog({ wo, currentUserId, onClose, onDone }: { wo: JobDetail; currentUserId: number | null; onClose: () => void; onDone: () => void }) {
  const { role, user } = useAuth();
  const [decision, setDecision] = useState<"approve" | "reject">("approve");
  const [note, setNote] = useState("");
  const [charge, setCharge] = useState(false);
  const [rate, setRate] = useState("");
  const extraCloth = Math.max(0, +(wo.reconciliation.used_metres + wo.reconciliation.scrap_metres - wo.planned_metres).toFixed(3));
  const canCharge = decision === "approve" && extraCloth > 0 && !!wo.job_worker_id;
  const isSelf = !ownerSelfApproves(role ?? user?.role) && wo.variance_requested_by != null && currentUserId != null && wo.variance_requested_by === currentUserId;
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Review yield variance — ${wo.wo_no}`}
      size="sm"
      submitLabel={decision === "approve" ? "Approve variance" : "Return for recount"}
      destructive={decision === "reject"}
      disabled={!note.trim() || (decision === "approve" && isSelf)}
      onSubmit={async () => {
        const r = await api.post(`/work-orders/${wo.id}/approve-variance`, { note: note.trim(), reject: decision === "reject", ...(canCharge && charge ? { charge_unit: true, ...(rate ? { charge_rate: Number(rate) } : {}) } : {}) });
        onDone();
        return r;
      }}
    >
      <Facts
        cols={2}
        items={[
          ["Good vs plan", `${wo.reconciliation.good_pcs} / ${wo.planned_pcs} pcs`],
          ["Fabric vs plan", `${qty(wo.reconciliation.used_metres + wo.reconciliation.scrap_metres, "m")} / ${qty(wo.planned_metres, "m")}`],
          ["Reason recorded", wo.variance_note ?? "—"],
          ["Requested by", wo.variance_requested_by_name ?? "—"],
        ]}
      />
      {wo.variance_approval_id && (
        <p className="text-xs text-muted-foreground">
          Linked queue item: <Link className="text-primary hover:underline" to={generatePath("/settings/approvals/:id", { id: String(wo.variance_approval_id) })}>Open in Approval Queue</Link>
        </p>
      )}
      <Field label="Decision">
        <SegmentedControl
          value={decision}
          onChange={setDecision}
          options={[
            { value: "approve", label: "Approve variance" },
            { value: "reject", label: "Return for recount" },
          ]}
        />
      </Field>
      {canCharge && <SwitchRow label={`Charge the unit for the extra ${qty(extraCloth, "m")}`} checked={charge} onChange={setCharge} />}
      {canCharge && charge && <Field label="Charge per metre" hint="Empty: what the cloth cost us"><MoneyInput value={rate} onChange={setRate} /></Field>}
      {isSelf && decision === "approve" && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
          Another reviewer is required to approve a receipt variance you recorded. You can return it for recount or have another manager approve it.
        </p>
      )}
      <Field label={decision === "approve" ? "Approval note" : "Recount instructions"} required>
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={decision === "approve" ? "e.g. Verified physical stock count" : "e.g. Recount M and L bundles on shelf 2"} />
      </Field>
    </FormDialog>
  );
}

function RecountVarianceDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Submit variance recount — ${wo.wo_no}`}
      size="sm"
      submitLabel="Resubmit for approval"
      disabled={!note.trim()}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/work-orders/${wo.id}/recount-variance`, { note: note.trim() }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      <p className="text-sm text-muted-foreground">
        Original variance note: <strong>{wo.variance_note ?? "—"}</strong>
      </p>
      <Field label="Recount verification note" required>
        <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Recounted 55 good shirts across 2 cartons; yield confirmed" />
      </Field>
    </FormDialog>
  );
}

function UnitDispatchDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const [noticeDate, setNoticeDate] = useState(todayIso());
  const [note, setNote] = useState("");
  const [qtys, setQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries(wo.lines.map((l) => [String(l.variant_id), String(Math.max(0, l.planned_qty - l.good_qty))])),
  );
  const total = wo.lines.reduce((s, l) => s + (Number(qtys[l.variant_id] || 0) || 0), 0);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Send dispatch notice — ${wo.wo_no}`}
      size="md"
      submitLabel="Send notice to warehouse"
      disabled={total <= 0}
      description="Reports ready quantities dispatched back to warehouse. Final stock & billing receipt is verified at warehouse check-in."
      onSubmit={async ({ idempotencyKey }) => {
        const lines = wo.lines
          .map((l) => ({ variant_id: l.variant_id, qty: Number(qtys[l.variant_id] || 0) }))
          .filter((l) => l.qty > 0);
        const r = await api.post(`/work-orders/${wo.id}/unit-notices`, { kind: "dispatch", notice_date: noticeDate, note: note || null, lines }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      <Field label="Dispatched by size">
        <SizeQtyGrid sizes={wo.lines.map((l) => ({ key: String(l.variant_id), label: l.size ?? l.variant_sku }))} values={qtys} onChange={setQtys} autoFocus />
      </Field>
      <Field label="Dispatch date" required>
        <DateInput value={noticeDate} onChange={setNoticeDate} />
      </Field>
      <Field label="Challan / vehicle note">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Tempo TN-33, 2 sacks tied" />
      </Field>
    </FormDialog>
  );
}

function UnitMaterialRequestDialog({ wo, onClose, onDone }: { wo: JobDetail; onClose: () => void; onDone: () => void }) {
  const [noticeDate, setNoticeDate] = useState(todayIso());
  const [note, setNote] = useState("");
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Request extra material / help — ${wo.wo_no}`}
      size="sm"
      submitLabel="Send request"
      disabled={!note.trim()}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/work-orders/${wo.id}/unit-notices`, { kind: "material_request", notice_date: noticeDate, note: note.trim() }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      <Field label="Date" required>
        <DateInput value={noticeDate} onChange={setNoticeDate} />
      </Field>
      <Field label="What is needed?" required>
        <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Need 200 white buttons and 4 m extra cloth due to panel defect" />
      </Field>
    </FormDialog>
  );
}
