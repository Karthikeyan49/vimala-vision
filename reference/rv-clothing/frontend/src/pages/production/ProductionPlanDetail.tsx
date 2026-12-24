import { Fragment, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { confirmAction } from "@/lib/confirm";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { AlertTriangle, Ban, CalendarDays, Calculator, CheckCircle2, Clock, ClipboardList, Factory, FilePenLine, FilePlus2, GraduationCap, Layers, Link2, Loader2, Lock, Package, Pencil, Printer, RefreshCw, Save, Scissors, Settings2, Shirt, ShoppingCart, ThumbsDown } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { Panel } from "@/components/erp/Panel";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { FigureRow } from "@/components/erp/Screen";
import { Checks, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { CardTable } from "@/components/erp/CardTable";
import { LocationSelect, PartyPicker } from "@/components/erp/Pickers";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, DateRangeInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl } from "@/components/forms";
import { DetailTabs } from "@/components/DetailTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import type { ExportSpec } from "@/lib/exportColumns";
import { addDaysIso, formatDate, formatDateTime, humanise, inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import { setTabTitle } from "@/lib/workspaceTabs";
import { GENDER_LABEL, type PlanCostGarmentRow, type PlanDetail, type PlanFabric, type PlanLine, type PlanPattern, type PlanRequisitionRef, type PlanTrim, type PlanUnitKind } from "./planTypes";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { draftPosOf, poConfirmUrl, schoolCardNextStep } from "./manufacturingSteps";
import { ReadinessNotice } from "./ReadinessNotice";
import { UniformCoveragePanel } from "./UniformCoveragePanel";
import { planIssuesOf, useReadinessFetch, type PlanReadiness, type ReadinessIssue } from "./readinessHelpers";

const n = (x: number | null | undefined) => (x === null || x === undefined ? "—" : String(Math.round(x * 1000) / 1000));
const m = (x: number | null | undefined) => (x === null || x === undefined ? "—" : qty(Math.round(x * 1000) / 1000, "m"));
type Tab = "quota" | "stock" | "fabric" | "costs" | "jobs" | "tracking" | "inputs" | "revisions";

const plCol = (key: string, label: string, get: (r: PlanLine) => string | number | null | undefined) => ({
  key,
  label,
  value: (row: unknown) => get(row as PlanLine) ?? "",
});

const PLAN_LINES_EXPORT: ExportSpec = {
  key: "production-plan-lines",
  title: "School Job Card Lines",
  columns: [
    plCol("pattern_code", "Pattern code", (r) => r.pattern_code),
    plCol("pattern_name", "Pattern", (r) => r.pattern_name),
    plCol("group_label", "Class group", (r) => r.group_label ?? GENDER_LABEL[r.gender]),
    plCol("size", "Size", (r) => r.size ?? "Std"),
    plCol("students", "Students", (r) => r.students),
    plCol("last_year", "Last year", (r) => n(r.last_year)),
    plCol("proposed_qty", "Proposed", (r) => n(r.proposed_qty)),
    plCol("approved_qty", "Approved", (r) => n(r.approved_qty)),
    plCol("stock_allocated", "From stock", (r) => n(r.stock_allocated)),
    plCol("to_make", "To make", (r) => n(r.to_make)),
    plCol("released_qty", "Released", (r) => n(r.released_qty)),
    plCol("completed_qty", "Made", (r) => n(r.completed_qty)),
    plCol("pending_release", "To release", (r) => n(r.pending_release)),
    plCol("required_m", "Fabric (m)", (r) => Math.round(r.required_m * 1000) / 1000),
  ],
};

/** Per-pattern summary figures: uses backend-enriched fields with a safe line-based fallback for minimal fixtures. */
function patternSummaryOf(plan: PlanDetail, p: PlanPattern) {
  const patLines = plan.lines.filter((l) => l.pattern_id === p.pattern_id);
  const inForce = plan.revision > 0;
  const students =
    p.students !== undefined
      ? p.students
      : (() => {
          const seen = new Map<number, number>();
          for (const l of patLines) {
            if (!seen.has(l.group_id)) seen.set(l.group_id, l.students);
          }
          let total = 0;
          for (const v of seen.values()) total += v;
          return total;
        })();
  const garments =
    p.garments !== undefined
      ? p.garments
      : patLines.reduce((s, l) => s + (inForce ? l.approved_qty : l.working_qty), 0);
  const inStock =
    p.in_stock !== undefined
      ? p.in_stock
      : patLines.reduce((s, l) => s + l.stock_allocated, 0);
  const toCut =
    p.to_cut !== undefined
      ? p.to_cut
      : patLines.reduce((s, l) => s + l.to_make, 0);
  const stdLines = patLines.filter((l) => l.fabric_variant_id !== null);
  const hasStandard =
    p.has_cutting_standard !== undefined
      ? p.has_cutting_standard
      : patLines.length > 0 && stdLines.length === patLines.length;
  const fabricM =
    p.fabric_m !== undefined
      ? p.fabric_m
      : stdLines.length > 0
        ? stdLines.reduce((s, l) => s + l.required_m, 0)
        : patLines.length === 0
          ? 0
          : null;
  const missingSizes =
    p.missing_standard_sizes ??
    Array.from(new Set(patLines.filter((l) => l.fabric_variant_id === null).map((l) => l.size ?? "").filter(Boolean)));
  const cuttingStandardUrl =
    p.cutting_standard_url ?? `/production/bom/standard?item=${p.item_id}&school=${plan.school_id}&pattern=${p.pattern_id}`;
  return { students, garments, inStock, toCut, hasStandard, fabricM, missingSizes, cuttingStandardUrl };
}

/** Lines grouped by pattern, and within each pattern by class group. */
function patternsOf(lines: PlanLine[]) {
  const out: {
    pattern_id: number;
    pattern_name: string;
    pattern_code: string;
    lines: PlanLine[];
    groups: { key: string; group_id: number; label: string; sub: string; lines: PlanLine[] }[];
  }[] = [];
  for (const l of lines) {
    let p = out.find((x) => x.pattern_id === l.pattern_id);
    if (!p) {
      p = { pattern_id: l.pattern_id, pattern_name: l.pattern_name, pattern_code: l.pattern_code, lines: [], groups: [] };
      out.push(p);
    }
    p.lines.push(l);
    const gKey = `${l.pattern_id}|${l.group_id}`;
    let g = p.groups.find((x) => x.key === gKey);
    if (!g) {
      g = {
        key: gKey,
        group_id: l.group_id,
        label: l.group_label ?? GENDER_LABEL[l.gender],
        sub: `${l.group_label ?? ""} · ${GENDER_LABEL[l.gender]} · ${l.students} students`,
        lines: [],
      };
      p.groups.push(g);
    }
    g.lines.push(l);
  }
  return out;
}

/** The lines grouped as the plan reads them: pattern, then class group. */
function groupsOf(lines: PlanLine[]) {
  const out: { key: string; title: string; sub: string; lines: PlanLine[] }[] = [];
  for (const l of lines) {
    const key = `${l.pattern_id}|${l.group_id}`;
    let g = out.find((x) => x.key === key);
    if (!g) { g = { key, title: `${l.pattern_name} · ${l.pattern_code}`, sub: `${l.group_label ?? ""} · ${GENDER_LABEL[l.gender]} · ${l.students} students`, lines: [] }; out.push(g); }
    g.lines.push(l);
  }
  return out;
}

/**
 * PR-09 — one school production plan on its own page (docs/SCHOOL-PRODUCTION-PLAN.md §4.6): the pipeline across the
 * top, then the quota with its calculation, finished stock, fabric and purchase, job cards in stages, tracking,
 * the inputs and the revisions.
 */
export default function ProductionPlanDetail() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const { can, user, role } = useAuth();
  const { data: plan, loading, error, reload } = useRecord<PlanDetail>("/production-plans", id);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("quota");
  const confirmDiscard = useDiscardConfirm();
  const [dlg, setDlg] = useState<null | "settings" | "release" | "revise" | "close" | "cancel" | "reject">(null);
  const [buyDlg, setBuyDlg] = useState<null | { mode: "req" | "po"; items: BuySelection[] }>(null);
  const [busy, setBusy] = useState(false);
  const [autoRecheckMsg, setAutoRecheckMsg] = useState<string | null>(null);
  const autoRecheckKeyRef = useRef<string | null>(null);
  const canPlan = can("production.plan");
  useEffect(() => { if (plan?.plan_no) setTabTitle(pathname, plan.plan_no); }, [pathname, plan?.plan_no]);
  useEffect(() => { if (plan && plan.revision > 0 && tab === "quota" && plan.status === "approved") setTab("tracking"); }, [plan?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!plan || !plan.stock_stale || !canPlan || ["closed", "cancelled"].includes(plan.status)) return;
    const key = `${plan.id}:${plan.current_stock_fingerprint ?? plan.version}`;
    if (autoRecheckKeyRef.current === key) return;
    autoRecheckKeyRef.current = key;
    let alive = true;
    api
      .post<PlanDetail>(`/production-plans/${plan.id}/recheck`, {})
      .then((r) => {
        if (!alive) return;
        setAutoRecheckMsg(r.data?.recheck_summary ?? r.message ?? "Stock and fabric counted again.");
        void reload();
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan?.id, plan?.stock_stale, plan?.current_stock_fingerprint, plan?.status, canPlan]);
  const emptyQuota = Boolean(plan && plan.lines.length === 0);
  const emptyReadinessFetch = useReadinessFetch<PlanReadiness>(
    emptyQuota && plan ? "/production-plans/readiness" : null,
    emptyQuota && plan ? { school_id: plan.school_id, season: plan.season, plan_id: plan.id } : undefined,
    plan?.version,
  );

  if (!plan) {
    const waiting = loading || Boolean(id && !error);
    return (
      <PlanPage title={<>School job card</>} loading={waiting} error={waiting ? null : error ?? "This school job card was not found."} />
    );
  }

  const refresh = () => { void reload(); };
  const openCreatedPos = (pos?: { id: number; po_no: string }[], po?: { id: number; po_no: string } | null) => {
    const list = pos?.length ? pos : po ? [po] : [];
    if (!list.length) {
      refresh();
      return;
    }
    const nextPos = list.slice(1).map((p) => ({ id: p.id, po_no: p.po_no }));
    navigate(poConfirmUrl(list.map((p) => p.id)), {
      state: nextPos.length ? { nextPos } : undefined,
    });
  };
  const act = async (path: string, body: Record<string, unknown> = {}, opts?: { idempotencyKey?: string }) => {
    if (/\/(approve|submit)$/.test(path) && !(await confirmAction({ title: `${path.endsWith("/approve") ? "Approve" : "Submit"} ${plan?.plan_no ?? "plan"}?`, body: "This commits the plan's quantities and material requirements to its approval workflow.", confirmLabel: path.endsWith("/approve") ? "Approve" : "Send for approval" }))) return;
    setBusy(true);
    try { const r = await api.post(path, body, opts); toast.success(r.message ?? "Done"); refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const preparing = plan.status === "draft";
  const inForce = plan.revision > 0 && !["closed", "cancelled"].includes(plan.status);
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const canApprove = plan.status === "pending_approval" && plan.approval_id && can("production.approve") && (plan.submitted_by !== user?.user_id || isOwner);
  const t = plan.totals;
  const rawEmptyR = emptyReadinessFetch.data;
  const emptyReadiness = emptyQuota
    ? rawEmptyR && typeof rawEmptyR.can_plan === "boolean"
      ? rawEmptyR
      : !emptyReadinessFetch.loading && plan.readiness && typeof plan.readiness.can_plan === "boolean"
        ? plan.readiness
        : null
    : null;
  const emptyIssues = emptyReadiness ? [...planIssuesOf(emptyReadiness), ...(emptyReadiness.wearer_missing ?? [])] : [];
  const cardReadinessIssues: ReadinessIssue[] = !emptyReadiness
    ? [
        ...(plan.wearer_mismatches ?? []),
        ...(plan.wearer_missing ?? []),
        ...(plan.class_range_warnings ?? []),
        ...(plan.fabric_mismatches ?? []),
        ...(plan.uniform_coverage && !plan.uniform_coverage.has_uniform && plan.uniform_coverage.no_uniform_notice
          ? [plan.uniform_coverage.no_uniform_notice]
          : plan.uniform_coverage &&
              (plan.uniform_coverage.gaps.length > 0 ||
                plan.uniform_coverage.partial.length > 0 ||
                plan.uniform_coverage.uncovered_students.length > 0)
            ? [{ key: "uniform_coverage_summary", message: plan.uniform_coverage.summary, severity: "warn" as const }]
            : []),
      ]
    : [];
  const hasCoverageDetailsToJump = Boolean(
    plan.uniform_coverage &&
      (plan.uniform_coverage.gaps.length > 0 ||
        plan.uniform_coverage.partial.length > 0 ||
        plan.uniform_coverage.uncovered_students.length > 0),
  );
  const displayedWarnings = emptyReadiness && emptyIssues.length > 0
    ? plan.warnings.filter((w) => !w.startsWith("No student strength is entered") && !w.includes("says no classes or sizes"))
    : plan.warnings;
  const nextStep = schoolCardNextStep(plan, { isOwner });
  const openWhatToBuy = () => {
    confirmDiscard(() => {
      setTab("fabric");
      setTimeout(() => {
        document.getElementById("what-to-buy")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
      }, 50);
    });
  };
  const allBuyItems = buildBuyItems(plan);
  const shortBuyItems = allBuyItems.filter((it) => it.short > 0.0005);
  const canRaiseReq = can(["purchase.requisition", "purchase.manage", "production.plan"]);
  const draftPos = draftPosOf(plan);
  const nextAction = nextStep.action === "submit" && canPlan ? <Button disabled={busy} onClick={() => void act(`/production-plans/${plan.id}/submit`, { version: plan.version })}>Send for approval</Button> :
    nextStep.action === "approve" && canApprove ? <Button disabled={busy} onClick={() => void act(`/approvals/${plan.approval_id}/approve`, { note: null })}>Approve</Button> :
    nextStep.action === "confirm_draft_po" && draftPos.length > 0 ? <Button onClick={() => openCreatedPos(draftPos)}>Confirm {draftPos[0].po_no}</Button> :
    nextStep.action === "release" && can("production.manage") ? <Button onClick={() => setDlg("release")}>Create work cards</Button> :
    nextStep.action === "purchase" ? <Button variant="outline" onClick={openWhatToBuy}>What to buy</Button> :
    nextStep.action === "fabric" ? <Button variant="outline" onClick={openWhatToBuy}>Fabric & purchase</Button> :
    nextStep.action === "jobs" ? <Button variant="outline" onClick={() => confirmDiscard(() => setTab("jobs"))}>Open work cards</Button> :
    nextStep.action === "close" && canPlan ? <Button onClick={() => setDlg("close")}>Review and close</Button> : null;
  const purchaseDocs = (() => {
    const docs: { label: string; to: string }[] = [];
    const seen = new Set<string>();
    const add = (key: string, label: string, to: string) => {
      if (seen.has(key)) return;
      seen.add(key);
      docs.push({ label, to });
    };
    for (const r of plan.requisitions ?? []) add(`req:${r.id}`, r.req_no, `/purchase/requisitions/${r.id}`);
    for (const f of plan.fabrics) {
      for (const r of f.requisitions ?? []) add(`req:${r.req_id}`, r.req_no, `/purchase/requisitions/${r.req_id}`);
    }
    for (const p of plan.purchase_orders ?? []) {
      const isDraft = p.status === "draft";
      add(`po:${p.id}`, isDraft ? `${p.po_no} (draft)` : p.po_no, isDraft ? `/purchase/orders/${p.id}?confirm=place` : `/purchase/orders/${p.id}`);
    }
    for (const f of plan.fabrics) {
      for (const p of f.pos) {
        const isDraft = p.status === "draft";
        add(`po:${p.po_id}`, isDraft ? `${p.po_no} (draft)` : p.po_no, isDraft ? `/purchase/orders/${p.po_id}?confirm=place` : `/purchase/orders/${p.po_id}`);
      }
    }
    return docs;
  })();
  const steps: Step[] = plan.steps.map((s) => ({ key: s.key, title: s.label, state: plan.status === "cancelled" ? "stopped" : s.state, detail: s.note || " ",
    docs: s.key === "purchase" ? purchaseDocs
      : s.key === "release" ? plan.work_orders.filter((w) => w.status !== "cancelled").slice(0, 6).map((w) => ({ label: w.wo_no, to: `/production/work-orders/${w.id}` })) : undefined }));

  return (
    <PlanPage
      title={plan.plan_no}
      eyebrow={plan.revision > 0 ? `Revision ${plan.revision} in force` : undefined}
      badge={<StatusBadge value={plan.status} />}
      subtitle={[plan.title, plan.batch_no ? `batch ${plan.batch_no}` : null].filter(Boolean).join(" · ") || undefined}
      facts={[
        { icon: GraduationCap, label: "School", value: plan.school_name, href: `/schools?school=${plan.school_id}&season=${encodeURIComponent(plan.season)}` },
        { icon: CalendarDays, label: "Season", value: plan.season },
        { icon: Clock, label: "Needed by", value: plan.needed_by ? formatDate(plan.needed_by) : "No date set" },
        { icon: Calculator, label: "Formula", value: [plan.formula_name, plan.agreement_no].filter(Boolean).join(" · ") },
      ]}
      next={<NextStepBanner step={nextStep} action={nextAction} />}
      actions={
        <>
          {preparing && canPlan && <>
            <Button size="sm" variant="outline" asChild><Link to={`/production/plans/${plan.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button>
            <Button size="sm" variant="outline" onClick={() => setDlg("settings")}><Settings2 className="h-4 w-4" /> Parameters & patterns</Button>
            <Button size="sm" variant="outline" onClick={() => act(`/production-plans/${plan.id}/calculate`)} disabled={busy}><Calculator className="h-4 w-4" /> Work out again</Button>
          </>}
          {canApprove && <>
            <Button data-keep="" size="sm" variant="outline" onClick={() => setDlg("reject")}><ThumbsDown className="h-4 w-4" /> Reject</Button>
          </>}
          {inForce && can("production.manage") && t.pending_release > 0 && nextStep.action !== "release" && <Button size="sm" variant="outline" onClick={() => setDlg("release")}><Factory className="h-4 w-4" /> Create work cards</Button>}
          {inForce && canRaiseReq && shortBuyItems.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setBuyDlg({ mode: "req", items: shortBuyItems.map((it) => toBuySelection(it)) })}
            >
              <FilePlus2 className="h-4 w-4" /> Raise requisition
            </Button>
          )}
          {inForce && can("purchase.manage") && t.fabric_to_purchase > 0.0005 && (
            <Button
              data-keep=""
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={async () => {
                const missingSupplier = allBuyItems.filter((it) => it.kind === "fabric" && it.short > 0.0005 && !it.supplier_id);
                if (missingSupplier.length > 0) {
                  setBuyDlg({ mode: "po", items: missingSupplier.map((it) => toBuySelection(it)) });
                  return;
                }
                setBusy(true);
                try {
                  const r = await api.post<{ pos?: { id: number; po_no: string }[]; po?: { id: number; po_no: string } | null }>(
                    `/production-plans/${plan.id}/purchase`,
                    {},
                    { idempotencyKey: crypto.randomUUID() },
                  );
                  toast.success(r.message ?? "Done");
                  openCreatedPos(r.data?.pos, r.data?.po);
                } catch (e) {
                  toast.error(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <ShoppingCart className="h-4 w-4" /> Make purchase orders
            </Button>
          )}
          {inForce && canPlan && <Button size="sm" variant="outline" onClick={() => act(`/production-plans/${plan.id}/recheck`)} disabled={busy}><RefreshCw className="h-4 w-4" /> Recheck stock</Button>}
          {plan.status === "approved" && canPlan && <>
            <Button size="sm" variant="outline" onClick={() => setDlg("revise")}><FilePenLine className="h-4 w-4" /> Revise</Button>
            {nextStep.action !== "close" && <Button size="sm" variant="outline" onClick={() => setDlg("close")}><Lock className="h-4 w-4" /> Close</Button>}
          </>}
          <ListExport spec={PLAN_LINES_EXPORT} rows={plan.lines} />
          <Button size="sm" variant="outline" asChild>
            <Link to={`/print/production-plans/${plan.id}`}><Printer className="h-4 w-4" /> Print</Link>
          </Button>
          {canPlan && !preparing && <Button size="sm" variant="outline" disabled title="Only a draft plan is edited. Use Revise for an approved plan."><Pencil className="h-4 w-4" /> Edit</Button>}
          {!["closed", "cancelled"].includes(plan.status) && canPlan && !plan.work_orders.some((w) => w.status !== "cancelled") && <Button size="sm" variant="destructiveOutline" onClick={() => setDlg("cancel")}><Ban className="h-4 w-4" /> Cancel</Button>}
        </>
      }
    >
      <Pipeline title="Job card progress" label="School job card pipeline" steps={steps} />
      {(plan.unallocated_completed ?? 0) > 0 && <p className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">{qty(plan.unallocated_completed, "pc")} made in additional sizes are included in Made. They have no matching quota line; review the linked work cards.</p>}

      {plan.status === "pending_approval" && <p className="flex items-center gap-2 rounded border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground"><CheckCircle2 className="h-4 w-4 shrink-0" /> Sent for approval by {plan.submitted_by_name ?? "the planner"} on {formatDateTime(plan.submitted_at)}. {plan.submitted_by === user?.user_id && isOwner ? "As the owner, you can approve it yourself." : "Someone else with approval rights decides it."} <Link className="underline" to="/settings/approvals">Approvals inbox</Link></p>}
      {autoRecheckMsg && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground">
          <span className="flex items-center gap-2">
            <RefreshCw className="h-4 w-4 shrink-0" />
            <span>{autoRecheckMsg}</span>
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => setAutoRecheckMsg(null)}>Dismiss</Button>
        </div>
      )}
      {plan.stock_stale && !canPlan && !["closed", "cancelled"].includes(plan.status) && (
        <p role="status" className="flex items-center gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>Stock has changed since the last count.</span>
        </p>
      )}
      {!!plan.wearer_quota_audit?.length && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <ul className="space-y-0.5">
              {plan.wearer_quota_audit.map((a) => (
                <li key={`${a.garment_wearer}-${a.wrong_gender}`}>{a.message}</li>
              ))}
            </ul>
          </div>
          {plan.status === "approved" && canPlan && (
            <Button type="button" size="sm" variant="outline" onClick={() => setDlg("revise")}>
              <FilePenLine className="h-4 w-4" /> Revise
            </Button>
          )}
        </div>
      )}
      {preparing && plan.revision > 0 && <p className="rounded border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground">Revision {plan.revision + 1} is being prepared{plan.revision_reason ? `: ${plan.revision_reason}` : ""}. Revision {plan.revision} stays in force: stock, fabric and work cards carry on until the revision is approved.</p>}
      {preparing && plan.reject_note && <p className="rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">Not approved: {plan.reject_note}</p>}
      {plan.close_note && <p className="rounded-lg bg-muted px-3 py-2 text-sm">{plan.status === "cancelled" ? "Cancelled" : "Closed"}: {plan.close_note}</p>}
      {!!displayedWarnings.length && (
        <div className="flex gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <ul className="list-disc space-y-0.5 pl-4">{displayedWarnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
      {!emptyReadiness && cardReadinessIssues.length > 0 && (
        <ReadinessNotice
          issues={cardReadinessIssues}
          action={hasCoverageDetailsToJump ? (
            <Button type="button" size="sm" variant="outline" onClick={() => confirmDiscard(() => setTab("inputs"))}>
              View coverage
            </Button>
          ) : undefined}
        />
      )}
      {emptyReadiness && (
        <ReadinessNotice
          issues={emptyIssues}
          readyText={emptyIssues.length === 0 ? "Inputs are ready — click Work out again to build the quota." : null}
          action={preparing && canPlan ? (
            <Button type="button" size="sm" variant="outline" onClick={() => act(`/production-plans/${plan.id}/calculate`)} disabled={busy}>
              <Calculator className="h-4 w-4" /> Work out again
            </Button>
          ) : undefined}
        />
      )}

      <PlanTopSummary plan={plan} />

      <DetailTabs
        ariaLabel="Job card sections"
        value={tab}
        onValueChange={(v) => confirmDiscard(() => setTab(v as Tab))}
        tabs={[
          { value: "quota", label: "Quota" },
          { value: "stock", label: "Finished stock" },
          { value: "fabric", label: "Fabric & purchase", count: (t.trims_short_count ?? 0) > 0 ? t.trims_short_count : undefined },
          ...(can("costing.view") && plan.cost_summary ? [{ value: "costs", label: "Costs" }] : []),
          { value: "jobs", label: "Work cards", count: plan.work_orders.length },
          { value: "tracking", label: "Tracking" },
          { value: "inputs", label: "Inputs" },
          { value: "revisions", label: "Revisions", count: plan.revisions.length },
        ]}
      />

      {tab === "quota" && <QuotaTab plan={plan} editable={preparing && canPlan} onSaved={refresh} />}
      {tab === "stock" && <StockTab plan={plan} />}
      {tab === "fabric" && <FabricTab plan={plan} onSaved={refresh} onOpenBuy={(mode, items) => setBuyDlg({ mode, items })} />}
      {tab === "costs" && can("costing.view") && plan.cost_summary && <CostsTab plan={plan} />}
      {tab === "jobs" && <JobsTab plan={plan} onRelease={inForce && can("production.manage") && t.pending_release > 0 ? () => setDlg("release") : undefined} />}
      {tab === "tracking" && <TrackingTab plan={plan} />}
      {tab === "inputs" && <InputsTab plan={plan} onEditPatterns={preparing && canPlan ? () => setDlg("settings") : undefined} />}
      {tab === "revisions" && <RevisionsTab plan={plan} />}

      {buyDlg?.mode === "req" && <PlanRequisitionDialog plan={plan} items={buyDlg.items} onClose={() => setBuyDlg(null)} onDone={refresh} />}
      {buyDlg?.mode === "po" && <PlanPoDialog plan={plan} items={buyDlg.items} onClose={() => setBuyDlg(null)} onDone={openCreatedPos} />}
      {dlg === "settings" && <SettingsDialog plan={plan} onClose={() => setDlg(null)} onDone={refresh} />}
      {dlg === "release" && <ReleaseDialog plan={plan} onClose={() => setDlg(null)} onDone={refresh} />}
      {dlg === "revise" && <ReasonDialog title={`Revise ${plan.plan_no}`} submit="Start revision" destructive={false} label="Why does it change?"
        description={`Revision ${plan.revision} stays in force until revision ${plan.revision + 1} is approved. The original approved calculation is kept.`}
        onClose={() => setDlg(null)} onSubmit={async (reason) => { const r = await api.post(`/production-plans/${plan.id}/revise`, { reason }); setTab("quota"); refresh(); return r; }} />}
      {dlg === "close" && <ReasonDialog title={`Close ${plan.plan_no}`} submit="Close job card" destructive={false} optional={t.pending_release <= 0} label={t.pending_release > 0 ? `${n(t.pending_release)} pieces were never released. Why close?` : "Note"}
        description="The stock and fabric the plan holds become free. Its work cards carry on." onClose={() => setDlg(null)} onSubmit={async (note) => { const r = await api.post(`/production-plans/${plan.id}/close`, { note: note || null }); refresh(); return r; }} />}
      {dlg === "cancel" && <ReasonDialog title={`Cancel ${plan.plan_no}`} submit="Cancel job card" onClose={() => setDlg(null)} onSubmit={async (reason) => { const r = await api.post(`/production-plans/${plan.id}/cancel`, { reason }); refresh(); return r; }} />}
      {dlg === "reject" && plan.approval_id && <ReasonDialog title={`Reject ${plan.plan_no}`} submit="Reject" label="What should change?" onClose={() => setDlg(null)} onSubmit={async (note) => { const r = await api.post(`/approvals/${plan.approval_id}/reject`, { note }); refresh(); return r; }} />}
    </PlanPage>
  );
}

/** The record page of a school job card: the same header, cards and progress box as every other record. */
function PlanPage(props: Omit<ComponentProps<typeof RecordDrawer>, "open" | "onOpenChange">) {
  return (
    <RecordRoute backTo="/production/plans" backLabel="School Job Cards" code="PR-09">
      <RecordDrawer open onOpenChange={() => undefined} {...props} />
    </RecordRoute>
  );
}

function PlanTopSummary({ plan }: { plan: PlanDetail }) {
  const t = plan.totals;
  const garments = plan.revision > 0 ? t.approved : t.working;
  const missingStandardPatterns = plan.patterns.filter((p) => {
    const s = patternSummaryOf(plan, p);
    return !s.hasStandard && plan.lines.some((l) => l.pattern_id === p.pattern_id);
  }).length;
  const fabricBreakdown = plan.fabrics.filter((f) => f.required_m > 0 || plan.fabrics.length === 1);
  return (
    <section aria-label="Plan summary">
      <FigureRow items={[
        { label: "Garments", icon: Shirt, value: n(garments), sub: `${plan.revision > 0 ? "approved" : "quota"} · ${n(t.students)} students` },
        {
          label: "In stock", icon: Package, value: n(t.from_stock),
          sub: [
            (t.from_stock_preparation ?? 0) > 0 && <span key="p" className="block">({n(t.from_stock_preparation)} being labelled)</span>,
            (t.served ?? 0) > 0 && <span key="s" className="block">{n(t.served)} already sold to or kept for this school</span>,
            (t.quarantine_total ?? 0) > 0 && <span key="q" className="block text-warning">{n(t.quarantine_total)} in QC, not counted</span>,
          ],
        },
        { label: "To cut", icon: Scissors, value: n(t.to_make), sub: `${n(t.released)} given out · ${n(t.completed)} made` },
        {
          label: "Fabric needed", icon: Layers,
          value: fabricBreakdown.length > 1
            ? <span className="block space-y-0.5 text-sm font-semibold leading-snug">{fabricBreakdown.map((f) => <span key={f.fabric_variant_id} className="block"><span className="font-normal text-muted-foreground">{f.label}: </span>{m(f.required_m)}</span>)}</span>
            : fabricBreakdown.length === 1 ? m(fabricBreakdown[0].required_m) : missingStandardPatterns > 0 ? "—" : m(t.fabric_required),
          sub: <>
            {fabricBreakdown.length === 1 && <span className="block">{fabricBreakdown[0].label}</span>}
            <span className={t.fabric_to_purchase > 0.0005 ? "block font-medium text-warning" : "block"}>{t.fabric_to_purchase > 0.0005 ? `${m(t.fabric_to_purchase)} to buy` : "nothing to buy"}</span>
            {missingStandardPatterns > 0 && <span className="block font-medium text-warning">{missingStandardPatterns} without cutting standard</span>}
          </>,
        },
      ]} />
    </section>
  );
}

// ── Quota ──────────────────────────────────────────────────────────────────────────────────────

function CalcDetail({ l }: { l: PlanLine }) {
  const c = l.calc;
  if (!c) return null;
  const v = c.values;
  return (
    <div className="space-y-1 rounded bg-muted/50 p-2 text-xs">
      <p><span className="text-muted-foreground">Formula:</span> <code className="font-mono">{c.formula}</code></p>
      {v && <p className="tabular-nums">students {v.students} · sets {v.sets} · last year {n(v.last_year)} (group {n(v.group_last_year)}) · share {Math.round(v.share * 1000) / 10}% · buffer {v.buffer_pct}% · growth {v.growth_pct}% · extra {v.extra}</p>}
      <p>= {c.raw} → <strong>{c.result} pieces</strong> (whole garments, rounded up){c.history.length ? ` · last year: ${c.history.join(", ")}` : ""}</p>
      {c.wearer_note && <p className="font-medium text-warning">{c.wearer_note}</p>}
      {c.error && <p className="text-destructive">{c.error}</p>}
    </div>
  );
}

function QuotaTab({ plan, editable, onSaved }: { plan: PlanDetail; editable: boolean; onSaved: () => void }) {
  const [edits, setEdits] = useState<Record<number, { qty: string; reason: string }>>({});
  const [open, setOpen] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setEdits({}); }, [plan.version]);
  const patternBlocks = useMemo(() => patternsOf(plan.lines), [plan.lines]);
  const patternMeta = useMemo(() => new Map(plan.patterns.map((p) => [p.pattern_id, p])), [plan.patterns]);
  const value = (l: PlanLine) => edits[l.id] ?? { qty: l.adjusted_qty !== null ? String(l.adjusted_qty) : "", reason: l.adjust_reason ?? "" };
  const changed = Object.keys(edits).length > 0;
  const { markClean } = useUnsavedChanges(changed, `plan-quota-${plan.id}`);
  const save = async () => {
    setSaving(true);
    try {
      const lines = Object.entries(edits).map(([lid, e]) => ({ id: Number(lid), adjusted_qty: e.qty === "" ? null : Number(e.qty), adjust_reason: e.reason || null }));
      const r = await api.put(`/production-plans/${plan.id}/lines`, { lines, version: plan.version });
      markClean(); setEdits({});
      toast.success(r.message ?? "Saved");
      onSaved();
    } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  };
  if (!plan.lines.length) {
    return (
      <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
        No lines yet. {editable ? "Fix what is missing above, then click Work out again." : `Set the school's patterns (classes and sizes) and its strength for ${plan.season}, then work the plan out again.`}
      </p>
    );
  }
  const colSpan = plan.revision > 0 ? 8 : 7;
  return (
    <div className="space-y-3">
      {editable && <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground"><span>Change a quantity with a reason; empty goes back to the proposal.</span>
        <Button size="sm" onClick={save} disabled={!changed || saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save changes</Button></div>}
      {patternBlocks.map((pb) => {
        const meta = patternMeta.get(pb.pattern_id);
        const setsVal = meta?.sets ?? 1;
        const patGarments = pb.lines.reduce((s, l) => s + (plan.revision > 0 ? l.approved_qty : l.working_qty), 0);
        const patToCut = pb.lines.reduce((s, l) => s + l.to_make, 0);
        const headingStats = `sets/student ${n(setsVal)} · ${n(patGarments)} garments · to cut ${n(patToCut)}`;
        return (
          <Panel key={pb.pattern_id} title={`${pb.pattern_name} · ${pb.pattern_code}`} action={<span className="text-xs font-medium text-muted-foreground tabular-nums">{headingStats}</span>}>
            <CardTable className="rounded-none border-0">
              <table className="w-full text-sm">
                <thead className="text-xs text-muted-foreground"><tr className="border-b">
                  <th className="py-1.5 pr-3 text-left">Size</th><th className="px-2 text-right">Last year</th><th className="px-2 text-right">Share</th><th className="px-2 text-right">Proposed</th>
                  <th className="w-36 min-w-[9rem] px-2 text-right">{editable ? "Change to" : "Changed to"}</th><th className="px-2 text-left">Reason</th>{plan.revision > 0 && <th className="px-2 text-right">Approved</th>}<th />
                </tr></thead>
                <tbody>
                  {pb.groups.map((g) => (
                    <Fragment key={g.key}>
                      <tr className="border-b bg-muted/30">
                        <td colSpan={colSpan} className="px-2 py-1 text-xs font-medium text-muted-foreground">{g.sub}</td>
                      </tr>
                      {g.lines.map((l) => {
                        const e = value(l);
                        return (
                          <Fragment key={l.id}>
                            <tr className="border-b last:border-0">
                              <td className="py-1.5 pr-3 font-medium">{l.size}</td>
                              <td className="px-2 text-right tabular-nums">{n(l.last_year)}</td>
                              <td className="px-2 text-right tabular-nums text-muted-foreground">{Math.round(l.share * 1000) / 10}%</td>
                              <td className="px-2 text-right tabular-nums">{n(l.proposed_qty)}</td>
                              <td className="w-36 min-w-[9rem] px-2 text-right">{editable
                                ? <NumberStepper uom="pc" min={0} placeholder={n(l.proposed_qty)} value={e.qty} onChange={(v) => setEdits({ ...edits, [l.id]: { ...e, qty: v } })} />
                                : <span className="tabular-nums">{l.adjusted_qty !== null ? n(l.adjusted_qty) : "—"}</span>}</td>
                              <td className="px-2">{editable
                                ? <Input className="h-8 min-w-0 sm:min-w-[12rem]" aria-label={`Reason for size ${l.size}`} value={e.reason} disabled={e.qty === ""} onChange={(ev) => setEdits({ ...edits, [l.id]: { ...e, reason: ev.target.value } })} />
                                : <span className="text-xs">{l.adjust_reason ?? ""}</span>}</td>
                              {plan.revision > 0 && <td className="px-2 text-right font-semibold tabular-nums">{n(l.approved_qty)}</td>}
                              <td className="pl-2 text-right"><Button type="button" size="sm" variant={open === l.id ? "default" : "outline"} className="h-7 px-2 text-xs" onClick={() => setOpen(open === l.id ? null : l.id)}>{open === l.id ? "Hide" : "How"}</Button></td>
                            </tr>
                            {open === l.id && <tr><td colSpan={colSpan} className="pb-2"><CalcDetail l={l} /></td></tr>}
                          </Fragment>
                        );
                      })}
                      {pb.groups.length > 1 && (
                        <tr className="border-b bg-muted/10 text-xs text-muted-foreground">
                          <td className="py-1 pr-3 font-medium">Subtotal ({g.label})</td>
                          <td className="px-2 text-right tabular-nums">{n(g.lines.reduce((s, l) => s + l.last_year, 0))}</td>
                          <td />
                          <td className="px-2 text-right tabular-nums">{n(g.lines.reduce((s, l) => s + l.proposed_qty, 0))}</td>
                          <td className="px-2 text-right tabular-nums">{n(g.lines.reduce((s, l) => s + l.working_qty, 0))}</td>
                          <td />
                          {plan.revision > 0 && <td className="px-2 text-right tabular-nums">{n(g.lines.reduce((s, l) => s + l.approved_qty, 0))}</td>}
                          <td />
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
                <tfoot><tr className="border-t text-xs font-semibold"><td className="pt-1.5">Total</td><td className="px-2 pt-1.5 text-right tabular-nums">{n(pb.lines.reduce((s, l) => s + l.last_year, 0))}</td><td /><td className="px-2 pt-1.5 text-right tabular-nums">{n(pb.lines.reduce((s, l) => s + l.proposed_qty, 0))}</td>
                  <td className="px-2 pt-1.5 text-right tabular-nums">{n(pb.lines.reduce((s, l) => s + l.working_qty, 0))} with changes</td><td />{plan.revision > 0 && <td className="px-2 pt-1.5 text-right tabular-nums">{n(pb.lines.reduce((s, l) => s + l.approved_qty, 0))}</td>}<td /></tr></tfoot>
              </table>
            </CardTable>
          </Panel>
        );
      })}
    </div>
  );
}

// ── Finished stock ─────────────────────────────────────────────────────────────────────────────

function StockTab({ plan }: { plan: PlanDetail }) {
  const groups = groupsOf(plan.lines);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Available finished stock at {plan.stock_locations.map((l) => l.name).join(", ")} — on hand (including finished pieces being labelled) less reserved, less what other plans counted. Quarantine (QC pending) is not counted. {plan.revision > 0 ? "Counted for this plan at approval (Recheck stock counts again)." : "A preview: it is counted for the plan when it is approved."}</p>
      {groups.map((g) => (
        <Panel key={g.key} title={g.title} action={<span className="text-xs text-muted-foreground">{g.sub}</span>}>
          <MiniTable rows={g.lines} columns={[
            { label: "Size", render: (l) => <strong>{l.size}</strong> },
            { label: plan.revision > 0 ? "Approved" : "Quota", align: "right", render: (l) => n(plan.revision > 0 ? l.approved_qty : l.working_qty) },
            {
              label: "Available",
              align: "right",
              render: (l) => (
                <span>
                  {n(l.stock_available)}
                  {(l.stock_quarantine ?? 0) > 0 && (
                    <span className="block text-[11px] text-warning">{n(l.stock_quarantine)} in QC, not counted</span>
                  )}
                </span>
              ),
            },
            {
              label: "From stock",
              align: "right",
              render: (l) => (
                <span>
                  <span className="font-semibold">{n(l.stock_allocated)}</span>
                  {(l.stock_preparation ?? 0) > 0 && (
                    <span className="block text-[11px] text-muted-foreground">({n(l.stock_preparation)} being labelled)</span>
                  )}
                  {(l.stock_served ?? 0) > 0 && (
                    <span className="block text-[11px] text-muted-foreground">({n(l.stock_served)} already given)</span>
                  )}
                </span>
              ),
            },
            { label: "Surplus", align: "right", render: (l) => (l.surplus > 0 ? <span className="text-success">{n(l.surplus)}</span> : "—") },
            { label: "To make", align: "right", render: (l) => <strong>{n(l.to_make)}</strong> },
          ]} />
        </Panel>
      ))}
      <Checks items={["Finished pieces being labelled (preparation) count as stock; quarantine (QC) is not counted.", "Stock reserved for an order, or counted for another plan, is not counted.", "Surplus is shown, not used."]} />
    </div>
  );
}

// ── Fabric & purchase ──────────────────────────────────────────────────────────────────────────

interface BuyItem {
  key: string;
  kind: "fabric" | "trim";
  variant_id: number;
  plan_fabric_id: number | null;
  label: string;
  sku: string;
  uom: string;
  required: number;
  inHand: number;
  onReq: number;
  submittedReq: number;
  draftReq: number;
  reqs: PlanRequisitionRef[];
  onOrder: number;
  pendingApprovalPo: number;
  draftPo: number;
  pos: { po_id: number; po_no: string; status: string; open_qty: number }[];
  short: number;
  overOrdered: number;
  supplier_id: number | null;
  supplier_name: string | null;
  rate: number | null;
  po_location_id: number | null;
  expected_date: string | null;
}

interface BuySelection {
  key: string;
  kind: "fabric" | "trim";
  variant_id: number;
  plan_fabric_id: number | null;
  label: string;
  sku: string;
  uom: string;
  short: number;
  qty: number;
  supplier_id: number | null;
  supplier_name: string | null;
  rate: number | null;
  po_location_id: number | null;
  expected_date: string | null;
}

function buildBuyItems(plan: PlanDetail): BuyItem[] {
  const fabricRows: BuyItem[] = plan.fabrics.map((f) => ({
    key: `fabric:${f.id}`,
    kind: "fabric",
    variant_id: f.fabric_variant_id,
    plan_fabric_id: f.id,
    label: f.label,
    sku: f.sku,
    uom: "m",
    required: f.required_m,
    inHand: f.held_m,
    onReq: f.on_requisition_m ?? 0,
    submittedReq: 0,
    draftReq: 0,
    reqs: (f.requisitions ?? []).filter((r) => r.open_qty > 0.0005),
    onOrder: f.on_order_m,
    pendingApprovalPo: 0,
    draftPo: 0,
    pos: f.pos.filter((p) => p.open_qty > 0.0005),
    short: f.to_purchase_m,
    overOrdered: f.over_ordered_m ?? 0,
    supplier_id: f.supplier_id,
    supplier_name: f.supplier_name,
    rate: f.rate,
    po_location_id: f.po_location_id,
    expected_date: f.expected_date,
  }));
  const trimRows: BuyItem[] = (plan.trims ?? []).map((tr) => ({
    key: `trim:${tr.variant_id}`,
    kind: "trim",
    variant_id: tr.variant_id,
    plan_fabric_id: null,
    label: tr.label,
    sku: tr.sku,
    uom: tr.uom,
    required: tr.required_qty,
    inHand: tr.free_warehouse_qty,
    onReq: tr.on_requisition_qty,
    submittedReq: tr.submitted_req_qty,
    draftReq: tr.draft_req_qty ?? 0,
    reqs: tr.requisitions ?? [],
    onOrder: tr.on_order_qty,
    pendingApprovalPo: tr.pending_approval_po_qty ?? 0,
    draftPo: tr.draft_po_qty ?? 0,
    pos: tr.pos ?? [],
    short: tr.short_qty,
    overOrdered: tr.over_ordered_qty ?? 0,
    supplier_id: null,
    supplier_name: null,
    rate: null,
    po_location_id: null,
    expected_date: null,
  }));
  const boughtRows: BuyItem[] = (plan.bought_items ?? []).map((b) => ({
    key: `bought:${b.variant_id}`,
    kind: "trim",
    variant_id: b.variant_id,
    plan_fabric_id: null,
    label: b.label,
    sku: `${b.sku} · bought ready-made${b.kept_for_others ? ` · ${b.kept_for_others} more in stock are kept for other schools` : ""}`,
    uom: b.uom,
    required: b.required_qty,
    inHand: b.in_hand_qty + b.given_qty,
    onReq: b.on_requisition_qty,
    submittedReq: 0,
    draftReq: 0,
    reqs: [],
    onOrder: b.on_order_qty,
    pendingApprovalPo: 0,
    draftPo: 0,
    pos: [],
    short: b.short_qty,
    overOrdered: 0,
    supplier_id: null,
    supplier_name: null,
    rate: null,
    po_location_id: null,
    expected_date: null,
  }));
  return [...fabricRows, ...trimRows, ...boughtRows];
}

function toBuySelection(item: BuyItem, customQty?: number): BuySelection {
  return {
    key: item.key,
    kind: item.kind,
    variant_id: item.variant_id,
    plan_fabric_id: item.plan_fabric_id,
    label: item.label,
    sku: item.sku,
    uom: item.uom,
    short: item.short,
    qty: customQty !== undefined ? customQty : item.short,
    supplier_id: item.supplier_id,
    supplier_name: item.supplier_name,
    rate: item.rate,
    po_location_id: item.po_location_id,
    expected_date: item.expected_date,
  };
}

function FabricTab({
  plan,
  onSaved,
  onOpenBuy,
}: {
  plan: PlanDetail;
  onSaved: () => void;
  onOpenBuy: (mode: "req" | "po", items: BuySelection[]) => void;
}) {
  const { can } = useAuth();
  const trims = plan.trims ?? [];
  const items = useMemo(() => buildBuyItems(plan), [plan]);
  const shortItems = useMemo(() => items.filter((it) => it.short > 0.0005), [items]);
  const shortTrims = trims.filter((tr) => tr.short_qty > 0);

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [toBuy, setToBuy] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((it) => [it.key, it.short > 0.0005 ? String(it.short) : "0"])),
  );

  useEffect(() => {
    setSelected({});
    setToBuy(Object.fromEntries(items.map((it) => [it.key, it.short > 0.0005 ? String(it.short) : "0"])));
  }, [plan.id, plan.version, items]);

  if (!plan.fabrics.length && !trims.length) {
    return (
      <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
        No fabric is needed{plan.lines.some((l) => l.to_make > 0 && !l.fabric_variant_id) ? " yet: some sizes have no consumption. Set it on the pattern." : "."}
      </p>
    );
  }

  const isClosedOrCancelled = plan.status === "closed" || plan.status === "cancelled";
  const stateReason = plan.status === "closed" ? "This card is closed." : plan.status === "cancelled" ? "This card is cancelled." : null;
  const notApproved = plan.revision === 0;
  const canReq = can(["purchase.requisition", "purchase.manage", "production.plan"]);
  const canPo = can("purchase.manage");
  const inForce = plan.revision > 0 && !isClosedOrCancelled;

  const qtyOf = (it: BuyItem) => {
    const raw = toBuy[it.key];
    if (raw === undefined) return it.short > 0.0005 ? it.short : 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };

  const tickedItems = shortItems.filter((it) => selected[it.key]);
  const allShortSelected = shortItems.length > 0 && tickedItems.length === shortItems.length;
  const someShortSelected = tickedItems.length > 0 && tickedItems.length < shortItems.length;

  const toggleAllShort = (checked: boolean) => {
    if (!checked) {
      setSelected({});
      return;
    }
    setSelected(Object.fromEntries(shortItems.map((it) => [it.key, true])));
  };

  const baseReason = (hasPerm: boolean): string | null => {
    if (stateReason) return stateReason;
    if (notApproved) return "Approve the card first.";
    if (!hasPerm) return "You do not have permission to buy.";
    return null;
  };

  const bulkReason = (hasPerm: boolean): string | null => {
    const base = baseReason(hasPerm);
    if (base) return base;
    if (shortItems.length === 0) return "Nothing is short.";
    if (tickedItems.length === 0) return "Select items to buy.";
    if (!tickedItems.some((it) => qtyOf(it) > 0)) return "Enter a quantity to buy.";
    return null;
  };

  const rowReason = (it: BuyItem, hasPerm: boolean): string | null => {
    const base = baseReason(hasPerm);
    if (base) return base;
    if (qtyOf(it) <= 0) return it.short <= 0.0005 ? "Nothing is short." : "Enter a quantity to buy.";
    return null;
  };

  const reqBulkReason = bulkReason(canReq);
  const poBulkReason = bulkReason(canPo);
  const sharedBulkReason = reqBulkReason && reqBulkReason === poBulkReason ? reqBulkReason : null;

  const openBulk = (mode: "req" | "po") => {
    const chosen = tickedItems.filter((it) => qtyOf(it) > 0).map((it) => toBuySelection(it, qtyOf(it)));
    if (chosen.length > 0) onOpenBuy(mode, chosen);
  };

  const openSingle = (mode: "req" | "po", it: BuyItem) => {
    const q = qtyOf(it);
    if (q > 0) onOpenBuy(mode, [toBuySelection(it, q)]);
  };

  return (
    <div className="space-y-4">
      <div id="what-to-buy">
        <Panel
          title="What to buy"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-foreground">
                <Checkbox
                  aria-label="Select all short"
                  checked={allShortSelected ? true : someShortSelected ? "indeterminate" : false}
                  disabled={shortItems.length === 0}
                  onCheckedChange={(v) => toggleAllShort(v === true)}
                />
                <span>Select all short</span>
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(reqBulkReason)}
                title={reqBulkReason ?? undefined}
                onClick={() => openBulk("req")}
              >
                <FilePlus2 className="h-3.5 w-3.5" /> Raise requisition
              </Button>
              <Button
                size="sm"
                disabled={Boolean(poBulkReason)}
                title={poBulkReason ?? undefined}
                onClick={() => openBulk("po")}
              >
                <ShoppingCart className="h-3.5 w-3.5" /> Make PO
              </Button>
              {sharedBulkReason ? (
                <span className="text-xs text-muted-foreground">{sharedBulkReason}</span>
              ) : (
                <>
                  {reqBulkReason && <span className="text-xs text-muted-foreground">Requisition: {reqBulkReason}</span>}
                  {poBulkReason && <span className="text-xs text-muted-foreground">Make PO: {poBulkReason}</span>}
                </>
              )}
            </div>
          }
        >
          <CardTable className="rounded-none border-0">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr className="border-b">
                  <th className="w-8 py-1.5 pr-2 text-left" aria-label="Select" />
                  <th className="py-1.5 pr-3 text-left">Item</th>
                  <th className="px-2 text-right">Required</th>
                  <th className="px-2 text-right">In hand</th>
                  <th className="px-2 text-right">On requisition</th>
                  <th className="px-2 text-right">On order</th>
                  <th className="px-2 text-right">Short</th>
                  <th className="w-36 min-w-[9rem] px-2 text-right">To buy</th>
                  <th className="pl-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const isShort = it.short > 0.0005;
                  const rReqReason = rowReason(it, canReq);
                  const rPoReason = rowReason(it, canPo);
                  return (
                    <tr key={it.key} className="border-b last:border-0">
                      <td className="py-2 pr-2 align-middle">
                        {isShort ? (
                          <Checkbox
                            aria-label={`Select ${it.label}`}
                            checked={Boolean(selected[it.key])}
                            onCheckedChange={(v) => setSelected((prev) => ({ ...prev, [it.key]: v === true }))}
                          />
                        ) : null}
                      </td>
                      <td className="py-2 pr-3 align-middle">
                        <span className="font-medium text-foreground">{it.label}</span>
                        <span className="block font-mono text-[11px] text-muted-foreground">
                          {it.sku} · {it.kind === "fabric" ? "Fabric" : "Trim"}
                        </span>
                        {it.overOrdered > 0.5 && (
                          <OverOrderedNotice over={it.overOrdered} uom={it.uom} pos={it.pos} reqs={it.reqs} compact />
                        )}
                      </td>
                      <td className="px-2 text-right tabular-nums">{qty(it.required, it.uom)}</td>
                      <td className="px-2 text-right tabular-nums">{qty(it.inHand, it.uom)}</td>
                      <td className="px-2 text-right tabular-nums">
                        {it.onReq > 0.0005 || it.submittedReq > 0.0005 || it.draftReq > 0.0005 || it.reqs.length > 0 ? (
                          <div className="space-y-0.5">
                            {it.onReq > 0.0005 && (
                              <div>
                                {qty(it.onReq, it.uom)}
                                {it.kind === "trim" && (it.submittedReq > 0.0005 || it.draftReq > 0.0005) ? (
                                  <span className="ml-1 text-[11px] text-success">usable</span>
                                ) : null}
                              </div>
                            )}
                            {it.submittedReq > 0.0005 && (
                              <div className="text-[11px] text-warning">{qty(it.submittedReq, it.uom)} awaiting approval</div>
                            )}
                            {it.draftReq > 0.0005 && (
                              <div className="text-[11px] text-muted-foreground">{qty(it.draftReq, it.uom)} draft</div>
                            )}
                            {it.reqs.length > 0 && (
                              <div className="flex flex-wrap justify-end gap-1">
                                {it.reqs.map((r) => (
                                  <span key={r.req_id} className="inline-flex items-center gap-1">
                                    <Link className="text-xs font-medium text-primary hover:underline" to={`/purchase/requisitions/${r.req_id}`}>
                                      {r.req_no}
                                    </Link>
                                    <StatusBadge value={r.status} />
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-2 text-right tabular-nums">
                        {it.onOrder > 0.0005 || it.pendingApprovalPo > 0.0005 || it.draftPo > 0.0005 || it.pos.length > 0 ? (
                          <div className="space-y-0.5">
                            {it.onOrder > 0.0005 && (
                              <div>
                                {qty(it.onOrder, it.uom)}
                                {it.kind === "trim" && (it.pendingApprovalPo > 0.0005 || it.draftPo > 0.0005) ? (
                                  <span className="ml-1 text-[11px] text-success">usable</span>
                                ) : null}
                              </div>
                            )}
                            {it.pendingApprovalPo > 0.0005 && (
                              <div className="text-[11px] text-warning">{qty(it.pendingApprovalPo, it.uom)} awaiting approval</div>
                            )}
                            {it.draftPo > 0.0005 && (
                              <div className="text-[11px] text-muted-foreground">{qty(it.draftPo, it.uom)} draft</div>
                            )}
                            {it.pos.length > 0 && (
                              <div className="flex flex-wrap justify-end gap-1">
                                {it.pos.map((p) => (
                                  <PlanPoLink key={p.po_id} poId={p.po_id} poNo={p.po_no} status={p.status} />
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-2 text-right tabular-nums">
                        {isShort ? (
                          <span className="font-semibold text-destructive">{qty(it.short, it.uom)}</span>
                        ) : (
                          <span className="text-success">{qty(0, it.uom)}</span>
                        )}
                      </td>
                      <td className="w-36 min-w-[9rem] px-2 text-right">
                        <NumberStepper
                          allowDecimal={it.uom === "m"}
                          min={0}
                          uom={it.uom}
                          aria-label={`To buy for ${it.label}`}
                          value={toBuy[it.key] ?? ""}
                          onChange={(v) => setToBuy((prev) => ({ ...prev, [it.key]: v }))}
                        />
                      </td>
                      <td className="pl-2 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={Boolean(rReqReason)}
                            title={rReqReason ?? undefined}
                            onClick={() => openSingle("req", it)}
                          >
                            Raise requisition
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={Boolean(rPoReason)}
                            title={rPoReason ?? undefined}
                            onClick={() => openSingle("po", it)}
                          >
                            Make PO
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardTable>
        </Panel>
      </div>

      {!plan.fabrics.length ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          No fabric is needed{plan.lines.some((l) => l.to_make > 0 && !l.fabric_variant_id) ? " yet: some sizes have no consumption. Set it on the pattern." : "."}
        </p>
      ) : (
        plan.fabrics.map((f) => <FabricCard key={f.id} plan={plan} f={f} editable={!isClosedOrCancelled && can(["production.plan", "purchase.manage"])} onSaved={onSaved} />)
      )}

      {trims.length > 0 && (
        <Panel
          title="Trims needed"
          action={
            <div className="flex flex-wrap items-center gap-2">
              {inForce && shortTrims.length > 0 && canReq && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    onOpenBuy(
                      "req",
                      items.filter((it) => it.kind === "trim" && it.short > 0.0005).map((it) => toBuySelection(it)),
                    )
                  }
                >
                  <FilePlus2 className="h-3.5 w-3.5" /> Raise trim requisition
                </Button>
              )}
              {inForce && shortTrims.length > 0 && canPo && (
                <Button
                  size="sm"
                  onClick={() =>
                    onOpenBuy(
                      "po",
                      items.filter((it) => it.kind === "trim" && it.short > 0.0005).map((it) => toBuySelection(it)),
                    )
                  }
                >
                  <ShoppingCart className="h-3.5 w-3.5" /> Make trim PO
                </Button>
              )}
            </div>
          }
        >
          <MiniTable
            rows={trims}
            columns={[
              {
                label: "Trim",
                render: (tr) => (
                  <span>
                    <strong>{tr.label}</strong>
                    <span className="block font-mono text-[11px] text-muted-foreground">{tr.sku}</span>
                    {(tr.over_ordered_qty ?? 0) > 0.5 && (
                      <OverOrderedNotice over={tr.over_ordered_qty ?? 0} uom={tr.uom} pos={tr.pos ?? []} reqs={tr.requisitions ?? []} compact />
                    )}
                  </span>
                ),
              },
              { label: "Required", align: "right", render: (tr) => qty(tr.required_qty, tr.uom) },
              { label: "Pending", align: "right", render: (tr) => qty(tr.pending_qty, tr.uom) },
              { label: "Free WH", align: "right", render: (tr) => qty(tr.free_warehouse_qty, tr.uom) },
              {
                label: "On PO",
                align: "right",
                render: (tr) => {
                  const pendingPo = tr.pending_approval_po_qty ?? 0;
                  const draftPo = tr.draft_po_qty ?? 0;
                  return tr.on_order_qty > 0 || pendingPo > 0 || draftPo > 0 || (tr.pos?.length ?? 0) > 0 ? (
                    <div className="space-y-0.5">
                      {tr.on_order_qty > 0 && (
                        <div>
                          {qty(tr.on_order_qty, tr.uom)}
                          {pendingPo > 0 || draftPo > 0 ? <span className="ml-1 text-[11px] text-success">usable</span> : null}
                        </div>
                      )}
                      {pendingPo > 0 && <div className="text-[11px] text-warning">{qty(pendingPo, tr.uom)} awaiting approval</div>}
                      {draftPo > 0 && <div className="text-[11px] text-muted-foreground">{qty(draftPo, tr.uom)} draft</div>}
                      {!!tr.pos?.length && (
                        <div className="flex flex-wrap justify-end gap-1">
                          {tr.pos.map((p) => (
                            <PlanPoLink key={p.po_id} poId={p.po_id} poNo={p.po_no} status={p.status} />
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    "—"
                  );
                },
              },
              {
                label: "Approved req",
                align: "right",
                render: (tr) => {
                  const subReq = tr.submitted_req_qty ?? 0;
                  const draftReq = tr.draft_req_qty ?? 0;
                  return tr.on_requisition_qty > 0 || subReq > 0 || draftReq > 0 || (tr.requisitions?.length ?? 0) > 0 ? (
                    <div className="space-y-0.5">
                      {tr.on_requisition_qty > 0 && (
                        <div>
                          {qty(tr.on_requisition_qty, tr.uom)}
                          {subReq > 0 || draftReq > 0 ? <span className="ml-1 text-[11px] text-success">usable</span> : null}
                        </div>
                      )}
                      {subReq > 0 && <div className="text-[11px] text-warning">{qty(subReq, tr.uom)} awaiting approval</div>}
                      {draftReq > 0 && <div className="text-[11px] text-muted-foreground">{qty(draftReq, tr.uom)} draft</div>}
                      {!!tr.requisitions?.length && (
                        <div className="flex flex-wrap justify-end gap-1">
                          {tr.requisitions.map((r) => (
                            <Link key={r.req_id} className="text-xs font-medium text-primary hover:underline" to={`/purchase/requisitions/${r.req_id}`}>
                              {r.req_no}
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    "—"
                  );
                },
              },
              {
                label: "Short",
                align: "right",
                render: (tr) =>
                  tr.short_qty > 0 ? (
                    <span className="font-semibold text-destructive">{qty(tr.short_qty, tr.uom)}</span>
                  ) : tr.short_now_qty > 0 ? (
                    <span className="text-warning" title="Covered by incoming supply, but short at warehouse right now">
                      0 now ({qty(tr.short_now_qty, tr.uom)} waiting)
                    </span>
                  ) : (
                    <span className="text-success">Covered</span>
                  ),
              },
            ]}
          />
        </Panel>
      )}

      <Checks items={[
        "Lines are combined only where the fabric is the same.",
        "Fabric in hand is held for the plan (other plans count it as taken) and reserved when work cards are released.",
        "Open requisitions and purchase orders for the plan are counted before buying more; on approval a draft PO is made for the rest when a supplier is chosen.",
      ]} />
    </div>
  );
}

function PlanRequisitionDialog({ plan, items, onClose, onDone }: { plan: PlanDetail; items: BuySelection[]; onClose: () => void; onDone: () => void }) {
  const { stockLocations } = useReference();
  const defaultLoc = items.find((it) => it.po_location_id)?.po_location_id ?? stockLocations.find((l) => l.type === "warehouse")?.id ?? null;
  const defaultEta = items.find((it) => it.expected_date)?.expected_date ?? addDaysIso(todayIso(), 14) ?? todayIso();
  const [locId, setLocId] = useState<number | null>(defaultLoc);
  const [neededBy, setNeededBy] = useState(defaultEta);
  const [priority, setPriority] = useState("normal");
  const [notes, setNotes] = useState(`Items for ${plan.plan_no}`);
  const [qtys, setQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((it) => [it.key, String(it.qty > 0 ? it.qty : it.short)])),
  );
  const activeLines = items
    .map((it) => ({
      variant_id: it.variant_id,
      plan_fabric_id: it.plan_fabric_id,
      qty: Number(qtys[it.key] || 0),
      uom: it.uom,
    }))
    .filter((l) => l.qty > 0);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Raise requisition · ${plan.plan_no}`}
      submitLabel="Submit requisition"
      size="lg"
      disabled={!locId || activeLines.length === 0}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.post(
          "/requisitions",
          {
            plan_id: plan.id,
            location_id: locId,
            needed_by: neededBy || null,
            priority,
            notes: notes || null,
            source: "production_plan",
            submit: true,
            lines: activeLines.map((l) => ({
              variant_id: l.variant_id,
              ...(l.plan_fabric_id ? { plan_fabric_id: l.plan_fabric_id } : {}),
              qty: l.qty,
              notes: `${plan.plan_no}`,
            })),
          },
          { idempotencyKey },
        );
        onClose();
        onDone();
        return res;
      }}
    >
      <FieldGroup cols={3}>
        <Field label="Deliver to warehouse" required>
          <LocationSelect types={["warehouse"]} value={locId} onChange={setLocId} />
        </Field>
        <Field label="Needed by">
          <DateInput value={neededBy} onChange={setNeededBy} presets={["+7", "+15", "+30"]} />
        </Field>
        <Field label="Priority">
          <SegmentedControl
            ariaLabel="Priority"
            value={priority}
            onChange={setPriority}
            options={[{ value: "normal", label: "Normal" }, { value: "urgent", label: "Urgent" }]}
          />
        </Field>
      </FieldGroup>
      <Field label="Notes">
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <MiniTable
        rows={items}
        columns={[
          {
            label: "Item",
            render: (it) => (
              <span>
                <strong>{it.label}</strong>
                <span className="block font-mono text-[11px] text-muted-foreground">{it.sku}</span>
              </span>
            ),
          },
          { label: "Short", align: "right", render: (it) => qty(it.short, it.uom) },
          {
            label: "Order qty",
            width: "w-36 min-w-[9rem]",
            align: "right",
            render: (it) => (
              <NumberStepper
                allowDecimal={it.uom === "m"}
                min={0}
                uom={it.uom}
                aria-label={`Qty for ${it.label}`}
                value={qtys[it.key] ?? ""}
                onChange={(v) => setQtys({ ...qtys, [it.key]: v })}
              />
            ),
          },
        ]}
      />
    </FormDialog>
  );
}

function OverOrderedNotice({
  over,
  uom,
  pos,
  reqs,
  compact = false,
}: {
  over: number;
  uom: string;
  pos: { po_id: number; po_no: string; status: string; open_qty: number }[];
  reqs: PlanRequisitionRef[];
  compact?: boolean;
}) {
  const openPos = pos.filter((p) => p.open_qty > 0.0005);
  const openReqs = reqs.filter((r) => r.open_qty > 0.0005);
  const msg = `${qty(over, uom)} more is ordered or held than this card now needs.`;
  const links = (
    <span className="inline-flex flex-wrap items-center gap-2">
      {openPos.map((p) =>
        p.status === "draft" ? (
          <Link key={`po-${p.po_id}`} className="font-semibold underline hover:text-foreground" to={`/purchase/orders/${p.po_id}/edit`}>
            Edit draft {p.po_no} →
          </Link>
        ) : (
          <Link key={`po-${p.po_id}`} className="font-semibold underline hover:text-foreground" to={`/purchase/orders/${p.po_id}`}>
            Amend {p.po_no} →
          </Link>
        ),
      )}
      {openReqs.map((r) => (
        <Link key={`req-${r.req_id}`} className="font-semibold underline hover:text-foreground" to={`/purchase/requisitions/${r.req_id}`}>
          Open {r.req_no} →
        </Link>
      ))}
    </span>
  );
  if (compact) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-warning">
        <span className="font-medium">{msg}</span>
        {links}
      </div>
    );
  }
  return (
    <div role="status" className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      <span className="font-medium">{msg}</span>
      {links}
    </div>
  );
}

function PlanPoLink({ poId, poNo, status }: { poId: number; poNo: string; status: string }) {
  if (status === "draft") {
    return (
      <span className="inline-flex flex-wrap items-center gap-1 text-xs">
        <Link className="font-medium text-primary hover:underline" to={`/purchase/orders/${poId}`}>
          {poNo}
        </Link>
        <span className="text-warning">· draft, not placed</span>
        <Link className="font-medium text-primary underline" to={`/purchase/orders/${poId}?confirm=place`}>
          Place it
        </Link>
      </span>
    );
  }
  return (
    <Link className="text-xs font-medium text-primary hover:underline" to={`/purchase/orders/${poId}`}>
      {poNo}
    </Link>
  );
}

function PlanPoDialog({ plan, items, onClose, onDone }: { plan: PlanDetail; items: BuySelection[]; onClose: () => void; onDone: (pos?: { id: number; po_no: string }[], po?: { id: number; po_no: string } | null) => void }) {
  const { stockLocations } = useReference();
  const initialFab = items.find((it) => it.kind === "fabric" && it.supplier_id);
  const [supplier, setSupplier] = useState<{ id: number; name: string } | null>(
    initialFab?.supplier_id ? { id: initialFab.supplier_id, name: initialFab.supplier_name ?? "" } : null,
  );
  const [locId, setLocId] = useState<number | null>(
    items.find((it) => it.po_location_id)?.po_location_id ?? stockLocations.find((l) => l.type === "warehouse")?.id ?? null,
  );
  const [expectedDate, setExpectedDate] = useState(
    items.find((it) => it.expected_date)?.expected_date ?? addDaysIso(todayIso(), 14) ?? "",
  );
  const [edits, setEdits] = useState<Record<string, { qty: string; rate: string }>>(() =>
    Object.fromEntries(
      items.map((it) => [
        it.key,
        {
          qty: String(it.qty > 0 ? it.qty : it.short),
          rate: it.rate !== null ? String(it.rate) : "",
        },
      ]),
    ),
  );

  useEffect(() => {
    if (!supplier?.id || !items.length) return;
    let cancelled = false;
    const vids = items.map((it) => it.variant_id).join(",");
    api
      .get<{ rates: Record<string, { suggested?: { rate?: number | null } }> }>("/vendor-rates", {
        supplier_id: supplier.id,
        variant_ids: vids,
      })
      .then((res) => {
        if (cancelled || !res?.data?.rates) return;
        const rates = res.data.rates;
        setEdits((prev) => {
          const next = { ...prev };
          for (const it of items) {
            const cur = next[it.key];
            if (!cur || cur.rate !== "") continue;
            const suggested = rates[String(it.variant_id)]?.suggested?.rate;
            if (suggested !== null && suggested !== undefined) {
              next[it.key] = { ...cur, rate: String(suggested) };
            }
          }
          return next;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [supplier?.id, items]);

  const lines = items
    .map((it) => ({
      item: it,
      variant_id: it.variant_id,
      qty: Number(edits[it.key]?.qty || 0),
      rate: edits[it.key]?.rate ? Number(edits[it.key].rate) : null,
    }))
    .filter((l) => l.qty > 0);

  const overShortFabrics = lines.filter((l) => l.item.kind === "fabric" && l.qty > l.item.short + 0.0005);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Make PO · ${plan.plan_no}`}
      submitLabel="Create PO"
      size="lg"
      disabled={!supplier?.id || !locId || lines.length === 0}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.post<{ pos?: { id: number; po_no: string }[]; po?: { id: number; po_no: string } | null; warnings?: string[] }>(
          `/production-plans/${plan.id}/purchase-items`,
          {
            supplier_id: supplier?.id,
            location_id: locId,
            expected_date: expectedDate || null,
            lines: lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty, rate: l.rate })),
          },
          { idempotencyKey },
        );
        if (res.data?.warnings?.length) {
          toast.warning(res.data.warnings.join(" "));
        }
        onClose();
        onDone(res.data?.pos, res.data?.po);
        return res;
      }}
    >
      <FieldGroup cols={3}>
        <Field label="Supplier" required>
          <PartyPicker
            role="supplier"
            value={supplier?.id ?? null}
            selectedLabel={supplier?.name}
            onChange={(p) => setSupplier(p ? { id: p.id, name: p.name } : null)}
          />
        </Field>
        <Field label="Deliver to" required>
          <LocationSelect types={["warehouse", "shop"]} value={locId} onChange={setLocId} />
        </Field>
        <Field label="Expected by">
          <DateInput value={expectedDate} onChange={setExpectedDate} presets={["+7", "+15", "+30"]} />
        </Field>
      </FieldGroup>
      {overShortFabrics.length > 0 && (
        <div className="flex gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-xs text-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            Ordering above what is short:{" "}
            {overShortFabrics
              .map((l) => `${l.item.label} (${qty(l.qty, l.item.uom)} vs ${qty(l.item.short, l.item.uom)} short)`)
              .join(", ")}
            . You can still continue.
          </div>
        </div>
      )}
      <MiniTable
        rows={items}
        columns={[
          {
            label: "Item",
            render: (it) => (
              <span>
                <strong>{it.label}</strong>
                <span className="block font-mono text-[11px] text-muted-foreground">{it.sku}</span>
              </span>
            ),
          },
          { label: "Short", align: "right", render: (it) => qty(it.short, it.uom) },
          {
            label: "Qty",
            width: "w-36 min-w-[9rem]",
            align: "right",
            render: (it) => (
              <NumberStepper
                allowDecimal={it.uom === "m"}
                min={0}
                uom={it.uom}
                aria-label={`PO qty for ${it.label}`}
                value={edits[it.key]?.qty ?? ""}
                onChange={(v) => setEdits({ ...edits, [it.key]: { ...(edits[it.key] ?? { qty: "", rate: "" }), qty: v } })}
              />
            ),
          },
          {
            label: "Rate (₹)",
            width: "w-32 min-w-[8rem]",
            align: "right",
            render: (it) => (
              <MoneyInput
                placeholder="Supplier last"
                aria-label={`Rate for ${it.label}`}
                value={edits[it.key]?.rate ?? ""}
                onChange={(v) => setEdits({ ...edits, [it.key]: { ...(edits[it.key] ?? { qty: "", rate: "" }), rate: v } })}
              />
            ),
          },
        ]}
      />
    </FormDialog>
  );
}

function CostsTab({ plan }: { plan: PlanDetail }) {
  const c = plan.cost_summary;
  if (!c) return null;
  return (
    <div className="space-y-4">
      <FigureRow
        className="sm:grid-cols-2 lg:grid-cols-4"
        items={[
          { label: "Planned standard cost (to make)", value: inr(c.planned.to_make_cost) },
          { label: "Fabric PO committed / received", value: `${inr(c.po_spend.committed)} / ${inr(c.po_spend.received)}` },
          { label: "Work card cost", value: inr(c.actual.actual_total_cost) },
          {
            label: c.agreement.estimated_revenue !== null ? "Projected agreement margin" : "Actual variance vs std",
            value:
              c.agreement.estimated_revenue !== null
                ? `${inr(c.agreement.projected_margin ?? 0)}${c.agreement.projected_margin_pct !== null ? ` (${c.agreement.projected_margin_pct}%)` : ""}`
                : c.actual.variance_amount !== null
                  ? inr(c.actual.variance_amount)
                  : "—",
            tone: c.agreement.projected_margin !== null && c.agreement.projected_margin < 0 ? "warn" : "default",
          },
        ]}
      />

      {c.scoped && c.scoped_out_work_orders > 0 && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
          {c.scoped_out_work_orders} work card{c.scoped_out_work_orders === 1 ? " is" : "s are"} outside your location scope and excluded from the work card cost.
        </p>
      )}
      {c.planned.unpriced_to_make_pcs > 0 && (
        <p className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {n(c.planned.unpriced_to_make_pcs)} pieces to make have no active cost sheet or variant standard cost yet, so Planned cost covers {n(c.planned.priced_to_make_pcs)} pieces.
        </p>
      )}
      {c.agreement.estimated_revenue !== null && (
        <p className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Agreement revenue ({inr(c.agreement.estimated_revenue)}) and projected margin are shown before GST (net sales) against planned cost.
        </p>
      )}

      <Panel title="Actual cost breakdown">
        <Facts
          cols={4}
          items={[
            ["Fabric issued", inr(c.actual.fabric_cost)],
            ["Trims issued / consumed", `${inr(c.actual.trim_cost)} / ${inr(c.actual.consumed_trim_cost)}`],
            ["Job work", inr(c.actual.job_cost)],
            ["Stage wages", inr(c.actual.wage_cost)],
            ["Overhead", inr(c.actual.overhead_cost)],
            ["Other", inr(c.actual.other_cost)],
            ["Material at units", inr(c.actual.material_wip_cost)],
            ["Cost / good pc", c.actual.cost_per_good_piece !== null ? `${inr(c.actual.cost_per_good_piece)} (${n(c.actual.good_pcs)} pcs)` : "—"],
          ]}
        />
      </Panel>

      <Panel title="By garment">
        <MiniTable<PlanCostGarmentRow>
          rows={c.by_garment}
          empty="No garments"
          columns={[
            { label: "Garment", render: (g) => <span><strong>{g.pattern_name}</strong> <small className="font-mono text-muted-foreground">{g.pattern_code}</small></span> },
            { label: "Quota", align: "right", render: (g) => n(g.quota_pcs) },
            { label: "To make", align: "right", render: (g) => n(g.to_make_pcs) },
            { label: "Planned cost", align: "right", render: (g) => inr(g.planned_cost) },
            { label: "Good made", align: "right", render: (g) => n(g.good_pcs) },
            { label: "Work card cost", align: "right", render: (g) => inr(g.actual_cost) },
            { label: "Material at units", align: "right", render: (g) => inr(g.material_wip_cost) },
            { label: "Agreement revenue", align: "right", render: (g) => (g.agreement_revenue !== null ? inr(g.agreement_revenue) : "—") },
            { label: "Projected margin", align: "right", render: (g) => (g.projected_margin !== null ? inr(g.projected_margin) : "—") },
          ]}
        />
      </Panel>
    </div>
  );
}

function FabricCard({ plan, f, editable, onSaved }: { plan: PlanDetail; f: PlanFabric; editable: boolean; onSaved: () => void }) {
  const [supplier, setSupplier] = useState<{ id: number; name: string } | null>(f.supplier_id ? { id: f.supplier_id, name: f.supplier_name ?? "" } : null);
  const [rate, setRate] = useState(f.rate !== null ? String(f.rate) : "");
  const [loc, setLoc] = useState<number | null>(f.po_location_id);
  const [eta, setEta] = useState(f.expected_date ?? "");
  const [saving, setSaving] = useState(false);
  const dirty = (supplier?.id ?? null) !== f.supplier_id || (rate === "" ? null : Number(rate)) !== f.rate || loc !== f.po_location_id || (eta || null) !== f.expected_date;
  const { markClean } = useUnsavedChanges(dirty, `plan-fabric-${f.id}`);
  const save = async () => {
    setSaving(true);
    try { const r = await api.put(`/production-plans/${plan.id}/fabrics`, { fabrics: [{ id: f.id, supplier_id: supplier?.id ?? null, rate: rate || null, po_location_id: loc, expected_date: eta || null }] }); markClean(); toast.success(r.message ?? "Saved"); onSaved(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  };
  const link = async (poLineId: number) => {
    try { const r = await api.post(`/production-plans/${plan.id}/link-po`, { po_line_id: poLineId }); toast.success(r.message ?? "Linked"); onSaved(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <Panel title={f.label} action={<span className="font-mono text-[11px] text-muted-foreground">{f.sku}</span>}>
      <FigureRow className="sm:grid-cols-4 lg:grid-cols-8" items={[
        { label: "Needed (to make)", value: m(f.required_m) }, { label: "Still to release", value: m(f.pending_m) }, { label: "Held in hand", value: m(f.held_m) },
        { label: "Reserved for work cards", value: m(f.reserved_m) }, { label: "On requisition", value: m(f.on_requisition_m ?? 0) }, { label: "On order", value: m(f.on_order_m) }, { label: "Received on its POs", value: m(f.received_m) },
        { label: "To purchase", value: m(f.to_purchase_m), tone: f.to_purchase_m > 0.0005 ? "warn" : "good" },
      ]} />
      {(f.over_ordered_m ?? 0) > 0.5 && (
        <OverOrderedNotice over={f.over_ordered_m ?? 0} uom="m" pos={f.pos} reqs={f.requisitions ?? []} />
      )}
      <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          {f.held_m > 0.0005 && f.free_unheld_m <= 0.0005 && f.pending_m > f.held_m + 0.0005 ? (
            <p className="text-xs text-muted-foreground">
              All {m(f.held_m)} of free fabric in the warehouse is held for this card. {m(Math.round((f.pending_m - f.held_m) * 1000) / 1000)} more is needed.
              {f.holds.length > 0 ? ` (${f.holds.map((h) => `${h.location_name} ${m(h.metres)}`).join(" · ")})` : ""}
            </p>
          ) : (
            !!f.holds.length && <p className="text-xs text-muted-foreground">Held at {f.holds.map((h) => `${h.location_name} ${m(h.metres)}`).join(" · ")}. Free and not held by any plan: {m(f.free_unheld_m)}.</p>
          )}
          {!!f.requisitions?.length && <>
            <p className="text-xs font-medium">Requisitions for this plan</p>
            <MiniTable rows={f.requisitions} columns={[
              { label: "Requisition", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/purchase/requisitions/${r.req_id}`}>{r.req_no}</Link> },
              { label: "Asked", align: "right", render: (r) => m(r.qty ?? r.open_qty) },
              { label: "Open", align: "right", render: (r) => m(r.open_qty) },
              { label: "Needed by", render: (r) => formatDate(r.needed_by ?? null) },
              { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
            ]} />
          </>}
          <p className="text-xs font-medium">Purchase orders for this plan</p>
          <MiniTable rows={f.pos} empty="None yet" columns={[
            { label: "PO", render: (p) => <PlanPoLink poId={p.po_id} poNo={p.po_no} status={p.status} /> },
            { label: "Supplier", render: (p) => p.supplier_name }, { label: "Ordered", align: "right", render: (p) => m(p.qty) }, { label: "Received", align: "right", render: (p) => m(p.received_qty) },
            { label: "Expected", render: (p) => formatDate(p.expected_date) }, { label: "Status", render: (p) => <StatusBadge value={p.status} /> },
          ]} />
          {!!f.other_open_pos.length && <>
            <p className="pt-1 text-xs font-medium">Other open POs of this fabric (not counted)</p>
            <MiniTable rows={f.other_open_pos} columns={[
              { label: "PO", render: (p) => <Link className="text-primary hover:underline" to={`/purchase/orders/${p.po_id}`}>{p.po_no}</Link> }, { label: "Supplier", render: (p) => p.supplier_name },
              { label: "Still to come", align: "right", render: (p) => m(p.open_qty) }, { label: "Expected", render: (p) => formatDate(p.expected_date) },
              { label: "", align: "right", render: (p) => (editable ? <Button size="sm" variant="outline" onClick={() => link(p.po_line_id)}><Link2 className="h-3.5 w-3.5" /> Count for this plan</Button> : null) },
            ]} />
          </>}
        </div>
        <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
          <p className="text-xs font-medium">The purchase for what is still short</p>
          <FieldGroup cols={2}>
            <Field label="Supplier"><PartyPicker role="supplier" value={supplier?.id ?? null} selectedLabel={supplier?.name} disabled={!editable} onChange={(p) => setSupplier(p ? { id: p.id, name: p.name } : null)} /></Field>
            <Field label="Rate per metre" hint="Empty: the supplier's last rate"><MoneyInput value={rate} onChange={setRate} disabled={!editable} /></Field>
            <Field label="Deliver to"><LocationSelect value={loc} onChange={setLoc} types={["warehouse"]} placeholder="First warehouse" disabled={!editable} /></Field>
            <Field label="Expected by"><DateInput value={eta} onChange={setEta} disabled={!editable} presets={["+7", "+15", "+30"]} /></Field>
          </FieldGroup>
          {editable && <Button size="sm" variant="outline" onClick={save} disabled={!dirty || saving}><Save className="h-4 w-4" /> Save purchase details</Button>}
          {plan.revision === 0 && <p className="text-xs text-muted-foreground">On approval, a draft purchase order is made for the fabric still to buy with this supplier. You confirm it on the PO page.</p>}
        </div>
      </div>
    </Panel>
  );
}

// ── Job cards ──────────────────────────────────────────────────────────────────────────────────

function JobsTab({ plan, onRelease }: { plan: PlanDetail; onRelease?: () => void }) {
  const byGarment = useMemo(() => {
    const out: { key: string; name: string; cards: PlanDetail["work_orders"] }[] = [];
    for (const w of plan.work_orders) {
      const name = w.pattern_name ?? "Work cards";
      const key = `${w.pattern_id ?? ""}|${name}`;
      let g = out.find((x) => x.key === key);
      if (!g) { g = { key, name, cards: [] }; out.push(g); }
      g.cards.push(w);
    }
    return out;
  }, [plan.work_orders]);
  const cols = [
    { label: "Work card", render: (w: PlanDetail["work_orders"][number]) => <Link className="font-medium text-primary hover:underline" to={`/production/work-orders/${w.id}`}>{w.wo_no}</Link> },
    { label: "Sizes", render: (w: PlanDetail["work_orders"][number]) => (w.sizes?.length
      ? <div className="flex flex-wrap gap-1">{w.sizes.map((s) => <span key={`${w.id}-${s.variant_id}`} className="rounded border bg-muted/40 px-1.5 py-0.5 text-xs tabular-nums"><strong>{s.size ?? "Std"}</strong>: {n(s.planned_qty)}{s.good_qty > 0 ? ` (${n(s.good_qty)} made)` : ""}</span>)}</div>
      : "—") },
    {
      label: "Unit",
      render: (w: PlanDetail["work_orders"][number]) => (
        <span>
          {w.unit_name}
          {(w.work_type || w.job_rate != null) && (
            <small className="block text-[11px] text-muted-foreground">
              {w.work_type === "in_house" ? "In-house" : w.job_rate != null ? `Job ${inr(w.job_rate)}/pc` : "Job work"}
            </small>
          )}
        </span>
      ),
    },
    { label: "Pieces", align: "right" as const, render: (w: PlanDetail["work_orders"][number]) => <>{n(w.planned_pcs)}<small className="block text-xs text-muted-foreground">{n(w.good_pcs)} received</small></> },
    { label: "Fabric", align: "right" as const, render: (w: PlanDetail["work_orders"][number]) => <>{m(w.planned_metres)}{w.fabric_reserved > 0 && <small className="block text-xs text-muted-foreground">{m(w.fabric_reserved)} still reserved</small>}</> },
    {
      label: "Due",
      render: (w: PlanDetail["work_orders"][number]) => (
        <span className={w.is_overdue ? "font-medium text-destructive" : undefined}>
          {formatDate(w.due_date)}
          {w.is_overdue && <small className="block text-xs">late</small>}
        </span>
      ),
    },
    { label: "Status", render: (w: PlanDetail["work_orders"][number]) => <><StatusBadge value={w.status} />{w.current_stage && <small className="mt-0.5 block text-xs text-muted-foreground">{humanise(w.current_stage)}</small>}</> },
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{n(plan.totals.released)} of {n(plan.totals.to_make)} pieces released · {n(plan.totals.pending_release)} still to release{plan.batch_no ? ` · production batch ${plan.batch_no}` : ""}</p>
        {onRelease && <Button size="sm" variant="outline" onClick={onRelease}><Factory className="h-4 w-4" /> Create work cards</Button>}
      </div>
      {!byGarment.length ? (
        <MiniTable rows={plan.work_orders} empty="No work card released yet." columns={cols} />
      ) : (
        byGarment.map((g) => (
          <Panel key={g.key} title={g.name} action={<span className="text-xs text-muted-foreground">{g.cards.length} work card{g.cards.length === 1 ? "" : "s"} · {n(g.cards.reduce((s, c) => s + c.planned_pcs, 0))} pieces</span>}>
            <MiniTable rows={g.cards} columns={cols} />
          </Panel>
        ))
      )}
    </div>
  );
}

interface Suggestion {
  plan_line_id: number;
  pattern_id?: number;
  default_unit_location_id?: number | null;
  default_job_rate?: number | null;
  fabric_variant_id?: number | null;
  pending: number;
  suggested: number;
  limited_by: string | null;
  limited_detail?: string | null;
  metres_per_pc: number | null;
}

interface GarmentReleaseGroup {
  pattern_id: number;
  pattern_name: string;
  pattern_code: string;
  group_labels: string[];
  lines: PlanLine[];
}

function buildGarmentGroups(lines: PlanLine[]): GarmentReleaseGroup[] {
  const out: GarmentReleaseGroup[] = [];
  for (const l of lines) {
    let g = out.find((x) => x.pattern_id === l.pattern_id);
    if (!g) {
      g = { pattern_id: l.pattern_id, pattern_name: l.pattern_name, pattern_code: l.pattern_code, group_labels: [], lines: [] };
      out.push(g);
    }
    if (l.group_label && !g.group_labels.includes(l.group_label)) g.group_labels.push(l.group_label);
    g.lines.push(l);
  }
  return out;
}

function computeDefaultUnits(
  plan: PlanDetail,
  garments: GarmentReleaseGroup[],
  sugData: { lines: Suggestion[]; unit_by_pattern?: Record<string, number | null> } | null | undefined,
  stockLocations: { id: number; name: string; type: string }[],
): Record<number, number | null> {
  const unitIdFromWo = (w: PlanDetail["work_orders"][number]): number | null =>
    w.unit_location_id ?? stockLocations.find((l) => l.type === "unit" && l.name === w.unit_name)?.id ?? null;

  const activeWos = [...plan.work_orders].filter((w) => w.status !== "cancelled").sort((a, b) => b.id - a.id);
  const own: Record<number, number | null> = {};

  for (const g of garments) {
    const pid = g.pattern_id;
    const fromSugMap = sugData?.unit_by_pattern?.[String(pid)] ?? null;
    const fromSugLine = sugData?.lines.find((s) => (s.pattern_id === pid || g.lines.some((l) => l.id === s.plan_line_id)) && s.default_unit_location_id != null)?.default_unit_location_id ?? null;
    const fromPlanMap = plan.default_unit_by_pattern?.[pid] ?? plan.patterns.find((p) => p.pattern_id === pid)?.default_unit_location_id ?? null;
    const matchingWo = activeWos.find((w) => w.pattern_id === pid || (w.pattern_name && w.pattern_name === g.pattern_name));
    const fromWo = matchingWo ? unitIdFromWo(matchingWo) : null;
    own[pid] = fromWo ?? fromSugMap ?? fromSugLine ?? fromPlanMap ?? null;
  }

  let fallback: number | null = null;
  const woCounts = new Map<number, { count: number; lastId: number }>();
  for (const w of activeWos) {
    const uid = unitIdFromWo(w);
    if (!uid) continue;
    const cur = woCounts.get(uid) ?? { count: 0, lastId: w.id };
    woCounts.set(uid, { count: cur.count + 1, lastId: Math.max(cur.lastId, w.id) });
  }
  if (woCounts.size > 0) {
    fallback = [...woCounts.entries()].sort((a, b) => b[1].count - a[1].count || b[1].lastId - a[1].lastId)[0][0];
  } else {
    const ownCounts = new Map<number, number>();
    for (const u of Object.values(own)) {
      if (u != null) ownCounts.set(u, (ownCounts.get(u) ?? 0) + 1);
    }
    if (ownCounts.size > 0) {
      fallback = [...ownCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }
  }

  const result: Record<number, number | null> = {};
  for (const g of garments) {
    result[g.pattern_id] = own[g.pattern_id] ?? fallback;
  }
  return result;
}

function countPlannedCards(lines: PlanLine[], qtys: Record<number, string>, byLine: Map<number, Suggestion>) {
  const byKey = new Map<string, { pattern_id: number; buckets: Set<number>[] }>();
  for (const l of lines) {
    const q = Number(qtys[l.id] || 0);
    if (q <= 0) continue;
    const fid = byLine.get(l.id)?.fabric_variant_id ?? l.fabric_variant_id ?? 0;
    const key = `${l.pattern_id}|${fid}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { pattern_id: l.pattern_id, buckets: [] };
      byKey.set(key, entry);
    }
    let bucket = entry.buckets.find((b) => !b.has(l.variant_id));
    if (!bucket) {
      bucket = new Set<number>();
      entry.buckets.push(bucket);
    }
    bucket.add(l.variant_id);
  }
  let total = 0;
  const byPattern: Record<number, number> = {};
  for (const { pattern_id, buckets } of byKey.values()) {
    total += buckets.length;
    byPattern[pattern_id] = (byPattern[pattern_id] ?? 0) + buckets.length;
  }
  return { total, byPattern };
}

function ReleaseDialog({ plan, onClose, onDone }: { plan: PlanDetail; onClose: () => void; onDone: () => void }) {
  const { stockLocations } = useReference();
  const [source, setSource] = useState<number | null>(plan.release_ready?.source_location_id ?? plan.fabrics.flatMap((f) => f.holds)[0]?.location_id ?? stockLocations.find((l) => l.type === "warehouse")?.id ?? null);
  const [receipt, setReceipt] = useState<number | null>(stockLocations.find((l) => l.type === "warehouse")?.id ?? null);
  const [start, setStart] = useState(todayIso());
  const [due, setDue] = useState("");
  const [qtys, setQtys] = useState<Record<number, string>>({});
  const [adjustOpen, setAdjustOpen] = useState(false);
  const sug = useFetch<{ lines: Suggestion[]; unit_by_pattern?: Record<string, number | null>; job_rate_by_pattern?: Record<string, number | null>; units?: PlanUnitKind[] }>(source ? `/production-plans/${plan.id}/release-suggestion` : null, { source_location_id: source });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const pending = useMemo(() => plan.lines.filter((l) => l.pending_release > 0), [plan.lines]);
  const garments = useMemo(() => buildGarmentGroups(pending), [pending]);
  const [unitByPattern, setUnitByPattern] = useState<Record<number, number | null>>(() => computeDefaultUnits(plan, garments, sug.data, stockLocations));
  const [touchedUnits, setTouchedUnits] = useState<Record<number, boolean>>({});
  const [lastPickedUnit, setLastPickedUnit] = useState<number | null>(null);
  const [ratesByPattern, setRatesByPattern] = useState<Record<number, string>>({});
  const [touchedRates, setTouchedRates] = useState<Record<number, boolean>>({});

  useEffect(() => {
    if (!sug.data) return;
    setQtys(Object.fromEntries(sug.data.lines.filter((s) => s.suggested > 0).map((s) => [s.plan_line_id, String(s.suggested)])));
  }, [sug.data]);

  useEffect(() => {
    const rateMap = sug.data?.job_rate_by_pattern;
    if (!rateMap) return;
    setRatesByPattern((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const g of garments) {
        const pid = g.pattern_id;
        if (!touchedRates[pid] && rateMap[String(pid)] != null) {
          const val = String(rateMap[String(pid)]);
          if (next[pid] !== val) { next[pid] = val; changed = true; }
        }
      }
      return changed ? next : prev;
    });
  }, [sug.data, garments, touchedRates]);

  useEffect(() => {
    const defaults = computeDefaultUnits(plan, garments, sug.data, stockLocations);
    setUnitByPattern((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const g of garments) {
        const pid = g.pattern_id;
        if (!touchedUnits[pid] && (next[pid] == null || defaults[pid] != null)) {
          const to = defaults[pid] ?? null;
          if ((next[pid] ?? null) !== to || !(pid in next)) { next[pid] = to; changed = true; }
        }
      }
      return changed ? next : prev; // nothing to change: keep the same state, so a re-render cannot loop
    });
  }, [plan, garments, sug.data, stockLocations, touchedUnits]);

  const setPatternUnit = (pid: number, u: number | null) => {
    setTouchedUnits((prev) => ({ ...prev, [pid]: true }));
    setUnitByPattern((prev) => ({ ...prev, [pid]: u }));
    if (u) setLastPickedUnit(u);
  };

  const unitToApply = lastPickedUnit ?? garments.map((g) => unitByPattern[g.pattern_id]).find((u): u is number => Boolean(u)) ?? null;
  const applyUnitToAll = () => {
    if (!unitToApply) return;
    const nextUnits: Record<number, number | null> = {};
    const nextTouched: Record<number, boolean> = {};
    for (const g of garments) {
      nextUnits[g.pattern_id] = unitToApply;
      nextTouched[g.pattern_id] = true;
    }
    setTouchedUnits(nextTouched);
    setUnitByPattern(nextUnits);
  };

  const unitKindMap = useMemo(() => new Map((sug.data?.units ?? []).map((u) => [u.id, u.work_type])), [sug.data?.units]);
  const byLine = useMemo(() => new Map((sug.data?.lines ?? []).map((s) => [s.plan_line_id, s])), [sug.data]);
  const pieces = Object.values(qtys).reduce((s, v) => s + Number(v || 0), 0);
  const metres = pending.reduce((s, l) => s + Number(qtys[l.id] || 0) * (byLine.get(l.id)?.metres_per_pc ?? l.metres_per_pc ?? 0), 0);
  const { total: cardCount, byPattern: cardsByPattern } = useMemo(() => countPlannedCards(pending, qtys, byLine), [pending, qtys, byLine]);
  const activeGarments = garments.filter((g) => g.lines.some((l) => Number(qtys[l.id] || 0) > 0));
  const allUnitsChosen = activeGarments.length > 0 && activeGarments.every((g) => Boolean(unitByPattern[g.pattern_id]));
  const piecesFormatted = pieces.toLocaleString("en-IN");
  const submitLabel = cardCount > 0 ? `Create ${cardCount} work card${cardCount === 1 ? "" : "s"} · ${piecesFormatted} piece${pieces === 1 ? "" : "s"}` : `Create work cards · ${piecesFormatted} pieces`;

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Create work cards · ${plan.plan_no}`} confirmSubmit={{ title: (`Create work cards · ${plan.plan_no}`) + "?", body: "The selected pieces will be released as work cards and their fabric and trims reserved.", confirmLabel: submitLabel }} size="2xl" submitLabel={submitLabel} disabled={!allUnitsChosen || !source || !receipt || pieces <= 0} onFieldErrors={setErrors}
      description="One work card per garment (and fabric) with all sizes inside. Its fabric and trims are reserved at the source as it is made. Whole garments only."
      footerNote={<span className="text-xs">{cardCount} work card{cardCount === 1 ? "" : "s"} · {piecesFormatted} piece{pieces === 1 ? "" : "s"} · About {m(metres)} of fabric</span>}
      onSubmit={async ({ idempotencyKey }) => {
        const unitMap: Record<string, number> = {};
        const rateMap: Record<string, number> = {};
        for (const g of garments) {
          const u = unitByPattern[g.pattern_id];
          if (u) {
            unitMap[String(g.pattern_id)] = u;
            const isInHouse = unitKindMap.get(u) === "in_house";
            const rawRate = ratesByPattern[g.pattern_id];
            if (!isInHouse && rawRate !== undefined && rawRate !== "") {
              rateMap[String(g.pattern_id)] = Number(rawRate);
            }
          }
        }
        const primaryUnit = activeGarments.map((g) => unitByPattern[g.pattern_id]).find((u): u is number => Boolean(u)) ?? Object.values(unitMap)[0] ?? null;
        const r = await api.post(`/production-plans/${plan.id}/release`, {
          unit_location_id: primaryUnit,
          unit_by_pattern: unitMap,
          ...(Object.keys(rateMap).length > 0 ? { job_rate_by_pattern: rateMap } : {}),
          source_location_id: source,
          receipt_location_id: receipt,
          start_date: start,
          due_date: due || null,
          lines: pending.filter((l) => Number(qtys[l.id] || 0) > 0).map((l) => ({ plan_line_id: l.id, qty: Number(qtys[l.id]) })),
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <FieldGroup cols={4}>
        <Field label="Fabric from" required error={errors.source_location_id}><LocationSelect value={source} onChange={setSource} types={["warehouse", "unit"]} /></Field>
        <Field label="Finished goods to" required error={errors.receipt_location_id}><LocationSelect value={receipt} onChange={setReceipt} types={["warehouse", "shop", "stall", "school"]} /></Field>
        <Field label="Start" error={errors.start_date}><DateInput value={start} onChange={setStart} presets={["today"]} /></Field>
        <Field label="Due" hint="Empty: the usual return days"><DateInput value={due} min={start || undefined} onChange={setDue} presets={["+7", "+15", "+30"]} /></Field>
      </FieldGroup>
      {errors.unit_location_id && <p className="text-sm text-destructive">{errors.unit_location_id}</p>}
      {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium text-muted-foreground">Garments to release — one work card per garment with all sizes inside</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!unitToApply} onClick={applyUnitToAll}>Apply this unit to all</Button>
            <Button type="button" size="sm" variant={adjustOpen ? "default" : "outline"} aria-pressed={adjustOpen} onClick={() => setAdjustOpen((v) => !v)}>Adjust quantities</Button>
          </div>
        </div>
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left">Garment</th>
                <th className="px-3 py-2 text-left">Class groups</th>
                <th className="px-3 py-2 text-left">Sizes & quantities</th>
                <th className="w-56 min-w-[13rem] px-3 py-2 text-left">Unit</th>
                <th className="w-36 min-w-[9rem] px-3 py-2 text-right">Rate / pc (₹)</th>
              </tr>
            </thead>
            <tbody>
              {garments.map((g) => {
                const sizeCounts = new Map<string, number>();
                for (const l of g.lines) sizeCounts.set(l.size ?? "", (sizeCounts.get(l.size ?? "") ?? 0) + 1);
                const gPieces = g.lines.reduce((s, l) => s + Number(qtys[l.id] || 0), 0);
                const gCards = cardsByPattern[g.pattern_id] ?? 0;
                const chosenUnit = unitByPattern[g.pattern_id] ?? null;
                const isInHouse = chosenUnit ? unitKindMap.get(chosenUnit) === "in_house" : false;
                return (
                  <tr key={g.pattern_id} className="border-t align-top">
                    <td className="px-3 py-2">
                      <span className="font-medium">{g.pattern_name}</span>
                      <span className="block font-mono text-[11px] text-muted-foreground">{g.pattern_code}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">{gCards} card{gCards === 1 ? "" : "s"} · {n(gPieces)} pcs</span>
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{g.group_labels.join(", ") || "—"}</td>
                    <td className="px-3 py-2">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b text-muted-foreground">
                            <th className="pb-1 pr-2 text-left">Size</th>
                            <th className="px-2 pb-1 text-right">Pending</th>
                            <th className="px-2 pb-1 text-right">Can go now</th>
                            {!adjustOpen && <th className="w-36 min-w-[9rem] pl-2 pb-1 text-right">Pieces</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {g.lines.map((l) => {
                            const s = byLine.get(l.id);
                            const dup = (sizeCounts.get(l.size ?? "") ?? 0) > 1;
                            const constrained = s && s.suggested < l.pending_release && (s.limited_detail || s.limited_by);
                            return (
                              <tr key={l.id} className="border-b last:border-0">
                                <td className="py-1 pr-2 font-medium">
                                  {l.size}{dup && l.group_label ? <span className="ml-1 text-muted-foreground">({l.group_label})</span> : null}
                                  {constrained && (
                                    <span className="block text-[11px] font-normal text-warning" title={s.limited_by ?? undefined}>
                                      {s.limited_detail ?? s.limited_by}
                                    </span>
                                  )}
                                </td>
                                <td className="px-2 py-1 text-right tabular-nums text-muted-foreground">{n(l.pending_release)}</td>
                                <td className="px-2 py-1 text-right tabular-nums">{sug.loading ? <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin" /> : n(s?.suggested ?? 0)}</td>
                                {!adjustOpen && (
                                  <td className="w-36 min-w-[9rem] pl-2 py-1 text-right">
                                    <NumberStepper uom="pc" min={0} aria-label={`${g.pattern_name} size ${l.size}${dup && l.group_label ? ` (${l.group_label})` : ""}`} value={qtys[l.id] ?? ""} onChange={(v) => setQtys({ ...qtys, [l.id]: v })} />
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </td>
                    <td className="w-56 min-w-[13rem] px-3 py-2">
                      <LocationSelect aria-label={`Unit for ${g.pattern_name}`} value={chosenUnit} onChange={(v) => setPatternUnit(g.pattern_id, v)} types={["unit"]} placeholder="Choose the unit…" />
                    </td>
                    <td className="w-36 min-w-[9rem] px-3 py-2 text-right">
                      {isInHouse ? (
                        <span className="block pt-1.5 text-xs text-muted-foreground">In-house (stage wages)</span>
                      ) : (
                        <MoneyInput
                          aria-label={`Job-work rate for ${g.pattern_name}`}
                          placeholder="Auto"
                          value={ratesByPattern[g.pattern_id] ?? ""}
                          onChange={(v) => {
                            setTouchedRates((prev) => ({ ...prev, [g.pattern_id]: true }));
                            setRatesByPattern((prev) => ({ ...prev, [g.pattern_id]: v }));
                          }}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {adjustOpen && (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-left">Pattern · classes</th><th className="px-3 py-2 text-left">Size</th><th className="px-3 py-2 text-right">Still to release</th><th className="px-3 py-2 text-right">Can go now</th><th className="w-36 min-w-[9rem] px-3 py-2 text-right">Release</th><th className="px-3 py-2 text-left">Limited by</th></tr></thead>
            <tbody>
              {pending.map((l) => {
                const s = byLine.get(l.id);
                return (
                  <tr key={l.id} className="border-t">
                    <td className="px-3 py-1.5 text-xs">{l.pattern_name}<span className="block text-muted-foreground">{l.group_label}</span></td>
                    <td className="px-3 py-1.5 font-medium">{l.size}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{n(l.pending_release)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{sug.loading ? <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin" /> : n(s?.suggested ?? 0)}</td>
                    <td className="w-36 min-w-[9rem] px-3 py-1.5 text-right"><NumberStepper uom="pc" min={0} aria-label={`Release ${l.pattern_name} size ${l.size}${l.group_label ? ` (${l.group_label})` : ""}`} value={qtys[l.id] ?? ""} onChange={(v) => setQtys({ ...qtys, [l.id]: v })} /></td>
                    <td className="px-3 py-1.5 text-xs text-muted-foreground">{s?.limited_by ?? ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">"Can go now" fills in order (release order of the pattern, then size) with the fabric free for this plan at the source and the trims free there. The rest stays pending until more fabric arrives.</p>
    </FormDialog>
  );
}

// ── Tracking ───────────────────────────────────────────────────────────────────────────────────

function TrackingTab({ plan }: { plan: PlanDetail }) {
  const groups = groupsOf(plan.lines);
  const overdueWos = plan.work_orders.filter((w) => w.is_overdue);
  return (
    <div className="space-y-3">
      {overdueWos.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            {overdueWos.length} work card{overdueWos.length === 1 ? " is" : "s are"} overdue:{" "}
            {overdueWos.slice(0, 5).map((w, idx) => (
              <Fragment key={w.id}>
                {idx > 0 ? ", " : ""}
                <Link className="font-medium underline" to={`/production/work-orders/${w.id}`}>{w.wo_no}</Link>
              </Fragment>
            ))}
          </span>
        </div>
      )}
      {groups.map((g) => (
        <Panel key={g.key} title={g.title} action={<span className="text-xs text-muted-foreground">{g.sub}</span>}>
          <MiniTable rows={g.lines} columns={[
            { label: "Size", render: (l) => <strong>{l.size}</strong> },
            { label: "Approved", align: "right", render: (l) => n(plan.revision > 0 ? l.approved_qty : l.working_qty) },
            { label: "From stock", align: "right", render: (l) => n(l.stock_allocated) },
            { label: "To make", align: "right", render: (l) => n(l.to_make) },
            { label: "Fabric", align: "right", render: (l) => m(l.required_m) },
            { label: "Released", align: "right", render: (l) => n(l.released_qty) },
            { label: "In prod", align: "right", render: (l) => n(l.in_production) },
            {
              label: "Stages (C / S / F / QC / P)",
              render: (l) => {
                const sp = l.stage_progress;
                if (!sp || !(sp.cutting || sp.stitching || sp.finishing || sp.qc || sp.packed)) return "—";
                return (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {n(sp.cutting)} / {n(sp.stitching)} / {n(sp.finishing)} / {n(sp.qc)} / {n(sp.packed)}
                  </span>
                );
              },
            },
            { label: "Made", align: "right", render: (l) => <span className="font-semibold">{n(l.completed_qty)}</span> },
            {
              label: "Rework / Rej",
              align: "right",
              render: (l) => {
                const rw = l.rework_pending_qty ?? 0;
                const rj = l.rejected_qty ?? 0;
                if (!rw && !rj) return "—";
                return (
                  <span className="text-xs tabular-nums text-warning">
                    {rw > 0 ? `RW ${n(rw)}` : ""}{rw > 0 && rj > 0 ? " · " : ""}{rj > 0 ? `Rej ${n(rj)}` : ""}
                  </span>
                );
              },
            },
            { label: "To release", align: "right", render: (l) => (l.pending_release > 0 ? <span className="text-warning">{n(l.pending_release)}</span> : "—") },
          ]} />
        </Panel>
      ))}
      <Panel title="Fabric">
        <MiniTable rows={plan.fabrics} columns={[
          { label: "Fabric", render: (f) => f.label }, { label: "Needed", align: "right", render: (f) => m(f.required_m) }, { label: "Held", align: "right", render: (f) => m(f.held_m) },
          { label: "Ordered (open)", align: "right", render: (f) => m(f.on_order_m) }, { label: "Received", align: "right", render: (f) => m(f.received_m) },
          { label: "Reserved", align: "right", render: (f) => m(f.reserved_m) }, { label: "Issued", align: "right", render: (f) => m(f.issued_m) }, { label: "To buy", align: "right", render: (f) => m(f.to_purchase_m) },
        ]} />
      </Panel>
    </div>
  );
}

// ── Inputs ─────────────────────────────────────────────────────────────────────────────────────

function InputsTab({ plan, onEditPatterns }: { plan: PlanDetail; onEditPatterns?: () => void }) {
  return (
    <div className="space-y-6">
      {plan.uniform_coverage && (
        <UniformCoveragePanel coverage={plan.uniform_coverage} schoolId={plan.school_id} showStudentTable />
      )}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel title={`Student strength · ${plan.season}`} action={<Link className="text-xs text-primary hover:underline" to={`/schools/strength?school_id=${plan.school_id}&season=${encodeURIComponent(plan.season)}`}>Change</Link>}>
          <MiniTable rows={plan.strength.rows} empty="No strength entered for this season" columns={[
            { label: "Class", render: (r) => r.class_name }, { label: "Boys", align: "right", render: (r) => r.boys }, { label: "Girls", align: "right", render: (r) => r.girls }, { label: "Total", align: "right", render: (r) => r.boys + r.girls },
          ]} />
          <p className="mt-2 text-xs text-muted-foreground">{plan.strength.totals.boys} boys · {plan.strength.totals.girls} girls · {plan.strength.totals.students} students</p>
        </Panel>
        <Panel title="Formula and parameters">
          <Facts cols={2} items={[
            ["Formula", plan.formula_name],
            ["Agreement", plan.agreement_no ? `${plan.agreement_no}${plan.agreement_start_date ? ` (${formatDate(plan.agreement_start_date)} – ${formatDate(plan.agreement_end_date ?? "")})` : ""}` : "None"],
            ["Buffer", `${plan.buffer_pct}%`],
            ["Growth", `${plan.growth_pct}%`],
            ["Extra pieces per size", n(plan.extra_qty)],
            ["Extra students for safety", n(plan.extra_students ?? 0)],
            ["Needed by", plan.needed_by ? formatDate(plan.needed_by) : "—"],
            ["Last season (imported)", plan.history_season],
            ["This system's sales", plan.history_from ? `${formatDate(plan.history_from)} – ${formatDate(plan.history_to)}` : "Not counted"],
            ["Finished stock counted at", plan.stock_locations.map((l) => l.name).join(", ")],
            ["Worked out", formatDateTime(plan.calculated_at)],
          ]} />
          <code className="mt-3 block whitespace-pre-wrap break-words rounded bg-muted px-2 py-1.5 font-mono text-xs">{plan.formula_expression}</code>
        </Panel>
      </div>
      <Panel
        title="Patterns"
        action={onEditPatterns ? <Button type="button" size="sm" variant="outline" onClick={onEditPatterns}>Change</Button> : undefined}
      >
        <MiniTable rows={plan.patterns} empty="No patterns" columns={[
          {
            label: "Pattern",
            render: (p) => (
              <span>
                <Link className="font-medium text-primary hover:underline" to={`/production/patterns/${p.pattern_id}/edit`}>{p.name}</Link>
                <span className="block text-xs text-muted-foreground">
                  {p.item_name} · <span className="font-mono text-[11px]">{p.code}</span>
                </span>
              </span>
            ),
          },
          { label: "Students", align: "right", render: (p) => patternSummaryOf(plan, p).students },
          { label: "Sets", align: "right", render: (p) => p.sets },
          { label: "Garments", align: "right", render: (p) => n(patternSummaryOf(plan, p).garments) },
          { label: "To cut", align: "right", render: (p) => <strong>{n(patternSummaryOf(plan, p).toCut)}</strong> },
          {
            label: "Fabric (m)",
            align: "right",
            render: (p) => {
              const s = patternSummaryOf(plan, p);
              if (!s.hasStandard && s.fabricM === null) {
                return (
                  <span className="inline-flex flex-col items-end gap-0.5 text-xs">
                    <span className="font-medium text-warning">No cutting standard</span>
                    <Link className="text-primary hover:underline" to={s.cuttingStandardUrl}>Set standard</Link>
                  </span>
                );
              }
              return (
                <span className="inline-flex flex-col items-end gap-0.5">
                  <span>{m(s.fabricM ?? 0)}</span>
                  {!s.hasStandard && (
                    <Link className="text-[11px] text-warning underline" to={s.cuttingStandardUrl}>
                      Missing standard ({s.missingSizes.join(", ")})
                    </Link>
                  )}
                </span>
              );
            },
          },
          { label: "Order", align: "right", render: (p) => p.priority },
          { label: "Own figures", render: (p) => [p.buffer_pct !== null ? `buffer ${p.buffer_pct}%` : "", p.growth_pct !== null ? `growth ${p.growth_pct}%` : "", p.extra_qty !== null ? `extra ${p.extra_qty}` : ""].filter(Boolean).join(", ") || "—" },
        ]} />
      </Panel>
    </div>
  );
}

// ── Revisions ──────────────────────────────────────────────────────────────────────────────────

function RevisionsTab({ plan }: { plan: PlanDetail }) {
  const asc = useMemo(() => [...plan.revisions].sort((a, b) => a.revision - b.revision), [plan.revisions]);
  const latestRev = asc[asc.length - 1]?.revision ?? 1;
  const [pick, setPick] = useState<number>(latestRev);
  useEffect(() => {
    if (asc.length && !asc.some((r) => r.revision === pick)) setPick(asc[asc.length - 1].revision);
  }, [asc, pick]);
  if (!asc.length) return <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Nothing approved yet. Revision 1 is the original approved calculation, kept as it was.</p>;
  const first = asc[0];
  const rev = asc.find((r) => r.revision === pick) ?? asc[asc.length - 1];
  const base = new Map(first.lines.map((l) => [l.id, l]));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Compare with the original (revision {first.revision}):</span>
        <ChoiceChips value={String(rev.revision)} onChange={(v) => setPick(Number(v))} options={asc.map((r) => ({ value: String(r.revision), label: `Revision ${r.revision}` }))} />
      </div>
      <Panel title={`Revision ${rev.revision}: ${n(rev.total_qty)} pieces`} action={<span className="text-xs text-muted-foreground">Approved {formatDateTime(rev.approved_at)}{rev.approved_by_name ? ` by ${rev.approved_by_name}` : ""}</span>}>
        {rev.reason && <p className="mb-2 text-sm">Why: {rev.reason}</p>}
        <MiniTable rows={rev.lines} columns={[
          { label: "Pattern · classes", render: (l) => <span className="text-xs">{l.pattern}<span className="block text-muted-foreground">{l.group}</span></span> },
          { label: "Size", render: (l) => <strong>{l.size}</strong> }, { label: "Students", align: "right", render: (l) => l.students },
          { label: "Original", align: "right", render: (l) => n(base.get(l.id)?.approved ?? 0) },
          { label: `Revision ${rev.revision}`, align: "right", render: (l) => <strong>{n(l.approved)}</strong> },
          { label: "Change", align: "right", render: (l) => { const d = l.approved - (base.get(l.id)?.approved ?? 0); return d ? <span className={d > 0 ? "text-success" : "text-destructive"}>{d > 0 ? "+" : ""}{n(d)}</span> : "—"; } },
          { label: "Reason", render: (l) => <span className="text-xs">{l.reason ?? ""}</span> },
        ]} />
        <p className="mt-2 text-xs text-muted-foreground">Formula: {rev.inputs.formula?.name ?? "—"} · buffer {rev.inputs.buffer_pct ?? 0}% · growth {rev.inputs.growth_pct ?? 0}%{rev.created_by_name ? ` · prepared by ${rev.created_by_name}` : ""}</p>
      </Panel>
    </div>
  );
}

// ── Parameters & patterns ──────────────────────────────────────────────────────────────────────

interface PatRow { pattern_id: number; name: string; code: string; sets: string; priority: string; buffer_pct: string; growth_pct: string; extra_qty: string }

function SettingsDialog({ plan, onClose, onDone }: { plan: PlanDetail; onClose: () => void; onDone: () => void }) {
  const { stockLocations } = useReference();
  const formulas = useFetch<{ formulas: { id: number; name: string; is_active: boolean }[] }>("/planning-formulas");
  const agreements = useFetch<{ id: number; agreement_no: string; start_date: string; end_date: string; buffer_pct: number }[]>("/production-plans/agreements", { school_id: plan.school_id });
  const available = useFetch<{ id: number; code: string; name: string; sets_per_student: number; priority: number }[]>("/patterns", { school_id: plan.school_id, status: "active", per_page: "all" });
  const [formula, setFormula] = useState(String(plan.formula_id));
  const [agreementId, setAgreementId] = useState(plan.agreement_id ? String(plan.agreement_id) : "");
  const [buffer, setBuffer] = useState(String(plan.buffer_pct));
  const [growth, setGrowth] = useState(String(plan.growth_pct));
  const [extra, setExtra] = useState(String(plan.extra_qty));
  const [extraStudents, setExtraStudents] = useState(String(plan.extra_students ?? 0));
  const [neededBy, setNeededBy] = useState(plan.needed_by ?? "");
  const [title, setTitle] = useState(plan.title ?? "");
  const [histSeason, setHistSeason] = useState(plan.history_season ?? "");
  const [from, setFrom] = useState(plan.history_from ?? "");
  const [to, setTo] = useState(plan.history_to ?? "");
  const [salesFrom, setSalesFrom] = useState(plan.sales_from_used ?? "");
  const [locs, setLocs] = useState<string[]>(plan.stock_location_ids.length ? plan.stock_location_ids.map(String) : plan.stock_locations.map((l) => String(l.id)));
  const [pats, setPats] = useState<PatRow[]>(plan.patterns.map((p) => ({ pattern_id: p.pattern_id, name: p.name, code: p.code, sets: String(p.sets), priority: String(p.priority), buffer_pct: p.buffer_pct !== null ? String(p.buffer_pct) : "", growth_pct: p.growth_pct !== null ? String(p.growth_pct) : "", extra_qty: p.extra_qty !== null ? String(p.extra_qty) : "" })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const addable = (available.data ?? []).filter((r) => !pats.some((p) => p.pattern_id === r.id));
  const setPat = (i: number, patch: Partial<PatRow>) => setPats(pats.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Parameters & patterns · ${plan.plan_no}`} size="2xl" submitLabel="Save and work out again" onFieldErrors={setErrors}
      onSubmit={async () => {
        const r = await api.put(`/production-plans/${plan.id}`, {
          version: plan.version, formula_id: Number(formula), agreement_id: agreementId ? Number(agreementId) : null,
          buffer_pct: buffer || 0, growth_pct: growth || 0, extra_qty: extra || 0, extra_students: Number(extraStudents) || 0, needed_by: neededBy || null, title: title || null,
          history_season: histSeason || null, history_from: from || null, history_to: to || null, sales_from: salesFrom && salesFrom !== plan.sales_from_used ? salesFrom : (plan.sales_from ?? null), stock_location_ids: locs.map(Number),
          patterns: pats.map((p) => ({ pattern_id: p.pattern_id, sets: p.sets || 1, priority: p.priority || 100, buffer_pct: p.buffer_pct === "" ? null : p.buffer_pct, growth_pct: p.growth_pct === "" ? null : p.growth_pct, extra_qty: p.extra_qty === "" ? null : p.extra_qty })),
        });
        onDone();
        return r;
      }}>
      <FieldGroup cols={4}>
        <Field label="Formula" error={errors.formula_id} className="col-span-2"><NativeSelect value={formula} onChange={setFormula} options={(formulas.data?.formulas ?? []).filter((f) => f.is_active || String(f.id) === formula).map((f) => ({ value: f.id, label: f.name }))} /></Field>
        <Field label="Buffer %" error={errors.buffer_pct}><PercentInput value={buffer} onChange={setBuffer} /></Field>
        <Field label="Growth %" error={errors.growth_pct}><PercentInput allowNegative value={growth} onChange={setGrowth} /></Field>
        <Field label="Extra pieces per size"><NumberStepper min={0} uom="pc" value={extra} onChange={setExtra} /></Field>
        <Field label="Extra students" hint="For safety, shared over all classes" error={errors.extra_students}><NumberStepper min={0} value={extraStudents} onChange={setExtraStudents} /></Field>
        <Field label="Needed by" hint="When all must be ready" error={errors.needed_by}><DateInput value={neededBy} onChange={setNeededBy} /></Field>
        <Field label="Agreement" error={errors.agreement_id}>
          <NativeSelect
            value={agreementId}
            onChange={setAgreementId}
            options={[
              { value: "", label: "No agreement linked" },
              ...(agreements.data ?? []).map((a) => ({ value: String(a.id), label: `${a.agreement_no} (${a.buffer_pct}% buf)` })),
            ]}
          />
        </Field>
        <Field label="Title" className="col-span-2"><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Imported sales of season" hint="Counted as last year"><Input className="max-w-[10rem]" value={histSeason} onChange={(e) => setHistSeason(e.target.value)} placeholder="2026-27" /></Field>
        <Field label="This system's sales between" error={errors.history_from ?? errors.history_to} className="col-span-2"><DateRangeInput from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} /></Field>
        <Field label="This season's selling starts" hint="Sales to the school from this day count against the card" error={errors.sales_from}><DateInput value={salesFrom} onChange={setSalesFrom} /></Field>
      </FieldGroup>
      <Field label="Count finished stock at"><ChoiceChips multiple value={locs} onChange={(v) => setLocs(v as string[])} options={stockLocations.filter((l) => ["warehouse", "shop", "stall", "school"].includes(l.type)).map((l) => ({ value: String(l.id), label: l.name }))} /></Field>
      <div className="space-y-2">
        <p className="text-sm font-medium">Patterns in the plan</p>
        <MiniTable rows={pats} empty="No patterns yet — add one below" columns={[
          { label: "Pattern", render: (p) => <span>{p.name}<span className="block font-mono text-[11px] text-muted-foreground">{p.code}</span></span> },
          { label: "Sets / student", width: "w-32 min-w-[8rem]", align: "right", render: (p) => <NumberStepper allowDecimal step={0.5} min={0} value={p.sets} onChange={(v) => setPat(pats.indexOf(p), { sets: v })} /> },
          { label: "Release order", width: "w-32 min-w-[8rem]", align: "right", render: (p) => <NumberStepper min={1} value={p.priority} onChange={(v) => setPat(pats.indexOf(p), { priority: v })} /> },
          { label: "Own buffer %", width: "w-24 min-w-[6rem]", align: "right", render: (p) => <PercentInput placeholder="plan's" value={p.buffer_pct} onChange={(v) => setPat(pats.indexOf(p), { buffer_pct: v })} /> },
          { label: "Own growth %", width: "w-24 min-w-[6rem]", align: "right", render: (p) => <PercentInput allowNegative placeholder="plan's" value={p.growth_pct} onChange={(v) => setPat(pats.indexOf(p), { growth_pct: v })} /> },
          { label: "Own extra", width: "w-36 min-w-[9rem]", align: "right", render: (p) => <NumberStepper uom="pc" min={0} placeholder="plan's" value={p.extra_qty} onChange={(v) => setPat(pats.indexOf(p), { extra_qty: v })} /> },
          { label: "", align: "right", render: (p) => <Button data-form-edit="" type="button" size="sm" variant="destructiveOutline" onClick={() => setPats(pats.filter((x) => x !== p))}>Remove</Button> },
        ]} />
        {addable.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-xs"><span className="text-muted-foreground">Add:</span>{addable.map((r) => (
          <Button data-form-edit="" key={r.id} type="button" size="sm" variant="outline" onClick={() => setPats([...pats, { pattern_id: r.id, name: r.name, code: r.code, sets: String(r.sets_per_student), priority: String(r.priority), buffer_pct: "", growth_pct: "", extra_qty: "" }])}><ClipboardList className="h-3.5 w-3.5" /> {r.name}</Button>
        ))}</div>}
      </div>
    </FormDialog>
  );
}
