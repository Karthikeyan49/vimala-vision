import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { CalendarDays, Clock, Eye, Factory, GraduationCap, Layers, Lock, Package, Pencil, Plus, Printer, Scissors, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { ProductionPanel } from "./ProductionPanel";
import { FormDialog } from "@/components/erp/FormDialog";
import { ItemPicker, LocationSelect, SchoolSelect, StaffSelect, VariantPicker } from "@/components/erp/Pickers";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { FormSection, FormSummary } from "@/components/erp/FormSections";
import { StageDots, StageRow } from "@/components/erp/StageRow";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { Field } from "@/components/raymond/Field";
import { DateInput, FieldGroup, MoneyInput, NumberStepper, ReadonlyValue, SegmentedControl, SizeQtyGrid, SwitchRow } from "@/components/forms";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, days, formatDate, formatQty, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { UnitFilter, UnitSelect } from "@/pages/jobwork/JobPickers";
import { PatternPicker } from "@/pages/jobwork/PatternPicker";
import { JOB_CARD_EXPORT, STAGES, STAGE_LABEL, dueText, issuedText, stageLabel, workCardEditState, type JobRow, type UnitSummary } from "@/pages/jobwork/jobwork";
import { ReadinessNotice } from "./ReadinessNotice";
import { useReadinessFetch, type ReadinessIssue, type WorkOrderReadiness } from "./readinessHelpers";
import type { CountsSummary } from "@/types/common";

/** The way of every card, as the API counts it. */
const CARD_STAGES = [
  { value: "planned", label: "To give material" },
  { value: "fabric_issued", label: "Material issued" },
  { value: "in_progress", label: "In progress" },
  { value: "part_received", label: "Part received" },
  { value: "closed", label: "Finished or closed" },
];
const STAGE_OF: Record<string, number> = { draft: 0, released: 0, fabric_issued: 1, in_progress: 2, part_received: 3, completed: 4, closed: 4 };

export interface WoPrefill {
  item_id: number;
  item_name: string;
  variant_id?: number;
  qty?: number;
  receipt_location_id?: number;
  sales_order_id?: number;
  school_id?: number | null;
  pattern_id?: number | null;
  pattern_name?: string | null;
  issue_kind?: "fabric" | "goods";
  lines?: { variant_id: number; qty: number; so_line_id?: number }[];
}

// eslint-disable-next-line react-refresh/only-export-components
export function blankWo(warehouse: number | null, pre?: WoPrefill | null): Record<string, any> {
  const lines: Record<number, string> = {};
  if (pre) {
    for (const l of pre.lines ?? (pre.variant_id ? [{ variant_id: pre.variant_id, qty: pre.qty ?? 0 }] : [])) {
      lines[l.variant_id] = String(Math.ceil(l.qty));
    }
  }
  return {
    work_type: "job_work",
    unit_location_id: null,
    output_item_id: pre?.item_id ?? null,
    output_name: pre?.item_name,
    school_id: Number(pre?.school_id) > 0 ? Number(pre?.school_id) : null,
    lines,
    source_lines: Object.fromEntries((pre?.lines ?? []).map((l) => [l.variant_id, l.so_line_id])),
    issue_kind: pre?.issue_kind ?? "fabric",
    fabric_variant_id: null,
    metres_per_pc: "",
    fabric_source_location_id: pre?.issue_kind === "goods" ? pre.receipt_location_id ?? warehouse : warehouse,
    receipt_location_id: pre?.receipt_location_id ?? warehouse,
    start_date: todayIso(),
    due_date: addDaysIso(todayIso(), 65),
    expected_return_date: addDaysIso(todayIso(), 60),
    buffer_days: "5",
    priority: "normal",
    job_rate: "",
    pattern_id: pre?.pattern_id ?? null,
    pattern_name: pre?.pattern_name ?? null,
    assigned_staff_id: null,
    department: "",
    reserve_on_release: false,
    instructions: "",
    sales_order_id: pre?.sales_order_id ?? null,
    status: "released",
  };
}

/** PR-02 Work Orders & Job Work — job cards by school and unit, fabric / cut-pieces issue, stage updates, ageing and receipts. */
export default function WorkOrders({ embedded = false }: { embedded?: boolean }) {
  const { can } = useAuth();
  const { stockLocations, schools } = useReference();
  const location = useLocation();
  const navigate = useNavigate();
  const list = useServerList<JobRow, CountsSummary>(listFetcher("/work-orders"), {
    defaultSort: "due",
    filterKeys: ["status", "location_id", "unit_id", "school_id", "stage", "overdue", "batch_id", "open", "sales_order_id"],
    tabKeys: ["status", "overdue"],
  });
  const units = useFetch<UnitSummary[]>("/work-orders/unit-summary");
  useOpenRedirect((id) => `/production/work-orders/${id}`);
  const counts = list.summary?.counts;
  const manage = can("production.manage");
  const lateOnly = list.filters.overdue === "1";

  // Prefilled from the Replenishment Planner, agreements or a sales order's shortfall.
  useEffect(() => {
    const pre = (location.state as { prefillWo?: WoPrefill } | null)?.prefillWo;
    if (pre && can("production.manage")) {
      navigate("/production/work-orders/new", { replace: true, state: { prefillWo: pre } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const columns: Column<JobRow>[] = [
    {
      key: "no",
      label: "Work card",
      sortKey: "wo_no",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.wo_no}</strong>
            <small className="whitespace-nowrap">{[r.work_type === "job_work" ? "Job work" : "In-house", r.batch_no ?? r.so_no].filter(Boolean).join(" · ")}</small>
            {r.batch_no && r.so_no && <small className="whitespace-nowrap">{r.so_no}</small>}
            {["high", "urgent"].includes(r.priority) && <small className="!font-medium !text-destructive">{r.priority === "urgent" ? "Urgent" : "High priority"}</small>}
          </p>
        </div>
      ),
    },
    { key: "school", label: "School", sortKey: "school", render: (r) => <>{r.school_name ?? "—"}{r.pattern_name && <Under>Pattern {r.pattern_name}</Under>}</> },
    { key: "style", label: "Garment", render: (r) => <><span className="font-medium">{r.style_name}</span><Under>{r.size_mix}</Under></> },
    {
      key: "unit",
      label: "Unit",
      sortKey: "unit",
      render: (r) => <>{r.unit_name}<Under>{r.issued_m > 0 || r.issued_sets > 0 ? `${issuedText(r)} given${r.planned_metres > 0 ? ` of ${qty(r.planned_metres, "m")}` : ""}` : r.planned_metres > 0 ? `${qty(r.planned_metres, "m")} to give` : "nothing given yet"}</Under></>,
    },
    {
      key: "good",
      label: "Pieces back",
      align: "right",
      render: (r) => <><strong>{formatQty(r.good_pcs)}</strong> / {formatQty(r.planned_pcs)}<Under>{r.good_pcs > r.planned_pcs ? `${formatQty(r.good_pcs - r.planned_pcs)} over the plan` : r.pending_pcs > 0 ? `${formatQty(r.pending_pcs)} to come` : null}</Under></>,
    },
    {
      key: "due",
      label: "Expected back",
      sortKey: "expected",
      render: (r) => {
        const late = r.overdue || r.late;
        return (
          <div data-list-cell="quiet" title={r.age_days === null ? undefined : `With the unit for ${days(r.age_days)}`}>
            <p>
              {formatDate(r.expected_return_date ?? r.due_date)}
              <small className={late ? "!font-medium !text-destructive" : r.age_tone === "warn" ? "!font-medium !text-warning" : ""}>{dueText(r) || (late ? "late" : "")}</small>
              {r.expected_return_date && r.due_date !== r.expected_return_date && <small>due {formatDate(r.due_date)}</small>}
            </p>
          </div>
        );
      },
    },
    {
      key: "status",
      label: "Stage",
      sortKey: "status",
      render: (r) => (
        <div className="space-y-1">
          <span className="inline-flex items-center gap-2">
            {r.status !== "cancelled" && <StageDots at={STAGE_OF[r.status] ?? 0} of={CARD_STAGES.length} />}
            <StatusBadge value={r.status} />
          </span>
          {r.current_stage && !["draft", "released", "closed", "cancelled"].includes(r.status) && (
            <Under tone={r.stage_progress && r.stage_progress.done < r.stage_progress.expected ? "warn" : undefined}>
              {r.stage_progress ? <>{r.stage_progress.stage !== r.current_stage && `${stageLabel(r.current_stage)} · `}<span>{r.stage_progress.label} {formatQty(r.stage_progress.done)} / {formatQty(r.stage_progress.expected)}</span></> : stageLabel(r.current_stage)}
            </Under>
          )}
          {r.variance_status === "pending" && <StatusBadge value="pending" label="Yield approval" />}
        </div>
      ),
    },
  ];

  return (
    <ProductionPanel embedded={embedded}
      code="PR-02"
      title="Work Cards"
      description="Every garment given to a unit: the material sent, the stage it is at and the pieces back."
      actions={
        <>
          {manage && <Button variant="outline" onClick={() => navigate("/production/work-orders/batch/new")}><Layers className="h-4 w-4" /> Cards for a school</Button>}
          {manage && <Button onClick={() => navigate("/production/work-orders/new")}><Plus className="h-4 w-4" /> New work card</Button>}
          <ListExport spec={JOB_CARD_EXPORT} list={list} />
        </>
      }
    >
      {Number(list.filters.batch_id) > 0 && <BatchBanner id={Number(list.filters.batch_id)} onChanged={list.reload} />}
      <StageRow title="How every work card moves" stages={CARD_STAGES.map((s) => ({ ...s, count: counts ? counts[s.value] ?? 0 : undefined }))} value={lateOnly ? "" : list.filters.status ?? ""}
        onChange={(v) => list.setFilters({ status: v, overdue: "" })} />
      <ListShell
        list={list}
        columns={columns}
        moreSorts={[{ label: "Due date", sortKey: "due" }, { label: "Days with the unit", sortKey: "age", align: "right" }, { label: "Pieces to come", sortKey: "pending", align: "right" }, { label: "Work stage", sortKey: "stage" }, { label: "Date made", sortKey: "created" }]}
        searchPlaceholder="Work card, batch, school, garment or unit…"
        rowHref={(r) => `/production/work-orders/${r.id}`}
        rowLabel={(r) => r.wo_no}
        itemLabel="work cards"
        empty="No work cards here"
        mainFilter={<UnitFilter value={list.filters.unit_id} onChange={(v) => list.setFilter("unit_id", v)} units={units.data} />}
        moreFilters={
          <>
            <FilterSelect
              icon={GraduationCap}
              value={list.filters.school_id}
              onChange={(v) => list.setFilter("school_id", v)}
              allLabel="All schools"
              options={schools.map((s) => ({ value: String(s.id), label: s.name }))}
            />
            <FilterSelect
              icon={Scissors}
              value={list.filters.stage}
              onChange={(v) => list.setFilter("stage", v)}
              allLabel="All stages"
              options={STAGES.map((s) => ({ value: s, label: STAGE_LABEL[s] }))}
            />
          </>
        }
        toolbar={
          <Button type="button" size="sm" variant={lateOnly ? "default" : "outline"} aria-pressed={lateOnly} onClick={() => list.setFilters({ status: "", overdue: lateOnly ? "" : "1" })}>
            <Clock className="h-4 w-4" /> Late{counts ? ` ${counts.overdue ?? 0}` : ""}
          </Button>
        }
        rowActions={(r) => {
          const edit = workCardEditState(r);
          return (
            <>
              <DropdownMenuItem onSelect={() => navigate(`/production/work-orders/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
              {manage && (edit.mode !== "none"
                ? <DropdownMenuItem onSelect={() => navigate(`/production/work-orders/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>
                : <DropdownMenuItem disabled title={edit.reason ?? "This work card cannot be edited."}><Pencil className="h-4 w-4" /> Edit — {edit.reason ?? "locked"}</DropdownMenuItem>)}
              <DropdownMenuItem onSelect={() => openPrintPreview(`/print/job-cards/${r.id}`, `Work card ${r.wo_no}`)}><Printer className="h-4 w-4" /> Print</DropdownMenuItem>
            </>
          );
        }}
      />
    </ProductionPanel>
  );
}

/** The second fact of a cell, in small grey text under the first. */
function Under({ tone, children }: { tone?: "warn"; children?: ReactNode }) {
  return children ? <small className={cn("block text-xs", tone === "warn" ? "font-medium text-warning" : "text-muted-foreground")}>{children}</small> : null;
}

export function WoForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id: number) => void }) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  // A unit made from the dropdown answers late: it must not put back what was typed meanwhile.
  const formRef = useRef(form);
  formRef.current = form;
  const isEdit = Boolean(form.id);
  const editState = isEdit ? workCardEditState({ status: form.status, edit_mode: form.edit_mode, edit_reason: form.edit_reason }) : { mode: "full" as const, reason: null };
  const detailsOnly = isEdit && editState.mode === "details";
  const units = useFetch<UnitSummary[]>(detailsOnly ? null : "/work-orders/unit-summary");
  const selectedUnit = useMemo(
    () => (units.data ?? []).find((u) => u.id === Number(form.unit_location_id)) ?? null,
    [units.data, form.unit_location_id],
  );
  const unitForcesJobWork = !!selectedUnit?.party_id;
  const item = useFetch<{ item: { item_type: string }; variants: { id: number; size: string | null; variant_sku: string; is_active: boolean }[] }>(
    !detailsOnly && form.output_item_id ? `/items/${form.output_item_id}` : null,
  );
  const lines = useMemo(() => Object.entries(form.lines as Record<string, string>).filter(([, q]) => Number(q) > 0).map(([vid, q]) => ({ variant_id: Number(vid), qty: Number(q) })), [form.lines]);
  const [est, setEst] = useState<{ fabrics: { variant_id: number; label: string; metres: number; available: number | null; short: number | null }[]; missing: string[]; lines: { metres_per_pc: number; version_no: number }[] } | null>(null);
  useEffect(() => {
    if (detailsOnly || !form.output_item_id || !lines.length) { setEst(null); return; }
    const t = setTimeout(() => {
      const schoolId = Number(form.school_id) > 0 ? Number(form.school_id) : null;
      const patternId = Number(form.pattern_id) > 0 ? Number(form.pattern_id) : null;
      const sourceId = Number(form.fabric_source_location_id) > 0 ? Number(form.fabric_source_location_id) : null;
      api.post<typeof est>("/boms/estimate", { output_item_id: form.output_item_id, school_id: schoolId, pattern_id: patternId, location_id: sourceId, lines }).then((r) => setEst(r.data)).catch(() => setEst(null));
    }, 300);
    return () => clearTimeout(t);
  }, [detailsOnly, form.output_item_id, form.school_id, form.pattern_id, form.fabric_source_location_id, lines]);
  const pcs = lines.reduce((s, l) => s + l.qty, 0);
  const fabricJob = (form.issue_kind ?? "fabric") === "fabric";
  const effectiveWorkType = unitForcesJobWork ? "job_work" : form.work_type;
  const readinessFetch = useReadinessFetch<WorkOrderReadiness>(
    !detailsOnly && form.output_item_id ? "/work-orders/readiness" : null,
    !detailsOnly && form.output_item_id
      ? {
          output_item_id: form.output_item_id,
          school_id: Number(form.school_id) > 0 ? Number(form.school_id) : undefined,
          unit_location_id: Number(form.unit_location_id) > 0 ? Number(form.unit_location_id) : undefined,
          pattern_id: Number(form.pattern_id) > 0 ? Number(form.pattern_id) : undefined,
          work_type: effectiveWorkType,
          issue_kind: form.issue_kind ?? "fabric",
        }
      : undefined,
  );
  const rawReadiness = readinessFetch.data;
  const readiness =
    rawReadiness &&
    typeof rawReadiness.has_sizes === "boolean" &&
    (rawReadiness.output_item_id === undefined || rawReadiness.output_item_id === form.output_item_id)
      ? rawReadiness
      : null;
  const activeVariants = useMemo(() => (item.data?.variants ?? []).filter((v) => v.is_active), [item.data]);
  const manualFabricSet = Boolean(form.fabric_variant_id) && Number(form.metres_per_pc) > 0;
  const manualJobRateSet = Number(form.job_rate) > 0;
  const needsFabric = fabricJob && !!est && est.missing.length > 0;
  const showFabricFields = fabricJob && (needsFabric || Boolean(readiness && !readiness.has_fabric_standard) || Boolean(form.fabric_variant_id));
  const readinessIssues = useMemo(() => {
    if (detailsOnly) return [] as ReadinessIssue[];
    const base: ReadinessIssue[] = [];
    if (readiness) {
      for (const issue of readiness.issues) {
        if (issue.key === "no_fabric_standard" && (!fabricJob || manualFabricSet)) continue;
        if (issue.key === "no_job_rate" && manualJobRateSet) continue;
        base.push(issue);
      }
    } else {
      if (!units.loading && Array.isArray(units.data) && units.data.length === 0) {
        base.push({
          key: "no_units",
          severity: "warn",
          message: "No active production or job-work units exist yet.",
          action_label: "Add a unit",
          to: "/inventory/locations?group=units",
        });
      }
      if (form.output_item_id && !item.loading && item.data && activeVariants.length === 0 && !isEdit) {
        base.push({
          key: "no_sizes",
          severity: "error",
          message: "This garment has no active sizes yet.",
          action_label: "Add sizes",
          to: `/inventory/items/${form.output_item_id}/edit`,
        });
      }
    }
    if (needsFabric && !manualFabricSet && !base.some((i) => i.key === "no_fabric_standard")) {
      const sch = Number(form.school_id) > 0 ? `&school=${form.school_id}` : "";
      const pat = Number(form.pattern_id) > 0 ? `&pattern=${form.pattern_id}` : "";
      base.push({
        key: "no_fabric_standard",
        severity: "warn",
        message: `No cutting standard for ${est.missing.join(", ")}: choose the fabric and metres below, or set one.`,
        action_label: "Set cutting standard",
        to: `/production/bom/standard?item=${form.output_item_id}${sch}${pat}`,
      });
    }
    return base;
  }, [detailsOnly, readiness, fabricJob, manualFabricSet, manualJobRateSet, units.loading, units.data, form.output_item_id, form.school_id, form.pattern_id, item.loading, item.data, activeVariants.length, isEdit, needsFabric, est]);
  const hasSizes = readiness ? readiness.has_sizes : (!isEdit && item.data ? activeVariants.length > 0 : isEdit ? (lines.length > 0 || activeVariants.length > 0) : true);
  const noSizes = Boolean(form.output_item_id && !item.loading && !readinessFetch.loading && !hasSizes);
  const blockedReason = !form.output_item_id
    ? "Choose a garment and enter quantities to save."
    : noSizes
      ? "Cannot save: this garment has no active sizes."
      : pcs <= 0
        ? "Cannot save: enter planned pieces for at least one size."
        : null;
  const readyText =
    readiness &&
    !readinessFetch.loading &&
    !item.loading &&
    form.output_item_id &&
    readinessIssues.length === 0
      ? form.unit_location_id
        ? "Ready: sizes, fabric standard, trims and rate are set."
        : "Ready: sizes, fabric standard and trims are set."
      : null;
  const issueKindLabel = form.issue_kind === "cut_pieces" ? "Cut pieces · sets" : form.issue_kind === "goods" ? "Bought garments · pieces" : "Fabric · metres";
  const linesDetail: { variant_id: number; size?: string | null; variant_sku?: string; planned_qty: number; good_qty?: number }[] = Array.isArray(form.lines_detail) ? form.lines_detail : [];

  if (detailsOnly) {
    return (
      <FormDialog
        open
        onOpenChange={(o) => !o && setForm(null)}
        title={`Edit ${form.wo_no}`}
        description="Update schedule, priority, notes or assignment. Stock and billing details stay locked."
        size="xl"
        submitLabel="Save changes"
        onSubmit={async ({ idempotencyKey }) => {
          const r = await api.put<{ id: number }>(
            `/work-orders/${form.id}`,
            {
              version: form.version,
              expected_return_date: form.expected_return_date || form.due_date,
              due_date: form.due_date,
              priority: form.priority,
              instructions: form.instructions || null,
              assigned_staff_id: form.assigned_staff_id || null,
              department: form.department?.trim() ? form.department.trim() : null,
            },
            { idempotencyKey },
          );
          onDone(r.data.id);
          return r;
        }}
      >
        <FieldGroup title="Dates and person" icon={CalendarDays}>
          <p role="note" className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground sm:col-span-2">
            {editState.reason ?? "Material is issued or work has started — garment, sizes, quantities and fabric cannot be changed."}
          </p>
          <Field label="Expected back" required>
            <DateInput value={form.expected_return_date ?? form.due_date} min={form.start_date || undefined} onChange={(v) => set("expected_return_date", v)} presets={["+7", "+15", "+30"]} />
          </Field>
          <Field label="Due date" required>
            <DateInput value={form.due_date} min={form.start_date || undefined} onChange={(v) => set("due_date", v)} presets={["+7", "+15", "+30"]} />
          </Field>
          <Field label="Priority" required>
            <SegmentedControl value={form.priority} onChange={(v) => set("priority", v)} ariaLabel="Priority" options={[{ value: "normal", label: "Normal" }, { value: "high", label: "High" }, { value: "urgent", label: "Urgent" }]} />
          </Field>
          <Field label="Person / supervisor">
            <StaffSelect value={form.assigned_staff_id ?? null} onChange={(v) => set("assigned_staff_id", v)} />
          </Field>
          <Field label="Department / team">
            <Input value={form.department ?? ""} onChange={(e) => set("department", e.target.value)} placeholder="e.g. Cutting, stitching" />
          </Field>
          <Field label="Instructions / notes" className="sm:col-span-2">
            <Textarea rows={3} value={form.instructions} onChange={(e) => set("instructions", e.target.value)} />
          </Field>
        </FieldGroup>

        <FieldGroup title="Fixed on this work card" icon={Lock} hint="Material is given, so these stay as they are." cols={3}>
          <Field label="Garment">
            <ReadonlyValue>{form.style_name ? `${form.style_name}${form.style_sku ? ` (${form.style_sku})` : ""}` : (form.output_name ?? "—")}</ReadonlyValue>
          </Field>
          <Field label="Unit" hint="Use Split / reassign unit to move remaining work">
            <ReadonlyValue>{form.unit_name ? `${form.unit_name} · ${form.work_type === "job_work" ? "Job work" : "In-house"}` : "—"}</ReadonlyValue>
          </Field>
          <Field label="Material type">
            <ReadonlyValue>{issueKindLabel}</ReadonlyValue>
          </Field>
          <Field label="Fabric">
            <ReadonlyValue>{form.fabric_name ? `${form.fabric_name}${form.planned_metres > 0 ? ` · ${qty(form.planned_metres, "m")}` : ""}` : "—"}</ReadonlyValue>
          </Field>
          <Field label="School / pattern">
            <ReadonlyValue>{[form.school_name, form.pattern_name].filter(Boolean).join(" · ") || "—"}</ReadonlyValue>
          </Field>
          <Field label="Job rate" hint={form.work_type === "job_work" ? "Change rate through Edit rate / terms on the work card" : undefined}>
            <ReadonlyValue>{form.job_rate !== "" && form.job_rate != null ? `${inr(Number(form.job_rate))} / pc` : "—"}</ReadonlyValue>
          </Field>
          <Field label="Material source">
            <ReadonlyValue>{form.source_name || "—"}</ReadonlyValue>
          </Field>
          <Field label="Finished pieces go to">
            <ReadonlyValue>{form.receipt_location_name || "—"}</ReadonlyValue>
          </Field>
          <Field label="Start date">
            <ReadonlyValue>{formatDate(form.start_date)}</ReadonlyValue>
          </Field>
        </FieldGroup>

        {linesDetail.length > 0 && (
          <FieldGroup title="Sizes" icon={Package} cols={1}>
            <MiniTable
              rows={linesDetail}
              columns={[
                { label: "Size", render: (l) => l.size ?? l.variant_sku ?? `#${l.variant_id}` },
                { label: "Planned", align: "right", render: (l) => qty(l.planned_qty, "pc") },
                { label: "Received good", align: "right", render: (l) => qty(l.good_qty ?? 0, "pc") },
              ]}
            />
          </FieldGroup>
        )}
      </FormDialog>
    );
  }

  const fabricRequired = needsFabric || Boolean(readiness && !readiness.has_fabric_standard);
  const manualMetres = manualFabricSet ? Number(form.metres_per_pc) * pcs : 0;
  const estMetres = est?.fabrics.reduce((a, f) => a + f.metres, 0) ?? 0;
  const metresNeeded = needsFabric || !estMetres ? manualMetres : estMetres;
  const shortMetres = est?.fabrics.reduce((a, f) => a + (f.short ?? 0), 0) ?? 0;
  const outside = effectiveWorkType === "job_work";
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      summary={<>
        <FormSummary rows={[
          { label: "Pieces", value: pcs ? qty(pcs, "pc") : "—" },
          ...(fabricJob ? [{ label: est?.lines[0]?.version_no ? `Fabric needed (standard v${est.lines[0].version_no})` : "Fabric needed", value: metresNeeded > 0 ? qty(metresNeeded, "m") : "—" }] : []),
          ...(fabricJob && shortMetres > 0 ? [{ label: <span className="font-medium text-destructive">Short of fabric</span>, value: <span className="font-medium text-destructive">{qty(shortMetres, "m")}</span> }] : []),
          { label: "Expected back", value: formatDate(form.expected_return_date || form.due_date) },
          ...(outside ? [{ label: "Job work amount", value: Number(form.job_rate) > 0 && pcs ? inr(Number(form.job_rate) * pcs) : "—", strong: true }] : []),
        ]} />
        {!isEdit && (
          <FormSection title="On saving">
            <Field label="Save as"><SegmentedControl value={form.status} onChange={(v) => set("status", v)} ariaLabel="Save as" options={[{ value: "released", label: "Released to unit" }, { value: "draft", label: "Draft" }]} /></Field>
            {form.status === "released" && <SwitchRow label="Reserve fabric & trims on release" checked={!!form.reserve_on_release} onChange={(v) => set("reserve_on_release", v)} />}
          </FormSection>
        )}
      </>}
      title={isEdit ? `Edit ${form.wo_no}` : "New work card"}
      subtitle={isEdit ? undefined : "One garment for one unit. You give the material from the saved card."}
      description={
        isEdit && form.status === "released"
          ? "Nothing has been issued yet. Saving updates sizes, trims and any stock reservation while keeping the card number and Released status."
          : "A one-off work card records the garment, sizes and unit. After release, open the card to issue its material and receive output."
      }
      confirmSubmit={() => (!isEdit && form.status !== "draft") ? { title: "Release work card?", body: "This releases the work card to the selected production unit. Issue its material from the saved card.", confirmLabel: "Release work card" } : null}
      size="xl"
      disabled={Boolean(blockedReason)}
      footerNote={blockedReason ? <span className="font-medium text-warning">{blockedReason}</span> : undefined}
      submitLabel={isEdit ? "Save changes" : form.status === "draft" ? "Save draft" : "Release work card"}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          ...form,
          work_type: unitForcesJobWork ? "job_work" : form.work_type,
          lines: lines.map((l) => ({ variant_id: l.variant_id, planned_qty: l.qty, so_line_id: form.source_lines?.[l.variant_id] ?? null })),
          job_rate: form.job_rate || null,
          fabric_variant_id: form.fabric_variant_id || null,
          metres_per_pc: form.metres_per_pc || null,
          pattern_id: form.pattern_id || null,
          pattern_name: form.pattern_name || null,
          assigned_staff_id: form.assigned_staff_id || null,
          department: form.department?.trim() ? form.department.trim() : null,
          expected_return_date: form.expected_return_date || form.due_date,
          reserve_on_release: !isEdit && form.status === "released" ? !!form.reserve_on_release : false,
          sales_order_id: form.sales_order_id || null,
          school_id: form.school_id || null,
        };
        const r = isEdit
          ? await api.put<{ id: number }>(`/work-orders/${form.id}`, { ...body, status: form.status, issue: null }, { idempotencyKey })
          : await api.post<{ id: number }>("/work-orders", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title="Unit and garment" icon={Factory}>
        <Field label="Unit" required>
          <UnitSelect
            value={form.unit_location_id}
            onChange={(v) => set("unit_location_id", v)}
            onSelectUnit={(u) => setForm({
              ...formRef.current,
              unit_location_id: u?.id ?? null,
              ...(u ? { work_type: u.party_id ? "job_work" : "in_house" } : {}),
            })}
          />
        </Field>
        <Field label="Garment" required>
          <ItemPicker value={form.output_item_id} selectedLabel={form.output_name} schoolId={form.school_id} onChange={(i) => setForm({ ...form, output_item_id: i?.id ?? null, output_name: i?.name, pattern_id: null, pattern_name: null, lines: {} })} types={["garment", "cut_kit"]} />
        </Field>
        <Field label="School"><SchoolSelect value={form.school_id} onChange={(v) => setForm({ ...form, school_id: v, pattern_id: null, pattern_name: null })} /></Field>
        <Field label="Work type" required hint={unitForcesJobWork ? "An outside job worker is always job work" : undefined}>
          <SegmentedControl
            value={unitForcesJobWork ? "job_work" : form.work_type}
            onChange={(v) => {
              if (unitForcesJobWork && v === "in_house") return;
              set("work_type", v);
            }}
            ariaLabel="Work type"
            options={[
              { value: "job_work", label: "Job work" },
              { value: "in_house", label: "In-house" },
            ]}
          />
        </Field>
        {!readinessFetch.loading && !item.loading && (readinessIssues.length > 0 || readyText) && (
          <div className="sm:col-span-2"><ReadinessNotice issues={readinessIssues} readyText={readyText} /></div>
        )}
      </FieldGroup>
      <FieldGroup title="Sizes" icon={Package} cols={1}>
        {activeVariants.length > 0 ? (
          <Field label="Pieces to make" required>
            <SizeQtyGrid sizes={activeVariants.map((v) => ({ key: String(v.id), label: v.size || "Qty" }))} values={form.lines} onChange={(v) => set("lines", v)} />
          </Field>
        ) : (
          <p className="text-sm text-muted-foreground">{!form.output_item_id ? "Choose the garment and its sizes show here." : item.loading ? "Loading sizes…" : "This garment has no active sizes."}</p>
        )}
      </FieldGroup>
      <FieldGroup title="Material" icon={Scissors}>
        <Field label="Material to issue" required className="sm:col-span-2"><SegmentedControl value={form.issue_kind ?? "fabric"} onChange={(v) => setForm({ ...form, issue_kind: v, fabric_variant_id: null, metres_per_pc: "" })} ariaLabel="Material to issue" options={[{ value: "fabric", label: "Fabric · metres" }, { value: "cut_pieces", label: "Cut pieces · sets" }, { value: "goods", label: "Bought garments · pieces" }]} /></Field>
        <Field label={fabricJob ? "Fabric source" : "Material source"} required><LocationSelect value={form.fabric_source_location_id} onChange={(v) => set("fabric_source_location_id", v)} types={["warehouse", "shop", "unit"]} /></Field>
        <Field label="Finished pieces go to" required><LocationSelect value={form.receipt_location_id} onChange={(v) => set("receipt_location_id", v)} types={["warehouse", "shop", "stall", "school", "unit"]} /></Field>
        {showFabricFields && <Field label="Fabric" required={fabricRequired}><VariantPicker value={form.fabric_variant_id} onChange={(v) => set("fabric_variant_id", v?.id ?? null)} types={["fabric"]} locationId={form.fabric_source_location_id} /></Field>}
        {showFabricFields && <Field label="Metres per piece" required={fabricRequired}><NumberStepper value={form.metres_per_pc} onChange={(v) => set("metres_per_pc", v)} uom="m" step={0.05} /></Field>}
        {fabricJob && est && est.fabrics.length > 0 && (
          <ul className="space-y-1 rounded-lg border bg-muted/30 p-3 text-sm sm:col-span-2" aria-label="Fabric needed">
            {est.fabrics.map((f) => (
              <li key={f.variant_id} className="flex flex-wrap justify-between gap-x-4">
                <span>{f.label}</span>
                <span className="tabular-nums"><strong>{qty(f.metres, "m")}</strong> needed, {qty(f.available, "m")} free{f.short ? <span className="font-semibold text-destructive"> — short {qty(f.short, "m")}</span> : null}</span>
              </li>
            ))}
          </ul>
        )}
      </FieldGroup>
      <FieldGroup title="Dates, rate and note" icon={CalendarDays}>
        <Field label="Start date" required><DateInput value={form.start_date} onChange={(v) => set("start_date", v)} presets={["today"]} /></Field>
        <Field label="Expected back" required hint="The day the unit says"><DateInput value={form.expected_return_date ?? form.due_date} min={form.start_date || undefined} onChange={(v) => setForm({ ...form, expected_return_date: v, due_date: v ? addDaysIso(v, Number(form.buffer_days) || 0) : form.due_date })} presets={["+15", "+30"]} /></Field>
        <Field label="Extra days" hint="Kept in hand after that day"><NumberStepper value={form.buffer_days} onChange={(v) => setForm({ ...form, buffer_days: v, due_date: form.expected_return_date ? addDaysIso(form.expected_return_date, Number(v) || 0) : form.due_date })} uom="days" /></Field>
        <Field label="Due date" required><DateInput value={form.due_date} min={form.start_date || undefined} onChange={(v) => set("due_date", v)} presets={["+7", "+15", "+30"]} /></Field>
        <Field label="Job rate per piece"><MoneyInput value={form.job_rate} onChange={(v) => set("job_rate", v)} /></Field>
        <Field label="Priority"><SegmentedControl value={form.priority} onChange={(v) => set("priority", v)} ariaLabel="Priority" options={[{ value: "normal", label: "Normal" }, { value: "high", label: "High" }, { value: "urgent", label: "Urgent" }]} /></Field>
        <Field label="Instructions" className="sm:col-span-2"><Textarea rows={2} value={form.instructions} onChange={(e) => set("instructions", e.target.value)} placeholder="e.g. Double-stitch collar, contrast piping" /></Field>
      </FieldGroup>
      <FieldGroup title="More details" icon={SlidersHorizontal} collapsible
        summary={[form.pattern_name ? `Pattern ${form.pattern_name}` : "Usual pattern", form.department].filter(Boolean).join(" · ")}>
        <Field label="Pattern" className="sm:col-span-2" hint="Left empty: the one in the cutting standard">
          <PatternPicker
            value={form.pattern_id}
            selectedLabel={form.pattern_name}
            itemId={form.output_item_id}
            schoolId={form.school_id}
            disabled={!form.output_item_id}
            placeholder={form.output_item_id ? "Default from cutting standard…" : "Choose a garment first"}
            onChange={(p) => setForm({ ...form, pattern_id: p?.id ?? null, pattern_name: p?.name ?? null })}
          />
        </Field>
        <Field label="Person / supervisor"><StaffSelect value={form.assigned_staff_id ?? null} onChange={(v) => set("assigned_staff_id", v)} /></Field>
        <Field label="Department / team"><Input value={form.department ?? ""} onChange={(e) => set("department", e.target.value)} placeholder="e.g. Cutting, stitching" /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

interface Batch {
  id: number; batch_no: string; season: string | null; title: string | null; status: string; school_name: string; so_no: string | null;
  planned_pcs: number; good_pcs: number; cards: { id: number; wo_no: string; style_name?: string; unit_name?: string; status: string }[];
}
const OPEN_CARD = ["draft", "released", "fabric_issued", "in_progress", "part_received"];

/** One production batch (a school's season of job cards): its totals, and "Close batch" once every card is done. */
function BatchBanner({ id, onChanged }: { id: number; onChanged: () => void }) {
  const { can } = useAuth();
  const { data, reload } = useFetch<Batch>(`/production-batches/${id}`);
  const [busy, setBusy] = useState(false);
  if (!data || data.id !== id) return null;
  const open = data.cards.filter((c) => OPEN_CARD.includes(c.status)).length;
  const close = async () => {
    if (!(await confirmAction({ title: `Close batch ${data.batch_no}?`, body: "No more work cards can be added to it.", confirmLabel: "Close batch", destructive: true }))) return;
    setBusy(true);
    try {
      const r = await api.post(`/production-batches/${id}/close`, {});
      toast.success(r.message ?? "Batch closed");
      void reload();
      onChanged();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 rounded border bg-card px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 font-semibold">Batch {data.batch_no} · {data.school_name}{data.season ? ` · ${data.season}` : ""} <StatusBadge value={data.status} /></div>
          <p className="text-xs text-muted-foreground">
            {data.cards.length} work card{data.cards.length === 1 ? "" : "s"} · {open} open · {qty(data.good_pcs, "pc")} received of {qty(data.planned_pcs, "pc")} planned
            {data.so_no ? ` · order ${data.so_no}` : ""}{data.title ? ` · ${data.title}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data.status === "open" && can("production.manage") && (
            <Button size="sm" variant="outline" disabled={busy || open > 0} title={open > 0 ? "Receive or close every work card first" : undefined} onClick={() => void close()}>
              <Lock className="h-4 w-4" /> Close batch
            </Button>
          )}
          <Button size="sm" variant="outline" asChild><Link to="/production/work-orders">All work cards</Link></Button>
        </div>
      </div>
      {data.cards.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {data.cards.map((c) => (
            <Link
              key={c.id}
              to={`/production/work-orders/${c.id}`}
              className="inline-flex items-center gap-1.5 rounded border bg-muted/30 px-2 py-0.5 text-xs hover:border-primary/60 hover:bg-muted/60"
            >
              <span className="font-medium text-primary">{c.wo_no}</span>
              {c.style_name && <span className="text-muted-foreground">{c.style_name}</span>}
              {c.unit_name && <span className="text-muted-foreground">· {c.unit_name}</span>}
              <StatusBadge value={c.status} />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
