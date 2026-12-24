import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Camera, Check, CheckCircle2, ChevronDown, ChevronUp, ClipboardCheck, Clock, Eye, UserCheck, History as HistoryIcon, MapPin, Plus, RotateCcw, Trash2, Upload, User } from "lucide-react";
import { toast } from "sonner";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { LocationSelect } from "@/components/erp/Pickers";
import { ChoiceChips, DateInput, DateRangeInput, SegmentedControl, SwitchRow, TimeInput, FieldGroup } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { filesApi, preparePhoto } from "@/lib/api/files";
import type { ExportSpec } from "@/lib/exportColumns";
import type { FileEntityType } from "@/types/common";
import { formatDate, formatDateTime, formatTime, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { qty } from "@/lib/units";
import { KIND_LABEL, WEEKDAYS, pct, type ChecklistKind, type RunItem, type RunRow, type StaffOption, type TodayData } from "./shared";
import { pathSteps } from "./LeadPath";

const CHECKLIST_HISTORY_EXPORT: ExportSpec = {
  key: "checklists-history",
  title: "Daily Checklist History",
  date: { label: "Day", key: "run_date" },
  columns: [
    { key: "run_date", label: "Day", value: (r) => formatDate((r as RunRow).run_date) },
    { key: "staff_name", label: "Person", value: (r) => (r as RunRow).staff_name },
    { key: "location_name", label: "Shop", value: (r) => (r as RunRow).location_name ?? "" },
    { key: "template_name", label: "Checklist", value: (r) => (r as RunRow).template_name },
    { key: "progress", label: "Done", value: (r) => `${(r as RunRow).done_count}/${(r as RunRow).total_count}` },
    { key: "status", label: "Status", value: (r) => (r as RunRow).status },
    { key: "verified_by_name", label: "Verified by", value: (r) => (r as RunRow).verified_by_name ?? "" },
  ],
};

function ChecklistPhotoThumb({ fileId }: { fileId: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void filesApi.cachedUrl(fileId, "thumb").then((u) => { if (alive) setUrl(u); }).catch(() => {});
    return () => { alive = false; };
  }, [fileId]);
  const openFull = async () => {
    try {
      const blob = await filesApi.blob(fileId, "full");
      const fullUrl = URL.createObjectURL(blob);
      window.open(fullUrl, "_blank", "noopener,noreferrer");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <button type="button" onClick={() => void openFull()} title="Open proof photo"
      className="mt-1 inline-flex items-center gap-1.5 rounded-md border bg-muted/40 p-1 text-xs text-primary hover:bg-muted">
      {url ? <img src={url} alt="Checklist proof" className="h-12 w-12 rounded object-cover" /> : <Camera className="h-4 w-4" />}
      <span className="pr-1">Photo proof</span>
    </button>
  );
}

type Tab = "today" | "templates" | "history";

/** The tasks most shop checklists start from — one click adds one. */
const COMMON_TASKS = ["Mop the floor", "Clean the mirrors", "Arrange racks by size", "Switch on lights and fans", "Count opening cash", "Count cash and note the day's total", "Switch off lights and fans", "Lock the shop"];

/** TM-01 Daily Checklists — who must do what today, who has done it, and the supervisor's sign-off. */
export default function Checklists() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  useOpenRedirect((id) => `/teams/checklists/${id}`);
  const rawTab = params.get("tab");
  const tab: Tab = rawTab === "templates" || rawTab === "history" ? rawTab : "today";
  const setTab = (t: Tab) => {
    const p = new URLSearchParams(params);
    if (t === "today") p.delete("tab");
    else p.set("tab", t);
    setParams(p, { replace: true });
  };
  return (
    <Screen code="TM-01" title="Daily Checklists" description="Opening and closing tasks for each person, ticked in the Staff app and checked by a supervisor."
      actions={can("checklists.manage") && <Button onClick={() => navigate("/teams/checklists/new")}><Plus className="h-4 w-4" /> New checklist</Button>}>
      <div>
        <ListTabs ariaLabel="Checklist views" value={tab} onValueChange={(v) => setTab(v as Tab)}
          tabs={[{ value: "today", label: "Today" }, { value: "templates", label: "Checklists" }, { value: "history", label: "History" }]} />
        {tab === "history" ? <HistoryTab /> : (
          <div data-list-card="" className="rounded-xl border bg-card shadow-sm">
            {tab === "today" && <TodayTab />}
            {tab === "templates" && <TemplatesTab />}
          </div>
        )}
      </div>
    </Screen>
  );
}

// ── Today: the board ──────────────────────────────────────────────────────────

function Progress({ done, total, className }: { done: number; total: number; className?: string }) {
  const p = pct(done, total);
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div className="h-2 w-28 overflow-hidden rounded-full bg-muted"><div className={cn("h-full rounded-full", p === 100 ? "bg-success" : "bg-primary")} style={{ width: `${p}%` }} /></div>
      <span className="text-xs tabular-nums text-muted-foreground">{done}/{total}</span>
    </div>
  );
}

function TodayTab() {
  const { can, user, role } = useAuth();
  const [date, setDate] = useState(todayIso());
  const { data, loading, reload } = useFetch<TodayData>("/checklists/today", { date });
  const navigate = useNavigate();
  const [verify, setVerify] = useState<RunRow | null>(null);
  const [back, setBack] = useState<RunRow | null>(null);
  const canVerify = can("checklists.verify");
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const meId = data?.me?.id ?? null;

  const groups = useMemo(() => {
    const by = new Map<string, RunRow[]>();
    for (const r of data?.board ?? []) {
      const k = r.location_name ?? "No location";
      by.set(k, [...(by.get(k) ?? []), r]);
    }
    return [...by.entries()];
  }, [data]);
  const c = data?.summary.counts;

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">Day <DateInput aria-label="Checklist date" value={date} max={todayIso()} onChange={(v) => v && setDate(v)} className="w-40" /></label>
        {date !== todayIso() && <Button variant="outline" size="sm" onClick={() => setDate(todayIso())}>Back to today</Button>}
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => void reload()} disabled={loading}><RotateCcw className="h-4 w-4" /> Refresh</Button>
      </div>
      <FigureRow items={[
        { label: "Lists today", value: c?.total ?? "—" },
        { label: "Not done yet", value: c ? (c.pending ?? 0) + (c.in_progress ?? 0) + (c.returned ?? 0) : "—", tone: c && (c.pending + (c.in_progress ?? 0) + (c.returned ?? 0)) > 0 && date === todayIso() ? "warn" : "default" },
        { label: "Waiting for a supervisor", value: c?.done ?? "—", tone: (c?.done ?? 0) > 0 ? "warn" : "default" },
        { label: "Verified", value: c?.verified ?? "—", tone: "good" },
      ]} />
      {(data?.to_verify.length ?? 0) > 0 && date === todayIso() && canVerify && (
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground">
          {data!.to_verify.length} finished {data!.to_verify.length === 1 ? "list is" : "lists are"} waiting for you to verify
          {data!.to_verify.some((r) => r.run_date < todayIso()) ? " — some from an earlier day" : ""}.
        </p>
      )}
      {!data && loading ? <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p> : groups.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
          {date === todayIso() ? "No checklist is due today. Build one under Checklists and assign it to staff." : "No checklists were due on this day."}
        </p>
      ) : groups.map(([place, runs]) => (
        <section key={place} className="space-y-1.5">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground"><MapPin className="h-3.5 w-3.5" />{place}</h3>
          <MiniTable rows={runs} onRowClick={(r) => navigate(`/teams/checklists/${r.id}`)}
            columns={[
              { label: "Person", render: (r) => <><p className="font-medium">{r.staff_name}</p><p className="text-xs text-muted-foreground">{r.role_title ?? r.staff_code}</p></> },
              { label: "Checklist", render: (r) => <><p>{r.template_name}</p><p className="text-xs text-muted-foreground">{KIND_LABEL[r.kind]}{r.due_time ? ` · by ${r.due_time}` : ""}{r.late && <span className="font-medium text-destructive"> · late</span>}</p></> },
              { label: "Progress", render: (r) => <Progress done={r.done_count} total={r.total_count} /> },
              { label: "Status", render: (r) => (
                <>
                  <StatusBadge value={r.status} />
                  {r.status === "verified" && <p className="mt-0.5 text-xs text-muted-foreground">by {r.verified_by_name}</p>}
                  {(r.status === "returned" || r.status === "in_progress" || r.status === "pending") && r.verify_note && <p className="mt-0.5 max-w-[14rem] truncate text-xs text-warning" title={r.verify_note}>Sent back: {r.verify_note}</p>}
                </>
              ) },
              { label: "", align: "right", render: (r) => (
                <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                  {r.status === "done" && canVerify && (r.staff_id !== meId || isOwner) && <>
                    <Button size="sm" onClick={() => setVerify(r)}><CheckCircle2 className="h-4 w-4" /> Verify</Button>
                    <Button size="sm" variant="outline" onClick={() => setBack(r)}>Send back</Button>
                  </>}
                  <Button size="sm" variant="outline" aria-label={`Open ${r.template_name} of ${r.staff_name}`} onClick={() => navigate(`/teams/checklists/${r.id}`)}><Eye className="h-4 w-4" /></Button>
                </div>
              ) },
            ]} />
        </section>
      ))}

      {verify && <VerifyDialog run={verify} onClose={() => setVerify(null)} onDone={() => void reload()} />}
      {back && <SendBackDialog run={back} onClose={() => setBack(null)} onDone={() => void reload()} />}
    </div>
  );
}

function VerifyDialog({ run, onClose, onDone }: { run: RunRow; onClose: () => void; onDone: () => void }) {
  return (
    <ReasonDialog title={`Verify — ${run.template_name}`} submit="Verify" destructive={false} optional label="Note"
      description={`${run.staff_name} finished ${run.done_count} of ${run.total_count} tasks${run.done_at ? ` at ${formatTime(run.done_at)}` : ""}.`}
      onClose={onClose} onSubmit={async (note, key) => { const r = await api.post(`/checklists/runs/${run.id}/verify`, { note: note || null }, { idempotencyKey: key }); onDone(); return r; }} />
  );
}

/** Not good enough: back to the person with the reason; tick the tasks that were not really done to reopen them. */
function SendBackDialog({ run, onClose, onDone }: { run: RunRow; onClose: () => void; onDone: () => void }) {
  const full = useFetch<RunRow>(`/checklists/runs/${run.id}`);
  const [note, setNote] = useState("");
  const [redo, setRedo] = useState<string[]>([]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Send back — ${run.staff_name}`} submitLabel="Send back" size="sm"
      description={`${run.template_name}, ${formatDate(run.run_date)}. It goes back to ${run.staff_name} as not done, with your reason.`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/checklists/runs/${run.id}/send-back`, { note, item_ids: redo.map(Number) }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <Field label="Reason" required><Textarea rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. The mirrors still have marks" /></Field>
      {!!full.data?.items?.length && (
        <Field label="Tasks to do again" hint="Leave empty to send the whole list back with the note only.">
          <ChoiceChips multiple value={redo} onChange={(v) => setRedo(v as string[])} options={full.data.items.map((i) => ({ value: String(i.id), label: i.task }))} />
        </Field>
      )}
    </FormDialog>
  );
}

export function RunDrawer({ id, meId, onClose, onChanged }: { id: number | null; meId: number | null; onClose: () => void; onChanged: () => void }) {
  const { can, user, role } = useAuth();
  const { data: run, loading, error, reload } = useRecord<RunRow>("/checklists/runs", id);
  const people = useFetch<StaffOption[]>("/tasks/people");
  const staffMap = new Map((people.data ?? []).map((p) => [p.id, p.name]));
  const [mode, setMode] = useState<"verify" | "back" | null>(null);
  const [busyItemId, setBusyItemId] = useState<number | null>(null);
  const [busyDone, setBusyDone] = useState(false);
  const refresh = () => { void reload(); onChanged(); };
  const canAct = !!run && run.status === "done" && can("checklists.verify") && (run.staff_id !== meId || ownerSelfApproves(role ?? user?.role));
  const runOpen = !!run && (run.status === "pending" || run.status === "in_progress" || run.status === "returned");
  const canTick = !!run && runOpen && (can("checklists.manage") || (meId !== null && (run.staff_id === meId || run.supervisor_id === meId)));
  const leftCount = run ? Math.max(0, run.total_count - run.done_count) : 0;
  const allTicked = !!run && (run.items?.length ?? 0) > 0 && (run.items ?? []).every((i) => i.done);

  const toggleItem = async (item: RunItem, fileId?: number) => {
    if (!run || !canTick) return;
    if (!item.done && item.needs_photo && !fileId && !item.file_id) {
      toast.error("This task requires a proof photo — use Upload photo next to the task.");
      return;
    }
    setBusyItemId(item.id);
    try {
      await api.post(`/checklists/runs/${run.id}/tick`, {
        item_id: item.id,
        done: fileId ? true : !item.done,
        ...(fileId ? { file_id: fileId } : {}),
      });
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyItemId(null);
    }
  };

  const uploadAndTick = async (item: RunItem, file: File) => {
    if (!run || !canTick) return;
    setBusyItemId(item.id);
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
      await api.post(`/checklists/runs/${run.id}/tick`, {
        item_id: item.id,
        done: true,
        file_id: uploaded.id,
      });
      toast.success("Photo uploaded & task ticked");
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyItemId(null);
    }
  };

  const markDone = async () => {
    if (!run) return;
    setBusyDone(true);
    try {
      const r = await api.post(`/checklists/runs/${run.id}/done`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message || "Marked done");
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyDone(false);
    }
  };

  const step: NextStep | null = !run ? null
    : runOpen ? (allTicked ? { title: "Mark the checklist done", detail: "All tasks are ticked. The supervisor checks it next.", action: "done" }
      : { title: `${leftCount} ${leftCount === 1 ? "task is" : "tasks are"} left`, detail: `${run.staff_name} ticks them here or in the Staff app.`, action: null })
      : run.status === "done" ? { title: "Check the work", detail: canAct ? "Verify it, or send it back with a reason." : "It waits for a supervisor.", action: "verify" }
        : run.status === "verified" ? { title: "Checked and closed", detail: "Nothing more to do.", action: null, done: true }
          : { title: "This day was missed", detail: "The checklist was not finished in time.", action: null, done: false };
  const photoTasks = run?.items?.filter((i) => i.needs_photo) ?? [];

  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} title={run?.template_name ?? "Checklist"}
      badge={run && <StatusBadge value={run.status} />} icon={ClipboardCheck}
      eyebrow={run && `${KIND_LABEL[run.kind]} checklist`} subtitle={run && formatDate(run.run_date)}
      facts={run ? [
        { icon: User, label: "Person", value: `${run.staff_name}${run.role_title ? ` (${run.role_title})` : ""}` },
        ...(run.location_name ? [{ icon: MapPin, label: "Shop", value: run.location_name }] : []),
        ...(run.supervisor_name ? [{ icon: UserCheck, label: "Supervisor", value: run.supervisor_name }] : []),
        ...(run.due_time ? [{ icon: Clock, label: "Finish by", value: `${run.due_time.slice(0, 5)}${run.late ? " (late)" : ""}` }] : []),
      ] : undefined}
      figures={run ? [
        { label: "Tasks", value: qty(run.total_count), sub: "on this list" },
        { label: "Done", value: qty(run.done_count), sub: `${pct(run.done_count, run.total_count)}%`, tone: leftCount ? "default" : "good" },
        { label: "Left", value: qty(leftCount), sub: leftCount ? "still to do" : "nothing left", tone: leftCount ? "warn" : "default" },
        { label: "Photos", value: qty(photoTasks.filter((i) => i.file_id).length), sub: photoTasks.length ? `of ${photoTasks.length} needed` : "none needed" },
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={
        step.action === "done" && canTick ? <Button disabled={busyDone} onClick={() => void markDone()}><CheckCircle2 className="h-4 w-4" /> Mark checklist done</Button>
          : step.action === "verify" && canAct ? <Button onClick={() => setMode("verify")}><CheckCircle2 className="h-4 w-4" /> Verify</Button> : undefined
      } /> : undefined}
      side={run ? <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Finished", run.done_at ? formatDateTime(run.done_at) : null],
            ["Verified", run.verified_at ? `${formatDateTime(run.verified_at)} by ${run.verified_by_name}` : null],
          ]} />
        </Panel>
        {run.verify_note && <Panel title="Notes"><p className="text-sm"><span className="text-xs text-muted-foreground">{run.status === "verified" ? "Supervisor's note" : "Sent back"}: </span>{run.verify_note}</p></Panel>}
      </> : undefined}
      actions={canAct && <Button size="sm" variant="outline" onClick={() => setMode("back")}>Send back</Button>}>
      {run && <>
        <Pipeline title="Checklist progress" label="Checklist progress" steps={pathSteps(["pending", "in_progress", "done", "verified"], run.status)} />
        <DrawerSection title="Tasks">
          <ul className="divide-y rounded-lg border">
            {(run.items ?? []).map((i) => {
              const helperNames = (i.helper_staff_ids ?? "").split(",").map((x) => Number(x.trim())).filter(Boolean).map((sid) => staffMap.get(sid) ?? `#${sid}`);
              const isCarried = Boolean(i.carried_from_item_id || i.carry_reason);
              const enteredByName = (i as RunItem & { entered_by_name?: string | null }).entered_by_name;
              return (
                <li key={i.id} className="flex items-start gap-3 px-3 py-2.5">
                  <button type="button" disabled={!canTick || busyItemId === i.id}
                    aria-label={i.done ? `Untick ${i.task}` : `Tick ${i.task}`}
                    onClick={() => void toggleItem(i)}
                    className={cn(
                      "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border",
                      i.done ? "border-success bg-success text-white" : "border-muted-foreground/40",
                      canTick ? "cursor-pointer hover:border-primary" : "cursor-default",
                    )}>
                    {i.done && <Check className="h-4 w-4" />}
                  </button>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cn("text-sm", !i.done && "text-muted-foreground")}>{i.task}</span>
                      {i.needs_photo && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                          <Camera className="h-3 w-3" /> Photo required
                        </span>
                      )}
                      {isCarried && (
                        <span className="inline-flex items-center rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning">
                          Carried
                        </span>
                      )}
                    </div>
                    {isCarried && i.carry_reason && <p className="text-xs text-warning">{i.carry_reason}</p>}
                    {i.note && <p className="text-xs text-foreground">Note: {i.note}</p>}
                    {i.done && (i.done_by_name || helperNames.length > 0 || enteredByName) && (
                      <p className="text-xs text-muted-foreground">
                        {i.done_by_name ? `Done by ${i.done_by_name}` : ""}
                        {helperNames.length > 0 ? `${i.done_by_name ? " · " : ""}Helpers: ${helperNames.join(", ")}` : ""}
                        {enteredByName && enteredByName !== i.done_by_name ? `${i.done_by_name || helperNames.length > 0 ? " · " : ""}Entered by ${enteredByName}` : ""}
                      </p>
                    )}
                    {i.file_id && <ChecklistPhotoThumb fileId={i.file_id} />}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {canTick && (
                      <label className={`${buttonVariants({ variant: "outline", size: "sm" })} cursor-pointer`}>
                        <Upload className="h-3.5 w-3.5" />
                        <span>{i.file_id ? "Replace photo" : "Upload photo"}</span>
                        <input type="file" accept="image/*" className="sr-only" disabled={busyItemId === i.id}
                          onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadAndTick(i, f); e.target.value = ""; }} />
                      </label>
                    )}
                    {i.done_at && <span className="text-xs tabular-nums text-muted-foreground">{formatTime(i.done_at)}</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        </DrawerSection>
      </>}
      {run && mode === "verify" && <VerifyDialog run={run} onClose={() => setMode(null)} onDone={refresh} />}
      {run && mode === "back" && <SendBackDialog run={run} onClose={() => setMode(null)} onDone={refresh} />}
    </RecordDrawer>
  );
}

// ── Templates ─────────────────────────────────────────────────────────────────

interface TemplateRow { id: number; name: string; kind: ChecklistKind; weekday: number | null; due_time?: string | null; location_id: number | null; location_name: string | null; is_active: boolean; task_count: number; staff_count: number; staff_names: string | null; version: number }
export interface TemplateDetail { id: number; version: number; name: string; kind: ChecklistKind; weekday: number | null; due_time?: string | null; location_id: number | null; is_active: boolean; items: { id: number; task: string; needs_photo?: boolean }[]; staff_ids: number[] }
export interface TemplateForm { id?: number; version?: number; name: string; kind: ChecklistKind; weekday: string; due_time: string; location_id: number | null; is_active: boolean; items: { id?: number; task: string; needs_photo?: boolean }[]; staff_ids: number[] }
// eslint-disable-next-line react-refresh/only-export-components
export const blankTemplate = (): TemplateForm => ({ name: "", kind: "opening", weekday: "6", due_time: "", location_id: null, is_active: true, items: [{ task: "", needs_photo: false }], staff_ids: [] });

// eslint-disable-next-line react-refresh/only-export-components
export function templateToForm(t: TemplateDetail): TemplateForm {
  return {
    id: t.id,
    version: t.version,
    name: t.name,
    kind: t.kind,
    weekday: String(t.weekday ?? 6),
    due_time: t.due_time?.slice(0, 5) ?? "",
    location_id: t.location_id,
    is_active: t.is_active,
    items: t.items.length ? t.items.map((i) => ({ id: i.id, task: i.task, needs_photo: Boolean(i.needs_photo) })) : [{ task: "", needs_photo: false }],
    staff_ids: t.staff_ids,
  };
}

function TemplatesTab() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { data, loading } = useFetch<TemplateRow[]>("/checklists/templates");
  if (!data && loading) return <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>;
  if (!data?.length) return <p className="px-4 py-10 text-center text-sm text-muted-foreground">No checklists yet. Press New checklist, list the tasks and choose who does them.</p>;
  return (
    <div className="p-4">
      <MiniTable rows={data} onRowClick={can("checklists.manage") ? (t) => navigate(`/teams/checklists/${t.id}/edit`) : undefined}
        columns={[
          { label: "Checklist", sortKey: "name", render: (t) => <><p className="font-medium">{t.name}</p><p className="text-xs text-muted-foreground">{t.task_count} {t.task_count === 1 ? "task" : "tasks"}</p></> },
          { label: "When", render: (t) => <>{KIND_LABEL[t.kind]}{t.kind === "weekly" && t.weekday ? ` · ${WEEKDAYS[t.weekday - 1]?.label}` : ""}{t.due_time ? ` · by ${t.due_time.slice(0, 5)}` : ""}</> },
          { label: "Location", render: (t) => t.location_name ?? "Every shop" },
          { label: "Done by", render: (t) => t.staff_names ? <p className="line-clamp-2 max-w-xs" title={t.staff_names}>{t.staff_names}</p> : <span className="text-muted-foreground">Nobody yet</span> },
          { label: "Status", render: (t) => <StatusBadge value={t.is_active ? "active" : "inactive"} /> },
        ]} />
    </div>
  );
}

/** Build or change a checklist: its tasks in order, and the people who do it. */
export function ChecklistForm({ form, setForm, onSaved }: { form: TemplateForm; setForm: (f: TemplateForm | null) => void; onSaved: () => void }) {
  const staff = useFetch<StaffOption[]>("/staff/options");
  const set = <K extends keyof TemplateForm>(k: K, v: TemplateForm[K]) => setForm({ ...form, [k]: v });
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const focusLater = (i: number) => window.setTimeout(() => inputs.current[i]?.focus(), 30);
  const setTask = (i: number, task: string) => set("items", form.items.map((t, j) => (j === i ? { ...t, task } : t)));
  const togglePhoto = (i: number) => set("items", form.items.map((t, j) => (j === i ? { ...t, needs_photo: !t.needs_photo } : t)));
  const addAfter = (i: number, task = "") => { const items = [...form.items]; items.splice(i + 1, 0, { task, needs_photo: false }); set("items", items); focusLater(i + 1); };
  const move = (i: number, d: number) => { const items = [...form.items]; const j = i + d; if (j < 0 || j >= items.length) return; [items[i], items[j]] = [items[j], items[i]]; set("items", items); };
  const remove = (i: number) => set("items", form.items.length > 1 ? form.items.filter((_, j) => j !== i) : [{ task: "", needs_photo: false }]);
  const addCommon = (task: string) => {
    if (form.items.some((t) => t.task.trim().toLowerCase() === task.toLowerCase())) return;
    const blank = form.items.findIndex((t) => !t.task.trim());
    if (blank >= 0) set("items", form.items.map((t, j) => (j === blank ? { ...t, task } : t)));
    else set("items", [...form.items, { task, needs_photo: false }]);
  };
  const validStaff = (locId: number | null) =>
    locId === null
      ? form.staff_ids
      : form.staff_ids.filter((id) => {
          const s = (staff.data ?? []).find((x) => x.id === id);
          return !s || s.location_id === null || s.location_id === locId;
        });
  // People at the chosen shop (and anyone not tied to one).
  const people = (staff.data ?? []).filter((s) => form.location_id === null || s.location_id === null || s.location_id === form.location_id);
  const tasks = form.items.filter((t) => t.task.trim());
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? "Edit checklist" : "New checklist"} size="lg" submitLabel="Save checklist"
      description="Today's lists follow the change at once; days already finished are never rewritten."
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          name: form.name, kind: form.kind, weekday: form.kind === "weekly" ? Number(form.weekday) : null, due_time: form.due_time || null, location_id: form.location_id, is_active: form.is_active,
          items: tasks.map((t) => ({ id: t.id, task: t.task.trim(), needs_photo: Boolean(t.needs_photo) })), staff_ids: form.staff_ids, version: form.version,
        };
        const r = form.id ? await api.put(`/checklists/templates/${form.id}`, body) : await api.post("/checklists/templates", body, { idempotencyKey });
        onSaved();
        return r;
      }}>
      <FieldGroup title="The checklist" cols={2}>
        <Field label="Name" required><Input autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Opening — Karur Shop" /></Field>
        <Field label="Shop" hint="Leave empty for every shop"><LocationSelect value={form.location_id} onChange={(v) => setForm({ ...form, location_id: v, staff_ids: validStaff(v) })} types={["shop", "warehouse", "stall"]} placeholder="Every shop" /></Field>
        <Field label="When" className="sm:col-span-2">
          <SegmentedControl value={form.kind} onChange={(v) => set("kind", v)} ariaLabel="When"
            options={[{ value: "opening", label: "Opening" }, { value: "closing", label: "Closing" }, { value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }]} />
        </Field>
        {form.kind === "weekly" && <Field label="On which day" className="sm:col-span-2"><ChoiceChips value={form.weekday} onChange={(v) => set("weekday", v as string)} options={WEEKDAYS} /></Field>}
      </FieldGroup>

      <FieldGroup title="Tasks" hint="In the order they are done" cols={1}>
        <ol className="space-y-1.5">
          {form.items.map((t, i) => (
            <li key={t.id ?? `n${i}`} className="flex flex-wrap items-center justify-end gap-1.5 sm:flex-nowrap">
              <span className="w-6 text-right text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
              <Input data-own-enter="" className="w-auto min-w-0 basis-[calc(100%-2rem)] sm:flex-1 sm:basis-0" ref={(el) => { inputs.current[i] = el; }} aria-label={`Task ${i + 1}`} value={t.task} placeholder={i === 0 ? "e.g. Mop the floor" : "e.g. Clean the mirrors"} onChange={(e) => setTask(i, e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (t.task.trim()) addAfter(i); } else if (e.key === "Backspace" && !t.task && form.items.length > 1) { e.preventDefault(); remove(i); inputs.current[Math.max(0, i - 1)]?.focus(); } }} />
              <Button type="button" variant={t.needs_photo ? "default" : "outline"} size="sm" aria-pressed={Boolean(t.needs_photo)} aria-label={`Photo required for task ${i + 1}`} onClick={() => togglePhoto(i)}>
                <Camera className="h-3.5 w-3.5" /> Photo
              </Button>
              <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Move up" disabled={i === 0} title={i === 0 ? "Already first item" : "Move up"} onClick={() => move(i, -1)}><ChevronUp className="h-4 w-4" /></Button>
              <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Move down" disabled={i === form.items.length - 1} title={i === form.items.length - 1 ? "Already last item" : "Move down"} onClick={() => move(i, 1)}><ChevronDown className="h-4 w-4" /></Button>
              <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Remove task" onClick={() => remove(i)}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" onClick={() => addAfter(form.items.length - 1)}><Plus className="h-4 w-4" /> Add task</Button>
          <span className="text-xs text-muted-foreground">Quick add:</span>
          {COMMON_TASKS.map((c) => (
            <Button key={c} type="button" size="sm" variant="outline" onClick={() => addCommon(c)} className="h-7 rounded-full px-2.5 text-xs">{c}</Button>
          ))}
        </div>
      </FieldGroup>

      <FieldGroup title="Who does it" cols={1}>
        {people.length === 0 ? <p className="text-sm text-muted-foreground">No staff yet. Add people under Teams → Staff.</p> : (
          <ChoiceChips ariaLabel="Staff assigned to checklist" multiple value={form.staff_ids.map(String)} onChange={(v) => set("staff_ids", (v as string[]).map(Number))}
            options={people.map((s) => ({ value: String(s.id), label: <span className="inline-flex items-center gap-1"><User className="h-3.5 w-3.5" />{s.name}{s.role_title ? <span className="opacity-70"> · {s.role_title}</span> : null}</span>, hint: s.user_id ? undefined : "No login: cannot tick on a phone" }))} />
        )}
        {form.staff_ids.some((id) => (staff.data ?? []).find((s) => s.id === id && !s.user_id)) && (
          <p className="text-xs text-warning">Someone chosen has no login yet, so they cannot tick this on a phone. Give them one under Settings → Users and link it in Staff.</p>
        )}
      </FieldGroup>
      <FieldGroup title="More details" cols={2} collapsible summary={`${form.due_time ? `Finish by ${form.due_time}` : "Any time of the day"} · ${form.is_active ? "in use" : "not in use"}`}>
        <Field label="Finish by" hint="Empty: any time of the day"><TimeInput value={form.due_time} onChange={(v) => set("due_time", v)} /></Field>
        <SwitchRow label="Checklist is in use" hint="Switch off to stop making daily lists from it" checked={form.is_active} onChange={(v) => set("is_active", v)} />
      </FieldGroup>
    </FormDialog>
  );
}

// ── History ───────────────────────────────────────────────────────────────────

interface HistorySummary {
  from: string;
  to: string;
  counts: Record<string, number>;
  by_staff: {
    staff_id: number;
    name: string;
    runs: number;
    verified: number;
    done: number;
    in_progress?: number;
    returned?: number;
    missed: number;
    pending: number;
    done_pct: number | null;
    verified_pct?: number | null;
  }[];
}

function HistoryTab() {
  const list = useServerList<RunRow, HistorySummary>(listFetcher("/checklists/history"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["from", "to", "staff_id", "location_id", "status"],
  });
  const locFilter = list.filters.location_id ? Number(list.filters.location_id) : undefined;
  const staff = useFetch<StaffOption[]>("/staff/options", locFilter ? { location_id: locFilter } : undefined);
  const navigate = useNavigate();
  const s = list.summary;
  const columns: Column<RunRow>[] = [
    { key: "date", label: "Day", sortKey: "date", render: (r) => formatDate(r.run_date) },
    { key: "staff", label: "Person", sortKey: "staff", render: (r) => <span>{r.staff_name}<span className="block text-xs text-muted-foreground">{r.location_name}</span></span> },
    { key: "template", label: "Checklist", sortKey: "template", render: (r) => r.template_name },
    { key: "progress", label: "Done", render: (r) => <Progress done={r.done_count} total={r.total_count} /> },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StatusBadge value={r.status} /> },
    { key: "verified", label: "Verified by", sortKey: "verified", render: (r) => (r.verified_by_name ? `${r.verified_by_name}, ${formatTime(r.verified_at)}` : "—") },
  ];
  return (
    <div className="space-y-4">
      <ListShell list={list} columns={columns} itemLabel="lists" empty="No checklists in this period" rowHref={(r) => `/teams/checklists/${r.id}`} rowLabel={(r) => r.template_name}
        rowClassName={(r) => (r.status === "missed" ? "bg-destructive/5" : undefined)}
        toolbar={<ListExport spec={CHECKLIST_HISTORY_EXPORT} list={list} />}
        mainFilter={<>
          <LocationSelect create={false} aria-label="Filter by shop" value={list.filters.location_id ? Number(list.filters.location_id) : null} onChange={(v) => list.setFilters({ location_id: v ? String(v) : "", staff_id: "" })} placeholder="All shops" />
          <DateRangeInput from={list.filters.from ?? ""} to={list.filters.to ?? ""} onChange={(from, to) => list.setFilters({ from, to })} />
        </>}
        moreFilters={<>
          <FilterSelect icon={User} value={list.filters.staff_id} onChange={(v) => list.setFilter("staff_id", v === "all" ? "" : v)} allLabel="Everyone" options={(staff.data ?? []).map((p) => ({ value: String(p.id), label: p.name }))} />
          <FilterSelect icon={HistoryIcon} value={list.filters.status} onChange={(v) => list.setFilter("status", v === "all" ? "" : v)} allLabel="Any status"
            options={(["pending", "in_progress", "done", "verified", "returned", "missed"] as const).map((v) => ({ value: v, label: `${v === "done" ? "Waiting for supervisor" : v === "in_progress" ? "In progress" : v[0].toUpperCase() + v.slice(1)}${s ? ` (${s.counts[v] ?? 0})` : ""}` }))} />
        </>} />
      {s && s.by_staff.length > 0 && (
        <Panel title="By person" subtitle={`${formatDate(s.from)} – ${formatDate(s.to)}. Click a person to see only their lists.`} icon={User}>
          <MiniTable rows={s.by_staff} onRowClick={(b) => list.setFilter("staff_id", list.filters.staff_id === String(b.staff_id) ? "" : String(b.staff_id))}
            columns={[
              { label: "Person", render: (b) => <span className={cn("font-medium", list.filters.staff_id === String(b.staff_id) && "text-primary")}>{b.name}</span> },
              { label: "Lists", align: "right", render: (b) => b.runs },
              { label: "Verified", align: "right", render: (b) => b.verified },
              { label: "Waiting", align: "right", render: (b) => b.done },
              { label: "In progress", align: "right", render: (b) => b.in_progress ?? 0 },
              { label: "Returned", align: "right", render: (b) => <span className={cn((b.returned ?? 0) > 0 && "text-warning")}>{b.returned ?? 0}</span> },
              { label: "Missed", align: "right", render: (b) => <span className={cn(b.missed > 0 && "font-semibold text-destructive")}>{b.missed}</span> },
              { label: "Done %", align: "right", render: (b) => (b.done_pct === null ? "—" : `${b.done_pct}%`) },
              { label: "Verified %", align: "right", render: (b) => (b.verified_pct === null || b.verified_pct === undefined ? "—" : `${b.verified_pct}%`) },
            ]} />
        </Panel>
      )}
    </div>
  );
}

export { ClipboardCheck };
