import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Eye,
  Hand,
  ListTodo,
  Lock,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Send,
  UserRound,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/StatusBadge";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { LineEditor } from "@/components/erp/LineEditor";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { StaffSelect } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import type { ExportSpec } from "@/lib/exportColumns";
import { formatDate, formatDateTime, formatQty, humanise, inr, todayIso } from "@/lib/format";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { cn } from "@/lib/utils";
import {
  DEPARTMENTS,
  type Department,
  type MeetingActionRow,
  type MeetingDetail,
  type MeetingRow,
  type ReportPeriod,
  type StaffOption,
  type TaskStatus,
  type TeamReportDetail,
  type TeamReportRow,
} from "./shared";

type TabKey = "reports" | "meetings";

const PERIODS: { value: ReportPeriod; label: string }[] = [
  { value: "day", label: "Daily" },
  { value: "week", label: "Weekly" },
  { value: "month", label: "Monthly" },
];

const deptName = (d: string | null) => (d ? DEPARTMENTS.find((x) => x.value === d)?.label ?? humanise(d) : "All teams");

function TaskStatusChip({ status }: { status: TaskStatus | null }) {
  if (!status) return <span className="text-xs text-muted-foreground">—</span>;
  if (status === "reported_done") {
    return (
      <span className="inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
        Reported done
      </span>
    );
  }
  return <StatusBadge value={status} />;
}

const REPORTS_EXPORT: ExportSpec = {
  key: "team-reports",
  title: "Head Reports",
  date: { label: "Period start", key: "period_start" },
  columns: [
    { key: "report_no", label: "Report #", value: (r) => (r as TeamReportRow).report_no },
    { key: "department", label: "Department", value: (r) => (r as TeamReportRow).department },
    { key: "period", label: "Period", value: (r) => (r as TeamReportRow).period },
    { key: "period_start", label: "From", value: (r) => formatDate((r as TeamReportRow).period_start) },
    { key: "period_end", label: "To", value: (r) => formatDate((r as TeamReportRow).period_end) },
    { key: "head_name", label: "Head", value: (r) => (r as TeamReportRow).head_name ?? "" },
    { key: "status", label: "Status", value: (r) => (r as TeamReportRow).status },
    { key: "submitted_at", label: "Submitted", value: (r) => formatDateTime((r as TeamReportRow).submitted_at) },
  ],
};

const MEETINGS_EXPORT: ExportSpec = {
  key: "meetings",
  title: "Team Meetings",
  date: { label: "Held on", key: "held_on" },
  columns: [
    { key: "meeting_no", label: "Meeting #", value: (r) => (r as MeetingRow).meeting_no },
    { key: "title", label: "Title", value: (r) => (r as MeetingRow).title },
    { key: "department", label: "Department", value: (r) => (r as MeetingRow).department ?? "All teams" },
    { key: "held_on", label: "Held on", value: (r) => formatDateTime((r as MeetingRow).held_on) },
    { key: "chair_name", label: "Chair", value: (r) => (r as MeetingRow).chair_name ?? "" },
    { key: "actions", label: "Decisions", value: (r) => `${(r as MeetingRow).actions_done}/${(r as MeetingRow).actions}` },
    { key: "status", label: "Status", value: (r) => (r as MeetingRow).status },
  ],
};

export default function TeamReportsPage() {
  const { user, role, can } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [canCreate, setCanCreate] = useState(() => can("tasks.manage") || (user?.role ?? "") === "owner");

  const rawTab = searchParams.get("tab");
  const tab: TabKey = rawTab === "meetings" ? "meetings" : "reports";

  useOpenRedirect((id) => tab === "meetings" ? `/teams/reports/meetings/${id}` : `/teams/reports/head/${id}`);
  const refreshTick = 0;

  const switchTab = useCallback(
    (nextTab: TabKey) => {
      const next = new URLSearchParams();
      if (nextTab !== "reports") next.set("tab", nextTab);
      setSearchParams(next);
    },
    [setSearchParams],
  );

  return (
    <Screen
      code="TM-09"
      title="Head reports & meetings"
      subtitle="What each team did, and what was decided"
      description="A head report collects a team's checklists, tasks and requests by itself. Each decision of a meeting becomes a task."
      actions={
        canCreate ? (
          tab === "reports" ? (
            <Button onClick={() => navigate("/teams/reports/head/new")}>
              <Plus className="h-4 w-4" /> New head report
            </Button>
          ) : (
            <Button onClick={() => navigate("/teams/reports/meetings/new")}>
              <Plus className="h-4 w-4" /> New meeting
            </Button>
          )
        ) : undefined
      }
    >
      <ListTabs
        ariaLabel="Reports and meetings"
        value={tab}
        onValueChange={(v) => switchTab(v as TabKey)}
        tabs={[
          { value: "reports", label: "Head reports" },
          { value: "meetings", label: "Meetings" },
        ]}
      />

      {tab === "reports" ? (
        <ReportsList refreshTick={refreshTick} onCanCreate={setCanCreate} />
      ) : (
        <MeetingsList refreshTick={refreshTick} onCanCreate={setCanCreate} />
      )}

    </Screen>
  );
}

// ── Reports list ──────────────────────────────────────────────────────────────

function ReportsList({ refreshTick, onCanCreate }: { refreshTick: number; onCanCreate: (v: boolean) => void }) {
  const navigate = useNavigate();
  const list = useServerList<TeamReportRow, { can_create?: boolean }>(listFetcher("/team-reports"), {
    defaultSort: "date",
    defaultDir: "desc",
    tabKeys: ["status"],
    filterKeys: ["status", "department"],
    defaultFilters: { status: "any" },
  });

  useEffect(() => {
    if (list.summary && typeof list.summary.can_create === "boolean") {
      onCanCreate(list.summary.can_create);
    }
  }, [list.summary, onCanCreate]);

  useEffect(() => {
    if (refreshTick > 0) list.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const columns: Column<TeamReportRow>[] = [
    {
      key: "report",
      label: "Report",
      sortKey: "date",
      render: (r) => (
        <div data-list-cell=""><p><strong>{r.report_no}</strong><small>{PERIODS.find((p) => p.value === r.period)?.label ?? r.period} report</small></p></div>
      ),
    },
    { key: "team", label: "Team", render: (r) => <span className="font-medium">{deptName(r.department)}</span> },
    {
      key: "period",
      label: "Period",
      sortKey: "date",
      render: (r) => (
        <span className="tabular-nums"><span className="whitespace-nowrap">{formatDate(r.period_start)}</span>{r.period_end !== r.period_start && <> – <span className="whitespace-nowrap">{formatDate(r.period_end)}</span></>}</span>
      ),
    },
    {
      key: "head",
      label: "Head",
      render: (r) => r.head_name ?? "—",
    },
    {
      key: "status",
      label: "Status",
      sortKey: "status",
      render: (r) => <StatusBadge value={r.status} />,
    },
    {
      key: "submitted",
      label: "Last step",
      sortKey: "submitted",
      render: (r) => (
        r.reviewed_at ? <>Reviewed<small className="block text-xs text-muted-foreground">{formatDateTime(r.reviewed_at)}</small></>
          : r.submitted_at ? <>Submitted<small className="block text-xs text-muted-foreground">{formatDateTime(r.submitted_at)}</small></> : <span className="text-muted-foreground">Not sent yet</span>
      ),
    },
  ];

  return (
    <TabbedList>
      <ListTabs
        ariaLabel="Report status"
        value={list.filters.status || "any"}
        onValueChange={(v) => list.setFilter("status", v)}
        tabs={[
          { value: "any", label: "All reports" },
          { value: "draft", label: "Draft" },
          { value: "submitted", label: "Submitted" },
          { value: "reviewed", label: "Reviewed" },
        ]}
      />
      <ListShell
        list={list}
        columns={columns}
        itemLabel="reports"
        empty="No head reports yet"
        rowHref={(r) => `/teams/reports/head/${r.id}`}
        rowLabel={(r) => r.report_no}
        rowActions={(r) => <DropdownMenuItem onSelect={() => navigate(`/teams/reports/head/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>}
        toolbar={<ListExport spec={REPORTS_EXPORT} list={list} />}
        mainFilter={<NativeSelect aria-label="Team" value={list.filters.department ?? ""} onChange={(v) => list.setFilter("department", v)} placeholder="All teams" options={DEPARTMENTS} />}
      />
    </TabbedList>
  );
}

// ── Report drawer ─────────────────────────────────────────────────────────────

export function ReportDrawer({
  reportId,
  onClose,
  myStaffId,
  canReview,
  onChanged,
}: {
  reportId: number | null;
  onClose: () => void;
  myStaffId: number | null;
  canReview: boolean;
  onChanged: () => void;
}) {
  const { user, role, can } = useAuth();
  const { data: r, loading, error, reload } = useRecord<TeamReportDetail>("/team-reports", reportId);
  const [comments, setComments] = useState("");
  const { markClean: cleanComments } = useUnsavedChanges(!!r && comments !== (r.comments ?? ""), `team-report-comments-${reportId}`);
  const closeComments = async () => {
    if (r && comments !== (r.comments ?? "") && !(await confirmAction({ title: "Discard what you entered?", body: "You have changes in this form that are not saved.", cancelLabel: "Keep editing", confirmLabel: "Discard changes", destructive: true, safePrimary: true }))) return;
    cleanComments(); onClose();
  };
  const [busy, setBusy] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);

  useEffect(() => {
    setComments(r?.comments ?? "");
  }, [r?.id, r?.comments]);

  const act = async (step: "refresh" | "submit") => {
    if (!r) return;
    if (step === "submit") {
      const ok = await confirmAction({
        title: `Submit ${r.report_no}?`,
        body: "Submits this head report for management review.",
        confirmLabel: "Submit report",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const res = await api.post(`/team-reports/${r.id}/${step}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "Updated");
      void reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const saveComments = async () => {
    if (!r) return;
    setBusy(true);
    try {
      await api.put(`/team-reports/${r.id}`, { comments, original_comments: r.comments }, { idempotencyKey: newIdempotencyKey() });
      cleanComments();
      toast.success("Comments saved");
      void reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const isDraft = r?.status === "draft";
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const canEditDraft = !!r && isDraft && (r.can_edit ?? (isOwner || (myStaffId !== null && r.head_staff_id === myStaffId) || canReview || r.created_by === user?.user_id));
  const canDoReview = !!r && r.status === "submitted" && canReview && (isOwner || !(myStaffId !== null && r.head_staff_id === myStaffId));

  const facts = r?.facts;
  const step: NextStep | null = !r ? null
    : r.status === "draft" ? { title: "Check the figures, write your comments, then submit", detail: "Management reviews the report after you submit it.", action: canEditDraft ? "submit" : null }
      : r.status === "submitted" ? { title: "This report waits for a review", detail: canDoReview ? "Read it and sign it off." : "Someone from management has to review it.", action: canDoReview ? "review" : null }
        : { title: `Reviewed${r.reviewed_by_name ? ` by ${r.reviewed_by_name}` : ""}`, detail: r.review_note || "Nothing more to do.", action: null, done: true };

  return (
    <RecordDrawer
      open={reportId !== null}
      onOpenChange={(o) => { if (!o) void closeComments(); }}
      wide
      loading={loading}
      error={error}
      title={r?.report_no ?? "Head report"}
      icon={ClipboardList}
      eyebrow="Head report"
subtitle={r ? `${deptName(r.department)} · ${PERIODS.find((p) => p.value === r.period)?.label ?? r.period} report` : undefined}
      badge={r ? <StatusBadge value={r.status} /> : undefined}
      facts={r ? [
        { icon: CalendarDays, label: "Period", value: `${formatDate(r.period_start)} – ${formatDate(r.period_end)}` },
        { icon: UserRound, label: "Head", value: r.head_name ?? "—" },
        ...(facts?.pulled_at ? [{ icon: RefreshCw, label: "Figures taken", value: formatDateTime(facts.pulled_at) }] : []),
      ] : undefined}
      figures={facts ? [
        { label: "People", value: formatQty(facts.people ?? 0), sub: "working in the team", icon: Users },
        { label: "Checklists", value: formatQty(facts.checklists?.runs ?? 0), sub: facts.checklists?.done_pct != null ? `${facts.checklists.done_pct}% done` : undefined, icon: ClipboardCheck },
        { label: "Tasks", value: formatQty(facts.tasks?.given ?? 0), sub: facts.tasks ? `${facts.tasks.overdue} late` : undefined, icon: ListTodo, tone: (facts.tasks?.overdue ?? 0) > 0 ? "warn" : "default" },
        { label: "Work requests", value: formatQty(facts.requests?.raised ?? 0), sub: facts.requests ? `${facts.requests.pending} waiting` : undefined, icon: Hand, tone: (facts.requests?.pending ?? 0) > 0 ? "warn" : "default" },
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={step.action === "submit" ? <Button disabled={busy} onClick={() => void act("submit")}><Send className="h-4 w-4" /> Submit report</Button>
        : step.action === "review" ? <Button disabled={busy} onClick={() => setReviewOpen(true)}><CheckCircle2 className="h-4 w-4" /> Review & sign off</Button> : undefined} /> : undefined}
      side={r && (r.submitted_at || r.reviewed_by_name || r.review_note) ? <Panel title="Details"><Facts cols={2} items={([
        ["Submitted", r.submitted_at ? formatDateTime(r.submitted_at) : null],
        ["Reviewed", r.reviewed_at ? formatDateTime(r.reviewed_at) : null],
        ["Reviewed by", r.reviewed_by_name],
        ["Review note", r.review_note],
      ] as [string, string | null][]).filter(([, v]) => v)} /></Panel> : undefined}
      actions={r && <>
        <Button size="sm" variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
        {can(["tasks.do", "tasks.manage"]) && <Button size="sm" variant="outline" disabled={!canEditDraft} title={!canEditDraft ? "Only the head or a task manager can change a draft. A submitted report stays as it is." : undefined} asChild={canEditDraft}>{canEditDraft ? <Link to={`/teams/reports/head/${r.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link> : <><Pencil className="h-4 w-4" /> Edit</>}</Button>}
        {canEditDraft && <Button size="sm" variant="outline" disabled={busy} onClick={() => void act("refresh")}><RefreshCw className="h-4 w-4" /> Refresh facts</Button>}
      </>}
    >
      {r && facts && (
        <>
          <Pipeline title="Report progress" label="Report progress" steps={[
            { key: "draft", title: "Draft", state: r.status === "draft" ? "current" : "done" },
            { key: "submitted", title: "Submitted", state: r.status === "draft" ? "todo" : r.status === "submitted" ? "current" : "done" },
            { key: "reviewed", title: "Reviewed", state: r.status === "reviewed" ? "done" : "todo" },
          ]} />
          {facts.checklists && (
            <DrawerSection title="Checklists">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatBox label="Checklists given" value={facts.checklists.runs} />
                <StatBox label="Done" value={`${facts.checklists.done}${facts.checklists.done_pct !== null ? ` (${facts.checklists.done_pct}%)` : ""}`} />
                <StatBox label="Checked" value={`${facts.checklists.verified}${facts.checklists.verified_pct !== null ? ` (${facts.checklists.verified_pct}%)` : ""}`} />
                <StatBox label="Missed / sent back / carried" value={`${facts.checklists.missed} / ${facts.checklists.returned} / ${facts.checklists.carried}`} warn={facts.checklists.missed > 0 || facts.checklists.carried > 0} />
              </div>
            </DrawerSection>
          )}

          {facts.tasks && (
            <DrawerSection title="Tasks">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <StatBox label="Given in period" value={facts.tasks.given} />
                <StatBox label="Checked and done" value={facts.tasks.done} />
                <StatBox label="Waiting for a check" value={facts.tasks.waiting_check} />
                <StatBox label="Carried from before" value={facts.tasks.carried} />
                <StatBox label="Sent back to correct" value={facts.tasks.corrected} />
                <StatBox label="Late" value={facts.tasks.overdue} warn={facts.tasks.overdue > 0} />
              </div>
            </DrawerSection>
          )}

          {facts.requests && (
            <DrawerSection title="Work requests">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <StatBox label="Raised" value={facts.requests.raised} />
                <StatBox label="Pending" value={facts.requests.pending} warn={facts.requests.pending > 0} />
                <StatBox label="Approved" value={facts.requests.approved} />
                <StatBox label="Declined" value={facts.requests.declined} />
                <StatBox label="Resolved" value={facts.requests.resolved} />
              </div>
            </DrawerSection>
          )}

          {facts.figures && Object.keys(facts.figures).length > 0 && (() => {
            const fig = facts.figures as Record<string, number | undefined>;
            return (
              <DrawerSection title="Department figures">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {fig.counter_sales !== undefined && <StatBox label="Counter sales" value={inr(fig.counter_sales)} />}
                  {fig.orders_value !== undefined && <StatBox label="Sales orders" value={inr(fig.orders_value)} />}
                  {fig.pieces_made !== undefined && <StatBox label="Pieces made" value={formatQty(fig.pieces_made)} />}
                  {fig.job_cards_closed !== undefined && <StatBox label="Work cards closed" value={fig.job_cards_closed} />}
                  {fig.field_trips !== undefined && <StatBox label="Field trips" value={fig.field_trips} />}
                  {fig.field_visits !== undefined && <StatBox label="Field visits" value={fig.field_visits} />}
                  {fig.leads_created !== undefined && <StatBox label="Leads created" value={fig.leads_created} />}
                  {fig.quotations_sent !== undefined && <StatBox label="Quotations sent" value={fig.quotations_sent} />}
                  {fig.opps_won !== undefined && <StatBox label="Opportunities won" value={fig.opps_won} />}
                  {fig.dev_items_active !== undefined && <StatBox label="Products in development" value={fig.dev_items_active} />}
                  {fig.dev_versions_added !== undefined && <StatBox label="Sample versions added" value={fig.dev_versions_added} />}
                  {fig.sample_kits_issued !== undefined && <StatBox label="Sample kits issued" value={fig.sample_kits_issued} />}
                  {fig.dispatches_shipped !== undefined && <StatBox label="Dispatches shipped" value={fig.dispatches_shipped} />}
                  {fig.transfers_completed !== undefined && <StatBox label="Transfers completed" value={fig.transfers_completed} />}
                  {fig.payments_collected !== undefined && <StatBox label="Payments collected" value={inr(fig.payments_collected)} />}
                  {fig.supplier_bills !== undefined && <StatBox label="Supplier bills" value={inr(fig.supplier_bills)} />}
                  {fig.expenses_total !== undefined && <StatBox label="Expenses" value={inr(fig.expenses_total)} />}
                </div>
              </DrawerSection>
            );
          })()}

          <DrawerSection title="Head's comments">
            {canEditDraft ? (
              <div className="space-y-2">
                <Textarea
                  rows={4}
                  value={comments}
                  onChange={(e) => setComments(e.target.value)}
                  placeholder="Write context on delays, staffing, quality issues or next week's focus…"
                />
                <div className="flex justify-end">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void saveComments()}>
                    <Save className="mr-1.5 h-3.5 w-3.5" /> Save comments
                  </Button>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border bg-muted/30 p-3 text-sm whitespace-pre-wrap">
                {r.comments || <span className="text-muted-foreground">No comments added.</span>}
              </div>
            )}
          </DrawerSection>
        </>
      )}

      {r && reviewOpen && (
        <ReasonDialog
          title={`Review ${r.report_no}`}
          submit="Mark reviewed"
          destructive={false}
          optional
          label="Review note"
          onClose={() => setReviewOpen(false)}
          onSubmit={async (note, idempotencyKey) => {
            await api.post(`/team-reports/${r.id}/review`, { note: note || undefined }, { idempotencyKey });
            toast.success("Report reviewed");
            setReviewOpen(false);
            void reload();
            onChanged();
          }}
        />
      )}
    </RecordDrawer>
  );
}

function StatBox({ label, value, warn }: { label: string; value: string | number; warn?: boolean }) {
  return (
    <div className="rounded-lg border bg-card px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-0.5 text-base font-semibold tabular-nums", warn && "text-warning")}>{value}</p>
    </div>
  );
}

// ── New Report Dialog ─────────────────────────────────────────────────────────

export function NewReportDialog({
  open,
  onOpenChange,
  defaultDepartment,
  onCreated,
  onDirtyChange,
  initial,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  defaultDepartment: Department;
  onCreated: (r: TeamReportRow) => void;
  onDirtyChange?: (dirty: boolean) => void;
  initial?: TeamReportDetail;
}) {
  const [department, setDepartment] = useState<Department>(defaultDepartment);
  const [period, setPeriod] = useState<ReportPeriod>("week");
  const [date, setDate] = useState(() => todayIso());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [comments, setComments] = useState(initial?.comments ?? "");

  useEffect(() => {
    if (!open) return;
    setDepartment(defaultDepartment);
    setPeriod("week");
    setDate(todayIso());
    setErrors({});
  }, [open, defaultDepartment]);

  useEffect(() => {
    onDirtyChange?.(department !== defaultDepartment || period !== "week" || date !== todayIso());
  }, [department, defaultDepartment, period, date, onDirtyChange]);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={initial ? `Edit ${initial.report_no}` : "New head report"}
      description={initial ? `${initial.department} · ${formatDate(initial.period_start)} to ${formatDate(initial.period_end)}. The period and figures stay as they are; change your comments below.` : "The team's checklists, tasks, requests and figures of this period are filled in for you."}
      submitLabel={initial ? "Save changes" : "Create report"}
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const res = initial ? await api.put<TeamReportDetail>(`/team-reports/${initial.id}`, { comments, original_comments: initial.comments }, { idempotencyKey }) : await api.post<TeamReportDetail>("/team-reports", { department, period, date }, { idempotencyKey });
        toast.success(res.message || "Report created");
        onCreated(res.data);
        return res;
      }}
    >
      {initial ? <Field label="Head's comments" error={errors.comments}><Textarea rows={6} value={comments} onChange={(e) => setComments(e.target.value)} /></Field> : <><Field label="Period" required error={errors.period}>
        <SegmentedControl size="sm" value={period} onChange={(v) => setPeriod(v as ReportPeriod)} options={PERIODS} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Department" required error={errors.department}>
          <NativeSelect value={department} onChange={(v) => setDepartment(v as Department)} options={DEPARTMENTS} />
        </Field>
        <Field label="Any date in the period" required error={errors.date}>
          <DateInput value={date} onChange={setDate} />
        </Field>
      </div>
      </>}
    </FormDialog>
  );
}

// ── Meetings list ─────────────────────────────────────────────────────────────

function MeetingsList({ refreshTick, onCanCreate }: { refreshTick: number; onCanCreate: (v: boolean) => void }) {
  const navigate = useNavigate();
  const list = useServerList<MeetingRow, { can_create?: boolean }>(listFetcher("/meetings"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["department"],
  });

  useEffect(() => {
    if (list.summary && typeof list.summary.can_create === "boolean") {
      onCanCreate(list.summary.can_create);
    }
  }, [list.summary, onCanCreate]);

  useEffect(() => {
    if (refreshTick > 0) list.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const columns: Column<MeetingRow>[] = [
    {
      key: "meeting",
      label: "Meeting",
      render: (m) => (
        <div data-list-cell=""><p><strong>{m.title}</strong><small>{m.meeting_no}</small></p></div>
      ),
    },
    {
      key: "dept",
      label: "Team",
      render: (m) => deptName(m.department),
    },
    {
      key: "held",
      label: "Held on",
      sortKey: "date",
      render: (m) => <span className="tabular-nums">{formatDateTime(m.held_on)}</span>,
    },
    {
      key: "chair",
      label: "Chair",
      render: (m) => m.chair_name ?? "—",
    },
    {
      key: "actions",
      label: "Decisions",
      align: "right",
      render: (m) => (
        <span className="tabular-nums">{m.actions}<small className="block text-xs text-muted-foreground">{m.actions_done} done</small></span>
      ),
    },
    {
      key: "status",
      label: "Status",
      render: (m) => <StatusBadge value={m.status} />,
    },
  ];

  return (
    <ListShell
      list={list}
      columns={columns}
      itemLabel="meetings"
      empty="No meetings recorded yet"
      rowHref={(m) => `/teams/reports/meetings/${m.id}`}
      rowLabel={(m) => m.meeting_no}
      rowActions={(m) => <DropdownMenuItem onSelect={() => navigate(`/teams/reports/meetings/${m.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>}
      toolbar={<ListExport spec={MEETINGS_EXPORT} list={list} />}
      mainFilter={<NativeSelect aria-label="Team" value={list.filters.department ?? ""} onChange={(v) => list.setFilter("department", v)} placeholder="All teams" options={DEPARTMENTS} />}
    />
  );
}

// ── Meeting drawer ────────────────────────────────────────────────────────────

export function MeetingDrawer({
  meetingId,
  onClose,
  onChanged,
}: {
  meetingId: number | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { data: m, loading, error, reload } = useRecord<MeetingDetail>("/meetings", meetingId);
  const [busy, setBusy] = useState(false);
  const [addDecisionOpen, setAddDecisionOpen] = useState(false);

  const closeMeeting = async () => {
    if (!m) return;
    const ok = await confirmAction({
      title: `Close ${m.meeting_no}?`,
      body: "Closes this meeting record; linked tasks remain active.",
      confirmLabel: "Close meeting",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.post(`/meetings/${m.id}/close`, {});
      toast.success("Meeting closed");
      void reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doneCount = m?.actions.filter((a) => a.task_status === "verified").length ?? 0;
  const actionColumns: { label: string; render: (a: MeetingActionRow) => React.ReactNode }[] = [
    { label: "Decision", render: (a) => <span className="font-medium">{a.decision}</span> },
    { label: "Owner", render: (a) => a.owner_name ?? "—" },
    {
      label: "Due",
      render: (a) => (
        <span className="inline-flex items-center gap-1.5 tabular-nums text-xs">
          <span className="whitespace-nowrap">{a.due_date ? formatDate(a.due_date) : "—"}</span>
          {a.overdue && <StatusBadge value="overdue" />}
        </span>
      ),
    },
    {
      label: "Task",
      render: (a) =>
        a.task_id ? (
          <Link to={`/teams/tasks/${a.task_id}`} className="whitespace-nowrap text-xs text-primary hover:underline">
            {a.task_no}
          </Link>
        ) : (
          "—"
        ),
    },
    { label: "Task status", render: (a) => <TaskStatusChip status={a.task_status} /> },
  ];

  return (
    <RecordDrawer
      open={meetingId !== null}
      onOpenChange={(o) => !o && onClose()}
      wide
      loading={loading}
      error={error}
      title={m?.title ?? "Meeting"}
      subtitle={m?.meeting_no}
      icon={Users}
      eyebrow="Meeting"
      badge={m ? <StatusBadge value={m.status} /> : undefined}
      facts={m ? [
        { icon: CalendarDays, label: "Held on", value: formatDateTime(m.held_on) },
        { icon: UserRound, label: "Chair", value: m.chair_name ?? "—" },
        { icon: Users, label: "Team", value: deptName(m.department) },
      ] : undefined}
      figures={m ? [
        { label: "People there", value: formatQty(m.attendees.length), icon: Users },
        { label: "Decisions", value: formatQty(m.actions.length), sub: "each one is a task", icon: ClipboardList },
        { label: "Done", value: formatQty(doneCount), sub: `of ${m.actions.length} decisions`, icon: CheckCircle2, tone: m.actions.length > 0 && doneCount === m.actions.length ? "good" : "default" },
        { label: "From last meeting", value: formatQty(m.previous?.actions.length ?? 0), sub: m.previous?.meeting_no ?? "no meeting before", icon: ListTodo },
      ] : undefined}
      next={m ? <NextStepBanner step={m.status === "open"
        ? { title: "Write down the decisions, then close the meeting", detail: "The tasks go on after the meeting is closed.", action: null }
        : { title: "This meeting is closed", detail: "Its tasks go on until they are done.", action: null, done: true }}
        action={m.status === "open" && m.can_edit ? <Button disabled={busy} onClick={() => void closeMeeting()}><Lock className="h-4 w-4" /> Close meeting</Button> : undefined} /> : undefined}
      side={m && (m.attendees.length > 0 || m.notes) ? <>
        {m.attendees.length > 0 && <Panel title="People there" icon={Users}><div className="flex flex-wrap gap-1.5">{m.attendees.map((a) => <Badge key={a.id} variant="secondary">{a.name}</Badge>)}</div></Panel>}
        {m.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{m.notes}</p></Panel>}
      </> : undefined}
      actions={
        m ? <>
          <Button size="sm" variant="outline" onClick={() => window.print()}>
            <Printer className="mr-1.5 h-3.5 w-3.5" /> Print
          </Button>
          <Button size="sm" variant="outline" disabled={!m.can_edit} title={!m.can_edit ? "Only the chair, the writer or a task manager can change an open meeting. A closed meeting stays as it is." : undefined} asChild={!!m.can_edit}>{m.can_edit ? <Link to={`/teams/reports/meetings/${m.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link> : <><Pencil className="h-4 w-4" /> Edit</>}</Button>
        </> : undefined
      }
    >
      {m && (
        <>
          <DrawerSection
            title="Decisions and their tasks"
            action={m.status === "open" && m.can_edit ? (
              <Button size="sm" variant="outline" onClick={() => setAddDecisionOpen(true)}>
                <Plus className="mr-1 h-3.5 w-3.5" /> Add decision
              </Button>
            ) : undefined}
          >
            <MiniTable rows={m.actions} empty="No decisions recorded in this meeting" columns={actionColumns} />
          </DrawerSection>
          <DrawerSection title="From the last meeting">
            {m.previous ? (
              <><Link className="text-sm text-primary hover:underline" to={`/teams/reports/meetings/${m.previous.id}`}>{m.previous.meeting_no}</Link><MiniTable rows={m.previous.actions} empty="No action items in the previous meeting" columns={actionColumns} /></>
            ) : (
              <p className="rounded-lg border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">
                This is the first meeting recorded for this team.
              </p>
            )}
          </DrawerSection>
        </>
      )}
      {m && addDecisionOpen && (
        <AddMeetingDecisionDialog
          meetingId={m.id}
          meetingNo={m.meeting_no}
          onClose={() => setAddDecisionOpen(false)}
          onAdded={() => { setAddDecisionOpen(false); void reload(); onChanged(); }}
        />
      )}
    </RecordDrawer>
  );
}

function AddMeetingDecisionDialog({
  meetingId,
  meetingNo,
  onClose,
  onAdded,
}: {
  meetingId: number;
  meetingNo: string;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [decision, setDecision] = useState("");
  const [ownerId, setOwnerId] = useState<number | null>(null);
  const [dueDate, setDueDate] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={`Add decision · ${meetingNo}`}
      description="The decision becomes a task for the person you choose."
      submitLabel="Add decision"
      onFieldErrors={setErrors}
      onSubmit={async () => {
        const res = await api.post<MeetingDetail>(`/meetings/${meetingId}/actions`, {
          decision: decision.trim(),
          owner_staff_id: ownerId ?? 0,
          due_date: dueDate || null,
        });
        onAdded();
        return res;
      }}
    >
      <Field label="Decision" required error={errors.decision}>
        <Input autoFocus value={decision} onChange={(e) => setDecision(e.target.value)} placeholder="e.g. Confirm fabric batch with dyeing unit" />
      </Field>
      <Field label="Owner" required error={errors.owner_staff_id}>
        <StaffSelect value={ownerId} onChange={setOwnerId} placeholder="Choose owner…" />
      </Field>
      <Field label="Due date" error={errors.due_date}>
        <DateInput presets={["today", "+7", "+30"]} value={dueDate} onChange={setDueDate} />
      </Field>
    </FormDialog>
  );
}

// ── New Meeting Dialog ────────────────────────────────────────────────────────

interface DraftDecision {
  decision: string;
  owner_staff_id: number | null;
  due_date: string;
}

export function NewMeetingDialog({
  open,
  onOpenChange,
  staff,
  defaultChairId,
  onCreated,
  onDirtyChange,
  initial,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  staff: StaffOption[];
  defaultChairId: number | null;
  onCreated: (m: MeetingDetail) => void;
  onDirtyChange?: (dirty: boolean) => void;
  initial?: MeetingDetail;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [department, setDepartment] = useState(initial?.department ?? "");
  const [heldOn, setHeldOn] = useState(() => initial?.held_on.slice(0, 10) ?? todayIso());
  const [chairId, setChairId] = useState<number | null>(initial?.chair_staff_id ?? defaultChairId ?? null);
  const [attendeeIds, setAttendeeIds] = useState<number[]>(initial?.attendees.map((s) => s.id) ?? []);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [actions, setActions] = useState<DraftDecision[]>([{ decision: "", owner_staff_id: null, due_date: "" }]);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open || initial) return;
    setTitle("");
    setDepartment("");
    setHeldOn(todayIso());
    setChairId(defaultChairId ?? null);
    setAttendeeIds([]);
    setNotes("");
    setActions([{ decision: "", owner_staff_id: null, due_date: "" }]);
    setErrors({});
  }, [open, defaultChairId, initial]);

  const dirty =
    title !== "" ||
    department !== "" ||
    heldOn !== todayIso() ||
    chairId !== (defaultChairId ?? null) ||
    attendeeIds.length > 0 ||
    notes !== "" ||
    actions.length > 1 ||
    actions.some((a) => a.decision !== "" || a.owner_staff_id !== null || a.due_date !== "");
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const toggleAttendee = (sid: number) => {
    setAttendeeIds((prev) => (prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid]));
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title={initial ? `Edit ${initial.meeting_no}` : "New meeting"}
      description={initial ? "Edit the meeting details. Existing decisions are corrected on their task pages, so their progress is kept." : "Each decision below becomes a task for its owner, and shows again in the next meeting."}
      submitLabel={initial ? "Save changes" : "Save meeting"}
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const cleanedActions = actions
          .filter((a) => a.decision.trim() || a.owner_staff_id !== null)
          .map((a) => ({
            decision: a.decision.trim(),
            owner_staff_id: a.owner_staff_id ?? 0,
            due_date: a.due_date || null,
          }));
        const body = {
            title: title.trim(),
            department: department || null,
            held_on: initial && heldOn === initial.held_on.slice(0, 10) ? initial.held_on : heldOn || todayIso(),
            chair_staff_id: chairId,
            attendee_ids: attendeeIds,
            notes: notes.trim() || null,
            actions: cleanedActions,
          };
        const res = initial ? await api.put<MeetingDetail>(`/meetings/${initial.id}`, body, { idempotencyKey }) : await api.post<MeetingDetail>("/meetings", body, { idempotencyKey });
        toast.success(res.message || "Meeting saved");
        onCreated(res.data);
        return res;
      }}
    >
      <FieldGroup title="Meeting" cols={2}>
        <Field label="Meeting title" required error={errors.title}>
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Weekly dispatch review" />
        </Field>
          <Field label="Department" error={errors.department}>
            <NativeSelect
              value={department}
              onChange={(v) => {
                setDepartment(v);
                if (v) {
                  const inDept = (id: number | null) => {
                    if (id === null) return true;
                    const s = staff.find((x) => x.id === id);
                    return !s || s.department === v;
                  };
                  if (!inDept(chairId)) setChairId(null);
                  setAttendeeIds((prev) => prev.filter((id) => inDept(id)));
                  setActions((prev) => prev.map((a) => (inDept(a.owner_staff_id) ? a : { ...a, owner_staff_id: null })));
                }
              }}
              options={DEPARTMENTS}
              placeholder="All teams"
            />
          </Field>
          <Field label="Held on" error={errors.held_on}>
            <DateInput value={heldOn} presets={["today", "yesterday"]} onChange={setHeldOn} />
          </Field>
      <Field label="Chair" error={errors.chair_staff_id}>
        <StaffSelect value={chairId} department={department || null} onChange={setChairId} placeholder="You, if left empty" />
      </Field>

      <Field label="People there" className="sm:col-span-2">
        <div className="grid max-h-32 grid-cols-2 gap-2 overflow-y-auto rounded-lg border p-2.5 sm:grid-cols-4">
          {staff.filter((s) => !department || s.department === department).map((s) => (
            <label key={s.id} className="flex cursor-pointer items-center gap-2 text-xs">
              <Checkbox checked={attendeeIds.includes(s.id)} onCheckedChange={() => toggleAttendee(s.id)} />
              <span className="truncate" title={s.name}>{s.name}</span>
            </label>
          ))}
        </div>
      </Field>

      <Field label="Notes" className="sm:col-span-2" error={errors.notes}>
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Stock gaps in white shirts for June dispatch, agreed to split stitchers" />
      </Field>
      </FieldGroup>

      <FieldGroup title={initial ? "New decisions" : "Decisions"} cols={1}>
        <LineEditor<DraftDecision>
          lines={actions}
          onChange={setActions}
          blank={() => ({ decision: "", owner_staff_id: null, due_date: "" })}
          addLabel="Add decision"
          columns={[
            {
              label: "Decision",
              width: "min-w-[220px]",
              render: (row, update) => (
                <Input
                  value={row.decision}
                  onChange={(e) => update({ decision: e.target.value })}
                  placeholder="e.g. Shift 2 stitchers to blazer line by Friday"
                />
              ),
            },
            {
              label: "Owner",
              width: "w-56",
              render: (row, update) => (
                <StaffSelect
                  value={row.owner_staff_id}
                  department={department || null}
                  onChange={(v) => update({ owner_staff_id: v })}
                  placeholder="Choose owner…"
                />
              ),
            },
            {
              label: "Due date",
              width: "w-44",
              render: (row, update) => (
                <DateInput
                  presets={["today", "+7", "+30"]}
                  value={row.due_date}
                  onChange={(v) => update({ due_date: v })}
                />
              ),
            },
          ]}
          below={(_row, _update, i) =>
            errors[`actions.${i}`] ? <p className="text-xs text-destructive">{errors[`actions.${i}`]}</p> : null
          }
        />
      </FieldGroup>
      {initial && <div className="flex flex-wrap gap-3">{initial.actions.filter((a) => a.task_id).map((a) => <Link className="text-sm text-primary underline" key={a.id} to={`/teams/tasks/${a.task_id}/edit`}>{a.task_no}: {a.decision}</Link>)}</div>}
    </FormDialog>
  );
}
