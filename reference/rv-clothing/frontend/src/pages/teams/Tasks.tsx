import { useCallback, useEffect, useRef, useState } from "react";
import { confirmAction } from "@/lib/confirm";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowUpRight,
  Ban,
  Building2,
  CalendarClock,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Edit3,
  GitBranch,
  HelpCircle,
  ListTodo,
  Lock,
  MessageSquarePlus,
  Play,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Upload,
  User,
  UserCheck,
  Users,
} from "lucide-react";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { toast } from "sonner";
import { FilterSelect } from "@/components/FilterSelect";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { qty } from "@/lib/units";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { StatusBadge } from "@/components/StatusBadge";
import { Screen, FigureRow, TabbedList } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { SchoolSelect, StaffSelect } from "@/components/erp/Pickers";
import { ChoiceChips, DateInput, FieldGroup, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { filesApi, preparePhoto } from "@/lib/api/files";
import type { ExportSpec } from "@/lib/exportColumns";
import type { FileEntityType } from "@/types/common";
import { formatDate, formatDateTime, todayIso, humanise } from "@/lib/format";
import { type PermissionRequirement, ownerSelfApproves } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import {
  DEPARTMENTS,
  REQUEST_TYPES,
  TASK_PRIORITIES,
  TASK_REFS,
  type Department,
  type MyWorkChecklist,
  type MyWorkData,
  type RequestType,
  type StaffOption,
  type TaskBoardData,
  type TaskDetail,
  type TaskPriority,
  type TaskRefType,
  type TaskRow,
  type TaskStatus,
  type WorkRequestRow,
} from "./shared";
import { pathSteps } from "./LeadPath";

type MainTab = "my_work" | "tasks" | "board" | "requests";

const PRIORITY_STYLE: Record<TaskPriority, string> = {
  low: "border-border bg-muted text-muted-foreground",
  normal: "border-border bg-muted/60 text-foreground",
  high: "border-warning/40 bg-warning/10 text-warning",
  urgent: "border-destructive/40 bg-destructive/10 text-destructive",
};

const PRIORITY_LABEL: Record<TaskPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

const UPDATE_KIND_LABEL: Record<string, string> = {
  status: "Status",
  deadline: "Deadline moved",
  reassign: "Reassigned",
  helpers: "Helpers updated",
  note: "Note",
  evidence: "Evidence",
};

const RECURRENCE_OPTIONS = [
  { value: "none", label: "One-time" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

const TASKS_EXPORT: ExportSpec = {
  key: "tasks",
  title: "Tasks",
  date: { label: "Due date", key: "due_date" },
  columns: [
    { key: "task_no", label: "Task #", value: (r) => (r as TaskRow).task_no },
    { key: "title", label: "Title", value: (r) => (r as TaskRow).title },
    { key: "worker_name", label: "Worker", value: (r) => (r as TaskRow).worker_name ?? "" },
    { key: "reviewer_name", label: "Reviewer", value: (r) => (r as TaskRow).reviewer_name ?? (r as TaskRow).head_name ?? "" },
    { key: "department", label: "Department", value: (r) => (r as TaskRow).department ?? "" },
    { key: "priority", label: "Priority", value: (r) => (r as TaskRow).priority },
    { key: "due_date", label: "Due date", value: (r) => formatDate((r as TaskRow).due_date) },
    { key: "status", label: "Status", value: (r) => (r as TaskRow).status },
  ],
};

function taskRefUrl(refType: TaskRefType | null, refId: number | null): string | null {
  if (!refType || !refId) return null;
  switch (refType) {
    case "school": return `/schools/setup/${refId}`;
    case "lead": return `/teams/leads/${refId}`;
    case "order": return `/sales/orders/${refId}`;
    case "job_card": return `/production/work-orders/${refId}`;
    case "sample_kit": return `/teams/sample-kits/${refId}`;
    case "campaign": return `/teams/campaigns/${refId}`;
    case "meeting": return `/teams/reports/meetings/${refId}`;
    default: return null;
  }
}

function TaskEvidenceThumb({ fileId }: { fileId: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void filesApi.cachedUrl(fileId, "thumb").then((u) => { if (alive) setUrl(u); }).catch(() => {});
    return () => { alive = false; };
  }, [fileId]);
  const openFull = async () => {
    try {
      const blob = await filesApi.blob(fileId, "full");
      window.open(URL.createObjectURL(blob), "_blank", "noopener,noreferrer");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <button type="button" onClick={() => void openFull()} title="Open evidence photo"
      className="mt-1.5 inline-flex items-center gap-1.5 rounded-md border bg-muted/40 p-1 text-xs text-primary hover:bg-muted">
      {url ? <img src={url} alt="Task evidence" className="h-14 w-14 rounded object-cover" /> : <Camera className="h-4 w-4" />}
      <span className="pr-1">Evidence photo</span>
    </button>
  );
}

function PriorityPill({ priority }: { priority: TaskPriority }) {
  return (
    <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium", PRIORITY_STYLE[priority] ?? PRIORITY_STYLE.normal)}>
      {PRIORITY_LABEL[priority] ?? priority}
    </span>
  );
}

function TaskStatusPill({ status }: { status: TaskStatus }) {
  if (status === "reported_done") {
    return (
      <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
        Reported done
      </span>
    );
  }
  return <StatusBadge value={status} />;
}

export default function TasksPage() {
  const { user, role, can } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const canManage = can("tasks.manage");
  const canCreate = can(["tasks.manage", "checklists.verify"]);

  const rawTab = searchParams.get("tab");
  const mainTab: MainTab =
    rawTab === "tasks" || rawTab === "board" || rawTab === "requests" || rawTab === "my_work" ? rawTab : "my_work";

  useOpenRedirect((id) => `/teams/tasks/${id}`);

  const [refreshTick, setRefreshTick] = useState(0);

  const staffOptions = useFetch<StaffOption[]>("/tasks/people");
  const myStaff = (staffOptions.data ?? []).find((s) => s.user_id === user?.user_id) ?? null;

  const setMainTab = useCallback(
    (nextTab: MainTab) => {
      const next = new URLSearchParams();
      if (nextTab !== "my_work") next.set("tab", nextTab);
      setSearchParams(next);
    },
    [setSearchParams],
  );

  const openTask = (id: number) => navigate(`/teams/tasks/${id}`);

  const bump = useCallback(() => setRefreshTick((n) => n + 1), []);

  return (
    <Screen
      code="TM-08"
      title="My work & tasks"
      description="Today's checklists, your tasks, the team's work and requests for help."
      actions={
        <>
          {can(["tasks.do", "tasks.manage"]) && (
            <Button variant="outline" size="sm" onClick={() => navigate("/teams/tasks/requests/new")}>
              <HelpCircle className="mr-1.5 h-4 w-4" /> Raise request
            </Button>
          )}
          {canCreate && (
            <Button size="sm" onClick={() => navigate("/teams/tasks/new")}>
              <Plus className="mr-1.5 h-4 w-4" /> New task
            </Button>
          )}
        </>
      }
    >
      <div className="border-b pb-3">
        <SegmentedControl<MainTab>
          ariaLabel="Tasks section"
          fullWidth={false}
          className="flex-wrap"
          value={mainTab}
          onChange={setMainTab}
          options={[
            { value: "my_work", label: "My work" },
            { value: "tasks", label: "Tasks" },
            { value: "board", label: "Board" },
            { value: "requests", label: "Requests" },
          ]}
        />
      </div>

      {mainTab === "my_work" && (
        <MyWorkView
          refreshTick={refreshTick}
          onOpenTask={(id) => openTask(id)}
          onChanged={bump}
          onRaiseRequest={(taskId, taskLabel) => navigate(`/teams/tasks/requests/new?task=${taskId}`, { state: { taskLabel } })}
        />
      )}

      {mainTab === "tasks" && (
        <TasksListView
          canManage={canManage}
          myStaffId={myStaff?.id ?? null}
          refreshTick={refreshTick}
        />
      )}

      {mainTab === "board" && (
        <BoardView refreshTick={refreshTick} onOpenTask={(id) => openTask(id)} />
      )}

      {mainTab === "requests" && (
        <RequestsView
          canManage={canManage}
          myStaffId={myStaff?.id ?? null}
          isOwner={ownerSelfApproves(role ?? user?.role)}
          myUserId={user?.user_id ?? null}
          refreshTick={refreshTick}
          onOpenTask={(id) => openTask(id)}
          onChanged={bump}
        />
      )}


    </Screen>
  );
}

// ── Tab 1: My Work ────────────────────────────────────────────────────────────

function MyWorkView({
  refreshTick,
  onOpenTask,
  onChanged,
  onRaiseRequest,
}: {
  refreshTick: number;
  onOpenTask: (id: number) => void;
  onChanged: () => void;
  onRaiseRequest: (taskId: number, label: string) => void;
}) {
  const { user, role, can } = useAuth();
  const { data, loading, reload } = useFetch<MyWorkData>("/my-work");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [returnTask, setReturnTask] = useState<TaskRow | null>(null);
  const [reqAction, setReqAction] = useState<{ row: WorkRequestRow; mode: "decline" | "resolve" } | null>(null);

  useEffect(() => {
    if (refreshTick > 0) void reload();
  }, [refreshTick, reload]);

  const myStaffId = data?.me?.id ?? null;
  const isOwner = ownerSelfApproves(role ?? user?.role);

  const stepTask = async (taskId: number, step: "start" | "report" | "verify") => {
    if (step === "verify" && !(await confirmAction({ title: `Verify task ${taskId}?`, body: "The reported work will be accepted as verified.", confirmLabel: "Verify task" }))) return;
    setBusyKey(`t-${taskId}-${step}`);
    try {
      const res = await api.post(`/tasks/${taskId}/${step}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "Updated");
      onChanged();
      void reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyKey(null);
    }
  };

  const stepReq = async (reqId: number, step: "escalate" | "approve") => {
    if (step === "approve" && !(await confirmAction({ title: `Approve work request ${reqId}?`, body: "This request will be approved for fulfilment.", confirmLabel: "Approve request" }))) return;
    setBusyKey(`r-${reqId}-${step}`);
    try {
      const res = await api.post(`/work-requests/${reqId}/${step}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "Updated");
      onChanged();
      void reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyKey(null);
    }
  };

  if (loading && !data) {
    return <p className="py-12 text-center text-sm text-muted-foreground">Loading your work…</p>;
  }

  const checklists = data?.checklists ?? [];
  const tasks = data?.tasks ?? [];
  const toCheck = data?.to_check ?? [];
  const myRequests = data?.requests ?? [];
  const toDecide = data?.to_decide ?? [];
  const doneChecklists = checklists.filter((c) => c.status === "done" || c.status === "verified").length;
  const overdueTasks = tasks.filter((t) => t.overdue).length;

  return (
    <div className="space-y-6">
      <FigureRow
        items={[
          { label: "Checklists today", value: `${doneChecklists} / ${checklists.length}` },
          { label: "My open tasks", value: tasks.length, tone: overdueTasks > 0 ? "warn" : "default" },
          { label: "Waiting to check", value: toCheck.length, tone: toCheck.length > 0 ? "warn" : "default" },
          { label: "Requests to decide", value: toDecide.length, tone: toDecide.length > 0 ? "warn" : "default" },
        ]}
      />

      {/* 1. Today's checklists first */}
      <Panel flush icon={ClipboardCheck} title="Today's checklists" action={
        <Link to="/teams/checklists" className="text-xs font-medium text-primary hover:underline">Open Daily Checklists</Link>
      }>
        {!checklists.length ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">You have no checklist today.</p>
        ) : (
          <div className="divide-y">
            {checklists.map((c: MyWorkChecklist) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{c.template_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {c.done_count} of {c.total_count} done
                    {(c.carried_count ?? 0) > 0 && <span className="ml-2 text-warning">· {c.carried_count} carried</span>}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge value={c.status} />
                  <Link to="/staff-app/tasks" className="text-xs font-medium text-primary hover:underline">
                    Tick on Staff app
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {/* 2. My tasks */}
      <Panel flush icon={ListTodo} title="My tasks" action={<span className="text-xs tabular-nums text-muted-foreground">{tasks.length} active</span>}>
        {!tasks.length ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">You have no open tasks.</p>
        ) : (
          <div className="divide-y">
            {tasks.map((t) => {
              const isWorker = myStaffId !== null && t.worker_staff_id === myStaffId;
              const canStart = t.status === "pending" || t.status === "returned";
              const canReport = isWorker && (t.status === "pending" || t.status === "in_progress" || t.status === "returned");
              return (
                <div
                  key={t.id}
                  {...rowOpenProps(() => onOpenTask(t.id))}
                  className={cn(ROW_OPEN_CLASS, "flex flex-wrap items-center justify-between gap-3 border-b-0 px-4 py-3")}
                >
                  <div className="min-w-0 basis-full space-y-1 sm:flex-1 sm:basis-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-muted-foreground">{t.task_no}</span>
                      <span className="font-medium text-foreground">{t.title}</span>
                      <PriorityPill priority={t.priority} />
                      {t.blocked && (
                        <Badge variant="destructive" className="gap-1 text-xs">
                          <Lock className="h-3 w-3" /> Blocked
                        </Badge>
                      )}
                      {t.overdue && <StatusBadge value="overdue" />}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Due: {t.due_date ? formatDate(t.due_date) : "No deadline"}
                      {t.helper_names && <span> · Helpers: {t.helper_names}</span>}
                      {(t.subtask_count ?? 0) > 0 && <span> · Subtasks: {t.subtasks_done ?? 0}/{t.subtask_count}</span>}
                      {t.status === "returned" && t.return_reason && <span className="ml-2 text-warning">Returned: {t.return_reason}</span>}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <TaskStatusPill status={t.status} />
                    {canStart && (
                      <Button size="sm" variant="outline" disabled={busyKey !== null} onClick={() => void stepTask(t.id, "start")}>
                        <Play className="mr-1 h-3.5 w-3.5" /> Start
                      </Button>
                    )}
                    {canReport && !t.blocked && (
                      <Button size="sm" disabled={busyKey !== null} onClick={() => void stepTask(t.id, "report")}>
                        <Send className="mr-1 h-3.5 w-3.5" /> Report done
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => onRaiseRequest(t.id, `${t.task_no} · ${t.title}`)} title="Raise request">
                      <HelpCircle className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {/* 3. To check */}
      <Panel flush icon={CheckCircle2} title="To check" action={<span className="text-xs tabular-nums text-muted-foreground">{toCheck.length} waiting</span>}>
        {!toCheck.length ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">Nothing waiting for your check.</p>
        ) : (
          <div className="divide-y">
            {toCheck.map((t) => (
              <div
                key={t.id}
                {...rowOpenProps(() => onOpenTask(t.id))}
                className={cn(ROW_OPEN_CLASS, "flex flex-wrap items-center justify-between gap-3 border-b-0 px-4 py-3")}
              >
                <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground">{t.task_no}</span>
                    <span className="font-medium">{t.title}</span>
                    <TaskStatusPill status={t.status} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Worker: {t.worker_name ?? "—"} · Reported {formatDateTime(t.reported_at)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="outline" disabled={busyKey !== null} onClick={() => setReturnTask(t)}>
                    <RotateCcw className="mr-1 h-3.5 w-3.5" /> Return
                  </Button>
                  <Button size="sm" disabled={busyKey !== null} onClick={() => void stepTask(t.id, "verify")}>
                    <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Verify
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {/* 4 & 5. Requests */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel flush icon={HelpCircle} title="My open requests" action={<span className="text-xs tabular-nums text-muted-foreground">{myRequests.length}</span>}>
          {!myRequests.length ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">No open requests raised by you.</p>
          ) : (
            <div className="divide-y">
              {myRequests.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-sm">
                      <span className="mr-2 font-mono text-xs text-muted-foreground">{r.request_no}</span>
                      {r.title}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {r.type_label}
                      {r.with ? ` · With: ${r.with}` : ""}
                      {r.task_no ? ` · Task: ${r.task_no}` : ""}
                      {r.job_card_no ? ` · Work card: ${r.job_card_no}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge value={r.status} />
                    {r.status === "approved" && (can("tasks.manage") || (myStaffId !== null && r.raised_by_staff_id === myStaffId)) && (
                      <Button size="sm" variant="outline" onClick={() => setReqAction({ row: r, mode: "resolve" })}>
                        Resolve
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel flush icon={HelpCircle} title="Requests to decide" action={<span className="text-xs tabular-nums text-muted-foreground">{toDecide.length}</span>}>
          {!toDecide.length ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">No requests waiting for your decision.</p>
          ) : (
            <div className="divide-y">
              {toDecide.map((r) => {
                const canDecide = isOwner || (myStaffId !== null && r.raised_by_staff_id !== myStaffId);
                return (
                  <div key={r.id} className="space-y-2 px-4 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-sm">
                          <span className="mr-2 font-mono text-xs text-muted-foreground">{r.request_no}</span>
                          {r.title}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {r.type_label} · By {r.raised_by_name ?? "Staff"}
                          {r.task_no ? ` · ${r.task_no}` : ""}
                          {r.job_card_no ? ` · ${r.job_card_no}` : ""}
                          {r.required_by ? ` · Need by ${formatDate(r.required_by)}` : ""}
                        </p>
                      </div>
                      <StatusBadge value={r.status} />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {!r.escalated && (
                        <Button size="sm" variant="outline" disabled={busyKey !== null} onClick={() => void stepReq(r.id, "escalate")}>
                          <ArrowUpRight className="mr-1 h-3.5 w-3.5" /> Escalate to Owner
                        </Button>
                      )}
                      {canDecide && (
                        <>
                          <Button size="sm" variant="outline" disabled={busyKey !== null} onClick={() => setReqAction({ row: r, mode: "decline" })}>
                            Decline
                          </Button>
                          <Button size="sm" disabled={busyKey !== null} onClick={() => void stepReq(r.id, "approve")}>
                            Approve
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      </div>

      {returnTask && (
        <ReasonDialog
          title={`Return ${returnTask.task_no} for correction`}
          submit="Return task"
          label="What needs to be fixed"
          onClose={() => setReturnTask(null)}
          onSubmit={async (reason, idempotencyKey) => {
            await api.post(`/tasks/${returnTask.id}/return`, { reason }, { idempotencyKey });
            toast.success("Returned for correction");
            setReturnTask(null);
            onChanged();
            void reload();
          }}
        />
      )}

      {reqAction && (
        <ReasonDialog
          title={reqAction.mode === "decline" ? `Decline ${reqAction.row.request_no}` : `Resolve ${reqAction.row.request_no}`}
          submit={reqAction.mode === "decline" ? "Decline" : "Mark resolved"}
          destructive={reqAction.mode === "decline"}
          label={reqAction.mode === "decline" ? "Reason for declining" : "Actions taken"}
          onClose={() => setReqAction(null)}
          onSubmit={async (text, idempotencyKey) => {
            const payload = reqAction.mode === "decline" ? { note: text } : { actions: text };
            await api.post(`/work-requests/${reqAction.row.id}/${reqAction.mode}`, payload, { idempotencyKey });
            toast.success(reqAction.mode === "decline" ? "Declined" : "Resolved");
            setReqAction(null);
            onChanged();
            void reload();
          }}
        />
      )}
    </div>
  );
}

// ── Tab 2: Tasks Register ─────────────────────────────────────────────────────

function TasksListView({
  canManage,
  myStaffId,
  refreshTick,
}: {
  canManage: boolean;
  myStaffId: number | null;
  refreshTick: number;
}) {
  const defaultView = canManage && !myStaffId ? "all" : "mine";
  const list = useServerList<TaskRow, { counts: Record<string, number> }>(listFetcher("/tasks", { view: defaultView }), {
    defaultSort: "due",
    defaultDir: "asc",
    tabKeys: ["view", "status"],
    filterKeys: ["view", "status", "overdue", "blocked", "department"],
    defaultFilters: { view: defaultView, status: "open" },
  });

  useEffect(() => {
    if (refreshTick > 0) list.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const counts = list.summary?.counts;
  const view = list.filters.view || defaultView;
  const status = list.filters.status || "open";
  const overdueOnly = list.filters.overdue === "1";
  const blockedOnly = list.filters.blocked === "1";

  const columns: Column<TaskRow>[] = [
    {
      key: "task",
      label: "Task",
      sortKey: "task",
      render: (r) => (
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-foreground">{r.title}</span>
            {r.blocked && (
              <Badge variant="destructive" className="text-xs">
                Blocked
              </Badge>
            )}
            {r.overdue && <StatusBadge value="overdue" />}
          </div>
          <p className="text-xs text-muted-foreground">
            {[r.task_no, r.helper_names && `Helpers: ${r.helper_names}`, (r.subtask_count ?? 0) > 0 && `Subtasks ${r.subtasks_done ?? 0}/${r.subtask_count}`].filter(Boolean).join(" · ")}
          </p>
        </div>
      ),
    },
    {
      key: "worker",
      label: "Worker",
      sortKey: "worker",
      render: (r) => (
        <div className="text-xs">
          <p className="font-medium text-foreground">{r.worker_name ?? "—"}</p>
          <p className="text-muted-foreground">Check: {r.reviewer_name ?? r.head_name ?? "—"}</p>
        </div>
      ),
    },
    {
      key: "dept",
      label: "Department",
      render: (r) => <span className="text-xs capitalize text-muted-foreground">{r.department ?? "—"}</span>,
    },
    {
      key: "priority",
      label: "Priority",
      sortKey: "priority",
      render: (r) => <PriorityPill priority={r.priority} />,
    },
    {
      key: "due",
      label: "Due date",
      sortKey: "due",
      render: (r) => (
        <span className={cn("tabular-nums text-xs", r.overdue && "font-semibold text-destructive")}>
          {r.due_date ? formatDate(r.due_date) : "—"}
        </span>
      ),
    },
    {
      key: "status",
      label: "Status",
      sortKey: "status",
      render: (r) => (
        <div>
          <TaskStatusPill status={r.status} />
          {r.returned_count > 0 && (
            <p className="mt-0.5 text-xs text-warning">Returned {r.returned_count} time{r.returned_count === 1 ? "" : "s"}</p>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <TabbedList>
        <ListTabs
          ariaLabel="Task statuses"
          value={status}
          onValueChange={(v) => list.setFilter("status", v)}
          tabs={[
            { value: "open", label: "Open", count: counts?.open },
            { value: "reported", label: "To check", count: counts?.reported },
            { value: "returned", label: "Returned", count: counts?.returned },
            { value: "done", label: "Verified", count: counts?.done },
            { value: "cancelled", label: "Cancelled" },
            { value: "any", label: "Any status" },
          ]}
        />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Search task #, title or worker…"
          itemLabel="tasks"
          empty="No tasks in this view"
          rowHref={(r) => `/teams/tasks/${r.id}`}
          rowLabel={(r) => r.task_no}
          toolbar={<ListExport spec={TASKS_EXPORT} list={list} />}
          mainFilter={
            <NativeSelect
              aria-label="Whose tasks"
              value={view}
              onChange={(v) => list.setFilter("view", v || defaultView)}
              options={[
                { value: "mine", label: "My tasks" },
                { value: "team", label: "My team's tasks" },
                ...(canManage ? [{ value: "all", label: "All tasks" }] : []),
              ]}
            />
          }
          moreFilters={
            <>
              <FilterSelect
                icon={Building2}
                value={list.filters.department || "all"}
                onChange={(v) => list.setFilter("department", v === "all" ? "" : v)}
                allLabel="All departments"
                options={DEPARTMENTS.map((d) => ({ value: d.value, label: d.label }))}
              />
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={overdueOnly} onCheckedChange={(v) => list.setFilter("overdue", v === true ? "1" : "")} />
                <span>Only late tasks{counts?.overdue ? ` (${counts.overdue})` : ""}</span>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={blockedOnly} onCheckedChange={(v) => list.setFilter("blocked", v === true ? "1" : "")} />
                <span>Only blocked tasks</span>
              </label>
            </>
          }
        />
      </TabbedList>
    </div>
  );
}

// ── Tab 3: Team Board ─────────────────────────────────────────────────────────

function BoardView({ refreshTick, onOpenTask }: { refreshTick: number; onOpenTask: (id: number) => void }) {
  const [dept, setDept] = useState<string>("");
  const { data, loading, reload } = useFetch<TaskBoardData>("/tasks/board", dept ? { department: dept } : undefined);

  useEffect(() => {
    if (refreshTick > 0) void reload();
  }, [refreshTick, reload]);

  const people = data?.people ?? [];
  const toCheck = data?.to_check ?? [];
  const blocked = data?.blocked ?? [];
  const overdue = data?.overdue ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FilterSelect
            icon={Building2}
            value={dept || "all"}
            onChange={(v) => setDept(v === "all" ? "" : v)}
            allLabel="All departments"
            options={DEPARTMENTS.map((d) => ({ value: d.value, label: d.label }))}
          />
        </div>
        <Button size="sm" variant="outline" onClick={() => void reload()} disabled={loading}>
          <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} /> Refresh board
        </Button>
      </div>

      <FigureRow
        items={[
          { label: "People with work", value: people.length },
          { label: "Waiting to check", value: toCheck.length, tone: toCheck.length > 0 ? "warn" : "default" },
          { label: "Blocked", value: blocked.length, tone: blocked.length > 0 ? "warn" : "default" },
          { label: "Overdue", value: overdue.length, tone: overdue.length > 0 ? "warn" : "default" },
        ]}
      />

      <Panel title="Team workload" icon={Users}>
        <MiniTable rows={people} empty="No open team tasks to show." defaultSort="open_tasks"
          columns={[
            { label: "Person", sortKey: "name", render: (p) => <><p className="font-medium">{p.name}</p><p className="text-xs capitalize text-muted-foreground">{p.department ?? "—"}</p></> },
            { label: "Open", sortKey: "open_tasks", align: "right", render: (p) => <strong>{p.open_tasks}</strong> },
            { label: "In progress", sortKey: "in_progress", align: "right", render: (p) => p.in_progress },
            { label: "To check", sortKey: "to_check", align: "right", render: (p) => p.to_check },
            { label: "Returned", sortKey: "returned", align: "right", render: (p) => <span className={cn(p.returned > 0 && "font-semibold text-warning")}>{p.returned}</span> },
            { label: "Overdue", sortKey: "overdue", align: "right", render: (p) => <span className={cn(p.overdue > 0 && "font-semibold text-destructive")}>{p.overdue}</span> },
            { label: "Blocked", sortKey: "blocked", align: "right", render: (p) => <span className={cn(p.blocked > 0 && "font-semibold text-destructive")}>{p.blocked}</span> },
            { label: "Helping", sortKey: "helping", align: "right", render: (p) => p.helping },
          ]} />
      </Panel>

      <div className="grid gap-6 lg:grid-cols-3">
        <BoardBucket title="To check" rows={toCheck} empty="Nothing waiting to be checked" onOpenTask={onOpenTask} />
        <BoardBucket title="Waiting for a request" rows={blocked} empty="No blocked tasks" onOpenTask={onOpenTask} tone="danger" />
        <BoardBucket title="Overdue" rows={overdue} empty="Nothing overdue" onOpenTask={onOpenTask} tone="warn" />
      </div>
    </div>
  );
}

function BoardBucket({
  title,
  rows,
  empty,
  onOpenTask,
  tone,
}: {
  title: string;
  rows: TaskRow[];
  empty: string;
  onOpenTask: (id: number) => void;
  tone?: "warn" | "danger";
}) {
  return (
    <Panel flush icon={tone === "danger" ? Lock : tone === "warn" ? Clock : CheckCircle2} title={title}
      action={<span className={cn("text-xs font-semibold tabular-nums text-muted-foreground", rows.length > 0 && tone === "danger" && "text-destructive", rows.length > 0 && tone === "warn" && "text-warning")}>{rows.length}</span>}>
      {!rows.length ? (
        <p className="px-4 py-6 text-center text-xs text-muted-foreground">{empty}</p>
      ) : (
        <div className="divide-y">
          {rows.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onOpenTask(t.id)}
              className="flex w-full cursor-pointer items-start justify-between gap-2 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium" title={t.title}>{t.title}</p>
                <p className="text-xs text-muted-foreground">
                  {t.task_no} · {t.worker_name ?? "—"}
                  {t.due_date ? ` · Due ${formatDate(t.due_date)}` : ""}
                </p>
              </div>
              <TaskStatusPill status={t.status} />
            </button>
          ))}
        </div>
      )}
    </Panel>
  );
}

// ── Tab 4: Work Requests ──────────────────────────────────────────────────────

function RequestsView({
  canManage,
  myStaffId,
  isOwner,
  myUserId,
  refreshTick,
  onOpenTask,
  onChanged,
}: {
  canManage: boolean;
  myStaffId: number | null;
  isOwner: boolean;
  myUserId: number | null;
  refreshTick: number;
  onOpenTask: (id: number) => void;
  onChanged: () => void;
}) {
  const canAll = canManage || isOwner;
  const navigate = useNavigate();
  // The list hook leaves out a default of "all", and the server then shows only your own: so it is said here.
  const list = useServerList<WorkRequestRow>(listFetcher("/work-requests", { view: canAll ? "all" : "mine" }), {
    defaultSort: "date",
    defaultDir: "desc",
    tabKeys: ["view", "status"],
    filterKeys: ["view", "status"],
    defaultFilters: { view: canAll ? "all" : "mine", status: "open" },
  });

  const [busyId, setBusyId] = useState<number | null>(null);
  const [reasonDlg, setReasonDlg] = useState<{ row: WorkRequestRow; mode: "decline" | "resolve" | "cancel" } | null>(null);

  useEffect(() => {
    if (refreshTick > 0) list.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  const act = async (id: number, action: "escalate" | "approve") => {
    if (action === "approve" && !(await confirmAction({ title: `Approve work request ${id}?`, body: "This request will be approved for fulfilment.", confirmLabel: "Approve request" }))) return;
    setBusyId(id);
    try {
      const res = await api.post(`/work-requests/${id}/${action}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "Updated");
      list.reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  const view = list.filters.view || (canAll ? "all" : "mine");
  const status = list.filters.status || "open";

  const columns: Column<WorkRequestRow>[] = [
    {
      key: "req",
      label: "Request",
      sortKey: "date",
      render: (r) => (
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">{r.title}</span>
          </div>
          <p className="text-xs text-muted-foreground"><span>{r.request_no}</span> · {r.type_label}</p>
          {r.reason && <p className="max-w-md truncate text-xs text-muted-foreground" title={r.reason}>{r.reason}</p>}
          {r.task_id && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenTask(r.task_id!);
              }}
              className="cursor-pointer text-xs font-medium text-primary hover:underline"
            >
              Task: {r.task_no} {r.task_title ? `· ${r.task_title}` : ""}
            </button>
          )}
          {r.job_card_no && <p className="text-xs text-muted-foreground">Work card: {r.job_card_no}</p>}
        </div>
      ),
    },
    {
      key: "raised",
      label: "Raised by",
      render: (r) => <span className="text-xs">{r.raised_by_name ?? "—"}</span>,
    },
    {
      key: "with",
      label: "With",
      render: (r) => (
        <div className="text-xs">
          <span>{r.with ?? (r.decided_by_name ? `Decided by ${r.decided_by_name}` : "—")}</span>
          {r.escalated && r.status === "pending" && <p className="text-xs text-warning">Escalated</p>}
        </div>
      ),
    },
    {
      key: "needed",
      label: "Needed by",
      sortKey: "needed",
      render: (r) => <span className="text-xs tabular-nums">{r.required_by ? formatDate(r.required_by) : "—"}</span>,
    },
    {
      key: "status",
      label: "Status",
      sortKey: "status",
      render: (r) => (
        <div>
          <StatusBadge value={r.status} />
          {r.actions_taken && <p className="mt-0.5 max-w-[14rem] truncate text-xs text-muted-foreground" title={r.actions_taken}>{r.actions_taken}</p>}
          {r.decision_note && !r.actions_taken && <p className="mt-0.5 max-w-[14rem] truncate text-xs text-muted-foreground" title={r.decision_note}>{r.decision_note}</p>}
        </div>
      ),
    },
  ];

  const rowMenu = (r: WorkRequestRow) => {
    const isRaiser = (myStaffId !== null && r.raised_by_staff_id === myStaffId) || false;
    const isDecider = isOwner || (myStaffId !== null && r.decision_staff_id === myStaffId);
    const canApproveDecline = r.status === "pending" && isDecider && (isOwner || !isRaiser);
    const canEscalate = r.status === "pending" && !r.escalated && (isDecider || isRaiser);
    const canResolve = r.status === "approved" && (isDecider || isRaiser || canManage);
    const canCancel = (r.status === "pending" || r.status === "approved") && (isRaiser || isOwner);
    const items: { label: string; destructive?: boolean; disabled?: boolean; title?: string; onClick: () => void }[] = [
      ...((isRaiser || canManage || isOwner || r.created_by === myUserId) ? [{ label: "Edit", disabled: r.status !== "pending", title: r.status !== "pending" ? "Only a pending request is edited. Cancel and raise a corrected request after a decision." : undefined, onClick: () => navigate(`/teams/tasks/requests/${r.id}/edit`) }] : []),
      ...(canEscalate ? [{ label: "Escalate", onClick: () => void act(r.id, "escalate") }] : []),
      ...(canApproveDecline
        ? [
            { label: "Approve", onClick: () => void act(r.id, "approve") },
            { label: "Decline", destructive: true, onClick: () => setReasonDlg({ row: r, mode: "decline" }) },
          ]
        : []),
      ...(canResolve ? [{ label: "Resolve", onClick: () => setReasonDlg({ row: r, mode: "resolve" }) }] : []),
      ...(canCancel ? [{ label: "Cancel", destructive: true, onClick: () => setReasonDlg({ row: r, mode: "cancel" }) }] : []),
    ];
    if (!items.length) return null;
    return items.map((it) => (
      <DropdownMenuItem
        key={it.label}
        disabled={busyId === r.id || it.disabled}
        title={it.title}
        className={it.destructive ? "text-destructive focus:text-destructive" : undefined}
        onClick={it.onClick}
      >
        {it.label === "Edit" && <Pencil className="h-4 w-4" />}{it.label}
      </DropdownMenuItem>
    ));
  };

  return (
    <div>
      <TabbedList>
        <ListTabs
          ariaLabel="Request statuses"
          value={status}
          onValueChange={(v) => list.setFilter("status", v)}
          tabs={[
            { value: "open", label: "Open" },
            { value: "resolved", label: "Closed" },
            { value: "any", label: "Any status" },
          ]}
        />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Search request # or title…"
          rowHref={(r) => `/teams/tasks/requests/${r.id}`}
          rowLabel={(r) => r.request_no}
          rowActions={rowMenu}
          mainFilter={
            <NativeSelect
              aria-label="Whose requests"
              value={view}
              onChange={(v) => list.setFilter("view", v || (canAll ? "all" : "mine"))}
              options={[
                { value: "mine", label: "My requests" },
                { value: "to_decide", label: "To decide" },
                ...(canAll ? [{ value: "all", label: "All requests" }] : []),
              ]}
            />
          }
          itemLabel="requests"
          empty="No requests in this view"
        />
      </TabbedList>

      {reasonDlg && (
        <ReasonDialog
          title={
            reasonDlg.mode === "decline"
              ? `Decline ${reasonDlg.row.request_no}`
              : reasonDlg.mode === "resolve"
                ? `Resolve ${reasonDlg.row.request_no}`
                : `Cancel ${reasonDlg.row.request_no}`
          }
          submit={reasonDlg.mode === "decline" ? "Decline" : reasonDlg.mode === "resolve" ? "Resolve" : "Cancel request"}
          destructive={reasonDlg.mode !== "resolve"}
          optional={reasonDlg.mode === "cancel"}
          label={reasonDlg.mode === "resolve" ? "Actions taken" : "Note / reason"}
          onClose={() => setReasonDlg(null)}
          onSubmit={async (text, idempotencyKey) => {
            const body = reasonDlg.mode === "resolve" ? { actions: text } : { note: text || undefined };
            await api.post(`/work-requests/${reasonDlg.row.id}/${reasonDlg.mode}`, body, { idempotencyKey });
            toast.success("Request updated");
            setReasonDlg(null);
            list.reload();
            onChanged();
          }}
        />
      )}
    </div>
  );
}

// ── Task Detail Drawer ────────────────────────────────────────────────────────

export function TaskDrawer({
  taskId,
  onClose,
  canManage,
  myStaffId,
  myUserId,
  isOwner,
  onEdit,
  onAddSubtask,
  onRaiseRequest,
  onChanged,
}: {
  taskId: number | null;
  onClose: () => void;
  onOpenTask: (id: number) => void;
  canManage: boolean;
  myStaffId: number | null;
  myUserId: number | null;
  isOwner: boolean;
  onEdit: (t: TaskDetail) => void;
  onAddSubtask: (t: TaskDetail) => void;
  onRaiseRequest: (t: TaskDetail) => void;
  onChanged: () => void;
}) {
  const { data: t, loading, error, reload } = useRecord<TaskDetail>("/tasks", taskId);
  const [busy, setBusy] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteFile, setNoteFile] = useState<File | null>(null);
  const { markClean: cleanNote } = useUnsavedChanges(!!noteText || !!noteFile, `task-note-${taskId}`);
  const closeNote = async () => {
    if ((noteText || noteFile) && !(await confirmAction({ title: "Discard what you entered?", body: "You have changes in this form that are not saved.", cancelLabel: "Keep editing", confirmLabel: "Discard changes", destructive: true, safePrimary: true }))) return;
    cleanNote(); setNoteText(""); setNoteFile(null); onClose();
  };
  const [returnOpen, setReturnOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reqAction, setReqAction] = useState<{ row: WorkRequestRow; mode: "decline" | "resolve" | "cancel" } | null>(null);

  const runStep = async (step: "start" | "report" | "verify") => {
    if (!t) return;
    if (step === "verify" && !(await confirmAction({ title: `Verify ${t.title}?`, body: "The reported work will be accepted as verified.", confirmLabel: "Verify task" }))) return;
    setBusy(true);
    try {
      const res = await api.post(`/tasks/${t.id}/${step}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "Updated");
      void reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const addNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!t || (!noteText.trim() && !noteFile)) return;
    setBusy(true);
    try {
      let fileId: number | null = null;
      if (noteFile) {
        const prepared = await preparePhoto(noteFile);
        const uploaded = await filesApi.upload({
          entityType: "task" as FileEntityType,
          entityId: t.id,
          kind: "photo",
          file: prepared.file,
          thumb: prepared.thumb,
          caption: noteText.trim() || t.title,
        });
        fileId = uploaded.id;
      }
      await api.post(`/tasks/${t.id}/notes`, {
        note: noteText.trim() || null,
        ...(fileId ? { file_id: fileId } : {}),
      });
      cleanNote();
      setNoteText("");
      setNoteFile(null);
      toast.success(fileId ? "Evidence & note added" : "Note added");
      void reload();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const stepReq = async (reqId: number, step: "escalate" | "approve") => {
    setBusy(true);
    if (step === "approve" && !(await confirmAction({ title: `Approve work request ${reqId}?`, body: "This request will be approved for fulfilment.", confirmLabel: "Approve request" }))) { setBusy(false); return; }
    try {
      const res = await api.post(`/work-requests/${reqId}/${step}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "Updated");
      void reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const isWorker = t && myStaffId !== null && t.worker_staff_id === myStaffId;
  const isHelper = t && myStaffId !== null && (t.helpers ?? []).some((h) => h.staff_id === myStaffId);
  const isHeadOrSup = t && myStaffId !== null && (t.head_staff_id === myStaffId || t.worker_supervisor_id === myStaffId);
  const canEditOrCancel = !!t && (canManage || !!isHeadOrSup) && t.status !== "verified" && t.status !== "cancelled";
  const canStart = !!t && (isWorker || isHelper) && (t.status === "pending" || t.status === "returned");
  const canReport = !!t && isWorker && (t.status === "pending" || t.status === "in_progress" || t.status === "returned");
  const reviewerId = t ? (t.reviewer_staff_id ?? t.head_staff_id) : null;
  const canVerifyOrReturn = !!t && (isOwner || !isWorker) && t.status === "reported_done" && (canManage || (myStaffId !== null && reviewerId === myStaffId));
  const isOpen = !!t && t.status !== "verified" && t.status !== "cancelled";
  const next: NextStep | null = !t ? null
    : t.status === "verified" ? { title: "Checked and closed", detail: "Nothing more to do.", action: null, done: true }
      : t.status === "cancelled" ? { title: "This task is cancelled", detail: "Nothing more to do.", action: null, done: true }
        : t.status === "reported_done" ? { title: "Check the work", detail: canVerifyOrReturn ? "Verify it, or return it with a reason." : `It waits for ${t.reviewer_name ?? t.head_name ?? "the reviewer"}.`, action: canVerifyOrReturn ? "verify" : null }
          : canStart ? { title: t.status === "returned" ? "Start the correction" : "Start the task", detail: t.blocked ? "It is blocked by an open request." : "The others then see that it is being done.", action: "start" }
            : { title: `${t.worker_name ?? "The worker"} finishes the work`, detail: t.blocked ? "It is blocked by an open request." : "Then it is reported as done and checked.", action: canReport ? "report" : null };
  const refLink = (() => {
    if (!t?.ref_type || !t.ref_id) return null;
    const label = (t as TaskDetail & { ref_label?: string | null }).ref_label || `${t.ref_type.replace("_", " ")} #${t.ref_id}`;
    const url = taskRefUrl(t.ref_type, t.ref_id);
    return url ? <Link to={url} className="inline-flex items-center gap-1 text-primary hover:underline">{label}<ArrowUpRight className="h-3.5 w-3.5" /></Link> : label;
  })();

  return (
    <RecordDrawer
      open={taskId !== null}
      onOpenChange={(o) => { if (!o) void closeNote(); }}
      wide
      loading={loading}
      error={error}
      title={t ? `${t.task_no} · ${t.title}` : "Task"}
      icon={ClipboardCheck}
      subtitle={t?.parent ? (
        <Link to={`/teams/tasks/${t.parent.id}`} className="text-primary hover:underline">
          Subtask of {t.parent.task_no} ({t.parent.title})
        </Link>
      ) : undefined}
      facts={t ? [
        { icon: User, label: "Worker", value: t.worker_name ?? "—" },
        { icon: UserCheck, label: "Reviewer", value: t.reviewer_name ?? t.head_name ?? "—" },
        { icon: CalendarClock, label: "Due date", value: <span className={t.overdue ? "font-semibold text-destructive" : undefined}>{t.due_date ? formatDate(t.due_date) : "No deadline"}</span> },
        ...(t.department ? [{ icon: Building2, label: "Department", value: t.department[0].toUpperCase() + t.department.slice(1) }] : []),
      ] : undefined}
      figures={t ? [
        { label: "Helpers", value: qty(t.helpers.length), sub: t.helpers.length ? "with the worker" : "none" },
        { label: "Subtasks", value: qty(t.subtasks.length), sub: t.subtasks.length ? `${t.subtasks.filter((s) => s.status === "verified").length} finished` : "none" },
        { label: "Work requests", value: qty(t.requests.length), sub: `${t.requests.filter((r) => r.status === "pending" || r.status === "approved").length} open`, tone: t.blocked ? "warn" : "default" },
        { label: "Times returned", value: qty(t.returned_count), sub: t.returned_count ? "for correction" : "never", tone: t.returned_count ? "warn" : "default" },
      ] : undefined}
      next={next ? <NextStepBanner step={next} action={
        next.action === "verify" ? <Button disabled={busy} onClick={() => void runStep("verify")}><Check className="h-4 w-4" /> Verify</Button>
          : next.action === "report" ? <Button disabled={busy} onClick={() => void runStep("report")}><Send className="h-4 w-4" /> Report done</Button>
            : next.action === "start" ? <Button disabled={busy} onClick={() => void runStep("start")}><Play className="h-4 w-4" /> Start</Button> : undefined
      } /> : undefined}
      side={t ? <Panel title="Details">
        <Facts cols={2} items={[
          ["Head", t.head_name],
          ["Start date", t.start_date ? formatDate(t.start_date) : null],
          ["Linked to", refLink],
          ["Reported", t.reported_at ? formatDateTime(t.reported_at) : null],
          ["Verified", t.verified_by_name ? `${t.verified_by_name} (${formatDateTime(t.verified_at)})` : null],
          ["Helpers", t.helpers.length ? t.helpers.map((h) => h.name).join(", ") : null],
        ]} />
      </Panel> : undefined}
      badge={
        t ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <TaskStatusPill status={t.status} />
            <PriorityPill priority={t.priority} />
            {t.blocked && <Badge variant="destructive">Blocked</Badge>}
            {t.overdue && <StatusBadge value="overdue" />}
          </div>
        ) : undefined
      }
      actions={<>
{t && canReport && next?.action !== "report" && (<Button size="sm" variant="outline" disabled={busy} onClick={() => void runStep("report")}>
                <Send className="mr-1.5 h-3.5 w-3.5" /> Report done
              </Button>)}
{canVerifyOrReturn && (<Button data-keep="" size="sm" variant="outline" disabled={busy} onClick={() => setReturnOpen(true)}>
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Return
                </Button>)}
{(isOpen || canEditOrCancel) && <>{t ? (<>{isOpen && (<><Button size="sm" variant="outline" onClick={() => onRaiseRequest(t)}>
                  <HelpCircle className="mr-1.5 h-3.5 w-3.5" /> Raise request
                </Button>
{(canEditOrCancel || isWorker) && (<Button size="sm" variant="outline" onClick={() => onAddSubtask(t)}>
                    <GitBranch className="mr-1.5 h-3.5 w-3.5" /> Add subtask
                  </Button>)}</>)}
{canEditOrCancel && (<><Button size="sm" variant="outline" onClick={() => onEdit(t)}>
                  <Edit3 className="mr-1.5 h-3.5 w-3.5" /> Edit
                </Button>
<Button size="sm" variant="destructiveOutline" onClick={() => setCancelOpen(true)}>
                  <Ban className="mr-1.5 h-3.5 w-3.5" /> Cancel
                </Button></>)}</>) : null}</>}
</>}
    >
      {t && (
        <>
          {t.return_reason && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
              <p className="font-medium">Returned {t.returned_count} time{t.returned_count === 1 ? "" : "s"}:</p>
              <p>{t.return_reason}</p>
            </div>
          )}
          <Pipeline title="Task progress" label="Task progress" steps={pathSteps(["pending", "in_progress", "reported_done", "verified"], t.status, { labels: { pending: "To do", reported_done: "Reported done" } })} />
          {t.expected_result && <Panel title="Expected result"><p className="whitespace-pre-wrap text-sm">{t.expected_result}</p></Panel>}
          <DrawerSection
            title={`Subtasks (${t.subtasks.length})`}
            action={
              isOpen && (canEditOrCancel || isWorker) ? (
                <Button size="sm" variant="outline" onClick={() => onAddSubtask(t)}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> Subtask
                </Button>
              ) : undefined
            }
          >
            <MiniTable
              rows={t.subtasks}
              empty="No subtasks yet"
              columns={[
                {
                  label: "Subtask",
                  render: (st) => (
                    <Link to={`/teams/tasks/${st.id}`} className="text-left font-medium text-primary hover:underline">
                      {st.task_no} · {st.title}
                    </Link>
                  ),
                },
                { label: "Worker", render: (st) => st.worker_name ?? "—" },
                { label: "Due", render: (st) => (st.due_date ? formatDate(st.due_date) : "—") },
                { label: "Status", render: (st) => <TaskStatusPill status={st.status} /> },
              ]}
            />
          </DrawerSection>
          <DrawerSection
            title={`Work requests (${t.requests.length})`}
            action={
              isOpen ? (
                <Button size="sm" variant="outline" onClick={() => onRaiseRequest(t)}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> Raise request
                </Button>
              ) : undefined
            }
          >
            {!t.requests.length ? (
              <p className="text-sm text-muted-foreground">No requests raised on this task.</p>
            ) : (
              <div className="space-y-2">
                {t.requests.map((r) => {
                  const isRaiser = myStaffId !== null && r.raised_by_staff_id === myStaffId;
                  const isDecider = isOwner || (myStaffId !== null && r.decision_staff_id === myStaffId);
                  return (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">
                          <span className="mr-2 font-mono text-xs text-muted-foreground">{r.request_no}</span>
                          {r.title}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {r.type_label}
                          {r.with ? ` · With: ${r.with}` : ""}
                          {r.actions_taken ? ` · Resolution: ${r.actions_taken}` : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge value={r.status} />
                        {r.status === "pending" && !r.escalated && (isDecider || isRaiser) && (
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => void stepReq(r.id, "escalate")}>
                            Escalate
                          </Button>
                        )}
                        {r.status === "pending" && isDecider && (isOwner || !isRaiser) && (
                          <>
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => setReqAction({ row: r, mode: "decline" })}>
                              Decline
                            </Button>
                            <Button size="sm" disabled={busy} onClick={() => void stepReq(r.id, "approve")}>
                              Approve
                            </Button>
                          </>
                        )}
                        {r.status === "approved" && (isDecider || isRaiser || canManage) && (
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => setReqAction({ row: r, mode: "resolve" })}>
                            Resolve
                          </Button>
                        )}
                        {(r.status === "pending" || r.status === "approved") && (isRaiser || isOwner) && (
                          <Button size="sm" variant="destructiveOutline" disabled={busy} onClick={() => setReqAction({ row: r, mode: "cancel" })}>
                            Cancel
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </DrawerSection>
          <DrawerSection title={`Updates and notes (${t.updates.length})`}>
            <form onSubmit={(e) => void addNote(e)} className="space-y-2">
              <div className="flex items-start gap-2">
                <Textarea
                  rows={2}
                  aria-label="Progress update or note"
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder="e.g. Pattern checked and issued to unit"
                  disabled={busy}
                  className="min-h-[2.5rem] flex-1"
                />
                <div className="flex flex-col gap-1.5">
                  <label className={`${buttonVariants({ variant: "outline", size: "sm" })} cursor-pointer`}>
                    <Upload className="h-3.5 w-3.5" />
                    <span>{noteFile ? "Change photo" : "Attach photo"}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="sr-only"
                      disabled={busy}
                      onChange={(e) => { setNoteFile(e.target.files?.[0] ?? null); e.target.value = ""; }}
                    />
                  </label>
                  <Button type="submit" size="sm" variant="outline" disabled={busy || (!noteText.trim() && !noteFile)}>
                    <MessageSquarePlus className="mr-1.5 h-3.5 w-3.5" /> Add note
                  </Button>
                </div>
              </div>
              {noteFile && (
                <div className="flex items-center justify-between rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs">
                  <span className="truncate">Attached evidence: {noteFile.name}</span>
                  <Button type="button" size="sm" variant="destructiveOutline" className="h-7 px-2 text-xs" onClick={() => setNoteFile(null)}>Remove</Button>
                </div>
              )}
            </form>
            <div className="space-y-2">
              {t.updates.map((u) => (
                <div key={u.id} className="rounded-lg border px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                    <span className="font-medium text-foreground">{UPDATE_KIND_LABEL[u.kind] ?? u.kind}</span>
                    <span>
                      {u.user_name ?? (u.user_id === myUserId ? "You" : "System")} · {formatDateTime(u.created_at)}
                    </span>
                  </div>
                  {(u.old_value || u.new_value) && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {[u.old_value, u.new_value].filter(Boolean).map((v) => (/^[a-z_]+$/.test(String(v)) ? humanise(String(v)) : v)).join(" → ")}
                    </p>
                  )}
                  {u.note && <p className="mt-1 text-sm text-foreground">{u.note}</p>}
                  {u.file_id && <TaskEvidenceThumb fileId={u.file_id} />}
                </div>
              ))}
            </div>
          </DrawerSection>
        </>
      )}

      {t && returnOpen && (
        <ReasonDialog
          title={`Return ${t.task_no}`}
          submit="Return task"
          label="What needs to be corrected"
          onClose={() => setReturnOpen(false)}
          onSubmit={async (reason, idempotencyKey) => {
            await api.post(`/tasks/${t.id}/return`, { reason }, { idempotencyKey });
            toast.success("Returned for correction");
            setReturnOpen(false);
            void reload();
            onChanged();
          }}
        />
      )}

      {t && cancelOpen && (
        <ReasonDialog
          title={`Cancel ${t.task_no}`}
          submit="Cancel task"
          label="Reason for cancelling"
          onClose={() => setCancelOpen(false)}
          onSubmit={async (reason, idempotencyKey) => {
            await api.post(`/tasks/${t.id}/cancel`, { reason }, { idempotencyKey });
            toast.success("Cancelled");
            setCancelOpen(false);
            void reload();
            onChanged();
          }}
        />
      )}

      {reqAction && (
        <ReasonDialog
          title={reqAction.mode === "decline" ? `Decline ${reqAction.row.request_no}` : reqAction.mode === "resolve" ? `Resolve ${reqAction.row.request_no}` : `Cancel ${reqAction.row.request_no}`}
          submit={reqAction.mode === "decline" ? "Decline" : reqAction.mode === "resolve" ? "Resolve" : "Cancel"}
          destructive={reqAction.mode !== "resolve"}
          optional={reqAction.mode === "cancel"}
          label={reqAction.mode === "resolve" ? "Actions taken" : "Reason / note"}
          onClose={() => setReqAction(null)}
          onSubmit={async (text, idempotencyKey) => {
            const body = reqAction.mode === "resolve" ? { actions: text } : { note: text || undefined };
            await api.post(`/work-requests/${reqAction.row.id}/${reqAction.mode}`, body, { idempotencyKey });
            toast.success("Request updated");
            setReqAction(null);
            void reload();
            onChanged();
          }}
        />
      )}
    </RecordDrawer>
  );
}

// ── New / Edit Task Dialog ────────────────────────────────────────────────────

export interface TaskParentPrefill {
  id: number;
  task_no: string;
  title: string;
  department?: Department | null;
  head_staff_id?: number | null;
}

export function TaskFormDialog({
  open,
  onOpenChange,
  task,
  parentTask,
  staff,
  onSaved,
  onDirtyChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  task: TaskDetail | null;
  parentTask: TaskParentPrefill | null;
  staff: StaffOption[];
  onSaved: (saved: TaskRow) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { user, role } = useAuth();
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const myStaffId = staff.find((s) => s.user_id === user?.user_id)?.id ?? null;
  const [title, setTitle] = useState("");
  const [expectedResult, setExpectedResult] = useState("");
  const [workerId, setWorkerId] = useState<number | null>(null);
  const selfWorker = isOwner && myStaffId !== null && workerId === myStaffId;
  const [headId, setHeadId] = useState<number | null>(null);
  const [reviewerId, setReviewerId] = useState<number | null>(null);
  const [department, setDepartment] = useState("");
  const [helperIds, setHelperIds] = useState<number[]>([]);
  const [priority, setPriority] = useState<TaskPriority>("normal");
  const [startDate, setStartDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [recurrence, setRecurrence] = useState("none");
  const [refType, setRefType] = useState<string>("");
  const [refId, setRefId] = useState<string>("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const baseline = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setReason("");
    if (task) {
      const hIds = (task.helpers ?? []).map((h) => h.staff_id);
      const taskRec = (task as TaskDetail & { recurrence?: string }).recurrence ?? "none";
      setTitle(task.title);
      setExpectedResult(task.expected_result ?? "");
      setWorkerId(task.worker_staff_id);
      setHeadId(task.head_staff_id ?? null);
      setReviewerId(task.reviewer_staff_id ?? null);
      setDepartment(task.department ?? "");
      setHelperIds(hIds);
      setPriority(task.priority);
      setStartDate(task.start_date ?? "");
      setDueDate(task.due_date ?? "");
      setRecurrence(taskRec);
      setRefType(task.ref_type ?? "");
      setRefId(task.ref_id ? String(task.ref_id) : "");
      baseline.current = JSON.stringify({
        title: task.title,
        expectedResult: task.expected_result ?? "",
        workerId: task.worker_staff_id,
        headId: task.head_staff_id ?? null,
        reviewerId: task.reviewer_staff_id ?? null,
        department: task.department ?? "",
        helperIds: hIds,
        priority: task.priority,
        startDate: task.start_date ?? "",
        dueDate: task.due_date ?? "",
        recurrence: taskRec,
        refType: task.ref_type ?? "",
        refId: task.ref_id ? String(task.ref_id) : "",
        reason: "",
      });
    } else {
      const defStart = todayIso();
      const defHead = parentTask?.head_staff_id ?? null;
      const defDept = parentTask?.department ?? "";
      setTitle("");
      setExpectedResult("");
      setWorkerId(null);
      setHeadId(defHead);
      setReviewerId(null);
      setDepartment(defDept);
      setHelperIds([]);
      setPriority("normal");
      setStartDate(defStart);
      setDueDate("");
      setRecurrence("none");
      setRefType("");
      setRefId("");
      baseline.current = JSON.stringify({
        title: "",
        expectedResult: "",
        workerId: null,
        headId: defHead,
        reviewerId: null,
        department: defDept,
        helperIds: [],
        priority: "normal",
        startDate: defStart,
        dueDate: "",
        recurrence: "none",
        refType: "",
        refId: "",
        reason: "",
      });
    }
    onDirtyChange?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, task, parentTask]);

  useEffect(() => {
    if (!baseline.current) return;
    const now = JSON.stringify({ title, expectedResult, workerId, headId, reviewerId, department, helperIds, priority, startDate, dueDate, recurrence, refType, refId, reason });
    onDirtyChange?.(now !== baseline.current);
  }, [title, expectedResult, workerId, headId, reviewerId, department, helperIds, priority, startDate, dueDate, recurrence, refType, refId, reason, onDirtyChange]);

  const dueMoved = !!task && task.due_date !== null && dueDate !== (task.due_date ?? "");
  const workerChanged = !!task && (workerId ?? 0) !== task.worker_staff_id;
  const needsReason = dueMoved || workerChanged;

  const toggleHelper = (sid: number) => {
    setHelperIds((prev) => (prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid]));
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={task ? `Edit ${task.task_no}` : parentTask ? `New subtask under ${parentTask.task_no}` : "New task"}
      description={parentTask ? `Parent: ${parentTask.title}` : undefined}
      submitLabel={task ? "Save changes" : "Create task"}
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const body: Record<string, unknown> = {
          title: title.trim(),
          expected_result: expectedResult.trim() || null,
          worker_staff_id: workerId,
          head_staff_id: headId,
          reviewer_staff_id: reviewerId,
          department: department || null,
          priority,
          start_date: startDate || null,
          due_date: dueDate || null,
          recurrence: recurrence || "none",
          helper_ids: helperIds.filter((x) => x !== workerId),
          ref_type: refType || null,
          ref_id: refType && refId ? Number(refId) : null,
        };
        if (task) {
          body.version = task.version;
          if (needsReason) body.reason = reason.trim();
          const res = await api.put<TaskRow>(`/tasks/${task.id}`, body);
          toast.success(res.message || "Task saved");
          onSaved(res.data);
          return res;
        } else {
          if (parentTask) body.parent_task_id = parentTask.id;
          const res = await api.post<TaskRow>("/tasks", body, { idempotencyKey });
          toast.success(res.message || "Task created");
          onSaved(res.data);
          return res;
        }
      }}
    >
      <FieldGroup title="Task details" cols={1}>
        <Field label="Title" required error={errors.title}>
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Pack St. Mary's winter uniform dispatch" />
        </Field>
        <Field label="Expected result" error={errors.expected_result}>
          <Textarea rows={2} value={expectedResult} onChange={(e) => setExpectedResult(e.target.value)} placeholder="e.g. 120 sets packed, labelled and challan printed" />
        </Field>
      </FieldGroup>

      <FieldGroup title="Who does it" cols={3}>
        <Field label="Worker" required error={errors.worker_staff_id}>
          <StaffSelect
            value={workerId}
            department={department || null}
            onChange={(v) => {
              setWorkerId(v);
              if (v !== null) {
                setHelperIds((prev) => prev.filter((x) => x !== v));
                if (reviewerId === v && !(isOwner && myStaffId !== null && v === myStaffId)) setReviewerId(null);
              }
            }}
            placeholder="Choose worker…"
          />
        </Field>
        <Field label="Head" hint="Defaults to worker's supervisor" error={errors.head_staff_id}>
          <StaffSelect value={headId} department={department || null} onChange={setHeadId} placeholder="Auto from supervisor" />
        </Field>
        <Field
          label="Reviewer"
          hint={selfWorker ? "Defaults to head (owner may review own task)" : "Defaults to head; cannot be worker"}
          error={errors.reviewer_staff_id ?? (reviewerId !== null && reviewerId === workerId && !selfWorker ? "Reviewer cannot be the worker" : undefined)}
        >
          <StaffSelect value={reviewerId} department={department || null} excludeId={selfWorker ? null : workerId} onChange={setReviewerId} placeholder="Auto from head" />
        </Field>
        <Field className="sm:col-span-3" label="Helpers" hint="People who help the worker">
          <div className="grid max-h-36 grid-cols-2 gap-2 overflow-y-auto rounded-lg border p-2.5 sm:grid-cols-3">
            {staff
              .filter((s) => s.id !== workerId && (!department || s.department === department))
              .map((s) => {
                const checked = helperIds.includes(s.id);
                return (
                  <label key={s.id} className="flex cursor-pointer items-center gap-2 text-xs">
                    <Checkbox checked={checked} onCheckedChange={() => toggleHelper(s.id)} />
                    <span className="truncate" title={s.name}>{s.name}</span>
                  </label>
                );
              })}
          </div>
        </Field>
      </FieldGroup>

      <FieldGroup title="Dates and priority" cols={2}>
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
                if (!inDept(workerId)) setWorkerId(null);
                if (!inDept(headId)) setHeadId(null);
                if (!inDept(reviewerId)) setReviewerId(null);
                setHelperIds((prev) => prev.filter((id) => inDept(id)));
              }
            }}
            options={DEPARTMENTS.map((d) => ({ value: d.value, label: d.label }))}
            placeholder="Auto from worker"
          />
        </Field>
        <Field label="Priority" error={errors.priority}>
          <SegmentedControl
            value={priority}
            onChange={(v) => setPriority(v)}
            options={TASK_PRIORITIES}
          />
        </Field>
        <Field label="Start date" error={errors.start_date}>
          <DateInput value={startDate} presets={["today", "yesterday"]} onChange={setStartDate} />
        </Field>
        <Field label="Due date" error={errors.due_date}>
          <DateInput value={dueDate} presets={["today", "tomorrow", "+7", "+30"]} onChange={setDueDate} />
        </Field>
        {!parentTask && (
          <Field label="Repeats" hint="The next task is made when this one is verified" error={errors.recurrence} className="sm:col-span-2">
            <SegmentedControl ariaLabel="Repeats" value={recurrence} onChange={setRecurrence} options={RECURRENCE_OPTIONS} />
          </Field>
        )}
      </FieldGroup>

      {!parentTask && (
        <FieldGroup title="More details" cols={2} collapsible forceOpen={!!errors.ref_type || !!errors.ref_id || !!refType} summary="Link to a school, lead, order or other record">
          <Field label="Linked to" error={errors.ref_type}>
            <NativeSelect
              value={refType}
              onChange={(v) => {
                setRefType(v);
                setRefId("");
              }}
              options={TASK_REFS}
              placeholder="Not linked"
            />
          </Field>
          {refType && (
            <Field label={TASK_REFS.find((r) => r.value === (refType as TaskRefType))?.label ?? "Record"} required error={errors.ref_id}>
              <TaskRefPicker refType={refType as TaskRefType} value={refId} onChange={setRefId} />
            </Field>
          )}
        </FieldGroup>
      )}

      {needsReason && (
        <Field label="Reason for changing deadline or worker" required error={errors.reason}>
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Waiting for piping trim delivery" />
        </Field>
      )}
    </FormDialog>
  );
}

interface RefRow {
  id: number | string;
  name?: string | null;
  lead_no?: string | null;
  city?: string | null;
  phone?: string | null;
  so_no?: string | null;
  customer_name?: string | null;
  school_name?: string | null;
  status?: string | null;
  wo_no?: string | null;
  style_name?: string | null;
  unit_name?: string | null;
  kit_no?: string | null;
  custodian_name?: string | null;
  lead_name?: string | null;
  campaign_no?: string | null;
  meeting_no?: string | null;
  title?: string | null;
  held_on?: string | null;
}

interface RefSpec {
  perm?: PermissionRequirement;
  endpoint: string;
  serverSearch: boolean;
  placeholder: string;
  toOption: (row: RefRow) => ComboOption;
}

const REF_SPECS: Record<Exclude<TaskRefType, "school">, RefSpec> = {
  lead: {
    perm: "leads.view",
    endpoint: "/leads",
    serverSearch: true,
    placeholder: "Search lead…",
    toOption: (r) => ({ value: String(r.id), label: r.name ?? `#${r.id}`, hint: r.lead_no ?? undefined, meta: [r.city, r.phone].filter(Boolean).join(" · ") || undefined }),
  },
  order: {
    perm: "sales.view",
    endpoint: "/sales-orders",
    serverSearch: true,
    placeholder: "Search sales order…",
    toOption: (r) => ({ value: String(r.id), label: r.so_no ?? `#${r.id}`, hint: r.customer_name ?? undefined, meta: [r.school_name, r.status].filter(Boolean).join(" · ") || undefined }),
  },
  job_card: {
    perm: "production.view",
    endpoint: "/work-orders",
    serverSearch: true,
    placeholder: "Search work card…",
    toOption: (r) => ({ value: String(r.id), label: r.wo_no ?? `#${r.id}`, hint: r.style_name ?? undefined, meta: [r.unit_name, r.school_name].filter(Boolean).join(" · ") || undefined }),
  },
  sample_kit: {
    perm: "samples.view",
    endpoint: "/sample-kits",
    serverSearch: true,
    placeholder: "Search sample kit…",
    toOption: (r) => ({ value: String(r.id), label: r.kit_no ?? `#${r.id}`, hint: r.name ?? undefined, meta: [r.custodian_name, r.lead_name].filter(Boolean).join(" · ") || undefined }),
  },
  campaign: {
    perm: "campaigns.view",
    endpoint: "/campaigns",
    serverSearch: true,
    placeholder: "Search campaign…",
    toOption: (r) => ({ value: String(r.id), label: r.campaign_no ?? `#${r.id}`, hint: r.name ?? undefined, meta: r.status ?? undefined }),
  },
  meeting: {
    endpoint: "/meetings",
    serverSearch: false,
    placeholder: "Choose meeting…",
    toOption: (r) => ({ value: String(r.id), label: [r.meeting_no, r.title].filter(Boolean).join(" · ") || `#${r.id}`, hint: r.held_on ?? undefined }),
  },
};

function TaskRefPicker({ refType, value, onChange }: { refType: TaskRefType; value: string; onChange: (v: string) => void }) {
  const { can } = useAuth();
  const [picked, setPicked] = useState<ComboOption | null>(null);

  const spec = refType === "school" ? null : REF_SPECS[refType];
  const allowed = !spec || !spec.perm || can(spec.perm);
  const { rows: options, loading, search, loadMore, hasMore, total } = useAsyncOptions<ComboOption>(
    async (search, page) => {
      if (!spec || !allowed) return { rows: [], total: 0 };
      const result = await pickerPage<RefRow>(spec.endpoint, { search }, page);
      return { ...result, rows: result.rows.map(spec.toOption) };
    }, [refType, allowed],
  );

  useEffect(() => {
    setPicked(null);
  }, [refType]);

  useEffect(() => {
    if (!spec || !allowed || !value) return;
    if (options.some((o) => o.value === value) || picked?.value === value) return;
    let live = true;
    api
      .get<RefRow>(`${spec.endpoint}/${value}`)
      .then((r) => {
        if (live && r.data) setPicked(spec.toOption(r.data));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [spec, allowed, value, options, picked?.value]);

  if (refType === "school") {
    return (
      <SchoolSelect
        value={value ? Number(value) : null}
        onChange={(id) => onChange(id ? String(id) : "")}
        placeholder="Choose school…"
      />
    );
  }

  if (!allowed || !spec) {
    return <Input className="max-w-[10rem]" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))} placeholder="e.g. 42" />;
  }

  const selectedOption = picked?.value === value ? picked : value ? { value, label: `#${value}` } : null;

  return (
    <RecordCombobox
      value={value}
      options={options}
      onSearch={search}
      onLoadMore={loadMore}
      hasMore={hasMore}
      total={total}
      loading={loading}
      selectedOption={selectedOption}
      placeholder={spec.placeholder}
      onChange={(v) => {
        setPicked(options.find((o) => o.value === v) ?? null);
        onChange(v);
      }}
    />
  );
}

// ── Raise Work Request Dialog ─────────────────────────────────────────────────

export function WorkRequestDialog({
  open = true,
  onOpenChange,
  taskId,
  taskLabel,
  onSaved,
  onDirtyChange,
  initial,
}: {
  open?: boolean;
  onOpenChange: (o: boolean) => void;
  taskId: number | null;
  taskLabel: string | null;
  onSaved: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  initial?: Record<string, any>;
}) {
  const [type, setType] = useState<RequestType>(initial?.type ?? "material");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [impact, setImpact] = useState(initial?.impact ?? "");
  const [requiredBy, setRequiredBy] = useState(initial?.required_by ?? "");
  const [jobCardNo, setJobCardNo] = useState(initial?.job_card_no ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open || initial) return;
    setType("material");
    setTitle("");
    setReason("");
    setImpact("");
    setRequiredBy("");
    setJobCardNo("");
    setErrors({});
  }, [open, initial]);

  useEffect(() => {
    onDirtyChange?.(type !== "material" || title !== "" || reason !== "" || impact !== "" || requiredBy !== "" || jobCardNo !== "");
  }, [type, title, reason, impact, requiredBy, jobCardNo, onDirtyChange]);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={initial ? `Edit ${initial.request_no}` : "Raise a work request"}
      description={taskLabel ? `Linked task: ${taskLabel} (will stay blocked until resolved)` : "Sent to your supervisor / head first, or directly to the Owner."}
      submitLabel={initial ? "Save changes" : "Send request"}
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
            type,
            title: title.trim(),
            reason: reason.trim() || null,
            impact: impact.trim() || null,
            task_id: taskId ?? null,
            job_card_no: jobCardNo.trim() || null,
            required_by: requiredBy || null,
            updated_at: initial?.updated_at,
          };
        const res = initial ? await api.put<WorkRequestRow>(`/work-requests/${initial.id}`, body, { idempotencyKey }) : await api.post<WorkRequestRow>("/work-requests", body, { idempotencyKey });
        toast.success(res.message || "Request sent");
        onSaved();
        return res;
      }}
    >
      <FieldGroup title="What you need" cols={2}>
        <Field label="Kind of request" required error={errors.type} className="sm:col-span-2">
          <ChoiceChips value={type} onChange={(v) => setType((v || "material") as RequestType)} options={REQUEST_TYPES} />
        </Field>
        <Field label="What is needed" required error={errors.title} className="sm:col-span-2">
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Need 200 m navy suiting fabric" />
        </Field>
        <Field label="Needed by" error={errors.required_by}>
          <DateInput value={requiredBy} presets={["today", "tomorrow", "+7"]} onChange={setRequiredBy} />
        </Field>
        <Field label="Reason" error={errors.reason} className="sm:col-span-2">
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Main store roll finished mid-cut" />
        </Field>
      </FieldGroup>
      <FieldGroup title="More details" cols={2} collapsible forceOpen={!!errors.impact || !!errors.job_card_no} summary={[impact, jobCardNo].filter(Boolean).join(" · ") || "What happens if it is late, work card no."}>
        <Field label="What happens if it is late" error={errors.impact}>
          <Input value={impact} onChange={(e) => setImpact(e.target.value)} placeholder="e.g. Dispatch delayed by 1 day" />
        </Field>
        <Field label="Work card no." error={errors.job_card_no}>
          <Input className="max-w-xs" value={jobCardNo} onChange={(e) => setJobCardNo(e.target.value)} placeholder="e.g. WO-00123" />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}
