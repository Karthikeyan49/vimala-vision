import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CalendarClock, CalendarOff, Clock, MapPin, Pencil, Trash2, UserCog } from "lucide-react";
import { toast } from "sonner";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { DrawerSection, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DateInput, FieldGroup, LocationInput, MonthInput, monthLabel, NumberStepper, SegmentedControl, TimeInput } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { formatDate, formatTime, todayIso } from "@/lib/format";
import { STAFF_ROLE_TITLES } from "@/lib/navigation";

export type DayState = "working" | "present" | "half" | "leave" | "off" | "absent" | "";
interface Punches { in: string | null; lunch_out: string | null; lunch_in: string | null; out: string | null; late: number; lunch_over: number; early: number; hours: number | null; note: string }
interface DayRow extends Punches { id: number; name: string; staff_role: string; state: DayState; leave: string | null; office: string; manual: boolean }
interface Sum { date: string; day_off: string | null; counts: Record<string, number>; office_set: boolean; rules: { start: number; end: number; lunch: number; grace: number } }
interface MonthRow { id: number; name: string; staff_role: string; present: number; absent: number; leave: number; late_days: number; late_minutes: number; lunch_over_days: number; lunch_over: number; hours: number; no_out: number }
interface PersonDay extends Punches { date: string; state: DayState; leave: string | null; day_off: string | null; manual: boolean }
const fetchDay = listFetcher<DayRow, Sum>("/admin/hr/attendance");
const STATE: Record<DayState, { value: string; label: string }> = { working: { value: "active", label: "At work" }, present: { value: "present", label: "Present" }, half: { value: "half_day", label: "Half day" }, leave: { value: "leave", label: "Leave" }, off: { value: "holiday", label: "Day off" }, absent: { value: "absent", label: "Not in" }, "": { value: "pending", label: "Not yet" } };
const time = (v: string | null) => (v ? formatTime(v) : "—");
const mins = (n: number) => (n >= 60 ? `${Math.floor(n / 60)} h ${n % 60 ? `${n % 60} min` : ""}`.trim() : `${n} min`);
const flags = (x: Punches) => [x.late ? `Late ${mins(x.late)}` : "", x.lunch_over ? `Lunch ${mins(x.lunch_over)} over` : ""].filter(Boolean).join(", ");
const Flags = ({ x }: { x: Punches }) => (flags(x) ? <span className="text-warning">{flags(x)}</span> : <>—</>);

/** Four punches a day, only at the office. One day of everybody, or one month as numbers. */
export default function Attendance() {
  const [params, setParams] = useSearchParams(); const month = params.get("view") === "month"; const [places, setPlaces] = useState(false); const [fix, setFix] = useState<{ id: number; date: string; punches?: Punches } | "new" | null>(null); const [round, setRound] = useState(0); const { canEdit } = useAuth(); const edit = canEdit("hr_attendance");
  const view = <SegmentedControl ariaLabel="View" size="sm" value={month ? "month" : "day"} onChange={(v) => setParams(v === "month" ? { view: "month" } : {}, { replace: true })} options={[{ value: "day", label: "Day" }, { value: "month", label: "Month" }]} />;
  const more = edit ? <><DropdownMenuItem onSelect={() => setPlaces(true)}><MapPin className="h-4 w-4" /> Office location and holidays</DropdownMenuItem></> : null;
  return (
    <>
      {month ? <Months key={round} view={view} more={more} /> : <Days key={round} view={view} more={more} edit={edit} onFix={setFix} onPlaces={() => setPlaces(true)} />}
      {places && <PlacesDialog onClose={() => { setPlaces(false); setRound((n) => n + 1); }} />}
      {fix && fix !== "new" && <CorrectDialog id={fix.id} date={fix.date} punches={fix.punches} onClose={() => setFix(null)} onSaved={() => { setFix(null); setRound((n) => n + 1); }} />}
    </>
  );
}

function Days({ view, more, edit, onFix, onPlaces }: { view: React.ReactNode; more: React.ReactNode; edit: boolean; onFix: (x: { id: number; date: string; punches: Punches }) => void; onPlaces: () => void }) {
  const list = useServerList(fetchDay, { defaultSort: "", filterKeys: ["date", "tab"], tabKeys: ["tab"], defaultFilters: { date: todayIso(), tab: "all" }, byService: false }); const s = list.summary; const n = (k: string) => s?.counts[k] ?? 0; const day = list.filters.date || todayIso();
  return (
    <Screen code="ST-02" title="Attendance" description="Morning in, lunch out, lunch in and evening out. Each is taken on the phone and only at the office."
      actions={<>{view}<ListExport list={list} spec={{ key: "attendance", title: `Attendance ${formatDate(day)}`, columns: [["name", "Name", (x) => x.name], ["state", "Status", (x) => STATE[x.state].label], ["in", "Morning in", (x) => (x.in ? formatTime(x.in) : "")], ["lo", "Lunch out", (x) => (x.lunch_out ? formatTime(x.lunch_out) : "")], ["li", "Lunch in", (x) => (x.lunch_in ? formatTime(x.lunch_in) : "")], ["out", "Evening out", (x) => (x.out ? formatTime(x.out) : "")], ["late", "Late, minutes", (x) => x.late], ["over", "Lunch over, minutes", (x) => x.lunch_over], ["hours", "Hours", (x) => x.hours], ["note", "Note", (x) => x.note]] }}>{more}</ListExport></>}>
      {s && !s.office_set && <p className="mb-4 rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm"><span className="font-medium">The office location is not set, so nobody can punch in.</span> {edit && <button type="button" onClick={onPlaces} className="cursor-pointer font-medium text-primary underline-offset-4 hover:underline">Set the office location</button>}</p>}
      {s?.day_off && <p className="mb-4 rounded-lg border bg-card px-4 py-3 text-sm">{formatDate(day)} is a day off: {s.day_off}</p>}
      <TabbedList>
        <ListTabs ariaLabel="Attendance" value={list.filters.tab} onValueChange={(v) => list.setFilter("tab", v)} tabs={[{ value: "all", label: "All", count: n("all") }, { value: "here", label: "Came", count: n("here") }, { value: "absent", label: "Not in", count: n("absent") }, { value: "late", label: "Late or long lunch", count: n("late") }, { value: "leave", label: "Leave", count: n("leave") }]} />
        <ListShell list={list} searchPlaceholder="Name…" itemLabel="people" empty="Nobody here" rowLabel={(x) => x.name} rowHref={(x) => `/hr/attendance/${x.id}?month=${day.slice(0, 7)}`} mainFilter={<DateInput aria-label="Date" value={day} max={todayIso()} onChange={(d) => list.setFilter("date", d)} presets={["today", "yesterday"]} />}
          columns={[
            { key: "name", label: "Name", render: (x) => <><span className="font-medium text-foreground">{x.name}</span><small className="block text-xs text-muted-foreground">{STAFF_ROLE_TITLES[x.staff_role] ?? x.staff_role}</small></> }, { key: "in", label: "Morning in", render: (x) => time(x.in) }, { key: "lo", label: "Lunch out", render: (x) => time(x.lunch_out) }, { key: "li", label: "Lunch in", render: (x) => time(x.lunch_in) }, { key: "out", label: "Evening out", render: (x) => time(x.out) },
            { key: "flags", label: "Late or over", render: (x) => <Flags x={x} /> }, { key: "state", label: "Status", render: (x) => <span className="inline-flex flex-col items-start gap-0.5"><StatusBadge {...STATE[x.state]} />{x.manual && <small className="text-xs text-muted-foreground">Corrected</small>}</span> },
            ...(edit ? [{ key: "fix", label: "", render: (x: DayRow) => <Button size="icon" variant="ghost" aria-label={`Correct ${x.name}`} onClick={(e) => { e.stopPropagation(); onFix({ id: x.id, date: day, punches: x }); }}><Pencil className="h-4 w-4" /></Button> }] : []),
          ]} />
      </TabbedList>
    </Screen>
  );
}

function Months({ view, more }: { view: React.ReactNode; more: React.ReactNode }) {
  const [month, setMonth] = useState(todayIso().slice(0, 7)); const { data: d, error } = useFetch<{ working_days: number; staff: MonthRow[] }>("/admin/hr/attendance/month", { month }); const navigate = useNavigate();
  return (
    <Screen code="ST-02" title="Attendance" description="One month as numbers. Sundays or other weekly offs and holidays are not counted as missing." actions={<>{view}<ListExport rows={d?.staff ?? []} spec={{ key: "attendance-month", title: `Attendance ${monthLabel(month)}`, columns: [["name", "Name", (x) => x.name], ["present", "Days here", (x) => x.present], ["absent", "Days missing", (x) => x.absent], ["leave", "Leave", (x) => x.leave], ["late", "Late days", (x) => x.late_days], ["latem", "Late, minutes", (x) => x.late_minutes], ["over", "Long lunches", (x) => x.lunch_over_days], ["overm", "Lunch over, minutes", (x) => x.lunch_over], ["hours", "Hours", (x) => x.hours], ["noout", "No evening out", (x) => x.no_out]] }}>{more}</ListExport></>}>
      <Panel title={monthLabel(month)} icon={CalendarClock} subtitle={d ? `${d.working_days} working days so far` : undefined} action={<MonthInput aria-label="Month" value={month} onChange={setMonth} />} flush>
        {error ? <p className="p-4 text-sm text-destructive">{error}</p> : <MiniTable rows={d?.staff ?? []} empty={d ? "No staff yet" : "Loading…"} onRowClick={(x) => navigate(`/hr/attendance/${x.id}?month=${month}`)} columns={[{ label: "Name", render: (x) => <span className="font-medium">{x.name}</span> }, { label: "Days here", align: "right", render: (x) => x.present }, { label: "Missing", align: "right", render: (x) => (x.absent ? <span className="text-destructive">{x.absent}</span> : 0) }, { label: "Leave", align: "right", render: (x) => x.leave }, { label: "Late", align: "right", render: (x) => (x.late_days ? `${x.late_days} × (${mins(x.late_minutes)})` : 0) }, { label: "Lunch over", align: "right", render: (x) => (x.lunch_over_days ? `${x.lunch_over_days} × (${mins(x.lunch_over)})` : 0) }, { label: "Hours", align: "right", render: (x) => x.hours }, { label: "No evening out", align: "right", render: (x) => x.no_out }]} />}
      </Panel>
    </Screen>
  );
}

/** One person's month, day by day. */
export function AttendancePage() {
  const id = Number(useParams().id); const [params, setParams] = useSearchParams(); const month = params.get("month") ?? todayIso().slice(0, 7); const { canEdit } = useAuth(); const edit = canEdit("hr_attendance"); const [fix, setFix] = useState<PersonDay | null>(null);
  const { data: d, error, reload } = useFetch<{ name: string; staff_role: string; days: PersonDay[] }>(`/admin/hr/attendance/person/${id}`, { month }); const c = (s: DayState[]) => d?.days.filter((x) => s.includes(x.state)).length ?? 0; const half = c(["half"]); const sum = (f: (x: PersonDay) => number) => d?.days.reduce((n, x) => n + f(x), 0) ?? 0;
  return (
    <RecordRoute backTo="/hr/attendance" backLabel="Attendance">
      <RecordDrawer open onOpenChange={() => undefined} loading={!d && !error} error={error} icon={UserCog} title={d?.name ?? "Attendance"} subtitle={d && (STAFF_ROLE_TITLES[d.staff_role] ?? d.staff_role)} eyebrow={monthLabel(month)}
        actions={<MonthInput aria-label="Month" value={month} onChange={(m) => setParams({ month: m }, { replace: true })} />}
        figures={d ? [{ label: "Days here", value: c(["present", "working"]) + half * 0.5, sub: `${Math.round(sum((x) => x.hours ?? 0) * 10) / 10} hours`, icon: CalendarClock }, { label: "Missing", value: c(["absent"]), sub: `${c(["leave"]) + half * 0.5} on leave`, tone: c(["absent"]) ? "warn" : "default", icon: CalendarOff }, { label: "Late", value: d.days.filter((x) => x.late).length, sub: mins(sum((x) => x.late)), icon: Clock }, { label: "Long lunches", value: d.days.filter((x) => x.lunch_over).length, sub: `${mins(sum((x) => x.lunch_over))} over`, icon: Clock }] : undefined}>
        {d && <DrawerSection title="Days" aside={false}><MiniTable rows={d.days} empty="No days yet" columns={[{ label: "Date", render: (x) => formatDate(x.date) }, { label: "In", render: (x) => time(x.in) }, { label: "Lunch", render: (x) => (x.lunch_out ? `${time(x.lunch_out)} to ${time(x.lunch_in)}` : "—") }, { label: "Out", render: (x) => time(x.out) }, { label: "Hours", align: "right", render: (x) => x.hours ?? "—" }, { label: "Late or over", render: (x) => <><Flags x={x} />{x.note && <small className="block text-xs text-muted-foreground">Corrected: {x.note}</small>}</> }, { label: "Status", render: (x) => <StatusBadge value={STATE[x.state].value} label={x.state === "off" ? x.day_off ?? "Day off" : STATE[x.state].label} /> }, ...(edit ? [{ label: "", align: "right" as const, render: (x: PersonDay) => <Button size="icon" variant="ghost" aria-label={`Correct ${formatDate(x.date)}`} onClick={() => setFix(x)}><Pencil className="h-4 w-4" /></Button> }] : [])]} /></DrawerSection>}
      </RecordDrawer>
      {fix && <CorrectDialog id={id} date={fix.date} punches={fix} onClose={() => setFix(null)} onSaved={() => { setFix(null); void reload(); }} />}
    </RecordRoute>
  );
}

const hm = (v: string | null | undefined) => (v ? v.slice(11, 16) : "");
function CorrectDialog({ id, date, punches: p, onClose, onSaved }: { id: number; date: string; punches?: Punches; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ in: hm(p?.in), lunch_out: hm(p?.lunch_out), lunch_in: hm(p?.lunch_in), out: hm(p?.out), note: "" }); const [errors, setErrors] = useState<Record<string, string>>({}); const set = (x: Partial<typeof form>) => setForm((f) => ({ ...f, ...x }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Correct ${formatDate(date)}`} description="For a forgotten punch. The day is marked as corrected, with your reason." submitLabel="Save" size="md" onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.put("/admin/hr/attendance/day", { ...form, employee_id: id, date }, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>{([["in", "Morning in"], ["lunch_out", "Lunch out"], ["lunch_in", "Lunch in"], ["out", "Evening out"]] as const).map(([k, label]) => <Field key={k} label={label} error={errors[k]}><TimeInput value={form[k]} onChange={(v) => set({ [k]: v })} /></Field>)}
        <Field label="Reason" required error={errors.note} className="sm:col-span-2"><Input value={form.note} onChange={(e) => set({ note: e.target.value })} placeholder="Forgot to punch out" /></Field></FieldGroup>
    </FormDialog>
  );
}

interface Office { id: number; name: string; latitude: number; longitude: number; radius_m: number }
/** Where punches are taken, and the days nobody works. */
function PlacesDialog({ onClose }: { onClose: () => void }) {
  const { data: d, reload } = useFetch<{ offices: Office[]; holidays: { id: number; holiday_on: string; name: string }[] }>("/admin/hr/attendance/offices"); const [errors, setErrors] = useState<Record<string, string>>({});
  const [office, setOffice] = useState<{ id: number; name: string; latitude: number | null; longitude: number | null; radius_m: string } | null>(null); const [day, setDay] = useState({ holiday_on: "", name: "" }); const now = office ?? (d && !d.offices.length ? { id: 0, name: "Office", latitude: null, longitude: null, radius_m: "100" } : null);
  const del = async (path: string, title: string) => { if (!(await confirmAction({ title, confirmLabel: "Remove", destructive: true }))) return; try { const r = await api.delete(path); toast.success(r.message); void reload(); } catch (e) { toast.error(errorMessage(e)); } };
  const add = async () => { try { const r = await api.post("/admin/hr/attendance/holidays", day); toast.success(r.message); setDay({ holiday_on: "", name: "" }); void reload(); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Office location and holidays" submitLabel="Save office" size="lg" disabled={!now} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const body = { ...now }; const r = now?.id ? await api.put(`/admin/hr/attendance/offices/${now.id}`, body, { idempotencyKey }) : await api.post("/admin/hr/attendance/offices", body, { idempotencyKey }); setOffice(null); await reload(); toast.success(r.message); return { ...r, keepOpen: true, resetDirty: true }; }}>
      <FieldGroup title="Office" cols={1} hint="Punches are taken only this near to it" action={!now && <Button type="button" size="sm" variant="outline" onClick={() => setOffice({ id: 0, name: "", latitude: null, longitude: null, radius_m: "100" })}>Another office</Button>}>
        {d?.offices.filter((o) => o.id !== now?.id).map((o) => <div key={o.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"><span><span className="font-medium">{o.name}</span><span className="block text-xs text-muted-foreground">Within {o.radius_m} m of {o.latitude}, {o.longitude}</span></span><span className="flex gap-1"><Button type="button" size="icon" variant="ghost" aria-label={`Edit ${o.name}`} onClick={() => setOffice({ ...o, radius_m: String(o.radius_m) })}><Pencil className="h-4 w-4" /></Button><Button type="button" size="icon" variant="ghost" aria-label={`Remove ${o.name}`} onClick={() => void del(`/admin/hr/attendance/offices/${o.id}`, `Remove ${o.name}?`)}><Trash2 className="h-4 w-4" /></Button></span></div>)}
        {now && <div className="grid gap-4 rounded-lg border p-3 sm:grid-cols-2"><Field label="Name" required error={errors.name}><Input value={now.name} onChange={(e) => setOffice({ ...now, name: e.target.value })} /></Field><Field label="Distance" required error={errors.radius_m}><NumberStepper value={now.radius_m} onChange={(radius_m) => setOffice({ ...now, radius_m })} uom="m" min={30} max={2000} step={10} /></Field><Field label="Place" required error={errors.latitude} className="sm:col-span-2" hint="Stand in the office and use this place, or paste a Google Maps link"><LocationInput value={{ latitude: now.latitude, longitude: now.longitude }} onChange={(p) => setOffice({ ...now, ...p })} /></Field></div>}
      </FieldGroup>
      <FieldGroup title="Holidays" cols={1} hint="The weekly off is set under Settings, Business">
        <div className="flex flex-wrap items-end gap-3"><Field label="Date"><DateInput value={day.holiday_on} onChange={(holiday_on) => setDay({ ...day, holiday_on })} /></Field><Field label="Name"><Input value={day.name} onChange={(e) => setDay({ ...day, name: e.target.value })} /></Field><Button type="button" variant="outline" disabled={!day.holiday_on || !day.name.trim()} onClick={() => void add()}>Add holiday</Button></div>
        {!!d?.holidays.length && <MiniTable rows={d.holidays} columns={[{ label: "Date", render: (h) => formatDate(h.holiday_on) }, { label: "Holiday", render: (h) => h.name }, { label: "", align: "right", render: (h) => <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${h.name}`} onClick={() => void del(`/admin/hr/attendance/holidays/${h.id}`, `Remove ${h.name}?`)}><Trash2 className="h-4 w-4" /></Button> }]} />}
      </FieldGroup>
    </FormDialog>
  );
}
