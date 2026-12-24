import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCheck,
  GitBranch,
  HelpCircle,
  ListChecks,
  MessageSquarePlus,
  Play,
  RotateCcw,
  Upload,
  UserCheck,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ChoiceChips, DateInput } from "@/components/forms";
import {
  Avatar, BigButton, Block, Chips, Empty, HeroAvatar, HeroBar, List, Loading, Pill, Row, type Tone,
} from "@/components/mobile/Mobile";
import { RecordCombobox } from "@/components/RecordCombobox";
import { Field } from "@/components/raymond/Field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { filesApi, preparePhoto } from "@/lib/api/files";
import { StaffPhotoThumb } from "./StaffPhotoThumb";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { FileEntityType } from "@/types/common";
import {
  KIND_LABEL,
  REQUEST_TYPES,
  type MyWorkData,
  type RequestType,
  type RunItem,
  type RunRow,
  type StaffOption,
  type TaskDetail,
  type TaskRow,
  type TodayData,
  type WorkRequestRow,
} from "./shared";

type ViewMode = "mine" | "verify";

const RUN_TONE: Record<string, Tone> = {
  pending: "warning",
  in_progress: "sky",
  done: "sky",
  verified: "success",
  returned: "warning",
  missed: "danger",
};

const TASK_TONE: Record<string, Tone> = {
  pending: "warning",
  in_progress: "sky",
  reported_done: "sky",
  verified: "success",
  returned: "warning",
  cancelled: "muted",
};

const isRunOpen = (status: string) => status === "pending" || status === "in_progress" || status === "returned";

function parseHelperIds(raw?: string | null): number[] {
  return (raw ?? "")
    .split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function itemPeopleNote(item: RunItem, staffMap: Map<number, string>): string | null {
  const helperNames = parseHelperIds(item.helper_staff_ids).map((id) => staffMap.get(id) ?? `#${id}`);
  if (!item.done_by_name && helperNames.length === 0) return null;
  return [
    item.done_by_name ? `Done by ${item.done_by_name}` : null,
    helperNames.length > 0 ? `Helpers: ${helperNames.join(", ")}` : null,
  ].filter(Boolean).join(" · ");
}

/** Staff phone app — Tasks tab: big tap-to-tick checklists with photo proof & helpers, assigned tasks with subtasks & work requests, and in-app supervisor review. */
export default function StaffTasks() {
  const { user, can } = useAuth();
  const canChecklists = can(["checklists.do", "checklists.verify", "checklists.manage"]);
  const canVerify = can(["checklists.verify", "checklists.manage"]);
  const canTasks = can(["tasks.do", "tasks.manage", "checklists.do"]);
  const [params, setParams] = useSearchParams();

  const { data, loading, reload } = useFetch<TodayData>(canChecklists ? "/checklists/today" : null);
  const myWork = useFetch<MyWorkData>(canTasks ? "/my-work" : null, canTasks && canChecklists ? { no_ensure: 1 } : undefined);
  const people = useFetch<StaffOption[]>("/tasks/people");

  const [busyItem, setBusyItem] = useState<number | null>(null);
  const [busyDoneRun, setBusyDoneRun] = useState<number | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<number | null>(null);
  const [inspectRunId, setInspectRunId] = useState<number | null>(null);
  const [sendBackRun, setSendBackRun] = useState<RunRow | null>(null);
  const [tickTarget, setTickTarget] = useState<{ run: RunRow; item: RunItem } | null>(null);
  const [reportTask, setReportTask] = useState<TaskRow | null>(null);
  const [detailTaskId, setDetailTaskId] = useState<number | null>(null);
  const [requestForTask, setRequestForTask] = useState<{ id: number | null; label?: string } | null>(null);

  const runRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const focusRunId = Number(params.get("run")) || null;

  const peopleList = people.data ?? [];
  const staffMap = new Map(peopleList.map((p) => [p.id, p.name]));

  const runs = data?.mine ?? [];
  const myTasks = myWork.data?.tasks ?? [];
  const toCheck = myWork.data?.to_check ?? [];
  const toDecide = myWork.data?.to_decide ?? [];
  const myStaffId = myWork.data?.me?.id ?? null;
  const canActOnTasks = can(["tasks.do", "tasks.manage"]);
  const reviewCount = toCheck.length + toDecide.length;
  const verifyTabCount = (data?.to_verify.length ?? 0) + reviewCount;
  const showVerifyTab = canVerify || reviewCount > 0;

  const rawTab = params.get("tab");
  const defaultTab: ViewMode = rawTab === "verify" && showVerifyTab
    ? "verify"
    : (!focusRunId && runs.length === 0 && myTasks.length === 0 && showVerifyTab && verifyTabCount > 0 ? "verify" : "mine");

  useEffect(() => {
    if (!focusRunId || defaultTab !== "mine") return;
    const node = runRefs.current[focusRunId];
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [focusRunId, defaultTab, runs.length]);

  const setView = (v: ViewMode) => {
    setParams(v === "mine" ? {} : { tab: v }, { replace: true });
  };

  const reloadAll = async () => {
    await Promise.all([
      canChecklists ? reload() : Promise.resolve(),
      canTasks ? myWork.reload() : Promise.resolve(),
    ]);
  };

  const toggleItem = async (run: RunRow, item: RunItem) => {
    if (!isRunOpen(run.status) || busyItem !== null) return;
    if (!item.done && item.needs_photo && !item.file_id) {
      setTickTarget({ run, item });
      return;
    }
    setBusyItem(item.id);
    try {
      await api.post(`/checklists/runs/${run.id}/tick`, { item_id: item.id, done: !item.done });
      await reloadAll();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyItem(null);
    }
  };

  const markRunDone = async (run: RunRow) => {
    setBusyDoneRun(run.id);
    try {
      const r = await api.post(`/checklists/runs/${run.id}/done`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message || "Marked done — waiting for your supervisor");
      await reloadAll();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyDoneRun(null);
    }
  };

  const startTask = async (task: TaskRow) => {
    setBusyTaskId(task.id);
    try {
      const r = await api.post(`/tasks/${task.id}/start`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message || "Task started");
      await reloadAll();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyTaskId(null);
    }
  };

  const isLoading = (canChecklists && loading && !data) || (canTasks && myWork.loading && !myWork.data);

  return (
    <div className="space-y-4">
      <HeroBar eyebrow="Daily checklists & work" title="Tasks" place={data?.me?.location_name ?? user?.name}
        right={<HeroAvatar name={user?.name} to="/staff-app/me" />} />

      {showVerifyTab && (
        <Chips<ViewMode> value={defaultTab} onChange={setView}
          options={[
            { value: "mine", label: "My tasks", count: runs.length + myTasks.length },
            { value: "verify", label: "To verify", count: verifyTabCount },
          ]} />
      )}

      {isLoading ? (
        <Loading />
      ) : defaultTab === "verify" && showVerifyTab ? (
        <VerifySection
          runs={data?.to_verify ?? []}
          toCheck={toCheck}
          toDecide={toDecide}
          inspectRunId={inspectRunId}
          setInspectRunId={setInspectRunId}
          staffMap={staffMap}
          onSendBack={(r) => setSendBackRun(r)}
          onChanged={() => { setInspectRunId(null); void reloadAll(); }}
        />
      ) : runs.length === 0 && myTasks.length === 0 ? (
        <div className="space-y-3">
          <Empty icon={ClipboardCheck} text="No checklists or tasks are assigned to you right now." />
          {canActOnTasks && (
            <BigButton variant="outline" onClick={() => setRequestForTask({ id: null })}>
              <HelpCircle className="h-5 w-5" /> Raise work request
            </BigButton>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {runs.map((run) => {
            const items = run.items ?? [];
            const allTicked = items.length > 0 && items.every((i) => i.done);
            const runOpen = isRunOpen(run.status);
            const isFocused = focusRunId === run.id;
            return (
              <div
                key={run.id}
                ref={(el) => { runRefs.current[run.id] = el; }}
                data-focused-run={isFocused ? "true" : undefined}
                className={cn(isFocused && "rounded-2xl ring-2 ring-primary ring-offset-2")}
              >
                <Block
                  title={`${run.template_name} · ${KIND_LABEL[run.kind]}${run.due_time ? ` · by ${run.due_time}` : ""}`}
                  icon={ClipboardCheck}
                  right={<span className="flex gap-1">{run.late && <Pill tone="danger">Late</Pill>}<Pill tone={RUN_TONE[run.status] ?? "muted"}>{statusLabel(run.status)}</Pill></span>}>
                  {runOpen && run.verify_note && (
                    <div className="mx-4 mt-2 flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div>
                        <p className="font-semibold">Sent back by supervisor</p>
                        <p>{run.verify_note}</p>
                      </div>
                    </div>
                  )}

                  <div className="mt-2 divide-y">
                    {items.map((item) => {
                      const disabled = !runOpen || busyItem === item.id;
                      const isCarried = Boolean(item.carried_from_item_id || item.carry_reason);
                      const peopleText = item.done ? itemPeopleNote(item, staffMap) : null;
                      return (
                        <div key={item.id} className="flex items-stretch">
                          <button type="button" disabled={disabled}
                            title={!runOpen ? "Checklist run is already completed" : busyItem === item.id ? "Saving…" : undefined}
                            onClick={() => void toggleItem(run, item)}
                            className={cn(
                              "flex min-h-[3.75rem] flex-1 items-start gap-3.5 px-4 py-3 text-left transition-colors active:bg-muted/70",
                              disabled ? "cursor-not-allowed opacity-65" : "cursor-pointer hover:bg-muted/40",
                            )}>
                            <span className={cn(
                              "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                              item.done
                                ? "border-success bg-success text-success-foreground"
                                : "border-muted-foreground/40 bg-background",
                            )}>
                              {item.done && <Check className="h-4 w-4 stroke-[3]" />}
                            </span>
                            <span className="min-w-0 flex-1 space-y-1">
                              <span className="flex flex-wrap items-center gap-1.5">
                                <span className={cn("text-base leading-snug", item.done && "line-through text-muted-foreground")}>
                                  {item.task}
                                </span>
                                {item.needs_photo && <Pill tone="warning">Photo required</Pill>}
                                {isCarried && <Pill tone="warning">Carried</Pill>}
                              </span>
                              {isCarried && item.carry_reason && (
                                <span className="block text-xs text-warning">{item.carry_reason}</span>
                              )}
                              {peopleText && (
                                <span className="block text-xs text-muted-foreground">{peopleText}</span>
                              )}
                              {item.note && (
                                <span className="block text-xs text-muted-foreground">{item.note}</span>
                              )}
                              {item.file_id && (
                                <span className="block">
                                  <StaffPhotoThumb fileId={item.file_id} />
                                </span>
                              )}
                            </span>
                            {item.done_at && (
                              <span className="mt-0.5 shrink-0 text-xs tabular-nums text-muted-foreground">{formatTime(item.done_at)}</span>
                            )}
                          </button>
                          {runOpen && (
                            <button type="button"
                              disabled={busyItem === item.id}
                              onClick={() => setTickTarget({ run, item })}
                              aria-label={`Set photo, note, who did ${item.task} and helpers`}
                              title={item.needs_photo ? "Upload photo & mark done" : "Done by, helpers & photo"}
                              className="flex min-w-[3rem] shrink-0 items-center justify-center border-l px-2 text-muted-foreground active:bg-muted/70">
                              {item.needs_photo ? <Camera className="h-5 w-5 text-primary" /> : <Users className="h-5 w-5" />}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {runOpen && (
                    <div className="border-t p-4">
                      <BigButton
                        onClick={() => void markRunDone(run)}
                        busy={busyDoneRun === run.id}
                        disabled={!allTicked}>
                        <CheckCircle2 className="h-5 w-5" />
                        {allTicked ? "Mark checklist done" : `Tick all tasks (${run.done_count}/${run.total_count})`}
                      </BigButton>
                    </div>
                  )}
                </Block>
              </div>
            );
          })}

          {myTasks.length > 0 && (
            <div className="space-y-3">
              <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                My assigned tasks ({myTasks.length})
              </p>
              {myTasks.map((t) => {
                const isWorker = myStaffId !== null && t.worker_staff_id === myStaffId;
                const actionable = canActOnTasks && (t.status === "pending" || t.status === "in_progress" || t.status === "returned");
                const canStart = actionable && (t.status === "pending" || t.status === "returned");
                const canReport = actionable && isWorker && !t.blocked;
                return (
                  <Block key={t.id}
                    title={t.title}
                    icon={ListChecks}
                    right={<Pill tone={TASK_TONE[t.status] ?? "muted"}>{statusLabel(t.status)}</Pill>}>
                    <div className="space-y-2.5 px-4 pb-4 pt-2 text-sm">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-mono text-muted-foreground">{t.task_no}</span>
                        {myStaffId !== null && !isWorker && <Pill tone="muted">Helping</Pill>}
                        {(t.priority === "urgent" || t.priority === "high") && (
                          <Pill tone={t.priority === "urgent" ? "danger" : "warning"}>{t.priority}</Pill>
                        )}
                        {t.overdue && <Pill tone="danger">Overdue</Pill>}
                        {t.blocked && <Pill tone="danger">Blocked</Pill>}
                        {t.due_date && <span className="text-muted-foreground">Due {formatDate(t.due_date)}</span>}
                        {(t.subtask_count ?? 0) > 0 && (
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <GitBranch className="h-3.5 w-3.5" /> {t.subtasks_done ?? 0}/{t.subtask_count} subtasks
                          </span>
                        )}
                      </div>
                      {t.expected_result && <p className="text-muted-foreground">{t.expected_result}</p>}
                      {t.helper_names && <p className="text-xs text-muted-foreground">Helpers: {t.helper_names}</p>}
                      {t.status === "returned" && t.return_reason && (
                        <div className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-warning">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <p className="font-semibold">Sent back</p>
                            <p>{t.return_reason}</p>
                          </div>
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        {canStart && (
                          <BigButton variant="outline" busy={busyTaskId === t.id} onClick={() => void startTask(t)}>
                            <Play className="h-4 w-4" /> Start
                          </BigButton>
                        )}
                        {canReport && (
                          <BigButton onClick={() => setReportTask(t)}>
                            <CheckCircle2 className="h-4 w-4" /> Report done
                          </BigButton>
                        )}
                        <BigButton variant="outline" onClick={() => setDetailTaskId(t.id)}>
                          <MessageSquarePlus className="h-4 w-4" /> Details & subtasks
                        </BigButton>
                        {canActOnTasks && (
                          <BigButton variant="outline" onClick={() => setRequestForTask({ id: t.id, label: `${t.task_no} · ${t.title}` })}>
                            <HelpCircle className="h-4 w-4" /> Raise request
                          </BigButton>
                        )}
                      </div>
                    </div>
                  </Block>
                );
              })}
            </div>
          )}

          {canActOnTasks && (
            <div className="pt-1">
              <BigButton variant="outline" onClick={() => setRequestForTask({ id: null })}>
                <HelpCircle className="h-5 w-5" /> Raise work request
              </BigButton>
            </div>
          )}
        </div>
      )}

      {tickTarget && (
        <TickPeopleSheet
          run={tickTarget.run}
          item={tickTarget.item}
          defaultStaffId={data?.me?.id ?? tickTarget.run.staff_id}
          people={peopleList}
          onClose={() => setTickTarget(null)}
          onDone={() => { setTickTarget(null); void reloadAll(); }}
        />
      )}

      {reportTask && (
        <ReportTaskSheet
          task={reportTask}
          onClose={() => setReportTask(null)}
          onDone={() => { setReportTask(null); void reloadAll(); }}
        />
      )}

      {detailTaskId !== null && (
        <MobileTaskDetailSheet
          taskId={detailTaskId}
          myStaffId={myStaffId}
          canActOnTasks={canActOnTasks}
          onClose={() => setDetailTaskId(null)}
          onRaiseRequest={(t) => { setDetailTaskId(null); setRequestForTask({ id: t.id, label: `${t.task_no} · ${t.title}` }); }}
          onChanged={() => void reloadAll()}
        />
      )}

      {requestForTask && (
        <MobileWorkRequestSheet
          taskId={requestForTask.id}
          taskLabel={requestForTask.label}
          onClose={() => setRequestForTask(null)}
          onCreated={() => { setRequestForTask(null); void reloadAll(); }}
        />
      )}

      {sendBackRun && (
        <SendBackSheet
          run={sendBackRun}
          onClose={() => setSendBackRun(null)}
          onDone={() => { setSendBackRun(null); setInspectRunId(null); void reloadAll(); }}
        />
      )}
    </div>
  );
}

function TickPeopleSheet({
  run, item, defaultStaffId, people, onClose, onDone,
}: {
  run: RunRow;
  item: RunItem;
  defaultStaffId: number;
  people: StaffOption[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [doneBy, setDoneBy] = useState(String(item.done_by_staff_id ?? defaultStaffId));
  const [helpers, setHelpers] = useState<string[]>(() => parseHelperIds(item.helper_staff_ids).map(String));
  const [note, setNote] = useState(item.note ?? "");
  const [fileId, setFileId] = useState<number | null>(item.file_id ?? null);
  const [uploading, setUploading] = useState(false);

  const onPickPhoto = async (file: File) => {
    setUploading(true);
    try {
      const prepared = await preparePhoto(file);
      const uploaded = await filesApi.upload({
        entityType: "checklist_run" as FileEntityType,
        entityId: run.id,
        kind: "photo",
        file: prepared.file,
        thumb: prepared.thumb,
        caption: item.task,
      });
      setFileId(uploaded.id);
      toast.success("Photo uploaded");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setUploading(false);
    }
  };

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title="Mark item done"
      description={item.task}
      submitLabel="Save & mark done" size="sm"
      onSubmit={async () => {
        if (item.needs_photo && !fileId) {
          throw new Error("Please upload a proof photo before marking this item done.");
        }
        const doneById = doneBy ? Number(doneBy) : null;
        const r = await api.post(`/checklists/runs/${run.id}/tick`, {
          item_id: item.id,
          done: true,
          done_by_staff_id: doneById,
          helper_ids: helpers.map(Number).filter((id) => id > 0 && id !== doneById),
          note: note.trim() || null,
          ...(fileId ? { file_id: fileId } : {}),
        });
        onDone();
        return r;
      }}>
      <Field label="Proof photo" required={item.needs_photo} hint={item.needs_photo ? "Required for this task" : "Optional evidence photo"}>
        <div className="space-y-2">
          <label className={`${buttonVariants({ variant: "outline", size: "sm" })} cursor-pointer`}>
            <Camera className="h-4 w-4" />
            <span>{uploading ? "Uploading…" : fileId ? "Replace photo" : "Take / upload photo"}</span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              disabled={uploading}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void onPickPhoto(f); e.target.value = ""; }}
            />
          </label>
          {fileId && <StaffPhotoThumb fileId={fileId} />}
        </div>
      </Field>
      <Field label="Done by">
        <RecordCombobox
          value={doneBy}
          onChange={setDoneBy}
          placeholder="Run owner"
          searchPlaceholder="Search staff…"
          options={[{ value: "", label: "Run owner" }, ...people.map((p) => ({ value: String(p.id), label: p.name }))]}
        />
      </Field>
      <Field label="Helpers">
        <ChoiceChips multiple value={helpers} onChange={(v) => setHelpers(v as string[])}
          options={people.filter((p) => String(p.id) !== doneBy).map((p) => ({ value: String(p.id), label: p.name }))} />
      </Field>
      <Field label="Note">
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Replaced bulb in fitting room" />
      </Field>
    </FormDialog>
  );
}

function ReportTaskSheet({ task, onClose, onDone }: { task: TaskRow; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title={`Report done — ${task.task_no}`}
      description={task.title}
      submitLabel="Report done" size="sm"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/tasks/${task.id}/report`, { note: note.trim() || null }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <Field label="Completion note">
        <Textarea autoFocus rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Display arranged, 12 stands restocked" />
      </Field>
    </FormDialog>
  );
}

function MobileTaskDetailSheet({
  taskId,
  myStaffId,
  canActOnTasks,
  onClose,
  onRaiseRequest,
  onChanged,
}: {
  taskId: number;
  myStaffId: number | null;
  canActOnTasks: boolean;
  onClose: () => void;
  onRaiseRequest: (t: TaskDetail) => void;
  onChanged: () => void;
}) {
  const { data: t, loading, error, reload } = useRecord<TaskDetail>("/tasks", taskId);
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const addUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!t || (!note.trim() && !file)) return;
    setBusy(true);
    try {
      let fileId: number | null = null;
      if (file) {
        const prepared = await preparePhoto(file);
        const uploaded = await filesApi.upload({
          entityType: "task" as FileEntityType,
          entityId: t.id,
          kind: "photo",
          file: prepared.file,
          thumb: prepared.thumb,
          caption: note.trim() || t.title,
        });
        fileId = uploaded.id;
      }
      await api.post(`/tasks/${t.id}/notes`, {
        note: note.trim() || null,
        ...(fileId ? { file_id: fileId } : {}),
      });
      setNote("");
      setFile(null);
      toast.success(fileId ? "Evidence photo & note added" : "Note added");
      void reload();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const stepSubtask = async (subId: number, step: "start" | "report") => {
    setBusy(true);
    try {
      const r = await api.post(`/tasks/${subId}/${step}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message || "Subtask updated");
      void reload();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t ? `${t.task_no} · ${t.title}` : "Task details"}</DialogTitle>
          {t && (
            <DialogDescription>
              {t.due_date ? `Due ${formatDate(t.due_date)}` : "No due date"} · {statusLabel(t.status)}
            </DialogDescription>
          )}
        </DialogHeader>
        {loading && !t ? (
          <Loading />
        ) : error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : t ? (
          <div className="space-y-4 text-sm">
            {t.expected_result && (
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="text-xs font-medium text-muted-foreground">Expected result</p>
                <p className="mt-1 whitespace-pre-wrap">{t.expected_result}</p>
              </div>
            )}

            {t.subtasks.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Subtasks ({t.subtasks.length})
                </p>
                <div className="divide-y rounded-lg border">
                  {t.subtasks.map((st) => {
                    const isSubWorker = myStaffId !== null && st.worker_staff_id === myStaffId;
                    const subOpen = st.status === "pending" || st.status === "in_progress" || st.status === "returned";
                    return (
                      <div key={st.id} className="space-y-2 p-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium">{st.title}</p>
                            <p className="text-xs text-muted-foreground">
                              {st.task_no}{st.worker_name ? ` · ${st.worker_name}` : ""}
                            </p>
                          </div>
                          <Pill tone={TASK_TONE[st.status] ?? "muted"}>{statusLabel(st.status)}</Pill>
                        </div>
                        {canActOnTasks && subOpen && (
                          <div className="flex flex-wrap gap-2">
                            {(st.status === "pending" || st.status === "returned") && (
                              <Button size="sm" variant="outline" disabled={busy} onClick={() => void stepSubtask(st.id, "start")}>
                                <Play className="h-3.5 w-3.5" /> Start
                              </Button>
                            )}
                            {isSubWorker && (
                              <Button size="sm" disabled={busy} onClick={() => void stepSubtask(st.id, "report")}>
                                <CheckCircle2 className="h-3.5 w-3.5" /> Report done
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Add note or photo
              </p>
              <form onSubmit={(e) => void addUpdate(e)} className="space-y-2">
                <Textarea
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Write an update…"
                  disabled={busy}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className={`${buttonVariants({ variant: "outline", size: "sm" })} cursor-pointer`}>
                    <Upload className="h-3.5 w-3.5" />
                    <span>{file ? file.name : "Attach photo"}</span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="sr-only"
                      disabled={busy}
                      onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ""; }}
                    />
                  </label>
                  <Button type="submit" size="sm" disabled={busy || (!note.trim() && !file)}>
                    <MessageSquarePlus className="h-3.5 w-3.5" /> Post update
                  </Button>
                </div>
              </form>
            </div>

            {t.updates.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Updates ({t.updates.length})
                </p>
                <div className="space-y-2">
                  {t.updates.map((u) => (
                    <div key={u.id} className="rounded-lg border px-3 py-2 text-xs">
                      <div className="flex items-center justify-between gap-2 text-muted-foreground">
                        <span className="font-medium text-foreground">{u.user_name ?? "System"}</span>
                        <span>{formatDateTime(u.created_at)}</span>
                      </div>
                      {u.note && <p className="mt-1 text-sm text-foreground">{u.note}</p>}
                      {u.file_id && <StaffPhotoThumb fileId={u.file_id} label="Evidence photo" />}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {canActOnTasks && t.status !== "verified" && t.status !== "cancelled" && (
              <Button variant="outline" className="w-full" onClick={() => onRaiseRequest(t)}>
                <HelpCircle className="h-4 w-4" /> Raise work request for this task
              </Button>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function MobileWorkRequestSheet({
  taskId,
  taskLabel,
  onClose,
  onCreated,
}: {
  taskId: number | null;
  taskLabel?: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [type, setType] = useState<RequestType>("material");
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [impact, setImpact] = useState("");
  const [requiredBy, setRequiredBy] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title="Raise work request"
      description={taskLabel ? `Linked to ${taskLabel}` : "Ask your supervisor or owner for manpower, material, equipment or permission."}
      submitLabel="Submit request"
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.post("/work-requests", {
          type,
          title: title.trim(),
          reason: reason.trim() || null,
          impact: impact.trim() || null,
          required_by: requiredBy || null,
          ...(taskId ? { task_id: taskId } : {}),
        }, { idempotencyKey });
        onCreated();
        return res;
      }}
    >
      <Field label="Request type" required error={errors.type}>
        <ChoiceChips ariaLabel="Request type" value={type} onChange={(v) => setType(v as RequestType)} options={REQUEST_TYPES} />
      </Field>
      <Field label="What is needed" required error={errors.title}>
        <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Need 2 rolls of navy piping trim" />
      </Field>
      <Field label="Reason" error={errors.reason}>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this needed?" />
      </Field>
      <Field label="Impact if delayed" error={errors.impact}>
        <Input value={impact} onChange={(e) => setImpact(e.target.value)} placeholder="e.g. Blocks blazer stitching" />
      </Field>
      <Field label="Needed by" error={errors.required_by}>
        <DateInput value={requiredBy} presets={["today", "tomorrow", "+7"]} onChange={setRequiredBy} />
      </Field>
    </FormDialog>
  );
}

function VerifySection({
  runs,
  toCheck,
  toDecide,
  inspectRunId,
  setInspectRunId,
  staffMap,
  onSendBack,
  onChanged,
}: {
  runs: RunRow[];
  toCheck: TaskRow[];
  toDecide: WorkRequestRow[];
  inspectRunId: number | null;
  setInspectRunId: (id: number | null) => void;
  staffMap: Map<number, string>;
  onSendBack: (run: RunRow) => void;
  onChanged: () => void;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [returnTask, setReturnTask] = useState<TaskRow | null>(null);
  const [declineReq, setDeclineReq] = useState<WorkRequestRow | null>(null);
  const full = useFetch<RunRow>(inspectRunId ? `/checklists/runs/${inspectRunId}` : null);

  const verifyRun = async (run: RunRow) => {
    setBusyKey(`run-${run.id}`);
    try {
      const r = await api.post(`/checklists/runs/${run.id}/verify`, { note: null }, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message || "Verified");
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyKey(null);
    }
  };

  const verifyTask = async (task: TaskRow) => {
    setBusyKey(`task-${task.id}`);
    try {
      const r = await api.post(`/tasks/${task.id}/verify`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message || "Task verified");
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyKey(null);
    }
  };

  const stepRequest = async (req: WorkRequestRow, step: "approve" | "escalate") => {
    setBusyKey(`req-${req.id}-${step}`);
    try {
      const r = await api.post(`/work-requests/${req.id}/${step}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message || (step === "approve" ? "Approved" : "Escalated to Owner"));
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyKey(null);
    }
  };

  if (runs.length === 0 && toCheck.length === 0 && toDecide.length === 0) {
    return <Empty icon={UserCheck} text="Everything waiting for your sign-off is done." />;
  }

  return (
    <div className="space-y-4">
      {runs.length > 0 && (
        <List title="Checklists waiting verification">
          {runs.map((r) => (
            <Row key={r.id}
              onClick={() => setInspectRunId(inspectRunId === r.id ? null : r.id)}
              avatar={<Avatar name={r.staff_name} />}
              title={`${r.staff_name} — ${r.template_name}`}
              meta={formatDate(r.run_date)}
              sub={`${r.done_count}/${r.total_count} tasks · Finished ${r.done_at ? formatTime(r.done_at) : ""}`}
              end={<Pill tone="sky">Tap to check</Pill>} />
          ))}
        </List>
      )}

      {inspectRunId && full.data && (
        <Block title={`${full.data.staff_name} · ${full.data.template_name}`} icon={UserCheck}>
          <ul className="mt-2 divide-y">
            {(full.data.items ?? []).map((i) => {
              const isCarried = Boolean(i.carried_from_item_id || i.carry_reason);
              const peopleText = i.done ? itemPeopleNote(i, staffMap) : null;
              return (
                <li key={i.id} className="flex items-start gap-3 px-4 py-2.5 text-sm">
                  <span className={cn(
                    "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border",
                    i.done ? "border-success bg-success text-success-foreground" : "border-muted-foreground/40",
                  )}>
                    {i.done && <Check className="h-3.5 w-3.5" />}
                  </span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{i.task}</span>
                      {i.needs_photo && <Pill tone="warning">Photo required</Pill>}
                      {isCarried && <Pill tone="warning">Carried</Pill>}
                    </div>
                    {isCarried && i.carry_reason && <p className="text-xs text-warning">{i.carry_reason}</p>}
                    {i.note && <p className="text-xs text-foreground">Note: {i.note}</p>}
                    {peopleText && <p className="text-xs text-muted-foreground">{peopleText}</p>}
                    {i.file_id && <StaffPhotoThumb fileId={i.file_id} />}
                  </div>
                  {i.done_at && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatTime(i.done_at)}</span>}
                </li>
              );
            })}
          </ul>
          <div className="grid grid-cols-2 gap-3 border-t p-4">
            <BigButton variant="outline" onClick={() => onSendBack(full.data!)}>
              <RotateCcw className="h-5 w-5" /> Send back
            </BigButton>
            <BigButton onClick={() => void verifyRun(full.data!)} busy={busyKey === `run-${full.data.id}`}>
              <CheckCircle2 className="h-5 w-5" /> Verify
            </BigButton>
          </div>
        </Block>
      )}

      {toCheck.length > 0 && (
        <div className="space-y-3">
          <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Tasks waiting your check ({toCheck.length})
          </p>
          {toCheck.map((t) => (
            <Block key={t.id} title={t.title} icon={ListChecks} right={<Pill tone="sky">Reported done</Pill>}>
              <div className="space-y-2.5 px-4 pb-4 pt-2 text-sm">
                <p className="text-xs text-muted-foreground">
                  {t.task_no} · {t.worker_name ?? "—"}
                  {t.due_date ? ` · Due ${formatDate(t.due_date)}` : ""}
                </p>
                {t.expected_result && <p className="text-muted-foreground">{t.expected_result}</p>}
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <BigButton variant="outline" onClick={() => setReturnTask(t)}>
                    <RotateCcw className="h-4 w-4" /> Return
                  </BigButton>
                  <BigButton busy={busyKey === `task-${t.id}`} onClick={() => void verifyTask(t)}>
                    <CheckCircle2 className="h-4 w-4" /> Verify
                  </BigButton>
                </div>
              </div>
            </Block>
          ))}
        </div>
      )}

      {toDecide.length > 0 && (
        <div className="space-y-3">
          <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Work requests to decide ({toDecide.length})
          </p>
          {toDecide.map((req) => (
            <Block key={req.id} title={req.title} icon={HelpCircle} right={<Pill tone="warning">{req.type_label}</Pill>}>
              <div className="space-y-2.5 px-4 pb-4 pt-2 text-sm">
                <p className="text-xs text-muted-foreground">
                  {req.request_no} · Raised by {req.raised_by_name ?? "—"}
                  {req.required_by ? ` · Needed by ${formatDate(req.required_by)}` : ""}
                </p>
                {req.reason && <p className="text-muted-foreground">{req.reason}</p>}
                {req.impact && <p className="text-xs text-warning">Impact: {req.impact}</p>}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <BigButton variant="outline" onClick={() => setDeclineReq(req)}>
                    Decline
                  </BigButton>
                  <BigButton busy={busyKey === `req-${req.id}-approve`} onClick={() => void stepRequest(req, "approve")}>
                    <Check className="h-4 w-4" /> Approve
                  </BigButton>
                  {!req.escalated && (
                    <div className="col-span-2">
                      <BigButton variant="outline" busy={busyKey === `req-${req.id}-escalate`} onClick={() => void stepRequest(req, "escalate")}>
                        <ArrowUpRight className="h-4 w-4" /> Escalate to Owner
                      </BigButton>
                    </div>
                  )}
                </div>
              </div>
            </Block>
          ))}
        </div>
      )}

      {returnTask && (
        <ReasonDialog
          title={`Return ${returnTask.task_no}`}
          submit="Return task"
          label="What needs to be corrected"
          onClose={() => setReturnTask(null)}
          onSubmit={async (reason, idempotencyKey) => {
            await api.post(`/tasks/${returnTask.id}/return`, { reason }, { idempotencyKey });
            toast.success("Returned for correction");
            setReturnTask(null);
            onChanged();
          }}
        />
      )}

      {declineReq && (
        <ReasonDialog
          title={`Decline ${declineReq.request_no}`}
          submit="Decline"
          label="Reason for declining"
          onClose={() => setDeclineReq(null)}
          onSubmit={async (note, idempotencyKey) => {
            await api.post(`/work-requests/${declineReq.id}/decline`, { note }, { idempotencyKey });
            toast.success("Work request declined");
            setDeclineReq(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function SendBackSheet({ run, onClose, onDone }: { run: RunRow; onClose: () => void; onDone: () => void }) {
  const full = useFetch<RunRow>(`/checklists/runs/${run.id}`);
  const [note, setNote] = useState("");
  const [redo, setRedo] = useState<string[]>([]);

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title={`Send back — ${run.staff_name}`}
      description={`${run.template_name}. Goes back to ${run.staff_name} as returned with your note.`}
      submitLabel="Send back" size="sm"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/checklists/runs/${run.id}/send-back`, {
          note,
          item_ids: redo.map(Number),
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <Field label="Reason" required>
        <Textarea autoFocus rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Mirrors still have marks" />
      </Field>
      {!!full.data?.items?.length && (
        <Field label="Tasks to redo">
          <ChoiceChips multiple value={redo} onChange={(v) => setRedo(v as string[])}
            options={full.data.items.map((i) => ({ value: String(i.id), label: i.task }))} />
        </Field>
      )}
    </FormDialog>
  );
}
