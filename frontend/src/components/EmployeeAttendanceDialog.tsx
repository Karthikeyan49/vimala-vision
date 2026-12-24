import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { MonthPicker } from "@/components/MonthPicker";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";
import { hrAttendanceApi } from "@/lib/api/mptv/hrAttendance";
import { humanise, statusClass, thisMonthIso } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { HrAttendance } from "@/types/mptv/hrAttendance";

function clock(value: string | null) {
  if (!value) return "—";
  return new Date(value.replace(" ", "T")).toLocaleTimeString("en-IN", {
    hour: "2-digit", minute: "2-digit", hour12: true,
  });
}

/**
 * One person's month, opened from their name in the register.
 *
 * ## Why this exists
 *
 * The register answers "what happened on these days"; this answers "what has
 * this person been doing", which is the question asked before a conversation
 * with them and the one the flat list could not answer without scrolling a
 * month of everybody's rows and reading the names.
 *
 * It carries its own month, deliberately independent of the register behind it.
 * You arrive at somebody's record because of something you saw in one month and
 * then want the one before it; making that change the page underneath — and
 * lose the range you had set — would punish the reader for looking.
 *
 * The totals are computed from the rows on screen rather than fetched, so what
 * the header claims and what the table shows cannot disagree.
 */
export function EmployeeAttendanceDialog({ employeeId, employeeName, onOpenChange }: {
  employeeId: number | null;
  employeeName: string;
  onOpenChange: (open: boolean) => void;
}) {
  const [month, setMonth] = useState(() => thisMonthIso());
  const [rows, setRows] = useState<HrAttendance[]>([]);
  const [loading, setLoading] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const load = useCallback(async () => {
    if (employeeId === null) return;
    setLoading(true);
    try {
      const response = await hrAttendanceApi.list({ employee_id: String(employeeId), month });
      setRows(response.data ?? []);
    } catch (error) {
      toast.error("Could not load this record: " + (error instanceof Error ? error.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  }, [employeeId, month]);

  useEffect(() => { void load(); }, [load]);

  const totals = useMemo(() => ({
    present: rows.filter((r) => r.status === "present").length,
    absent: rows.filter((r) => r.status === "absent").length,
    half: rows.filter((r) => r.status === "half_day").length,
    leave: rows.filter((r) => r.status === "leave").length,
    permission: rows.filter((r) => r.status === "permission").length,
    hours: rows.reduce((sum, r) => sum + (r.hours_worked ?? 0), 0),
    late: rows.filter((r) => r.late_minutes > 0).length,
  }), [rows]);

  const columns: Array<ExportColumn<HrAttendance>> = [
    { key: "date", label: "Date", value: (r) => r.date },
    { key: "status", label: "Status", value: (r) => humanise(r.status) },
    { key: "in", label: "Check in", value: (r) => clock(r.check_in) },
    { key: "out", label: "Check out", value: (r) => clock(r.check_out) },
    { key: "hours", label: "Hours", value: (r) => r.hours_worked ?? 0 },
    { key: "late", label: "Late (min)", value: (r) => r.late_minutes },
    { key: "early", label: "Early (min)", value: (r) => r.early_minutes, offByDefault: true },
    { key: "source", label: "Source", value: (r) => r.source },
    { key: "note", label: "Note", value: (r) => r.note, offByDefault: true },
  ];

  return (
    <Dialog open={employeeId !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{employeeName}</DialogTitle>
          <DialogDescription>
            Their recorded days, one month at a time. Changing the month here does not
            change the register behind this.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="w-44">
            <MonthPicker id="emp-att-month" label="Month" value={month} onChange={setMonth} />
          </div>
          <ExportMenu
            onExport={() => setExportOpen(true)}
            ariaLabel={`Download ${employeeName}'s attendance`}
            label="Download this record"
          />
        </div>

        {/* Counted from the rows on screen, so the summary and the table cannot
            disagree about the same month. */}
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {[
            { label: "Present", value: totals.present },
            { label: "Absent", value: totals.absent },
            { label: "Half-day", value: totals.half },
            { label: "Leave", value: totals.leave },
            { label: "Permission", value: totals.permission },
            { label: "Hours", value: totals.hours.toFixed(1) },
            { label: "Late days", value: totals.late },
          ].map((item) => (
            <div key={item.label} className="rounded-lg border bg-muted/30 px-3 py-2">
              <p className="text-xs text-muted-foreground">{item.label}</p>
              <p className="mt-0.5 text-lg font-semibold tabular-nums text-card-foreground">{item.value}</p>
            </div>
          ))}
        </div>

        <div className="max-h-[22rem] overflow-y-auto rounded-xl border">
          <ScrollableX>
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10">
                <tr className="border-b bg-muted/50">
                  {/* No Late column — the register dropped it for the same
                      reason. It is derived from the shift start, which is not
                      on this table, so the figure had no baseline to be read
                      against. Both punch times are two columns to its left, and
                      the month's late-day count is still in the tiles above. */}
                  {["Date", "Status", "In", "Out", "Hours", "Source"].map((head) => (
                    <th key={head} className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      {head}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading && Array.from({ length: 5 }).map((_, index) => (
                  <tr key={index} className="border-b">
                    {Array.from({ length: 6 }).map((__, cell) => (
                      <td key={cell} className="px-3 py-2"><Skeleton className="h-4 w-16" /></td>
                    ))}
                  </tr>
                ))}
                {!loading && rows.length === 0 && (
                  <EmptyTableRow colSpan={6} message="Nothing recorded for this month" />
                )}
                {!loading && rows.map((r) => (
                  <tr key={r.id} className="border-b">
                    <td className="px-3 py-2 text-card-foreground">{r.date}</td>
                    <td className="px-3 py-2">
                      <Badge className={cn("border capitalize", statusClass(r.status))}>{humanise(r.status)}</Badge>
                    </td>
                    <td className="px-3 py-2 text-card-foreground">{clock(r.check_in)}</td>
                    <td className="px-3 py-2 text-card-foreground">{clock(r.check_out)}</td>
                    <td className="px-3 py-2 tabular-nums text-card-foreground">
                      {r.hours_worked != null ? r.hours_worked.toFixed(2) : "—"}
                    </td>
                    <td className="px-3 py-2 capitalize text-muted-foreground">{r.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
        </div>

        <ExportDialog
          open={exportOpen}
          onOpenChange={setExportOpen}
          reportKey="hr-attendance-employee"
          title={`${employeeName} — attendance`}
          filename={`mptv-attendance-${employeeName.replace(/\s+/g, "-").toLowerCase()}-${month}`}
          columns={columns}
          rows={rows}
          totalRows={rows.length}
          dateRange={{ label: "Date", value: (r) => r.date }}
        />
      </DialogContent>
    </Dialog>
  );
}

export default EmployeeAttendanceDialog;
