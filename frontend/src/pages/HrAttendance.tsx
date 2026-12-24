import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CalendarClock, CheckCircle2, Loader2, LogIn, MapPin, Pencil, Plus, Search, Trash2, UserMinus } from "lucide-react";
import { toast } from "sonner";
import { RecordListPage } from "@/components/RecordListPage";
import { AttendancePunchCard } from "@/components/AttendancePunchCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { publishDataChange, useDataRefresh } from "@/lib/dataRefresh";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatCard } from "@/components/StatCard";
import { employeeApi } from "@/lib/api/mptv/employees";
import { hrAttendanceApi } from "@/lib/api/mptv/hrAttendance";
import { STAFF_ROLE_LABELS, dash, geofenceVerdict, humanise, statusClass, thisMonthIso, todayIso } from "@/lib/mptv";
import { useStaffRoles } from "@/hooks/useStaffRoles";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import type { Employee } from "@/types/mptv/employees";
import type { HrAttendance, HrAttendanceMe } from "@/types/mptv/hrAttendance";
import { RecordCombobox } from "@/components/RecordCombobox";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { EmployeeAttendanceDialog } from "@/components/EmployeeAttendanceDialog";
import { BulkAttendanceDialog } from "@/components/BulkAttendanceDialog";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * HR attendance — the daily register.
 *
 * This is NOT the §3.1 GPS session on Job Visits. That one is proof that a
 * technician stood at a customer's door: it opens per ticket, closes with a
 * photo, and there are several a day. This answers "was this person at work
 * today", one row per person per day, and it is what leave and payroll are read
 * from. A technician can have three job visits and still have gone home at noon,
 * which is exactly why the two cannot be the same record.
 *
 * Everyone marks their own day here. Recording somebody else's is a manager's
 * act and the server refuses it for a technician (AdminHrAttendanceController).
 */

/**
 * What a person may mark a day AS, by hand, on this screen.
 *
 * Three, because three is what somebody looking at a register actually
 * decides: they were here, they were not, or they were here for half of it.
 *
 * `leave` and `permission` are not decisions taken here. They are what an
 * ACCEPTED request writes onto the day, and the acceptance — who agreed to it,
 * when, against which request — is where the accountability lives. Offering
 * either as a free-hand option would let the register claim an approval that
 * never happened, with no request behind it to check.
 *
 * `week_off` and `holiday` went with them for a plainer reason: nothing in the
 * system has ever written either one. They were two more things to read past
 * in a list where the real answer is nearly always the first item.
 *
 * All four still RENDER — in the table, and on the edit form as a label —
 * because a day that carries one has to be readable and editable. They just
 * cannot be typed in.
 */
const STATUS_OPTIONS: HrAttendance["status"][] = ["present", "absent", "half_day"];

const EMPTY_MARK = {
  employee_id: "",
  date: todayIso(),
  status: "present",
  check_in: "",
  check_out: "",
  note: "",
};

function thisMonth() {
  return thisMonthIso();
}

/** The stored 24-hour HH:MM, for sending a time back to the API. */
function clock24(value: string | null) {
  if (!value) return "";
  const date = new Date(value.replace(" ", "T"));
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function clock(value: string | null) {
  if (!value) return "—";
  return new Date(value.replace(" ", "T")).toLocaleTimeString("en-IN", {
    hour: "2-digit", minute: "2-digit", hour12: true,
  });
}

/**
 * Where ONE punch was made from — the place, and whether it counted.
 *
 * Three states, and they are genuinely different things:
 *
 *   inside   the position fell in an assigned hub's radius (or, for office
 *            staff, a configured boundary). The normal case, stated quietly.
 *   outside  it did not. Worth seeing — but NOT an accusation: a technician's
 *            day starts wherever the first job is, and marking from outside is
 *            allowed on purpose. It is flagged, not blocked.
 *
 * The verdict never says "their hub". Only a field technician has hubs;
 * everybody else is measured against an office boundary, so an L2 marking from
 * the office read "at their hub" about a hub they do not have. The place is
 * already named on the line above — "head office", "Walajah" — so the verdict
 * only has to say whether the position fell inside it, which is true of both.
 *   unknown  nothing to measure against, usually a hub with no coordinates on
 *            it. Saying "outside" here would blame somebody for an unmapped
 *            hub, so it says what is actually true instead.
 *
 * It used to draw the check-IN position under a single column called "Where",
 * and the check-out position — stored on the same row since migration 120 —
 * was on no screen at all. That made the two punches look like one event.
 * They are not: somebody can start at their hub and sign off from a customer's
 * street forty minutes away, and "where were they" has two answers. So this
 * takes a direction and each is given its own column.
 */
/**
 * Whose punch this register passes judgement on.
 *
 * Only a field technician's. The geofence answers a real question about them:
 * a technician's day happens at hubs and customers' streets, they are sent
 * somewhere specific, and "where did they mark this from" is what a manager
 * opens the register to find out.
 *
 * It answers nothing about anybody else. Office staff are measured against the
 * office, which is where they were always going to be — so the column filled up
 * with "head office / inside the allowed area" on every row of every desk
 * person, the same sentence about the same building, crowding out the two
 * columns that a technician's row actually needs.
 *
 * The position itself is NOT dropped. It stays a link, so the one time
 * somebody wants to check where a desk punch came from, it is a click away.
 * What goes is the standing commentary on an answer nobody was asking about.
 */
function verdictShown(staffRole: string | null | undefined): boolean {
  return staffRole === "field_technician";
}

function AttendancePlace({ row, dir }: { row: HrAttendance; dir: "in" | "out" }) {
  const within = dir === "in" ? row.check_in_within : row.check_out_within;
  const lat    = dir === "in" ? row.check_in_lat    : row.check_out_lat;
  const lng    = dir === "in" ? row.check_in_lng    : row.check_out_lng;
  const place  = row.boundary_name;
  /*
   * A technician is judged against a HUB; everybody else against an office
   * boundary. Same verdict, two different things it is a verdict about, so the
   * sentence names the one that applies — "outside the hub" is what a manager
   * is actually asking about a field technician, and "outside the allowed
   * area" is the only true way to say it for a desk.
   */
  const isTechnician = row.staff_role === "field_technician";
  const noun = isTechnician ? "the hub" : "the allowed area";

  if (lat === null || lng === null) {
    return <span className="text-muted-foreground">—</span>;
  }

  const map = `https://www.google.com/maps?q=${lat},${lng}`;

  // Everybody but a technician: the position, and nothing said about it. Not
  // the boundary's name either — "head office" on the row of somebody who
  // works at head office is a word the reader already had.
  if (!isTechnician) {
    return (
      <a
        href={map}
        target="_blank"
        rel="noreferrer noopener"
        className="inline-flex items-center gap-1 text-primary hover:underline"
        title={`${lat.toFixed(5)}, ${lng.toFixed(5)}`}
      >
        <MapPin className="h-3.5 w-3.5 shrink-0" />
        <span>On the map</span>
      </a>
    );
  }

  return (
    <div className="min-w-0">
      {/* With a verdict, the link names the place it was measured against.
          Without one there is no such place — `boundary_name` carries the
          REASON instead — so the link goes back to being just the position and
          the reason is what gets said underneath. */}
      <a
        href={map}
        target="_blank"
        rel="noreferrer noopener"
        className="inline-flex items-center gap-1 text-primary hover:underline"
        title={`${lat.toFixed(5)}, ${lng.toFixed(5)}`}
      >
        <MapPin className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate max-w-[10rem]">
          {within === null ? "On the map" : (place ?? "On the map")}
        </span>
      </a>
      {/* "not checked" was true and useless — it never said whether the GPS
          had failed, the hub had no pin, or nobody had set an office boundary.
          Those need three different people to fix three different things. */}
      <span
        className={cn(
          "mt-0.5 block text-xs",
          within === false ? "text-warning" : "text-muted-foreground",
        )}
        title={within === null ? "Nothing was set up to measure this position against" : undefined}
      >
        {within === true ? `inside ${noun}`
          : within === false ? `outside ${noun}`
            : (place ?? "nothing to check against")}
      </span>
    </div>
  );
}

export default function HrAttendance() {
  const navigate = useNavigate();
  const location = useLocation();
  const creatingOnPage = location.pathname === "/hr/attendance/new";
  const { modules, canEdit } = useAuth();

  /*
   * Who sees the register, and who may write in it — asked of the GRANT, not
   * of three role names.
   *
   * This page used to decide with `staffRole === "admin" || "l3_lead" ||
   * "account_manager"`, and everything on it hung off that one flag: the
   * table, the stat cards, the Log Attendance button. The effect was that an
   * L1 Help Desk login with Attendance granted in Access Control opened this
   * page, saw the punch card and nothing else — their own day, marked from the
   * Dashboard minutes earlier, was fetched by this component and thrown away
   * without being drawn. Every custom role landed in the same blank page for
   * the same reason, since none of them can match a hardcoded name either.
   *
   * The owner already decides this in Access Control, and the server already
   * enforces it. So:
   *
   *   canRead   the module is granted at all — View opens the page, so this is
   *             what decides whether the register is drawn.
   *   canWrite  granted at Edit — the Log Attendance button, the boundary
   *             settings, and the row-level pencil, all of which the server
   *             refuses on a View grant anyway.
   *
   * `modules === null` is the owner: the server was not asked, which is not the
   * same as an empty list, and is the one case that means unrestricted.
   */
  const canRead  = modules === null || modules.includes("hr_attendance");
  const canWrite = canRead && canEdit("hr_attendance");

  /*
   * A date RANGE, not a month.
   *
   * The register was locked to a calendar month, so "what happened last week"
   * meant reading a month and ignoring most of it, and a run that crossed the
   * 1st could not be asked for at all. From and To both default to today,
   * which is the day this page is opened for.
   */
  const [from, setFrom] = useState(() => todayIso());
  const [to, setTo]     = useState(() => todayIso());
  const [employeeFilter, setEmployeeFilter] = useState("all");
  /** Role narrows what is FETCHED; search narrows what is shown. */
  const [roleFilter, setRoleFilter] = useState("all");
  const [search, setSearch] = useState("");
  /** Whose record is open in the popup. */
  const [viewing, setViewing] = useState<{ id: number; name: string } | null>(null);
  /*
   * There is no per-employee shift in this schema — the working day is a single
   * tenant-wide setting (hr_day_start_minutes / hr_day_end_minutes) and every
   * late figure in the table is measured against it. Shown as one column rather
   * than invented per row, because a made-up shift would make the late minutes
   * beside it look precise when they are not.
   */
  const workingDay = "General shift";
  const [me, setMe]           = useState<HrAttendanceMe | null>(null);
  const [rows, setRows]       = useState<HrAttendance[]>([]);
  const [todayRows, setTodayRows] = useState<HrAttendance[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [month, setMonth]     = useState(thisMonth());
  const [loading, setLoading] = useState(true);

  const [formOpen, setFormOpen] = useState(false);
  // The catch-up sheet: several staff across several days, saved in one go.
  const [bulkOpen, setBulkOpen] = useState(false);
  const [form, setForm]         = useState(EMPTY_MARK);
  const [saving, setSaving]     = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [meRes, listRes] = await Promise.all([
        hrAttendanceApi.me(),
        hrAttendanceApi.list({
          from,
          to,
          ...(employeeFilter !== "all" ? { employee_id: employeeFilter } : {}),
          ...(roleFilter !== "all" ? { staff_role: roleFilter } : {}),
        }),
      ]);
      setMe(meRes.data);
      setRows(listRes.data ?? []);

      if (canRead) {
        const [empRes, todayRes] = await Promise.all([
          employeeApi.list({ per_page: "all" }),
          hrAttendanceApi.list({ month: thisMonth() }),
        ]);
        setEmployees(empRes.data ?? []);
        setTodayRows(todayRes.data ?? []);
      }
    } catch (err) {
      toast.error("Failed to load attendance: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  };

  // The range and the staff filter are what the register is fetched by now, so
  // they are what it reloads on. `month` still drives the today figures above.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [month, from, to, employeeFilter, roleFilter]);
  useDataRefresh(["attendance", "payroll", "people"], load);

  const set = (k: keyof typeof EMPTY_MARK, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submitMark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.employee_id) { toast.error("Pick a staff member"); return; }
    if (!form.date)        { toast.error("Date is required"); return; }
    if (form.check_in && form.check_out && form.check_out <= form.check_in) {
      toast.error("Check-out must be after check-in"); return;
    }

    setSaving(true);
    try {
      await hrAttendanceApi.mark({ ...form, employee_id: Number(form.employee_id) });
      toast.success(editing ? "Attendance updated" : "Attendance recorded");
      publishDataChange("attendance", "payroll", "people");
      setEditing(null);
      if (creatingOnPage) navigate("/hr/attendance", { replace: true });
      else setFormOpen(false);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to record");
    } finally {
      setSaving(false);
    }
  };

  const today       = me?.today ?? null;
  const todayDate = todayIso();
  const actualTodayRows = todayRows.filter((r) => r.date === todayDate);
  const todayPresent = actualTodayRows.filter((r) => r.status === "present").length;
  const todayHalfDay = actualTodayRows.filter((r) => r.status === "half_day").length;
  const todayAbsent  = actualTodayRows.filter((r) => r.status === "absent").length;
  const todayCheckedIn = actualTodayRows.filter((r) => r.check_in && !r.check_out).length;

  /*
   * One view, so no tabs at all.
   *
   * There were four. Two were never views of the register: "My attendance" was
   * a personal ACTION — the punch card, which the Dashboard already shows — and
   * "Places" was a SETTING configured once and then never touched. Analytics
   * was a second reading of the same rows that nobody was using, and its
   * per-employee half is better answered by clicking a name than by a separate
   * screen. What is left is the register itself, which needs no tab to say so.
   */

  const [exportOpen, setExportOpen] = useState(false);

  /*
   * The page's export is the register itself now, not a per-employee summary.
   * One person's record is downloaded from their own popup, where the month it
   * covers is visible — a file whose contents you cannot see the scope of is a
   * file nobody trusts.
   */
  const exportColumns: Array<ExportColumn<HrAttendance>> = [
    { key: "date", label: "Date", value: (r) => r.date },
    { key: "employee", label: "Staff", value: (r) => r.employee_name },
    { key: "role", label: "Role", value: (r) => r.staff_role },
    { key: "hub", label: "Hub", value: (r) => r.hub_name },
    { key: "status", label: "Status", value: (r) => humanise(r.status) },
    { key: "in", label: "Check in", value: (r) => clock(r.check_in) },
    { key: "out", label: "Check out", value: (r) => clock(r.check_out) },
    { key: "hours", label: "Hours", value: (r) => r.hours_worked ?? 0 },
    { key: "late", label: "Late (min)", value: (r) => r.late_minutes },
    { key: "early", label: "Early (min)", value: (r) => r.early_minutes, offByDefault: true },
    { key: "source", label: "Source", value: (r) => r.source },
    { key: "note", label: "Note", value: (r) => r.note, offByDefault: true },
    /* The fields the matching report offers and this list did not. Already
       on the row; nothing extra is fetched to write them out. */
    { key: "early", label: "Early (min)", value: (r) => String(r.early_minutes ?? 0), offByDefault: true },
    { key: "permission", label: "Permission (h)", value: (r) => String(r.permission_hours ?? 0), offByDefault: true },
    // The GPS verdict in the same words the register shows — including saying
    // nothing where the register says nothing, so a file and a screen cannot
    // describe the same punch differently. See verdictShown().
    { key: "in_verdict",  label: "Check-in verdict",
      value: (r) => (verdictShown(r.staff_role) ? geofenceVerdict(r.check_in_within, r.staff_role) ?? "" : ""),
      offByDefault: true },
    { key: "out_verdict", label: "Check-out verdict",
      value: (r) => (verdictShown(r.staff_role) ? geofenceVerdict(r.check_out_within, r.staff_role) ?? "" : ""),
      offByDefault: true },
  ];

  /**
   * Open the register's own form on an existing day.
   *
   * There is no separate edit endpoint and none is needed: `mark` is an upsert
   * keyed on employee and date, so saving the form over a day that already
   * exists updates it. What was missing was a way to GET there — the pencil
   * navigated to the read-only detail page instead, which is why correcting a
   * row meant retyping it from the Log Attendance button and remembering to
   * match the date exactly.
   *
   * Employee and date are what the upsert keys on, so both are locked while
   * editing. Changing either would not move the day; it would silently write a
   * different one and leave the row being corrected exactly as it was.
   */
  const [editing, setEditing] = useState<HrAttendance | null>(null);
  const openEdit = (row: HrAttendance) => {
    setEditing(row);
    setForm({
      employee_id: String(row.employee_id),
      date:        row.date,
      status:      row.status,
      check_in:    clock24(row.check_in),
      check_out:   clock24(row.check_out),
      note:        row.note ?? "",
    });
    setFormOpen(true);
  };
  return (
    <RecordListPage>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Attendance</h1>
          <p className="text-sm text-muted-foreground mt-1">
            The daily register — who was in, late, on leave or absent. Site visits are on{" "}
            <span className="text-card-foreground font-medium">Job Visits</span>.
          </p>
        </div>
        {/*
          * No Month box up here any more.
          *
          * It was a second, competing way to choose a period sitting next to
          * the primary button, while the From/To range in the filter bar below
          * is what the table is actually read by. Two period controls on one
          * screen, one of which does not drive the list, is a question about
          * which one is in charge every time somebody opens the page.
          *
          * The month is still tracked — it feeds the "today" figures in the
          * cards above and the manager rollup — it simply is not a control any
          * more, and the range below is the single answer to "which days".
          */}
        <div className="flex items-end gap-2">
          {canWrite && (
            <Button onClick={() => setBulkOpen(true)}>
              <Plus className="h-4 w-4" /> Log Attendance
            </Button>
          )}
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More attendance actions" label="Export records" />
        </div>
      </div>

      {canRead && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard title="Present today" value={String(todayPresent)} subtitle={`${actualTodayRows.length} records today`} icon={CheckCircle2} />
          <StatCard title="Half-day" value={String(todayHalfDay)} subtitle="recorded today" icon={CalendarClock} />
          <StatCard title="Absent today" value={String(todayAbsent)} subtitle="recorded today" icon={UserMinus} />
          <StatCard title="Checked-in" value={String(todayCheckedIn)} subtitle="awaiting check-out" icon={LogIn} />
        </div>
      )}

      {/* Your own day, for a login that has one. The same card the Dashboard
          shows — one component, so a punch behaves identically wherever
          somebody happens to be standing. An admin with no staff record sees
          nothing here rather than a card explaining that it is not for them. */}
      {me?.linked && <AttendancePunchCard managerHint={canWrite} />}

      {canRead && (
        <RegisterTable
          rows={rows}
          loading={loading}
          from={from}
          to={to}
          employeeId={employeeFilter}
          employees={employees}
          role={roleFilter}
          search={search}
          onFrom={setFrom}
          onTo={setTo}
          onEmployee={setEmployeeFilter}
          onRole={setRoleFilter}
          onSearch={setSearch}
          onOpenEmployee={(id, name) => setViewing({ id, name })}
          onEdit={openEdit}
          canWrite={canWrite}
          workingDay={workingDay}
        />
      )}

      <EmployeeAttendanceDialog
        employeeId={viewing?.id ?? null}
        employeeName={viewing?.name ?? ""}
        onOpenChange={(open) => { if (!open) setViewing(null); }}
      />


      <Dialog open={creatingOnPage || formOpen} onOpenChange={(v) => {
        if (saving || v) return;
        // Cleared on the way out, not on the way in: the next thing to open this
        // may be the Log Attendance route, which never touches `editing` and
        // would otherwise inherit the last row that was corrected.
        setEditing(null);
        if (creatingOnPage) navigate("/hr/attendance", { replace: true });
        else setFormOpen(false);
      }}>
        <DialogContent onInteractOutside={(e) => e.preventDefault()} className={creatingOnPage ? "h-[100dvh] max-h-none max-w-none overflow-y-auto rounded-none border-0" : "max-w-lg"}>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit attendance" : "Log Attendance"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={submitMark} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="hr-emp">Staff member</Label>
              <RecordCombobox
                id="hr-emp"
                disabled={editing !== null}
                value={form.employee_id}
                onChange={(v) => set("employee_id", v)}
                options={employees.map((e) => ({
                  value: String(e.id),
                  label: e.name,
                  hint: STAFF_ROLE_LABELS[e.staff_role] ?? humanise(e.staff_role),
                  meta: e.hub_name,
                }))}
                placeholder="Select staff"
                searchPlaceholder="Search staff..."
                emptyText="No staff matches"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="hr-date">Date</Label>
                <Input id="hr-date" type="date" max={todayIso()}
                       disabled={editing !== null}
                       value={form.date} onChange={(e) => set("date", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hr-status">Status</Label>
                {/* A day that was decided somewhere else reads as a label, not
                    as a dropdown with its own answer greyed inside it. The
                    status is still submitted unchanged, so editing the times or
                    the note on an accepted leave day does not quietly turn it
                    back into an ordinary one. */}
                {(STATUS_OPTIONS as string[]).includes(form.status) ? (
                  <Select value={form.status} onValueChange={(v) => set("status", v)}>
                    <SelectTrigger id="hr-status"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {STATUS_OPTIONS.map((s) => (
                        <SelectItem key={s} value={s} className="capitalize">{humanise(s)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <>
                    <div className="flex h-10 items-center rounded-md border border-input bg-muted/40 px-3">
                      <Badge className={cn("border capitalize", statusClass(form.status))}>
                        {humanise(form.status)}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {form.status === "leave"
                        ? "Set by an accepted leave request — change it on the Leave Register."
                        : form.status === "permission"
                          ? "Set by an accepted permission — change it on the Leave Register."
                          : "Recorded before this status could no longer be chosen by hand."}
                    </p>
                  </>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="hr-in">Check in</Label>
                <Input id="hr-in" type="time" value={form.check_in} onChange={(e) => set("check_in", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hr-out">Check out</Label>
                <Input id="hr-out" type="time" value={form.check_out} onChange={(e) => set("check_out", e.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hr-note">Note</Label>
              <Textarea id="hr-note" rows={2} value={form.note} onChange={(e) => set("note", e.target.value)}
                        placeholder="Why this was recorded by hand" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving}
                      onClick={() => {
                        setEditing(null);
                        if (creatingOnPage) navigate("/hr/attendance", { replace: true });
                        else setFormOpen(false);
                      }}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <BulkAttendanceDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        employees={employees}
        onSaved={() => { publishDataChange("attendance", "payroll", "people"); load(); }}
      />

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-hr-attendance"
        title="Attendance records"
        filename={`mptv-hr-attendance-${from}-to-${to}`}
        columns={exportColumns}
        rows={rows}
        totalRows={rows.length}
        dateRange={{ label: "Date", value: (r) => r.date }}
      />

    </RecordListPage>
  );
}

function RegisterTable({
  rows, loading, from, to, employeeId, employees, role, search,
  onFrom, onTo, onEmployee, onRole, onSearch, onOpenEmployee, onEdit, canWrite, workingDay,
}: {
  rows: HrAttendance[];
  loading: boolean;
  from: string;
  to: string;
  employeeId: string;
  employees: Employee[];
  role: string;
  search: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  onEmployee: (value: string) => void;
  onRole: (value: string) => void;
  onSearch: (value: string) => void;
  onOpenEmployee: (id: number, name: string) => void;
  onEdit: (row: HrAttendance) => void;
  /** False on a View grant — the server refuses these writes, so don't offer them. */
  canWrite: boolean;
  workingDay: string;
}) {
  const navigate = useNavigate();
  const { roles } = useStaffRoles();

  /*
   * Client-side, deliberately.
   *
   * The range and the two dropdowns decide what is FETCHED; this decides what
   * of it is shown. Somebody typing "vellore" is looking at rows already in
   * front of them, and a round trip per keystroke would make the list flicker
   * to answer a question the browser can already answer.
   */
  const needle = search.trim().toLowerCase();
  const shown = needle
    ? rows.filter((r) => [
        r.employee_name, r.hub_name, r.note, r.status,
        r.staff_role ? (STAFF_ROLE_LABELS[r.staff_role] ?? r.staff_role) : null,
        r.boundary_name,
      ].some((field) => (field ?? "").toLowerCase().includes(needle)))
    : rows;

  return (
    <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
      {/*
        From, To and one staff member — the three things asked of this register.
        The range replaces a month picker: a week that crosses the 1st is a
        normal question and a month picker cannot express it.
      */}
      <div data-list-filters="" className="p-4 border-b flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="att-from" className="text-xs text-muted-foreground">From</Label>
          <Input id="att-from" type="date" className="w-44" value={from}
                 max={to || undefined} onChange={(e) => onFrom(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="att-to" className="text-xs text-muted-foreground">To</Label>
          <Input id="att-to" type="date" className="w-44" value={to}
                 min={from || undefined} onChange={(e) => onTo(e.target.value)} />
        </div>
        <div className="min-w-[14rem] flex-1 space-y-1">
          <Label className="text-xs text-muted-foreground">Staff</Label>
          <Select value={employeeId} onValueChange={onEmployee}>
            <SelectTrigger aria-label="Filter by staff member"><SelectValue /></SelectTrigger>
            <SelectContent searchPlaceholder="Search staff…" emptyText="No staff matches">
              <SelectItem value="all">All staff</SelectItem>
              {employees.map((e) => (
                <SelectItem key={e.id} value={String(e.id)}>{e.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {/*
          * Role, beside the person.
          *
          * "Were the technicians in today" is the question this register is
          * opened for more than any other, and answering it meant picking staff
          * one at a time from a list of everybody. The Role column was already
          * on every row; there was simply no way to filter on it.
          */}
        <div className="w-48 space-y-1">
          <Label className="text-xs text-muted-foreground">Role</Label>
          <Select value={role} onValueChange={onRole}>
            <SelectTrigger aria-label="Filter by role"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All roles</SelectItem>
              {/* The server's list, so a role the owner added is a role the
                  register can be filtered by. STAFF_ROLE_LABELS is only the
                  offline mirror of the six built in — filtering on it would
                  hide every custom role's attendance behind "All roles". */}
              {roles.map((r) => (
                <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {/*
          * Free text over what is on screen.
          *
          * The staff dropdown finds ONE person; this finds anything on a row —
          * a partial name, a hub, a note left by whoever marked it. The range
          * and the two dropdowns narrow what is fetched; this narrows what is
          * shown, which is the difference between "load me a different set" and
          * "where is that row I can see".
          */}
        <div className="min-w-[13rem] flex-1 space-y-1">
          <Label htmlFor="att-search" className="text-xs text-muted-foreground">Search</Label>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input id="att-search" className="pl-9" placeholder="Name, hub, note…"
                   value={search} onChange={(e) => onSearch(e.target.value)} />
          </div>
        </div>
      </div>

      <ScrollableX>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              {/* "Where" was one column showing the check-IN position only.
                  Two punches, two places, two columns — each sits beside
                  nothing, because the time it belongs to is three columns
                  left; that pairing is what the detail page is for. */}
              {/* No Late column. It is derived from the shift start, and the
                  register is read across a range where different people are on
                  different shifts — so the number was either a dash or a figure
                  whose baseline was not on screen. Both times ARE on screen,
                  three columns left, and Late (min) is still written out in the
                  export for anyone measuring it. */}
              {["Date", "Staff", "Role", "Shift", "Check in", "Check out", "Hours",
                "Check-in at", "Check-out at", "Status", "Actions"].map((head) => (
                <th key={head} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading && Array.from({ length: 5 }).map((_, i) => (
              <tr key={i} className="border-b">
                {Array.from({ length: 11 }).map((__, j) => (
                  <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-16" /></td>
                ))}
              </tr>
            ))}
            {!loading && shown.length === 0 && (
              <EmptyTableRow
                colSpan={11}
                message={rows.length > 0
                  ? "No row on screen matches that search"
                  : "Nothing recorded in this range"}
              />
            )}
            {!loading && shown.map((r) => (
              /* The row opens the day, the same as every other list in the
                 app. `rowOpenProps` also keeps a click on a button, a link or
                 the map from navigating — the cells hold several of each. */
              <tr key={r.id}
                  className={cn("border-b transition-colors hover:bg-muted/30", ROW_OPEN_CLASS)}
                  {...rowOpenProps(() => navigate(`/hr/attendance/${r.id}`))}>
                <td className="py-3 px-4 tabular-nums text-card-foreground">{r.date}</td>

                {/* The name opens the person, not the day. Two different
                    questions, and the day is one click further on. */}
                <td className="py-3 px-4">
                  <button
                    type="button"
                    className="text-left font-medium text-primary hover:underline"
                    onClick={() => onOpenEmployee(r.employee_id, r.employee_name ?? "Staff")}
                  >
                    {dash(r.employee_name)}
                  </button>
                </td>

                <td className="py-3 px-4 text-muted-foreground">
                  {r.staff_role ? (STAFF_ROLE_LABELS[r.staff_role] ?? humanise(r.staff_role)) : "—"}
                </td>

                {/* One tenant-wide working day, from Settings. Shown because the
                    late figure beside it is meaningless without the start time
                    it was measured against. */}
                <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">{workingDay}</td>

                {/* No button here.
                  *
                  * There was a Check in that stamped the current clock time
                  * onto somebody else's row. It read as the same act as a real
                  * punch and was not one: no location, no consent, and the
                  * person marked present was not the person pressing it. On a
                  * register that also carries GPS verdict columns, two rows
                  * could say "checked in at 01:16" with only one of them
                  * meaning a person was there.
                  *
                  * A day entered by hand goes through Log Attendance, which
                  * asks for the date, the status and both times, and is
                  * plainly an entry somebody made rather than a punch. */}
                <td className="py-3 px-4 text-card-foreground">{clock(r.check_in)}</td>

                <td className="py-3 px-4 text-card-foreground">{clock(r.check_out)}</td>
                <td className="py-3 px-4 tabular-nums text-card-foreground">
                  {r.hours_worked != null ? r.hours_worked.toFixed(2) : "—"}
                </td>
                {/*
                  * Where each punch was made from.
                  *
                  * The geofence verdict has been computed and stored on every
                  * punch since migration 120, and it appeared in exactly one
                  * place: a toast at the instant the button was pressed, gone a
                  * second later. The register people actually read afterwards
                  * showed nothing — so "where did this technician mark their
                  * attendance from" was a question the database could answer
                  * and no screen would ask.
                  *
                  * The hub name is the answer somebody wants; the coordinates
                  * are the proof, and they open the map rather than being
                  * printed as digits nobody can read.
                  */}
                <td className="py-3 px-4"><AttendancePlace row={r} dir="in" /></td>
                <td className="py-3 px-4"><AttendancePlace row={r} dir="out" /></td>
                <td className="py-3 px-4">
                  <Badge className={cn("border capitalize", statusClass(r.status))}>{humanise(r.status)}</Badge>
                  {/* "Permission" on its own does not say how much of the day
                      was excused, and that number is the whole reason the
                      status exists — without it the row is as vague as the
                      "present" it replaced. */}
                  {r.status === "permission" && r.permission_hours !== null && (
                    <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground">
                      {r.permission_hours} hr granted
                    </span>
                  )}
                </td>

                {/*
                  * Edit opens the FORM. It used to navigate to the detail page,
                  * which is the one thing a pencil must not do: the icon that
                  * means "change this" opened a read-only screen, so the row
                  * could be read two ways and corrected none.
                  *
                  * Delete is gone from here entirely. A day removed is not a day
                  * that happened differently — the correction people actually
                  * want is to change the status or the times, which is what the
                  * pencil beside it now does. Removing a row outright stays on
                  * the day's own page, where the record being destroyed is in
                  * front of whoever is destroying it.
                  */}
                <td className="py-3 px-4">
                  {canWrite && (
                    <Button variant="ghost" size="icon" aria-label={`Edit ${r.employee_name ?? "record"}`}
                            onClick={(e) => { e.stopPropagation(); onEdit(r); }}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableX>
      {!loading && (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          {rows.length} record{rows.length === 1 ? "" : "s"} between {from} and {to}
        </p>
      )}
    </div>
  );
}
