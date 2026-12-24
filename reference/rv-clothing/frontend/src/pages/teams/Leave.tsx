import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CalendarDays, CalendarCheck, CalendarMinus, Check, ChevronLeft, ChevronRight, Clock, Eye, MapPin, Pencil, Plus, Scissors, Trash2, UserRound, Wallet, X } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { LocationSelect, StaffSelect } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, CodeInput, DateInput, DateRangeInput, FieldGroup, NumberStepper, SwitchRow } from "@/components/forms";
import { RecordCombobox } from "@/components/RecordCombobox";
import { StatusBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CountsSummary } from "@/types/common";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { versionOf } from "@/lib/editVersion";
import { APPROVAL_KINDS, DEPARTMENTS, type ApprovalKind, type ApprovalRouteRow, type StaffOption } from "./shared";

export interface LeaveRequest {
  can_edit?: boolean;
  updated_at?: string;
  id: number; req_no: string; staff_id: number; staff_name?: string; staff_code?: string; location_name?: string | null; leave_type_id: number; type_code: string; type_name: string; paid: boolean;
  from_date: string; to_date: string; half_day: boolean; days: number; reason: string | null; status: string; created_at: string; requested_by_name?: string | null;
}
export interface LeaveType { id: number; code: string; name: string; annual_quota: number; paid: boolean; carry_forward: boolean; is_active: boolean }
export interface Balance { leave_type_id: number; code: string; name: string; paid: boolean; unlimited: boolean; quota: number; carried: number; used: number; pending: number; balance: number }
export interface LeavePlanBalance { year: number; left: number; after: number; quota: number }
export interface LeavePlan { ok: boolean; message: string | null; error_field: string | null; days: number; dates: string[]; skipped: { date: string; reason: string }[]; balance: LeavePlanBalance | number | null; insufficient: boolean; lop_type_id: number | null }

/** TM-06 Leave — requests and decisions, balances by type for the year, who is away when, and the leave types. */
export default function Leave() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "requests";
  const setTab = (t: string) => { const p = new URLSearchParams(params); if (t === "requests") p.delete("tab"); else p.set("tab", t); setParams(p, { replace: true }); };
  return (
    <Screen code="TM-06" title="Leave" subtitle="Who asked, who is away, and how many days are left" description="Approved days show in attendance and payroll."
      actions={can(["leave.approve", "attendance.manage"]) ? <Button onClick={() => navigate("/teams/leave/new")}><Plus className="h-4 w-4" /> Leave for someone</Button> : undefined}>
      <ListTabs ariaLabel="Leave" value={tab} onValueChange={setTab} tabs={[
        { value: "requests", label: "Requests" },
        { value: "balances", label: "Balances" },
        { value: "calendar", label: "Who is away" },
        ...(can("leave.approve") ? [{ value: "types", label: "Leave types" }] : []),
        ...(can(["settings.manage", "leave.approve", "payroll.manage"]) ? [{ value: "routes", label: "Who approves" }] : []),
      ]} />
      {tab === "requests" && <RequestsTab />}
      {tab === "balances" && <BalancesTab />}
      {tab === "calendar" && <CalendarTab />}
      {tab === "types" && <TypesTab />}
      {tab === "routes" && <RoutesTab />}
    </Screen>
  );
}

function RequestsTab() {
  const list = useServerList<LeaveRequest, CountsSummary>(listFetcher("/leave/requests"), {
    defaultSort: "created",
    defaultDir: "desc",
    filterKeys: ["status", "location_id", "leave_type_id", "from", "to"],
    defaultFilters: { status: "pending_approval" },
    tabKeys: ["status"],
  });
  const types = useFetch<LeaveType[]>("/leave/types");
  const navigate = useNavigate();
  const counts = list.summary?.counts ?? {};
  useOpenRedirect((id) => `/teams/leave/${id}`);
  const columns: Column<LeaveRequest>[] = [
    { key: "no", label: "Request", sortKey: "created", render: (r) => <div data-list-cell=""><p><strong>{r.req_no}</strong><small>{formatDateTime(r.created_at)}{r.requested_by_name ? ` · by ${r.requested_by_name}` : ""}</small></p></div> },
    { key: "who", label: "Person", sortKey: "staff", render: (r) => <span>{r.staff_name}<span className="block text-xs text-muted-foreground">{r.staff_code}{r.location_name ? ` · ${r.location_name}` : ""}</span></span> },
    { key: "type", label: "Type", render: (r) => <span>{r.type_name}{!r.paid && <Badge variant="outline" className="ml-1 text-xs">Unpaid</Badge>}</span> },
    { key: "dates", label: "Dates", sortKey: "from", render: (r) => <span><span className="whitespace-nowrap">{formatDate(r.from_date)}</span>{r.to_date !== r.from_date && <> – <span className="whitespace-nowrap">{formatDate(r.to_date)}</span></>}{r.half_day ? " (half)" : ""}</span> },
    { key: "days", label: "Days", sortKey: "days", align: "right", render: (r) => r.days },
    { key: "reason", label: "Reason", render: (r) => <span className="line-clamp-2 text-xs">{r.reason ?? "—"}</span> },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return (
    <div>
      <ListTabs ariaLabel="Request status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
        tabs={[{ value: "pending_approval", label: "Waiting", count: counts.pending_approval }, { value: "approved", label: "Approved", count: counts.approved }, { value: "rejected", label: "Rejected", count: counts.rejected }, { value: "cancelled", label: "Cancelled", count: counts.cancelled }, { value: "", label: "All", count: counts.all }]} />
      <ListShell
        list={list}
        columns={columns}
        searchPlaceholder="Search person, code or request no…"
        rowHref={(r) => `/teams/leave/${r.id}`}
        rowLabel={(r) => r.req_no}
        itemLabel="requests"
        empty="No leave requests here"
        mainFilter={
            <LocationSelect
              create={false}
              aria-label="Filter leave requests by location"
              value={list.filters.location_id ? Number(list.filters.location_id) : null}
              onChange={(id) => list.setFilter("location_id", id ? String(id) : "")}
              placeholder="All locations"
            />
        }
        moreFilters={<>
          <DateRangeInput
            aria-label="Filter leave requests by date range"
            from={list.filters.from ?? ""}
            to={list.filters.to ?? ""}
            onChange={(from, to) => list.setFilters({ from, to })}
          />
          <NativeSelect
            aria-label="Leave type"
            value={list.filters.leave_type_id ?? ""}
            onChange={(v) => list.setFilter("leave_type_id", v)}
            placeholder="All leave types"
            options={(types.data ?? []).map((t) => ({ value: String(t.id), label: `${t.name} (${t.code})` }))}
          />
        </>}
        rowActions={(r) => <>
          <DropdownMenuItem onSelect={() => navigate(`/teams/leave/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
          {r.can_edit && <DropdownMenuItem onSelect={() => navigate(`/teams/leave/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
        </>}
        toolbar={
            <ListExport
              list={list}
              spec={{
                key: "leave-requests",
                title: "Leave Requests",
                columns: [
                  { key: "req_no", label: "Request #", value: (row) => (row as LeaveRequest).req_no },
                  { key: "staff_name", label: "Staff", value: (row) => (row as LeaveRequest).staff_name ?? "" },
                  { key: "staff_code", label: "Code", value: (row) => (row as LeaveRequest).staff_code ?? "" },
                  { key: "location_name", label: "Location", value: (row) => (row as LeaveRequest).location_name ?? "" },
                  { key: "type_name", label: "Leave Type", value: (row) => (row as LeaveRequest).type_name },
                  { key: "from_date", label: "From", value: (row) => (row as LeaveRequest).from_date },
                  { key: "to_date", label: "To", value: (row) => (row as LeaveRequest).to_date },
                  { key: "days", label: "Days", value: (row) => (row as LeaveRequest).days },
                  { key: "status", label: "Status", value: (row) => (row as LeaveRequest).status },
                  { key: "reason", label: "Reason", value: (row) => (row as LeaveRequest).reason ?? "" },
                ],
              }}
            />
        }
      />
    </div>
  );
}

export function RequestDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const base = useLocation().pathname.startsWith("/staff-app/") ? "/staff-app/leave" : "/teams/leave";
  const { data: r, loading, error, reload } = useFetch<LeaveRequest & {
    balance?: Balance | null;
    can_decide: boolean;
    can_cancel: boolean;
    can_curtail?: boolean;
    days_list?: { leave_date: string; fraction: number }[];
    approval: { decision_note: string | null; decided_by_name: string | null; decided_at: string | null } | null;
  }>(id ? `/leave/requests/${id}` : null);
  const [mode, setMode] = useState<"approve" | "reject" | "cancel" | null>(null);
  const [curtailOpen, setCurtailOpen] = useState(false);
  const d = r && r.id === id ? r : null;
  const refresh = () => { void reload(); onChanged(); };
  const decide = !!d?.can_decide;
  const canCurtail = !!d?.can_curtail;
  const weekday = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long" });
  const decidedBy = d?.approval?.decided_by_name;
  const step: NextStep | null = !d ? null
    : d.status === "pending_approval" ? { title: "This leave waits for a decision", detail: decide ? "Approve it, or reject it with a reason." : "The person who approves leave has to decide.", action: decide ? "approve" : null }
      : d.status === "approved" ? { title: `Approved${decidedBy ? ` by ${decidedBy}` : ""}`, detail: "The days are marked as leave in attendance.", action: null, done: true }
        : d.status === "rejected" ? { title: `Rejected${decidedBy ? ` by ${decidedBy}` : ""}`, detail: "No days were taken from the balance.", action: null, done: true }
          : { title: "This leave is cancelled", detail: "The days went back to the balance.", action: null, done: true };
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading && !d} error={error} title={d?.req_no ?? "Leave"} badge={d && <StatusBadge value={d.status} />}
      subtitle={d && `${d.staff_name ?? ""} · ${d.type_name}`} icon={CalendarDays} eyebrow="Leave request"
      facts={d ? [
        { icon: UserRound, label: "Person", value: [d.staff_name, d.staff_code].filter(Boolean).join(" · ") || "—" },
        ...(d.location_name ? [{ icon: MapPin, label: "Works at", value: d.location_name }] : []),
        { icon: Clock, label: "Asked on", value: formatDateTime(d.created_at) },
      ] : undefined}
      figures={d ? [
        { label: "Days", value: d.days, sub: d.half_day ? "half day" : "days counted as leave", icon: CalendarDays },
        { label: "From", value: formatDate(d.from_date), sub: weekday(d.from_date), icon: CalendarCheck },
        { label: "To", value: formatDate(d.to_date), sub: weekday(d.to_date), icon: CalendarMinus },
        ...(d.balance ? [{ label: "Balance left", value: d.balance.unlimited ? "No limit" : d.balance.balance, sub: d.balance.unlimited ? `${d.balance.used} used this year` : `of ${d.balance.quota + d.balance.carried} for the year`, icon: Wallet, tone: !d.balance.unlimited && d.balance.balance <= 0 ? "warn" as const : "default" as const }] : []),
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={decide ? <Button onClick={() => setMode("approve")}><Check className="h-4 w-4" /> Approve</Button> : undefined} /> : undefined}
      side={d ? <Panel title="Details"><Facts cols={2} items={[
        ["Type", `${d.type_name}${d.paid ? "" : " (unpaid)"}`],
        ["Asked by", d.requested_by_name],
        ["Reason", d.reason],
        ["Decided by", decidedBy],
        ["Decided on", d.approval?.decided_at ? formatDateTime(d.approval.decided_at) : null],
        ["Decision note", d.approval?.decision_note],
      ].filter(([, v]) => v) as [string, string][]} /></Panel> : undefined}
      actions={d && <>
        {decide && <Button data-keep="" size="sm" variant="outline" onClick={() => setMode("reject")}><X className="h-4 w-4" /> Reject</Button>}
        <Button size="sm" variant="outline" disabled={!d.can_edit} title={!d.can_edit ? "Only a waiting request can be changed, by the person who asked or a leave manager. For approved leave, cancel it or correct Attendance." : undefined} asChild={!!d.can_edit}>{d.can_edit ? <Link to={`${base}/${d.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link> : <><Pencil className="h-4 w-4" /> Edit</>}</Button>
        {canCurtail && <Button size="sm" variant="outline" onClick={() => setCurtailOpen(true)}><Scissors className="h-4 w-4" /> Give days back</Button>}
        {d.can_cancel && <Button size="sm" variant="destructiveOutline" onClick={() => setMode("cancel")}>Cancel leave</Button>}
      </>}>
      {d && (d.days_list?.length ?? 0) > 0 && (
        <DrawerSection title={`Days counted (${d.days_list!.length})`}>
          <MiniTable
            rows={d.days_list!}
            columns={[
              { label: "Date", render: (x) => formatDate(x.leave_date) },
              { label: "Day", render: (x) => new Date(`${x.leave_date}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long" }) },
              { label: "Counted", align: "right", render: (x) => (x.fraction < 1 ? "0.5 day (half)" : "1 day") },
            ]}
          />
        </DrawerSection>
      )}
      {mode && d && <ReasonDialog title={mode === "approve" ? `Approve ${d.req_no}` : mode === "reject" ? `Reject ${d.req_no}` : `Cancel ${d.req_no}`} submit={mode === "approve" ? "Approve" : mode === "reject" ? "Reject" : "Cancel leave"}
        destructive={mode !== "approve"} optional={mode !== "reject"} label={mode === "approve" ? "Note" : "Reason"}
        description={mode === "approve" ? "The days are marked as leave in attendance." : mode === "cancel" ? "The days go back to the balance and attendance." : undefined}
        onClose={() => setMode(null)} onSubmit={async (note) => { const res = await api.post(`/leave/requests/${d.id}/${mode}`, mode === "cancel" ? { reason: note || null } : { note: note || null }); refresh(); return res; }} />}
      {curtailOpen && d && (
        <CurtailLeaveDialog
          req={d}
          daysList={d.days_list ?? []}
          onClose={() => setCurtailOpen(false)}
          onSaved={() => { setCurtailOpen(false); refresh(); }}
        />
      )}
    </RecordDrawer>
  );
}

function CurtailLeaveDialog({
  req,
  daysList,
  onClose,
  onSaved,
}: {
  req: LeaveRequest;
  daysList: { leave_date: string; fraction: number }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const allDates = daysList.map((d) => d.leave_date);
  const [selectedDates, setSelectedDates] = useState<string[]>(() => {
    const today = todayIso();
    const upcoming = allDates.filter((d) => d >= today);
    return upcoming.length > 0 ? upcoming : allDates;
  });
  const [reason, setReason] = useState("");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Give days back · ${req.req_no}`}
      description="The person came back early. The days you choose go back to attendance and to their leave balance."
      size="sm"
      submitLabel="Give these days back"
      disabled={selectedDates.length === 0 || !reason.trim()}
      onSubmit={async () => {
        const res = await api.post(`/leave/requests/${req.id}/curtail`, {
          dates: selectedDates,
          reason: reason.trim(),
        });
        onSaved();
        return res;
      }}
    >
      {allDates.length > 0 && (
        <Field label="Days to give back" required>
          <ChoiceChips
            multiple
            value={selectedDates}
            onChange={(v) => setSelectedDates(v as string[])}
            options={daysList.map((d) => ({
              value: d.leave_date,
              label: `${formatDate(d.leave_date)}${d.fraction < 1 ? " (½)" : ""}`,
            }))}
          />
        </Field>
      )}
      <Field label="Reason" required>
        <Textarea
          autoFocus
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. Returned early to work on day 2"
        />
      </Field>
    </FormDialog>
  );
}

/** A manager puts in leave for someone (a phone call, a sick day). The person's own requests come from the Staff app. */
export function RequestDialog({ onClose, onDone, self = false, onDirtyChange, initial }: { onClose: () => void; onDone: (id?: number | null) => void; self?: boolean; onDirtyChange?: (dirty: boolean) => void; initial?: LeaveRequest }) {
  const { data: types } = useFetch<LeaveType[]>("/leave/types");
  const [initialDate] = useState(todayIso);
  const [f, setF] = useState({ staff_id: initial ? String(initial.staff_id) : "", leave_type_id: initial ? String(initial.leave_type_id) : "", from_date: initial?.from_date ?? initialDate, to_date: initial?.to_date ?? initialDate, half_day: initial?.half_day ?? false, reason: initial?.reason ?? "" });
  const [plan, setPlan] = useState<LeavePlan | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    onDirtyChange?.(f.staff_id !== "" || f.leave_type_id !== "" || f.from_date !== initialDate || f.to_date !== initialDate || f.half_day || f.reason !== "");
  }, [f, initialDate, onDirtyChange]);
  useEffect(() => {
    if (!f.leave_type_id || (!self && !f.staff_id)) { setPlan(null); return; }
    let live = true;
    api.get<LeavePlan>("/leave/preview", { staff_id: self ? undefined : f.staff_id, leave_type_id: f.leave_type_id, from_date: f.from_date, to_date: f.half_day ? f.from_date : f.to_date, half_day: f.half_day ? 1 : 0, request_id: initial?.id })
      .then((r) => { if (live) setPlan(r.data); }).catch(() => { if (live) setPlan(null); });
    return () => { live = false; };
  }, [f.staff_id, f.leave_type_id, f.from_date, f.to_date, f.half_day, self, initial?.id]);
  const active = (types ?? []).filter((t) => t.is_active);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={initial ? `Edit ${initial.req_no}` : self ? "Ask for leave" : "Leave for someone"} size="md" submitLabel={initial ? "Save changes" : "Send for approval"} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const body = { staff_id: self ? undefined : Number(f.staff_id), leave_type_id: Number(f.leave_type_id), from_date: f.from_date, to_date: f.half_day ? f.from_date : f.to_date, half_day: f.half_day, reason: f.reason || null, updated_at: initial?.updated_at };
        const r = initial ? await api.put(`/leave/requests/${initial.id}`, body, { idempotencyKey }) : await api.post("/leave/requests", body, { idempotencyKey });
        onDone((r.data as { id?: number } | null)?.id ?? null);
        return r;
      }}>
      <FieldGroup title="Leave" cols={2}>
      {!self && (
        <Field label="Person" required error={errors.staff_id}>
          <StaffSelect
            value={f.staff_id ? Number(f.staff_id) : null}
            onChange={(v) => setF({ ...f, staff_id: v ? String(v) : "" })}
            placeholder="Search person by name or code…"
          />
        </Field>
      )}
      <Field label="Leave type" required error={errors.leave_type_id}><NativeSelect value={f.leave_type_id} onChange={(v) => setF({ ...f, leave_type_id: v })} placeholder="Choose…" options={active.map((t) => ({ value: t.id, label: `${t.name}${t.paid ? "" : " (unpaid)"}` }))} /></Field>
        <Field label={f.half_day ? "Date" : "From"} required error={errors.from_date}><DateInput value={f.from_date} onChange={(v) => setF({ ...f, from_date: v, to_date: v > f.to_date ? v : f.to_date })} /></Field>
        {!f.half_day && <Field label="To" required error={errors.to_date}><DateInput value={f.to_date} min={f.from_date} onChange={(v) => setF({ ...f, to_date: v })} /></Field>}
      <SwitchRow label="Half day" checked={f.half_day} onChange={(v) => setF({ ...f, half_day: v })} />
      <Field label="Reason" className="sm:col-span-2" error={errors.reason}><Textarea rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Viral fever, family function" /></Field>
      </FieldGroup>
      {plan && (
        <div className={cn("rounded-md border px-3 py-2 text-sm", plan.ok && !plan.insufficient ? "border-success/30 bg-success/10 text-success" : "border-warning/30 bg-warning/10 text-warning")}>
          {plan.message ?? <><strong>{plan.days}</strong> working day{plan.days === 1 ? "" : "s"} of leave{plan.balance !== null ? ` · ${typeof plan.balance === "number" ? plan.balance : plan.balance.after} left after this` : ""}.</>}
          {plan.skipped.length > 0 && <span className="block text-xs">Not counted: {plan.skipped.map((s) => `${formatDate(s.date)} (${s.reason})`).join(", ")}</span>}
          {plan.insufficient && <span className="block text-xs">Not enough days left. Choose the unpaid leave type for the rest.</span>}
        </div>
      )}
    </FormDialog>
  );
}

type BalanceRow = { staff_id: number; code: string; name: string; role_title: string | null; location_name: string | null; balances: Balance[] };

function BalancesTab() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [search, setSearch] = useState("");
  const { data, loading } = useFetch<{ year: number; types: LeaveType[]; rows: BalanceRow[] }>("/leave/balances", { year, search: search || undefined });
  const types = data?.types ?? [];
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Previous year" onClick={() => setYear(year - 1)}><ChevronLeft className="h-4 w-4" /></Button>
        <span className="w-14 text-center font-semibold">{year}</span>
        <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Next year" onClick={() => setYear(year + 1)}><ChevronRight className="h-4 w-4" /></Button>
        <Input aria-label="Search staff by name or code" className="ml-auto h-9 w-56" placeholder="Search name or code" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <MiniTable rows={data?.rows ?? []} empty={loading ? "Loading…" : "Nobody to show."} columns={[
        { label: "Person", render: (r) => <span><span className="font-medium">{r.name}</span><span className="block text-xs text-muted-foreground">{r.code}{r.location_name ? ` · ${r.location_name}` : ""}</span></span> },
        ...types.map((t) => ({ label: `${t.code}${t.paid ? "" : " (unpaid)"}`, align: "right" as const, render: (r: BalanceRow) => {
          const b = r.balances.find((x) => x.leave_type_id === t.id);
          if (!b) return "—";
          if (b.unlimited) return <span className="text-xs">{b.used} used</span>;
          return <span><strong className={b.balance <= 0 ? "text-destructive" : ""}>{b.balance}</strong><span className="text-muted-foreground"> / {b.quota + b.carried}</span>{b.pending > 0 && <span className="block text-xs text-warning">{b.pending} waiting</span>}</span>;
        } })),
      ]} />
      <p className="text-xs text-muted-foreground">Left / for the year (the year's quota plus what was carried forward). Waiting requests already count against the balance.</p>
    </div>
  );
}

function CalendarTab() {
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const { data } = useFetch<{ month: string; weekly_off_day: number; days: { date: string; day: number; dow: number; holiday: string | null; people: { request_id: number; req_no: string; name: string; type: string; status: string; fraction: number }[] }[] }>("/leave/calendar", { month });
  const shift = (by: number) => { const [y, m] = month.split("-").map(Number); setMonth(new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7)); };
  const days = data?.days ?? [];
  const lead = days.length ? days[0].dow : 0;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft className="h-4 w-4" /></Button>
        <span className="w-36 text-center font-semibold">{new Date(`${month}-01T12:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</span>
        <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Next month" onClick={() => shift(1)}><ChevronRight className="h-4 w-4" /></Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-xs">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <div key={d} className="px-1 text-center font-semibold text-muted-foreground">{d}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`l${i}`} />)}
        {days.map((d) => (
          <div key={d.date} className={cn("min-h-20 rounded-md border bg-card p-1", (d.dow === data?.weekly_off_day || d.holiday) && "bg-muted/50")}>
            <p className="flex justify-between font-semibold"><span>{d.day}</span>{d.holiday && <span className="truncate text-xs font-normal text-accent-foreground" title={d.holiday}>{d.holiday}</span>}</p>
            {d.people.map((p) => <p key={`${p.request_id}-${d.date}`} className={cn("truncate rounded px-1", p.status === "approved" ? "bg-accent text-accent-foreground" : "bg-warning/10 text-warning")} title={`${p.req_no} ${p.type}${p.fraction < 1 ? " ½" : ""} (${p.status === "approved" ? "approved" : "waiting"})`}>{p.name}{p.fraction < 1 ? " ½" : ""}</p>)}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground"><span className="rounded bg-accent px-1">approved</span> <span className="rounded bg-warning/10 px-1">waiting for approval</span></p>
    </div>
  );
}

interface LeaveTypeDraft { id?: number; code: string; name: string; annual_quota: string; paid: boolean; carry_forward: boolean; is_active: boolean; version?: number }

function TypesTab() {
  const { data, reload } = useFetch<LeaveType[]>("/leave/types");
  const [form, setForm] = useState<LeaveTypeDraft | null>(null);
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button size="sm" onClick={() => setForm({ code: "", name: "", annual_quota: "", paid: true, carry_forward: false, is_active: true })}><Plus className="h-4 w-4" /> Add leave type</Button></div>
      <MiniTable rows={data ?? []} empty="Loading…" columns={[
        { label: "Code", render: (t) => <span className="font-mono font-semibold">{t.code}</span> }, { label: "Name", render: (t) => t.name },
        { label: "Days a year", align: "right", render: (t) => (t.annual_quota > 0 ? t.annual_quota : "No limit") }, { label: "Paid", render: (t) => (t.paid ? "Paid" : "Unpaid") },
        { label: "Carry forward", render: (t) => (t.carry_forward ? "Yes" : "No") }, { label: "Status", render: (t) => <StatusBadge value={t.is_active ? "active" : "inactive"} /> },
        { label: "", align: "right", render: (t) => <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Edit" onClick={() => setForm({ ...t, annual_quota: String(t.annual_quota) })}><Pencil className="h-4 w-4" /></Button> },
      ]} />
      {form && (
        <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.code}` : "Add leave type"} size="sm"
          onSubmit={async () => { const body = { code: form.code, name: form.name, annual_quota: form.annual_quota === "" ? 0 : Number(form.annual_quota), paid: !!form.paid, carry_forward: !!form.carry_forward, is_active: !!form.is_active }; const r = form.id ? await api.put(`/leave/types/${form.id}`, { ...body, version: versionOf(form) }) : await api.post("/leave/types", body); void reload(); return r; }}>
          <Field label="Name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Casual leave" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Code" required><CodeInput length={10} value={form.code} onChange={(v) => setForm({ ...form, code: v })} placeholder="e.g. CL" /></Field>
            <Field label="Days a year" hint="0 = no limit (for unpaid leave)"><NumberStepper allowDecimal step={0.5} uom="days" min={0} value={form.annual_quota} onChange={(v) => setForm({ ...form, annual_quota: v })} /></Field>
          </div>
          <SwitchRow label="Paid leave" checked={!!form.paid} onChange={(v) => setForm({ ...form, paid: v })} />
          <SwitchRow label="Unused days carry to next year" checked={!!form.carry_forward} onChange={(v) => setForm({ ...form, carry_forward: v })} />
          <SwitchRow label="In use" checked={!!form.is_active} onChange={(v) => setForm({ ...form, is_active: v })} />
        </FormDialog>
      )}
    </div>
  );
}

const deptLabel = (d: string) => (d === "*" ? "Every department" : DEPARTMENTS.find((x) => x.value === d)?.label ?? d);
const kindLabel = (k: ApprovalKind | string) => APPROVAL_KINDS.find((x) => x.value === k)?.label ?? k;

function RoutesTab() {
  const { can } = useAuth();
  const canEdit = can("settings.manage");
  const { data, loading, reload } = useFetch<ApprovalRouteRow[]>("/approval-routes");
  const [adding, setAdding] = useState(false);

  const remove = async (r: ApprovalRouteRow) => {
    if (!(await confirmAction({ title: `Remove ${r.user_name}?`, body: `${kindLabel(r.kind)} approver for ${deptLabel(r.department)}`, confirmLabel: "Remove", destructive: true }))) return;
    try {
      await api.delete(`/approval-routes/${r.id}`);
      toast.success("Approver removed");
      void reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          When a department (or Every department) has approvers set here for a kind, only they or the owner may approve requests for people in that department.
        </p>
        {canEdit && (
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Add approver
          </Button>
        )}
      </div>
      <MiniTable rows={data ?? []} empty={loading ? "Loading…" : "No approvers set yet. The usual people approve."} columns={[
        { label: "Approves", render: (r) => <span className="font-medium">{kindLabel(r.kind)}</span> },
        { label: "Department", render: (r) => deptLabel(r.department) },
        { label: "Approver", render: (r) => <span><span className="font-medium">{r.user_name}</span><span className="ml-2 text-xs text-muted-foreground">{r.role}</span></span> },
        ...(canEdit ? [{
          label: "", align: "right" as const,
          render: (r: ApprovalRouteRow) => (
            <Button size="icon" variant="outline" className="h-8 w-8" aria-label={`Remove ${r.user_name}`} onClick={() => void remove(r)}>
              <Trash2 className="h-4 w-4" />
            </Button>
          ),
        }] : []),
      ]} />
      {adding && <AddRouteDialog onClose={() => setAdding(false)} onDone={() => { setAdding(false); void reload(); }} />}
    </div>
  );
}

function AddRouteDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const canUsers = can("users.manage");
  const users = useFetch<{ user_id: number; name: string; role_label: string }[]>(canUsers ? "/users" : null, canUsers ? { per_page: 200 } : undefined);
  const staff = useFetch<StaffOption[]>(!canUsers ? "/staff/options" : null);
  const [f, setF] = useState<{ kind: ApprovalKind; department: string; user_id: string }>({ kind: "leave", department: "*", user_id: "" });

  const userOptions = canUsers
    ? (users.data ?? []).map((u) => ({ value: String(u.user_id), label: `${u.name} · ${u.role_label}` }))
    : Array.from(new Map((staff.data ?? []).filter((s) => s.user_id !== null).map((s) => [s.user_id!, s.name])).entries())
        .map(([uid, name]) => ({ value: String(uid), label: name }));

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Add an approver" size="sm"
      submitLabel="Add approver" disabled={!f.user_id}
      onSubmit={async () => {
        const r = await api.post("/approval-routes", { kind: f.kind, department: f.department, user_id: Number(f.user_id) });
        onDone();
        return r;
      }}>
      <Field label="Approves" required>
        <ChoiceChips value={f.kind} onChange={(v) => setF({ ...f, kind: String(v) as ApprovalKind })} options={APPROVAL_KINDS} />
      </Field>
      <Field label="Department" required>
        <NativeSelect value={f.department} onChange={(v) => setF({ ...f, department: v })}
          options={[{ value: "*", label: "Every department" }, ...DEPARTMENTS]} />
      </Field>
      <Field label="Approver" required>
        <RecordCombobox value={f.user_id} onChange={(v) => setF({ ...f, user_id: v })} placeholder="Search user by name…" options={userOptions} />
      </Field>
    </FormDialog>
  );
}
