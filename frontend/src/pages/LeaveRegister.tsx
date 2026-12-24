import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarDays, CheckCircle2, Clock, Plus, Search, X } from "lucide-react";
import { toast } from "sonner";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { StatCard } from "@/components/StatCard";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { leaveApi, type LeaveEmployee, type LeaveRegister as Register, type LeaveRequest, type LeaveType } from "@/lib/api/leave";
import { formatDate, todayIso } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * The leave register — who asked for leave, why, and who said yes.
 *
 * ## What this page stopped being
 *
 * It used to lead with leave ACCOUNTING: four summary tiles and a paginated
 * eight-column table of opening balance, accrued, adjusted, taken, pending and
 * closing, one row per person per leave type. That is a payroll instrument, and
 * the business does not run leave that way — the tables behind it were empty, so the
 * first thing the page said was "No leave types or employees are set up for
 * this year" above a wall of columns of zeroes, and the actual working list was
 * below the fold underneath it.
 *
 * What the office does with leave is smaller and it is all verbs: somebody asks,
 * gives a reason, and a manager accepts or sends it back. So that list IS the
 * page now, and it says who accepted each one — which the table has recorded in
 * `approved_by` since it was created and no screen has ever shown.
 *
 * The balance arithmetic is not deleted, only unhung: the endpoint still
 * returns it and `deductForApproval` still keeps it, so a register can be put
 * back the day somebody needs one.
 *
 * ## Approving writes to the attendance register
 *
 * See AdminLeaveController::markAttendanceAsLeave. Accepting leave here marks
 * those days as leave on attendance, instead of leaving the nightly sweep to
 * mark the person absent for days their manager had signed off.
 *
 * The endpoint and its client have both existed for a while and NOTHING opened
 * them. GET /admin/leave/register already returns, per employee and per leave
 * type, the opening balance, what has accrued, what was adjusted, what has been
 * taken and what is still pending — plus every request in the window and a
 * cross-check against the attendance register. All of it was write-only.
 *
 * ## The closing figure, and why it is not "opening minus taken"
 *
 * closing = opening + accrued + adjusted − used
 *
 * `taken` counts APPROVED days inside the window on screen; `used` is what the
 * balance row itself has been debited. They are usually the same and they are
 * not the same question, so the register shows both rather than deriving one
 * from the other and hiding the disagreement. A row where they differ is worth
 * looking at, which is exactly what a register is for.
 *
 * ## Pending is shown beside taken, never added to it
 *
 * A submitted request has not been granted. Folding it into "taken" would tell
 * somebody they have less leave than they do, and folding it into "closing"
 * would tell them they have more than they will.
 */
export default function LeaveRegister() {
  const thisYear = new Date().getFullYear();
  const [year, setYear]         = useState(thisYear);
  const [register, setRegister] = useState<Register | null>(null);
  const [loading, setLoading]   = useState(true);
  const [search, setSearch]     = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [acting, setActing]     = useState<number | null>(null);
  const [rejecting, setRejecting] = useState<LeaveRequest | null>(null);
  const [reason, setReason]     = useState("");
  const [exportOpen, setExport] = useState(false);
  const [addOpen, setAddOpen]   = useState(false);
  const [addSaving, setAddSaving] = useState(false);
  const [leaveEmployees, setLeaveEmployees] = useState<LeaveEmployee[]>([]);
  const [leaveTypesForForm, setLeaveTypesForForm] = useState<LeaveType[]>([]);
  /*
   * Making a leave type without leaving the form you needed it in.
   *
   * A fresh the business has one type — Permission, seeded so an hours-off request
   * has something to point at — and no Casual, Sick or Earned, because what a
   * company calls its leave and how many days it gives are decisions nobody
   * can make on their behalf. So the first person to file a whole day's leave
   * opened this dialog, found an empty dropdown, and had nowhere in the app to
   * go: the create endpoint has existed since the register was built and no
   * screen ever called it.
   *
   * The dropdown offers it now. Two fields, because that is all the endpoint
   * takes that matters here — the name and whether it is paid — and the new
   * type is selected the moment it saves, so the form is where it was and one
   * field further on.
   */
  const [newTypeOpen, setNewTypeOpen] = useState(false);
  const [newType, setNewType] = useState({ name: "", isPaid: true });
  const [newTypeSaving, setNewTypeSaving] = useState(false);
  const [leaveForm, setLeaveForm] = useState({
    employeeId: "",
    leaveTypeId: "",
    // 'day' is leave; 'hour' is a permission — a few hours off on one day.
    // The dialog is one form because it is one decision by one approver; only
    // the unit differs, and the fields follow the unit.
    durationUnit: "day" as "day" | "hour",
    hours: "1",
    startDate: todayIso(),
    endDate: todayIso(),
    reason: "",
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRegister(await leaveApi.register({ year }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load the leave register");
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => { void load(); }, [load]);

  const openAddLeave = async () => {
    setLeaveForm({
      employeeId: "",
      leaveTypeId: "",
      durationUnit: "day",
      hours: "1",
      startDate: todayIso(),
      endDate: todayIso(),
      reason: "",
    });
    setAddOpen(true);
    try {
      const [people, types] = await Promise.all([leaveApi.employees(), leaveApi.types(true)]);
      setLeaveEmployees(people);
      setLeaveTypesForForm(types);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load leave form options");
    }
  };

  const createLeaveType = async () => {
    const name = newType.name.trim();
    if (!name) { toast.error("Name the leave type"); return; }
    setNewTypeSaving(true);
    try {
      const created = await leaveApi.createType({
        name,
        annualQuota: 0,
        isPaid: newType.isPaid,
      });
      // Straight into the list AND into the field, so the person who needed
      // the type is not left hunting for it in a dropdown they just closed.
      setLeaveTypesForForm((types) => [...types, created]);
      setLeaveForm((form) => ({ ...form, leaveTypeId: String(created.leave_type_id) }));
      setNewType({ name: "", isPaid: true });
      setNewTypeOpen(false);
      toast.success(`${created.name} added`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add the leave type");
    } finally {
      setNewTypeSaving(false);
    }
  };

  const submitLeave = async (event: React.FormEvent) => {
    event.preventDefault();
    const isPermission = leaveForm.durationUnit === "hour";
    const hours = Number(leaveForm.hours);

    if (!leaveForm.employeeId) { toast.error("Choose an employee"); return; }
    if (!leaveForm.leaveTypeId) { toast.error(isPermission ? "Choose a type" : "Choose a leave type"); return; }
    if (!leaveForm.startDate) { toast.error(isPermission ? "Choose the day" : "Choose the leave dates"); return; }
    if (isPermission) {
      if (!Number.isFinite(hours) || hours <= 0 || hours > 8) {
        toast.error("Permission hours must be between 0.25 and 8");
        return;
      }
    } else {
      if (!leaveForm.endDate) { toast.error("Choose the leave dates"); return; }
      if (leaveForm.endDate < leaveForm.startDate) { toast.error("End date must be on or after start date"); return; }
    }

    setAddSaving(true);
    try {
      await leaveApi.submitRequest({
        employeeId: leaveForm.employeeId,
        leaveTypeId: Number(leaveForm.leaveTypeId),
        startDate: leaveForm.startDate,
        // A permission is one day, so the range collapses to the day chosen.
        endDate: isPermission ? leaveForm.startDate : leaveForm.endDate,
        reason: leaveForm.reason.trim() || undefined,
        ...(isPermission ? { durationUnit: "hour" as const, hours } : {}),
      });
      toast.success(isPermission ? "Permission request added" : "Leave request added");
      setAddOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add request");
    } finally {
      setAddSaving(false);
    }
  };

  // Memoised, not a bare `?? []`: a fresh array literal on every render makes
  // every memo below it re-run, and the register can be a few hundred rows.
  const employees = useMemo(() => register?.employees ?? [], [register]);

  /** Every request in the window, newest first, across all employees. */
  const requests = useMemo(() => {
    const all = employees.flatMap((e) =>
      e.requests.map((r) => ({ ...r, employee_name: r.employee_name ?? e.employee_name })));
    return all.sort((a, b) => b.start_date.localeCompare(a.start_date));
  }, [employees]);

  const pending  = requests.filter((r) => r.status === "submitted");
  const accepted = requests.filter((r) => r.status === "approved");
  /** Days actually granted — from the requests themselves, not a balance row. */
  const approvedDays = accepted.reduce((total, r) => total + Number(r.requested_days || 0), 0);
  const peopleWhoAsked = new Set(requests.map((r) => r.employee_key)).size;

  /**
   * What the table shows: the search and the status filter applied.
   *
   * Both search the request, not the balance — the name, what they said, and
   * which kind of leave it was are the three things somebody scans for.
   */
  const shownRequests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter((r) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (!q) return true;
      return `${r.employee_name ?? ""} ${r.reason ?? ""} ${r.leave_type_name ?? ""}`
        .toLowerCase().includes(q);
    });
  }, [requests, search, statusFilter]);
  // A day marked as something other than Leave inside an approved leave period.
  // Worth a tile of its own: it means two records disagree about one day.
  const conflicts = employees.reduce((s, e) => s + e.attendance_conflicts, 0);

  const act = async (request: LeaveRequest, approve: boolean, why = "") => {
    setActing(request.leave_request_id);
    try {
      if (approve) await leaveApi.approveRequest(request.leave_request_id);
      else         await leaveApi.rejectRequest(request.leave_request_id, why);
      toast.success(approve ? "Approved" : "Sent back");
      setRejecting(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That did not work");
    } finally {
      setActing(null);
    }
  };

  // The spreadsheet describes what the page describes: requests, and what was
  // decided about them. It used to export balance columns nobody can now see.
  const EXPORT_COLUMNS: Array<ExportColumn<typeof requests[number]>> = [
    { key: "employee",  label: "Employee",    value: (r) => r.employee_name ?? "" },
    { key: "type",      label: "Leave type",  value: (r) => r.leave_type_name ?? "" },
    { key: "from",      label: "From",        value: (r) => r.start_date },
    { key: "to",        label: "To",          value: (r) => r.end_date },
    { key: "duration",  label: "Duration",
      value: (r) => (r.duration_unit === "hour"
        ? `${r.requested_hours ?? 0}h permission`
        : `${r.requested_days} day${r.requested_days === 1 ? "" : "s"}`) },
    { key: "reason",    label: "Reason",      value: (r) => r.reason ?? "" },
    { key: "status",    label: "Status",      value: (r) => r.status },
    { key: "accepted",  label: "Accepted by", value: (r) => r.approved_by_name ?? "" },
    { key: "decided",   label: "Decided on",  value: (r) => r.approved_at ?? r.rejected_at ?? "" },
    /* The fields the Leave register report offers and this list did not.
       Already on the row; nothing extra is fetched to write them out. */
    { key: "paid",      label: "Paid leave",  value: (r) => (r.is_paid ? "Yes" : "No"), offByDefault: true },
    // Days and hours as their own numbers as well as the readable Duration
    // above: a spreadsheet is summed, and "3 days" cannot be.
    { key: "days",      label: "Days",        value: (r) => String(r.requested_days ?? 0), offByDefault: true },
    { key: "hours",     label: "Permission hours", value: (r) => String(r.requested_hours ?? 0), offByDefault: true },
    { key: "year",      label: "Year",        value: (r) => String(r.balance_year ?? ""), offByDefault: true },
    { key: "submitted", label: "Submitted",   value: (r) => r.submitted_at ?? "", offByDefault: true },
    { key: "submitted_by", label: "Submitted by", value: (r) => r.submitted_by_name ?? "", offByDefault: true },
    { key: "rejected_by",  label: "Rejected by",  value: (r) => r.rejected_by_name ?? "", offByDefault: true },
    { key: "rejection",    label: "Rejection reason", value: (r) => r.rejection_reason ?? "", offByDefault: true },
  ];

  const years = Array.from({ length: 5 }, (_, i) => thisYear - i);

  return (
    <RecordListPage>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Leave Register</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Who asked for leave or permission in {register?.year ?? year}, why, and who
            accepted it. An accepted request shows on those days' attendance.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
            <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              {years.map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button onClick={() => void openAddLeave()}><Plus className="h-4 w-4" /> Add Leave</Button>
          <ExportMenu onExport={() => setExport(true)} ariaLabel="More leave actions" />
        </div>
      </div>

      <ExportDialog
        open={exportOpen} onOpenChange={setExport}
        reportKey="leave-register"
        title={`Leave register ${year}`}
        filename={`leave-register-${year}`}
        columns={EXPORT_COLUMNS}
        rows={shownRequests}
      />

      {/* Three counts about REQUESTS, which is what this page is now. The
          fourth tile was a balance total, and it belonged to the accounting
          table that is no longer here. */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title="Awaiting a decision" value={String(pending.length)}
                  subtitle={pending.length ? "somebody is waiting to hear" : "nothing waiting"}
                  icon={Clock} accent="amber"
                  subtitleColor={pending.length ? "primary" : "muted"} />
        <StatCard title="Accepted" value={String(accepted.length)}
                  subtitle={`${approvedDays.toLocaleString("en-IN")} day${approvedDays === 1 ? "" : "s"} this year`}
                  icon={CheckCircle2} accent="emerald"
                  subtitleColor={accepted.length ? "primary" : "muted"} />
        <StatCard title="People who asked" value={String(peopleWhoAsked)}
                  subtitle={`${requests.length} request${requests.length === 1 ? "" : "s"} in ${register?.year ?? year}`}
                  icon={CalendarDays} accent="sky" />
      </div>

      {/* Said out loud rather than buried in a column: a day marked present
          inside an approved leave period means two records disagree, and
          somebody has to decide which one is right. */}
      {conflicts > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-warning/20 bg-warning/10 p-4 text-sm text-warning">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <p>
            <span className="font-medium">{conflicts} day{conflicts === 1 ? "" : "s"} disagree with the attendance register.</span>{" "}
            Somebody was marked as working on a day their approved leave covers.
            The leave register does not decide which is right — it only says they
            do not match.
          </p>
        </div>
      )}

      {/* ── The page ─────────────────────────────────────────────────────── */}
      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <div>
            <h2 className="text-base font-semibold text-card-foreground">
              Requests in {register?.year ?? year} ({shownRequests.length.toLocaleString("en-IN")})
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Accepting one marks those days as leave on the attendance register.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 w-full sm:w-64" placeholder="Name, reason, leave type…"
                     value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full sm:w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any status</SelectItem>
                <SelectItem value="submitted">Awaiting</SelectItem>
                <SelectItem value="approved">Accepted</SelectItem>
                <SelectItem value="rejected">Sent back</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {["Employee", "Type", "From", "To", "Duration", "Reason", "Status", "Accepted by", ""].map((h, i) => (
                  <th key={i} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 3 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 9 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-16" /></td>
                  ))}
                </tr>
              ))}
              {!loading && shownRequests.length === 0 && (
                <EmptyTableRow
                  colSpan={9}
                  message={requests.length === 0
                    ? "Nobody has applied for leave this year"
                    : "Nothing matches that"}
                />
              )}
              {!loading && shownRequests.map((r) => (
                <tr key={r.leave_request_id} className="border-b hover:bg-muted/30 transition-colors">
                  <td className="py-3 px-4 text-card-foreground">{r.employee_name ?? r.employee_key}</td>
                  <td className="py-3 px-4 text-muted-foreground">
                    {r.duration_unit === "hour" ? (
                      <Badge className="border bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-500/10 dark:text-teal-400 dark:border-teal-500/20">
                        Permission
                      </Badge>
                    ) : (
                      r.leave_type_name ?? "—"
                    )}
                  </td>
                  <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">{formatDate(r.start_date)}</td>
                  <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                    {r.duration_unit === "hour" ? <span className="text-muted-foreground">same day</span> : formatDate(r.end_date)}
                  </td>
                  {/* Days and hours are not the same quantity, so the cell says
                      which one it is rather than printing a bare number that
                      means one thing on some rows and another on others. */}
                  <td className="py-3 px-4 tabular-nums text-card-foreground whitespace-nowrap">
                    {r.duration_unit === "hour"
                      ? `${r.requested_hours ?? 0} hr`
                      : `${r.requested_days} ${r.requested_days === 1 ? "day" : "days"}`}
                  </td>
                  {/* The reason is the point of the row — not truncated to a
                      few words in a narrow cell, and hoverable in full. */}
                  <td className="py-3 px-4 text-card-foreground max-w-sm" title={r.reason || undefined}>
                    {r.reason || <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border capitalize",
                      r.status === "approved"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20"
                        : r.status === "rejected"
                          ? "bg-red-50 text-red-600 border-red-200 dark:bg-red-500/10 dark:text-red-400 dark:border-red-500/20"
                          : "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20")}>
                      {r.status === "submitted" ? "Awaiting" : r.status === "approved" ? "Accepted" : "Sent back"}
                    </Badge>
                  </td>
                  {/*
                    * Who decided, by name.
                    *
                    * `approved_by` has been written on every approval since the
                    * table existed, as a user id no screen could turn into a
                    * person — so "who accepted my leave" was a question the
                    * database answered and nobody could ask. The name comes
                    * from the signed-in user who pressed the button.
                    */}
                  <td className="py-3 px-4">
                    {r.status === "approved" && (
                      <div className="min-w-0">
                        <p className="text-card-foreground truncate">{r.approved_by_name ?? "—"}</p>
                        {r.approved_at && (
                          <p className="text-xs text-muted-foreground">{formatDate(r.approved_at)}</p>
                        )}
                      </div>
                    )}
                    {r.status === "rejected" && (
                      <div className="min-w-0">
                        <p className="text-card-foreground truncate">{r.rejected_by_name ?? "—"}</p>
                        <p className="text-xs text-muted-foreground">sent back</p>
                      </div>
                    )}
                    {r.status === "submitted" && <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="py-3 px-4">
                    {r.status === "submitted" && (
                      <div className="flex items-center justify-end gap-1">
                        <Button size="sm" disabled={acting !== null}
                                onClick={() => void act(r, true)}>
                          <CheckCircle2 className="h-4 w-4" /> Accept
                        </Button>
                        <Button size="sm" variant="outline" disabled={acting !== null}
                                onClick={() => { setReason(""); setRejecting(r); }}>
                          <X className="h-4 w-4" /> Send back
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>
      </div>

      <FormDialogWrapper
        open={!!rejecting}
        onOpenChange={(v) => { if (!v) setRejecting(null); }}
        title="Send this request back?"
        saving={acting !== null}
        submitLabel="Send back"
        onSubmit={(e) => {
          e.preventDefault();
          if (!rejecting) return;
          if (!reason.trim()) { toast.error("Say why"); return; }
          void act(rejecting, false, reason.trim());
        }}
      >
        <p className="text-sm text-muted-foreground">
          The days are not deducted, and the person sees the reason.
        </p>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
                  placeholder="Already covered that week, no cover available…" />
      </FormDialogWrapper>

      <FormDialogWrapper
        open={addOpen}
        onOpenChange={setAddOpen}
        title={leaveForm.durationUnit === "hour" ? "Add Permission" : "Add Leave Request"}
        saving={addSaving}
        submitLabel={leaveForm.durationUnit === "hour" ? "Add Permission" : "Add Leave"}
        onSubmit={(event) => void submitLeave(event)}
      >
        {/*
          * Leave or permission — the first thing asked, because it decides
          * what the rest of the form means. A permission is hours off on one
          * day with the person at work either side of it; leave is whole days.
          * They are the same decision by the same approver, which is why this
          * is a switch inside one dialog rather than a second dialog.
          */}
        <div className="flex rounded-lg border bg-muted/40 p-1">
          {([
            { unit: "day" as const, label: "Leave", hint: "whole days" },
            { unit: "hour" as const, label: "Permission", hint: "a few hours" },
          ]).map((option) => (
            <button
              key={option.unit}
              type="button"
              onClick={() => setLeaveForm((form) => ({ ...form, durationUnit: option.unit }))}
              className={cn(
                "flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                leaveForm.durationUnit === option.unit
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">{option.hint}</span>
            </button>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          {leaveForm.durationUnit === "hour"
            ? "A few hours off on one day, for manager review. An accepted permission shows on that day's attendance instead of present or absent, and spends no leave balance."
            : "Record an employee's leave request for manager review. Approved leave updates their balance."}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Employee</Label>
            <Select value={leaveForm.employeeId} onValueChange={(value) => setLeaveForm((form) => ({ ...form, employeeId: value }))}>
              <SelectTrigger><SelectValue placeholder="Choose employee" /></SelectTrigger>
              <SelectContent>{leaveEmployees.map((employee) => <SelectItem key={employee.id} value={employee.id}>{employee.name}{employee.department ? ` - ${employee.department}` : ""}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label>{leaveForm.durationUnit === "hour" ? "Type" : "Leave type"}</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-xs text-primary"
                onClick={() => setNewTypeOpen((open) => !open)}
              >
                <Plus className="h-3 w-3" /> New type
              </Button>
            </div>
            <Select value={leaveForm.leaveTypeId} onValueChange={(value) => setLeaveForm((form) => ({ ...form, leaveTypeId: value }))}>
              <SelectTrigger><SelectValue placeholder="Choose leave type" /></SelectTrigger>
              <SelectContent>{leaveTypesForForm.map((type) => <SelectItem key={type.leave_type_id} value={String(type.leave_type_id)}>{type.name}{type.is_paid ? " (paid)" : " (unpaid)"}</SelectItem>)}</SelectContent>
            </Select>

            {/* Says what to do rather than only that there is nothing — an
                empty dropdown on a fresh install is a dead end otherwise. */}
            {!newTypeOpen && leaveTypesForForm.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No leave types yet — add one with <span className="text-card-foreground">New type</span>.
              </p>
            )}

            {newTypeOpen && (
              <div className="rounded-lg border bg-muted/30 p-2.5 space-y-2">
                <Input
                  autoFocus
                  value={newType.name}
                  placeholder="Casual Leave"
                  maxLength={100}
                  onChange={(event) => setNewType((type) => ({ ...type, name: event.target.value }))}
                  onKeyDown={(event) => {
                    // Enter here makes the TYPE, not the leave request — the
                    // outer form is still open behind this and would submit
                    // half-filled.
                    if (event.key === "Enter") { event.preventDefault(); void createLeaveType(); }
                  }}
                />
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 rounded border-input"
                      checked={newType.isPaid}
                      onChange={(event) => setNewType((type) => ({ ...type, isPaid: event.target.checked }))}
                    />
                    Paid leave
                  </label>
                  <div className="flex gap-1">
                    <Button type="button" variant="ghost" size="sm" className="h-7 text-xs"
                            onClick={() => { setNewTypeOpen(false); setNewType({ name: "", isPaid: true }); }}>
                      Cancel
                    </Button>
                    <Button type="button" size="sm" className="h-7 text-xs"
                            disabled={newTypeSaving} onClick={() => void createLeaveType()}>
                      {newTypeSaving ? "Adding…" : "Add"}
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  The yearly allowance starts at zero and is set in the leave balances, not here.
                </p>
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="leave-start-date">{leaveForm.durationUnit === "hour" ? "Day" : "From"}</Label>
            <Input id="leave-start-date" type="date" value={leaveForm.startDate} onChange={(event) => setLeaveForm((form) => ({ ...form, startDate: event.target.value }))} />
          </div>
          {leaveForm.durationUnit === "hour" ? (
            <div className="space-y-1.5">
              <Label htmlFor="leave-hours">Hours</Label>
              <Input
                id="leave-hours"
                type="number"
                min="0.25"
                max="8"
                step="0.25"
                value={leaveForm.hours}
                onChange={(event) => setLeaveForm((form) => ({ ...form, hours: event.target.value }))}
              />
              <p className="text-xs text-muted-foreground">Quarter-hour steps, up to 8.</p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="leave-end-date">To</Label>
              <Input id="leave-end-date" type="date" min={leaveForm.startDate} value={leaveForm.endDate} onChange={(event) => setLeaveForm((form) => ({ ...form, endDate: event.target.value }))} />
            </div>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="leave-reason">Reason <span className="text-muted-foreground">(optional)</span></Label>
          <Textarea id="leave-reason" rows={3} value={leaveForm.reason} onChange={(event) => setLeaveForm((form) => ({ ...form, reason: event.target.value }))} placeholder={leaveForm.durationUnit === "hour" ? "Reason for permission" : "Reason for leave"} />
        </div>
      </FormDialogWrapper>
    </RecordListPage>
  );
}
