import { useEffect, useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { Link, useSearchParams } from "react-router-dom";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { CalendarCheck, CalendarDays, CalendarPlus, CalendarX, Check, ChevronLeft, ChevronRight, Clock, MapPin, Pencil, Plus, Trash2, UserCheck, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { DrawerSection, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect } from "@/components/erp/Pickers";
import { ChoiceChips, DateInput, MonthInput, NumberStepper, SwitchRow, TimeInput } from "@/components/forms";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, todayIso } from "@/lib/format";
import { loadFileUrl } from "@/lib/fileCache";
import { cn } from "@/lib/utils";
import { qty } from "@/lib/units";
import { versionOf } from "@/lib/editVersion";
import type { StaffOption, WorkShiftRow } from "./shared";

interface Rules { weekly_off_day: number; weekly_off_name: string; work_start_time: string; late_after_minutes: number }
interface Cell { date: string; status: string; recorded: boolean; holiday: string | null; record_id: number | null; check_in_at: string | null; check_out_at: string | null; late_minutes: number; early_minutes?: number; worked_minutes: number; overtime_minutes: number; overtime_status?: "none" | "pending" | "approved" | "rejected"; overtime_note?: string | null; source: string | null; note: string | null; leave_code: string | null; leave_req_no: string | null; leave_half: boolean; half_worked?: boolean }
interface DayRow extends Cell { staff_id: number; code: string; name: string; role_title: string | null; department: string | null; location_name: string | null; shift_hours: number; short_day: boolean; in_lat: number | null; in_lng: number | null; in_accuracy: number | null; out_lat?: number | null; out_lng?: number | null; out_accuracy?: number | null; photo_file_id: number | null; out_photo_file_id?: number | null; marked_by_name: string | null; can_approve_ot?: boolean }
interface DayData { date: string; is_today: boolean; weekday: string; rows: DayRow[]; summary: Record<string, number>; rules: Rules; holiday: { name: string } | null }
interface Totals { present: number; half_day: number; absent: number; leave: number; week_off: number; holiday: number; late: number; worked_minutes: number; overtime_minutes: number; pending_overtime_minutes?: number; not_marked: number }
interface MonthData { month: string; dates: { date: string; day: number; dow: number; holiday: string | null }[]; rows: { staff_id: number; code: string; name: string; role_title: string | null; location_name: string | null; is_active: boolean; days: string[]; totals: Totals }[]; day_present: number[]; rules: Rules; is_current: boolean }
interface Holiday { id: number; holiday_date: string; name: string; location_id: number | null; location_name?: string | null }

const MARKS = [{ value: "present", label: "Present" }, { value: "half_day", label: "Half day" }, { value: "absent", label: "Absent" }, { value: "week_off", label: "Weekly off" }, { value: "holiday", label: "Holiday" }];
const CODE_STYLE: Record<string, string> = { P: "bg-success/10 text-success", "P!": "bg-warning/10 text-warning", HD: "bg-primary/10 text-primary", A: "bg-destructive/10 text-destructive", L: "bg-accent text-accent-foreground", HL: "bg-accent text-accent-foreground", H: "bg-muted text-muted-foreground", WO: "bg-muted text-muted-foreground", "-": "text-muted-foreground" };
/** "25 min late", "2 h 05 min late". */
const lateText = (m: number) => (m < 60 ? `${m} min late` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min late`);
const earlyText = (m: number) => (m < 60 ? `${m} min early` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min early`);
const time = (dt: string | null) => (dt ? new Date(dt.replace(" ", "T")).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "—");
const hm = (mins: number) => (mins ? `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m` : "—");
const shiftMonth = (m: string, by: number) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + by, 1)).toISOString().slice(0, 7); };

/** TM-05 Attendance — check-ins from the Staff app, today's register, the monthly grid, holidays, work shifts and the weekly off. */
export default function Attendance() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "today";
  useOpenRedirect((id) => `/teams/attendance/${id}?month=${params.get("month") || todayIso().slice(0, 7)}`);
  const setTab = (t: string) => { const p = new URLSearchParams(params); if (t === "today") p.delete("tab"); else p.set("tab", t); setParams(p, { replace: true }); };
  const [location, setLocation] = useState<number | null>(null);
  return (
    <Screen code="TM-05" title="Attendance" subtitle="Who came, who is late, and who is away" description="Staff check in on the Staff app. A working day with no record counts as absent.">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ListTabs ariaLabel="Attendance" value={tab} onValueChange={setTab} tabs={[
          { value: "today", label: "Day" },
          { value: "month", label: "Month" },
          { value: "holidays", label: "Holidays" },
          ...(can(["attendance.manage", "payroll.view"]) ? [{ value: "shifts", label: "Work shifts" }] : []),
          ...(can("attendance.manage") ? [{ value: "rules", label: "Weekly off and timing" }] : []),
        ]} />
        {(tab === "today" || tab === "month") && <div className="w-fit min-w-[14rem] max-w-full"><LocationSelect create={false} aria-label="Filter by location" value={location} onChange={setLocation} placeholder="All locations" /></div>}
      </div>
      {tab === "today" && <DayTab location={location} />}
      {tab === "month" && <MonthTab location={location} />}
      {tab === "holidays" && <HolidaysTab />}
      {tab === "shifts" && <ShiftsTab />}
      {tab === "rules" && <RulesTab />}
    </Screen>
  );
}

function DayTab({ location }: { location: number | null }) {
  const { can } = useAuth();
  const [date, setDate] = useState(todayIso());
  const [search, setSearch] = useState("");
  const { data, loading, reload } = useFetch<DayData>("/attendance/day", { date, location_id: location ?? undefined, search: search || undefined });
  const [picked, setPicked] = useState<number[]>([]);
  const [mark, setMark] = useState<{ ids: number[]; row?: DayRow } | null>(null);
  const [rejectOt, setRejectOt] = useState<{ recordId: number; name: string } | null>(null);
  const s = data?.summary ?? {};
  const manage = can("attendance.manage");
  const rows = data?.rows ?? [];
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const approveOt = async (recordId: number) => {
    try {
      await api.post(`/attendance/records/${recordId}/overtime`, { approve: true });
      toast.success("Overtime approved");
      void reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-md border bg-background px-1">
          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Previous day" onClick={() => setDate(addDays(date, -1))}><ChevronLeft className="h-4 w-4" /></Button>
          <DateInput aria-label="Register date" presets={[]} className="h-8 w-40 border-0 shadow-none [&_input]:h-8 [&_input]:w-40 [&_input]:border-0 [&_input]:shadow-none" value={date} max={todayIso()} onChange={(v) => v && setDate(v)} />
          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Next day" disabled={date >= todayIso()} title={date >= todayIso() ? "Cannot view future attendance" : "Next day"} onClick={() => setDate(addDays(date, 1))}><ChevronRight className="h-4 w-4" /></Button>
        </div>
        <span className="text-sm text-muted-foreground">{data?.weekday}{data?.holiday ? ` · Holiday: ${data.holiday.name}` : ""}</span>
        <Input aria-label="Search staff by name or code" className="ml-auto h-9 w-56" placeholder="Search name or code" value={search} onChange={(e) => setSearch(e.target.value)} />
        {manage && <Button size="sm" disabled={!picked.length} onClick={() => setMark({ ids: picked })}><UserCheck className="h-4 w-4" /> Mark {picked.length || ""} selected</Button>}
      </div>
      <FigureRow items={[
        { label: "People", value: String(s.total ?? 0), sub: `${(s.week_off ?? 0) + (s.holiday ?? 0)} on weekly off or holiday`, icon: Users },
        { label: "Present", value: String((s.present ?? 0) + (s.half_day ?? 0) * 0.5), tone: "good", sub: (s.half_day ?? 0) > 0 ? `${s.half_day} half day${s.half_day === 1 ? "" : "s"}` : "no half days", icon: UserCheck },
        { label: "Late", value: String(s.late ?? 0), tone: s.late ? "warn" : undefined, sub: "came after the start time", icon: Clock },
        { label: data?.is_today ? "Not in yet" : "Absent", value: String(data?.is_today ? s.not_in ?? 0 : s.absent ?? 0), tone: (data?.is_today ? s.not_in : s.absent) ? "warn" : undefined, sub: `${s.on_leave ?? 0} on leave`, icon: CalendarX },
      ]} />
      <MiniTable rows={rows} empty={loading ? "Loading…" : "Nobody here. Add people under Staff."} columns={[
        ...(manage ? [{ label: "", render: (r: DayRow) => <Checkbox aria-label={`Select ${r.name}`} checked={picked.includes(r.staff_id)} onCheckedChange={() => toggle(r.staff_id)} /> }] : []),
        { label: "Person", render: (r) => <span><Link className="font-medium text-primary hover:underline" to={`/teams/attendance/${r.staff_id}?month=${date.slice(0, 7)}`}>{r.name}</Link><span className="block text-xs text-muted-foreground">{r.code}{r.role_title ? ` · ${r.role_title}` : ""}{r.location_name ? ` · ${r.location_name}` : ""}</span></span> },
        { label: "Status", render: (r) => <span className="flex flex-wrap items-center gap-1"><StatusBadge value={r.status} />{!r.recorded && r.status === "absent" && <span className="text-xs text-muted-foreground">{data?.is_today ? "not in yet" : "no record"}</span>}{r.leave_code && <span className="text-xs text-accent-foreground">{r.leave_code}{r.leave_half ? " ½" : ""}</span>}</span> },
        { label: "In", render: (r) => <span>{time(r.check_in_at)}{r.late_minutes > 0 && <span className="block text-xs font-semibold text-warning">{lateText(r.late_minutes)}</span>}</span> },
        { label: "Out", render: (r) => <span>{time(r.check_out_at)}{(r.early_minutes ?? 0) > 0 && <span className="block text-xs font-semibold text-warning">{earlyText(r.early_minutes!)}</span>}{r.short_day && <span className="block text-xs text-destructive">short day</span>}</span> },
        {
          label: "Worked",
          align: "right",
          render: (r) => (
            <span>
              {hm(r.worked_minutes)}
              {r.overtime_minutes > 0 && (
                <span className="mt-0.5 flex flex-wrap items-center justify-end gap-1 text-xs text-success">
                  <span>+{hm(r.overtime_minutes)} OT</span>
                  {r.overtime_status && r.overtime_status !== "none" && <StatusBadge value={r.overtime_status} />}
                  {r.can_approve_ot && r.record_id && r.overtime_status !== "approved" && (
                    <Button size="sm" variant="outline" className="h-5 px-1.5 text-xs" aria-label={`Approve overtime for ${r.name}`} onClick={() => void approveOt(r.record_id!)}>
                      <Check className="h-3 w-3" /> Approve OT
                    </Button>
                  )}
                  {r.can_approve_ot && r.record_id && r.overtime_status === "pending" && (
                    <Button size="sm" variant="outline" className="h-5 px-1.5 text-xs" aria-label={`Reject overtime for ${r.name}`} onClick={() => setRejectOt({ recordId: r.record_id!, name: r.name })}>
                      <X className="h-3 w-3" /> Reject
                    </Button>
                  )}
                </span>
              )}
            </span>
          ),
        },
        {
          label: "How",
          render: (r) => (
            <span className="text-xs">
              {r.source === "app" ? (
                <>
                  App
                  {r.in_lat !== null && (
                    <a className="ml-1 inline-flex items-center text-primary hover:underline" href={`https://maps.google.com/?q=${r.in_lat},${r.in_lng}`} target="_blank" rel="noreferrer">
                      <MapPin className="h-3 w-3" />in map
                    </a>
                  )}
                  {r.photo_file_id && (
                    <Button type="button" size="sm" variant="outline" className="ml-1 h-6 px-2 text-xs" onClick={() => { void loadFileUrl(r.photo_file_id!, "full").then((u) => window.open(u, "_blank")).catch((e) => toast.error(errorMessage(e))); }}>
                      in photo
                    </Button>
                  )}
                  {r.out_lat != null && r.out_lng != null && (
                    <a className="ml-1 inline-flex items-center text-primary hover:underline" href={`https://maps.google.com/?q=${r.out_lat},${r.out_lng}`} target="_blank" rel="noreferrer">
                      <MapPin className="h-3 w-3" />out map
                    </a>
                  )}
                  {r.out_photo_file_id && (
                    <Button type="button" size="sm" variant="outline" className="ml-1 h-6 px-2 text-xs" onClick={() => { void loadFileUrl(r.out_photo_file_id!, "full").then((u) => window.open(u, "_blank")).catch((e) => toast.error(errorMessage(e))); }}>
                      out photo
                    </Button>
                  )}
                </>
              ) : r.source === "manual" ? (
                `Marked${r.marked_by_name ? ` by ${r.marked_by_name}` : ""}`
              ) : (
                "—"
              )}
              {r.note && <span className="block text-muted-foreground">{r.note}</span>}
            </span>
          ),
        },
        ...(manage ? [{
          label: "",
          align: "right" as const,
          render: (r: DayRow) => (
            <Button size="sm" variant="outline" onClick={() => setMark({ ids: [r.staff_id], row: r })}>
              <Pencil className="h-3.5 w-3.5" /> {r.status === "on_leave" && !r.leave_half ? "Override leave" : r.recorded ? "Correct" : "Mark"}
            </Button>
          ),
        }] : []),
      ]} />
      {mark && <MarkDialog date={date} ids={mark.ids} row={mark.row} names={rows.filter((r) => mark.ids.includes(r.staff_id)).map((r) => r.name)} onClose={() => setMark(null)} onDone={() => { setPicked([]); void reload(); }} />}
      {rejectOt && (
        <ReasonDialog
          title={`Reject overtime · ${rejectOt.name}`}
          label="Why is this overtime rejected?"
          submit="Reject overtime"
          onClose={() => setRejectOt(null)}
          onSubmit={async (note) => {
            const r = await api.post(`/attendance/records/${rejectOt.recordId}/overtime`, { approve: false, note });
            void reload();
            return r;
          }}
        />
      )}
    </div>
  );
}

const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const hhmm = (dt: string | null) => (dt ? dt.slice(11, 16) : "");

function MarkDialog({ date, ids, row, names, onClose, onDone }: { date: string; ids: number[]; row?: DayRow; names: string[]; onClose: () => void; onDone: () => void }) {
  const one = ids.length === 1;
  const isOnLeave = row?.status === "on_leave";
  const initialIn = hhmm(row?.check_in_at ?? null);
  const initialOut = hhmm(row?.check_out_at ?? null);
  const [f, setF] = useState({
    status: row && row.recorded && MARKS.some((m) => m.value === row.status) ? row.status : "present",
    note: "",
    in: initialIn,
    out: initialOut,
    ot: row?.overtime_minutes ? String(row.overtime_minutes) : "",
    next_day: Boolean(initialIn && initialOut && initialOut <= initialIn),
    override_leave: isOnLeave,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const timed = one && ["present", "half_day"].includes(f.status);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`${row?.recorded ? "Correct" : "Mark"} ${formatDate(date)}`} size="md" onFieldErrors={setErrors}
      description={`${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}. Every change keeps who made it and why.`}
      onSubmit={async () => {
        const r = await api.post("/attendance/mark", {
          staff_ids: ids,
          date,
          status: f.status,
          note: f.note,
          check_in_time: timed && f.in ? f.in : null,
          check_out_time: timed && f.out ? f.out : null,
          overtime_minutes: one && f.ot !== "" ? Number(f.ot) : null,
          next_day: timed && f.next_day,
          override_leave: f.override_leave,
        });
        onDone();
        return r;
      }}>
      <Field label="Status" required error={errors.status}><ChoiceChips value={f.status} onChange={(v) => setF({ ...f, status: String(v) })} options={MARKS} /></Field>
      {isOnLeave && (
        <SwitchRow
          label={`Came to work on a leave day (${row?.leave_code ?? "Leave"}${row?.leave_req_no ? ` · ${row.leave_req_no}` : ""})`}
          hint="This day is taken out of the leave and goes back to the leave balance"
          checked={f.override_leave}
          onChange={(v) => setF({ ...f, override_leave: v })}
        />
      )}
      {timed && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Check-in" error={errors.check_in_time}><TimeInput value={f.in} onChange={(v) => setF({ ...f, in: v, next_day: Boolean(v && f.out && f.out <= v) || f.next_day })} className="w-full" /></Field>
            <Field label="Check-out" error={errors.check_out_time}><TimeInput value={f.out} onChange={(v) => setF({ ...f, out: v, next_day: Boolean(f.in && v && v <= f.in) || f.next_day })} className="w-full" /></Field>
            <Field label="Overtime (min)" error={errors.overtime_minutes}><NumberStepper uom="min" min={0} value={f.ot} onChange={(v) => setF({ ...f, ot: v })} /></Field>
          </div>
          <SwitchRow
            label="Check-out is on the next day"
            hint="For night shifts that end the next day"
            checked={f.next_day}
            onChange={(v) => setF({ ...f, next_day: v })}
          />
        </>
      )}
      <Field label="Note" required error={errors.note}><Textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Forgot to check in; came at 9:40" /></Field>
    </FormDialog>
  );
}

function MonthTab({ location }: { location: number | null }) {
  const [params] = useSearchParams();
  const [month, setMonth] = useState(params.get("month") || todayIso().slice(0, 7));
  const { data, loading } = useFetch<MonthData>("/attendance/month", { month, location_id: location ?? undefined });
  const dates = data?.dates ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-md border bg-background px-1">
          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
          <MonthInput aria-label="Register month" quick={false} className="[&_input]:h-8 [&_input]:w-44 [&_input]:border-0 [&_input]:shadow-none" value={month} onChange={(v) => v && setMonth(v)} />
          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
        </div>
        <p className="text-xs text-muted-foreground">P present · P! late · HD half day · A absent · L leave · H holiday · WO weekly off ({data?.rules.weekly_off_name ?? "Sunday"})</p>
      </div>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full border-collapse text-xs">
          <thead className="sticky top-0 bg-muted/60">
            <tr>
              <th className="sticky left-0 z-10 min-w-40 bg-muted px-2 py-1.5 text-left">Person</th>
              {dates.map((d) => <th key={d.date} title={d.holiday ?? undefined} className={cn("min-w-7 px-0.5 py-1.5 text-center font-medium", d.dow === (data?.rules.weekly_off_day ?? 0) && "text-muted-foreground", d.holiday && "text-accent-foreground")}>{d.day}</th>)}
              <th className="px-1.5 text-right">P</th><th className="px-1.5 text-right">A</th><th className="px-1.5 text-right">L</th><th className="px-1.5 text-right">Late</th><th className="px-1.5 text-right">OT</th>
            </tr>
          </thead>
          <tbody>
            {(data?.rows ?? []).map((r) => (
              <tr key={r.staff_id} className="border-t">
                <td className="sticky left-0 z-10 bg-card px-2 py-1"><Link className="font-medium text-primary hover:underline" to={`/teams/attendance/${r.staff_id}?month=${month}`}>{r.name}</Link><span className="block text-xs text-muted-foreground">{r.code}{r.location_name ? ` · ${r.location_name}` : ""}</span></td>
                {r.days.map((c, i) => <td key={i} className="px-0.5 py-1 text-center"><span className={cn("inline-block min-w-6 rounded px-0.5 font-semibold", CODE_STYLE[c] ?? "")}>{c}</span></td>)}
                <td className="px-1.5 text-right tabular-nums">{r.totals.present + r.totals.half_day * 0.5}</td>
                <td className={cn("px-1.5 text-right tabular-nums", r.totals.absent && "font-semibold text-destructive")}>{r.totals.absent}</td>
                <td className="px-1.5 text-right tabular-nums">{r.totals.leave}</td>
                <td className={cn("px-1.5 text-right tabular-nums", r.totals.late && "text-warning")}>{r.totals.late}</td>
                <td className="px-1.5 text-right tabular-nums">{r.totals.overtime_minutes ? hm(r.totals.overtime_minutes) : ""}</td>
              </tr>
            ))}
            {!data?.rows.length && <tr><td colSpan={dates.length + 6} className="px-3 py-10 text-center text-muted-foreground">{loading ? "Loading…" : "Nobody to show for this month."}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface HolidayDraft { id?: number; holiday_date: string; name: string; location_id: number | null; version?: number }

function HolidaysTab() {
  const { can } = useAuth();
  const [year, setYear] = useState(new Date().getFullYear());
  const { data, reload } = useFetch<{ year: number; rows: Holiday[] }>("/holidays", { year });
  const [form, setForm] = useState<HolidayDraft | null>(null);
  const manage = can("attendance.manage");
  const remove = async (h: Holiday) => {
    if (!(await confirmAction({ title: `Remove ${h.name}?`, body: formatDate(h.holiday_date), confirmLabel: "Remove", destructive: true }))) return;
    try { await api.delete(`/holidays/${h.id}`); toast.success("Holiday removed"); void reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Previous year" onClick={() => setYear(year - 1)}><ChevronLeft className="h-4 w-4" /></Button>
        <span className="w-14 text-center font-semibold">{year}</span>
        <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Next year" onClick={() => setYear(year + 1)}><ChevronRight className="h-4 w-4" /></Button>
        {manage && <Button size="sm" className="ml-auto" onClick={() => setForm({ holiday_date: `${year}-01-01`, name: "", location_id: null })}><CalendarPlus className="h-4 w-4" /> Add holiday</Button>}
      </div>
      <MiniTable rows={data?.rows ?? []} empty="No holidays set for this year." columns={[
        { label: "Date", render: (h) => <span className="font-medium">{formatDate(h.holiday_date)}<span className="block text-xs text-muted-foreground">{new Date(`${h.holiday_date}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long" })}</span></span> },
        { label: "Holiday", render: (h) => h.name }, { label: "Where", render: (h) => h.location_name ?? "Every location" },
        ...(manage ? [{ label: "", align: "right" as const, render: (h: Holiday) => <span className="flex justify-end gap-1"><Button size="icon" variant="outline" className="h-8 w-8" aria-label="Edit" onClick={() => setForm({ ...h })}><Pencil className="h-4 w-4" /></Button><Button size="icon" variant="outline" className="h-8 w-8" aria-label="Remove" onClick={() => remove(h)}><Trash2 className="h-4 w-4" /></Button></span> }] : []),
      ]} />
      {form && (
        <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? "Edit holiday" : "Add holiday"} size="sm"
          onSubmit={async () => { const body = { holiday_date: form.holiday_date, name: form.name, location_id: form.location_id || null }; const r = form.id ? await api.put(`/holidays/${form.id}`, { ...body, version: versionOf(form) }) : await api.post("/holidays", body); void reload(); return r; }}>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Date" required><DateInput value={form.holiday_date} onChange={(v) => setForm({ ...form, holiday_date: v })} /></Field>
            <Field label="Name" required className="col-span-2"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Pongal" /></Field>
          </div>
          <Field label="Only at" hint="Leave empty for every location"><LocationSelect value={form.location_id} onChange={(v) => setForm({ ...form, location_id: v })} placeholder="Every location" /></Field>
        </FormDialog>
      )}
    </div>
  );
}

interface ShiftDraft { id?: number; name: string; start_time: string; end_time: string; grace_minutes: string; is_active: boolean }

function ShiftsTab() {
  const { can } = useAuth();
  const manage = can("attendance.manage");
  const { data, loading, reload } = useFetch<WorkShiftRow[]>("/work-shifts");
  const [form, setForm] = useState<ShiftDraft | null>(null);
  const [assignShift, setAssignShift] = useState<WorkShiftRow | null>(null);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Late, early and overtime follow the person&apos;s shift. People without a shift follow the usual timing.
        </p>
        {manage && (
          <Button size="sm" onClick={() => setForm({ name: "", start_time: "09:30", end_time: "18:30", grace_minutes: "10", is_active: true })}>
            <Plus className="h-4 w-4" /> Add shift
          </Button>
        )}
      </div>

      <MiniTable rows={data ?? []} empty={loading ? "Loading…" : "No work shifts yet. Everyone follows the usual timing."} columns={[
        { label: "Shift", render: (s) => <span className="inline-flex items-center gap-1.5 font-medium"><Clock className="h-3.5 w-3.5 text-muted-foreground" /> {s.name}</span> },
        { label: "Timing", render: (s) => <span className="tabular-nums">{s.start_time.slice(0, 5)} – {s.end_time.slice(0, 5)}<span className="ml-2 text-xs text-muted-foreground">({s.grace_minutes} min late allowed)</span></span> },
        { label: "People", render: (s) => <span><span className="font-medium tabular-nums">{s.staff_count}</span>{s.staff_names && <span className="block max-w-md truncate text-xs text-muted-foreground" title={s.staff_names}>{s.staff_names}</span>}</span> },
        { label: "Status", render: (s) => <StatusBadge value={s.is_active ? "active" : "inactive"} /> },
        ...(manage ? [{
          label: "", align: "right" as const,
          render: (s: WorkShiftRow) => (
            <span className="flex justify-end gap-1">
              {s.is_active && (
                <Button size="sm" variant="outline" onClick={() => setAssignShift(s)}>
                  <Users className="h-3.5 w-3.5" /> Assign
                </Button>
              )}
              <Button size="icon" variant="outline" className="h-8 w-8" aria-label={`Edit ${s.name}`}
                onClick={() => setForm({ id: s.id, name: s.name, start_time: s.start_time.slice(0, 5), end_time: s.end_time.slice(0, 5), grace_minutes: String(s.grace_minutes), is_active: s.is_active })}>
                <Pencil className="h-4 w-4" />
              </Button>
            </span>
          ),
        }] : []),
      ]} />

      {form && (
        <FormDialog open onOpenChange={(o) => !o && setForm(null)}
          title={form.id ? `Edit ${form.name}` : "New work shift"} size="sm"
          disabled={!form.name.trim() || !form.start_time || !form.end_time}
          onSubmit={async () => {
            const body = {
              name: form.name.trim(),
              start_time: form.start_time.slice(0, 5),
              end_time: form.end_time.slice(0, 5),
              grace_minutes: form.grace_minutes === "" ? 0 : Number(form.grace_minutes),
              is_active: form.is_active,
            };
            const r = form.id
              ? await api.put(`/work-shifts/${form.id}`, body)
              : await api.post("/work-shifts", body);
            void reload();
            return r;
          }}>
          <Field label="Shift name" required>
            <Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Morning shift" />
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Starts at" required>
              <TimeInput value={form.start_time} onChange={(v) => setForm({ ...form, start_time: v })} className="w-full" />
            </Field>
            <Field label="Ends at" required hint="Can cross midnight">
              <TimeInput value={form.end_time} onChange={(v) => setForm({ ...form, end_time: v })} className="w-full" />
            </Field>
            <Field label="Late allowed (min)">
              <NumberStepper uom="min" min={0} value={form.grace_minutes} onChange={(v) => setForm({ ...form, grace_minutes: v })} />
            </Field>
          </div>
          {form.id && (
            <SwitchRow label="In use" checked={form.is_active} onChange={(v) => setForm({ ...form, is_active: v })} />
          )}
        </FormDialog>
      )}

      {assignShift && (
        <AssignShiftDialog
          shift={assignShift}
          onClose={() => setAssignShift(null)}
          onDone={() => { setAssignShift(null); void reload(); }}
        />
      )}
    </div>
  );
}

function AssignShiftDialog({ shift, onClose, onDone }: { shift: WorkShiftRow; onClose: () => void; onDone: () => void }) {
  const people = useFetch<StaffOption[]>("/staff/options");
  const [selected, setSelected] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);

  const staffList = people.data ?? [];
  const initialIds = staffList.filter((s) => s.work_shift_id === shift.id).map((s) => s.id);

  useEffect(() => {
    if (!touched && people.data) {
      setSelected(people.data.filter((s) => s.work_shift_id === shift.id).map((s) => String(s.id)));
    }
  }, [people.data, shift.id, touched]);

  const initialSet = new Set(initialIds);
  const nextIds = selected.map(Number);
  const nextSet = new Set(nextIds);
  const toAssign = nextIds.filter((id) => !initialSet.has(id));
  const toClear = initialIds.filter((id) => !nextSet.has(id));
  const hasChanges = toAssign.length > 0 || toClear.length > 0;

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title={`Choose people · ${shift.name}`}
      description={`${shift.start_time.slice(0, 5)}–${shift.end_time.slice(0, 5)}. Tick people for this shift, or untick to put them back on the usual timing.`}
      size="md" submitLabel="Save assignments" disabled={!people.data || !hasChanges}
      onSubmit={async () => {
        let lastRes: { message?: string } = { message: "Saved" };
        if (toAssign.length > 0) {
          lastRes = await api.post(`/work-shifts/${shift.id}/assign`, { staff_ids: toAssign });
        }
        if (toClear.length > 0) {
          lastRes = await api.post("/work-shifts/0/assign", { staff_ids: toClear });
        }
        onDone();
        return lastRes;
      }}>
      {!people.data ? (
        <p className="py-4 text-sm text-muted-foreground">Loading staff…</p>
      ) : (
        <Field label={`Staff (${selected.length} selected)`}>
          <ChoiceChips multiple value={selected}
            onChange={(v) => { setTouched(true); setSelected(v as string[]); }}
            options={staffList.map((s) => ({
              value: String(s.id),
              label: s.work_shift_id && s.work_shift_id !== shift.id ? `${s.name} (other shift)` : s.name,
            }))} />
        </Field>
      )}
    </FormDialog>
  );
}

export function RulesTab() {
  const { data, reload } = useFetch<Rules & { overrides: { id: number; code: string; name: string; weekly_off_day: number }[]; weekdays: string[] }>("/attendance/config");
  const [f, setF] = useState<Partial<Rules> | null>(null);
  const { markClean } = useUnsavedChanges(f !== null, "attendance-rules");
  const v = { ...data, ...f } as Rules;
  const save = async () => {
    try { await api.put("/attendance/config", { weekly_off_day: v.weekly_off_day, work_start_time: v.work_start_time, late_after_minutes: v.late_after_minutes, versions: (data as { versions?: Record<string, number> } | null)?.versions }); markClean(); toast.success("Saved"); setF(null); void reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  if (!data) return <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>;
  return (
    <div className="max-w-2xl space-y-4">
      <div className="grid grid-cols-1 gap-3 rounded-lg border bg-card p-4 sm:grid-cols-3">
        <Field label="Weekly off"><NativeSelect value={v.weekly_off_day} onChange={(x) => setF({ ...f, weekly_off_day: Number(x) })} options={data.weekdays.map((d, i) => ({ value: i, label: d }))} /></Field>
        <Field label="Work starts at"><TimeInput value={v.work_start_time} onChange={(val) => setF({ ...f, work_start_time: val })} className="w-full" /></Field>
        <Field label="Late after (minutes)"><NumberStepper uom="min" min={0} value={String(v.late_after_minutes ?? "")} onChange={(val) => setF({ ...f, late_after_minutes: Number(val || 0) })} /></Field>
        <p className="text-xs text-muted-foreground sm:col-span-2">A check-in after {v.work_start_time} + {v.late_after_minutes} minutes is late. A person's own weekly off (on the Staff page) wins over this.</p>
        <Button className="self-end" disabled={!f} onClick={save}>Save</Button>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium">People with their own weekly off</p>
        <MiniTable rows={data.overrides} empty="Everyone has the usual weekly off." columns={[{ label: "Person", render: (o) => `${o.name} (${o.code})` }, { label: "Weekly off", render: (o) => data.weekdays[o.weekly_off_day] }]} />
      </div>
    </div>
  );
}

interface PersonMonthDay extends Cell {
  code: string;
  in_lat?: number | null;
  in_lng?: number | null;
  out_lat?: number | null;
  out_lng?: number | null;
  photo_file_id?: number | null;
  out_photo_file_id?: number | null;
  marked_by_name?: string | null;
  can_approve_ot?: boolean;
}

interface PersonMonthData {
  staff: { id: number; name: string; code: string; location_name?: string | null; department?: string | null };
  month: string;
  days: PersonMonthDay[];
  totals: { present: number; half_day: number; absent: number; leave: number; week_off: number; holiday: number; late: number; late_minutes: number; worked_minutes: number; overtime_minutes: number; pending_overtime_minutes?: number; not_marked: number };
  can_approve_ot?: boolean;
}

/** One person's month (GET /attendance/staff/{id}): each day's mark and the totals the salary sheet uses. */
export function PersonMonth({ id, month: initial, onClose, onMonthChange }: { id: number | null; month: string; onClose: () => void; onMonthChange: (month: string) => void }) {
  const { can } = useAuth();
  const manage = can("attendance.manage");
  const [month, setMonthState] = useState(initial);
  const setMonth = (value: string) => { setMonthState(value); onMonthChange(value); };
  const { data, loading, error, reload } = useFetch<PersonMonthData>(id ? `/attendance/staff/${id}` : null, { month });
  const [markDay, setMarkDay] = useState<PersonMonthDay | null>(null);
  const [rejectOtId, setRejectOtId] = useState<number | null>(null);
  const t = data?.totals;
  const hours = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
  const approveOt = async (recordId: number) => {
    try {
      await api.post(`/attendance/records/${recordId}/overtime`, { approve: true });
      toast.success("Overtime approved");
      void reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading && !data} error={error} title={data?.staff.name ?? "Staff attendance"} subtitle={data ? `${data.staff.code}${data.staff.location_name ? ` · ${data.staff.location_name}` : ""}` : undefined} wide
      icon={CalendarDays} eyebrow="Attendance"
      figures={t ? [
        { label: "Present", value: qty(t.present), sub: [t.half_day ? `${qty(t.half_day)} half day${t.half_day === 1 ? "" : "s"}` : "", t.late ? `late ${t.late} day${t.late === 1 ? "" : "s"} · ${t.late_minutes} min` : ""].filter(Boolean).join(" · ") || "never late", icon: CalendarCheck },
        { label: "Absent", value: qty(t.absent), sub: t.not_marked ? `${t.not_marked} not marked` : "all days marked", icon: CalendarX, tone: t.absent ? "warn" : "default" },
        { label: "Leave", value: qty(t.leave), sub: `${qty(t.holiday)} ${t.holiday === 1 ? "holiday" : "holidays"} · ${qty(t.week_off)} weekly off`, icon: CalendarDays },
        { label: "Worked", value: hours(t.worked_minutes), sub: [t.overtime_minutes ? `overtime ${hours(t.overtime_minutes)}` : "", t.pending_overtime_minutes ? `${hours(t.pending_overtime_minutes)} waits for approval` : ""].filter(Boolean).join(" · ") || "no overtime", icon: Clock },
      ] : undefined}>
      <div className="flex w-fit max-w-full items-center gap-1 rounded-md border bg-background px-1">
        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <MonthInput aria-label="Staff attendance month" quick={false} className="[&_input]:h-8 [&_input]:w-44 [&_input]:border-0 [&_input]:shadow-none" value={month} onChange={(v) => v && setMonth(v)} />
        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
      </div>
      {data && <DrawerSection title="Day by day"><MiniTable rows={data.days} columns={[
        { label: "Date", render: (d) => formatDate(d.date) },
        { label: "Mark", render: (d) => <span className={cn("inline-block min-w-6 rounded px-1 text-center text-xs font-semibold", CODE_STYLE[d.code] ?? "")}>{d.code || "-"}</span> },
        { label: "Status", render: (d) => <span className="flex flex-wrap items-center gap-1"><StatusBadge value={d.status} />{d.leave_code && <span className="text-xs text-accent-foreground">{d.leave_code}{d.leave_half ? " ½" : ""}</span>}</span> },
        { label: "In / Out", render: (d) => (d.check_in_at || d.check_out_at ? <span className="text-xs tabular-nums">{time(d.check_in_at)} → {time(d.check_out_at)}</span> : "") },
        { label: "Late", align: "right", render: (d) => (d.late_minutes > 0 ? `${d.late_minutes} min` : "") },
        { label: "Worked", align: "right", render: (d) => (d.worked_minutes > 0 ? hours(d.worked_minutes) : "") },
        {
          label: "OT",
          align: "right",
          render: (d) =>
            d.overtime_minutes > 0 ? (
              <span className="inline-flex flex-wrap items-center justify-end gap-1 text-xs">
                <span className="text-success">+{hours(d.overtime_minutes)}</span>
                {d.overtime_status && d.overtime_status !== "none" && <StatusBadge value={d.overtime_status} />}
                {(d.can_approve_ot ?? data.can_approve_ot) && d.record_id && d.overtime_status !== "approved" && (
                  <Button size="sm" variant="outline" className="h-5 px-1.5 text-xs" onClick={() => void approveOt(d.record_id!)}>
                    <Check className="h-3 w-3" /> Approve
                  </Button>
                )}
                {(d.can_approve_ot ?? data.can_approve_ot) && d.record_id && d.overtime_status === "pending" && (
                  <Button size="sm" variant="outline" className="h-5 px-1.5 text-xs" onClick={() => setRejectOtId(d.record_id!)}>
                    <X className="h-3 w-3" /> Reject
                  </Button>
                )}
              </span>
            ) : (
              ""
            ),
        },
        {
          label: "How",
          render: (d) => (
            <span className="text-xs">
              {d.source === "app" ? (
                <>
                  App
                  {d.in_lat != null && (
                    <a className="ml-1 inline-flex items-center text-primary hover:underline" href={`https://maps.google.com/?q=${d.in_lat},${d.in_lng}`} target="_blank" rel="noreferrer">
                      <MapPin className="h-3 w-3" />in
                    </a>
                  )}
                  {d.out_lat != null && (
                    <a className="ml-1 inline-flex items-center text-primary hover:underline" href={`https://maps.google.com/?q=${d.out_lat},${d.out_lng}`} target="_blank" rel="noreferrer">
                      <MapPin className="h-3 w-3" />out
                    </a>
                  )}
                </>
              ) : d.source === "manual" ? (
                `Marked${d.marked_by_name ? ` by ${d.marked_by_name}` : ""}`
              ) : (
                ""
              )}
              {d.note && <span className="block text-muted-foreground">{d.note}</span>}
            </span>
          ),
        },
        ...(manage ? [{
          label: "",
          align: "right" as const,
          render: (d: PersonMonthDay) => (
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setMarkDay(d)}>
              <Pencil className="h-3 w-3" /> {d.recorded ? "Correct" : "Mark"}
            </Button>
          ),
        }] : []),
      ]} /></DrawerSection>}
      {markDay && data && (
        <MarkDialog
          date={markDay.date}
          ids={[data.staff.id]}
          row={{
            ...markDay,
            staff_id: data.staff.id,
            code: data.staff.code,
            name: data.staff.name,
            role_title: null,
            department: data.staff.department ?? null,
            location_name: data.staff.location_name ?? null,
            shift_hours: 8,
            short_day: false,
            in_lat: markDay.in_lat ?? null,
            in_lng: markDay.in_lng ?? null,
            in_accuracy: null,
            photo_file_id: markDay.photo_file_id ?? null,
            marked_by_name: markDay.marked_by_name ?? null,
          }}
          names={[data.staff.name]}
          onClose={() => setMarkDay(null)}
          onDone={() => { setMarkDay(null); void reload(); }}
        />
      )}
      {rejectOtId && (
        <ReasonDialog
          title="Reject overtime"
          label="Why is this overtime rejected?"
          submit="Reject overtime"
          onClose={() => setRejectOtId(null)}
          onSubmit={async (note) => {
            const r = await api.post(`/attendance/records/${rejectOtId}/overtime`, { approve: false, note });
            void reload();
            return r;
          }}
        />
      )}
    </RecordDrawer>
  );
}
