import { useEffect, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/SearchSelect";
import { RecordCombobox } from "@/components/RecordCombobox";
import { hrAttendanceApi } from "@/lib/api/mptv/hrAttendance";
import { humanise } from "@/lib/mptv";
import type { Employee } from "@/types/mptv/employees";

const STATUS_OPTIONS = ["present", "absent", "half_day", "leave", "week_off", "holiday"];

/**
 * A local YYYY-MM-DD.
 *
 * `toISOString()` converts to UTC first, so east of Greenwich an evening date
 * comes back as the day before — which on this dialog would silently file a
 * whole sheet of attendance against the wrong day.
 */
function isoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

interface Row {
  key: number;
  employee_id: string;
  check_in: string;
  check_out: string;
  status: string;
}

const EMPTY_ROW = (key: number): Row => ({
  key,
  employee_id: "",
  // The ordinary working day, prefilled. Most rows in a catch-up are the
  // ordinary day, and a form that starts blank makes you type it every time.
  check_in: "09:00",
  check_out: "18:00",
  status: "present",
});

/**
 * Log attendance for several people across several days, in one go.
 *
 * ## Why a grid and not a list
 *
 * The dialog this replaces recorded one person on one date: eight fields, then
 * again, then again. A month-end catch-up is the same handful of staff across
 * the same handful of days, so the dates chosen here apply to EVERY person
 * listed. That is also how the day gets described out loud — "these four were
 * in on Monday, Tuesday and Wednesday" — and it is the difference between one
 * save and forty.
 *
 * The cost of the grid is that it cannot express "Priya was in on Monday but
 * not Tuesday". That is deliberate: mixed days are the exception, they are
 * still one dialog each, and paying for them here would mean a cell per person
 * per date and a dialog nobody could read.
 *
 * ## Partial success
 *
 * Forty rows go to the server as one request and some can fail while others
 * land. The result says how many were created, how many replaced an existing
 * day, and names what did not save. Reporting "Saved" over a sheet that half
 * wrote would be worse than failing outright.
 */
export function BulkAttendanceDialog({ open, onOpenChange, employees, onSaved }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employees: Employee[];
  onSaved: () => void;
}) {
  const [dates, setDates] = useState<Date[]>([]);
  const [rows, setRows] = useState<Row[]>([EMPTY_ROW(1)]);
  const [saving, setSaving] = useState(false);

  // A fresh sheet each time it opens. Reopening onto the last catch-up is how
  // somebody files September's days against October.
  useEffect(() => {
    if (!open) return;
    setDates([]);
    setRows([EMPTY_ROW(Date.now())]);
  }, [open]);

  const setRow = (key: number, patch: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const addRow = () => setRows((current) => [...current, EMPTY_ROW(Date.now() + current.length)]);
  const removeRow = (key: number) =>
    setRows((current) => (current.length === 1 ? current : current.filter((row) => row.key !== key)));

  // Somebody already on the sheet should not be offered again — two rows for
  // one person on one date is one row overwriting the other.
  const taken = new Set(rows.map((row) => row.employee_id).filter(Boolean));
  const total = dates.length * rows.filter((row) => row.employee_id).length;

  const save = async () => {
    if (dates.length === 0) { toast.error("Pick at least one date"); return; }
    const filled = rows.filter((row) => row.employee_id);
    if (filled.length === 0) { toast.error("Add at least one staff member"); return; }
    for (const row of filled) {
      if (row.check_in && row.check_out && row.check_out <= row.check_in) {
        toast.error("Check-out must be after check-in");
        return;
      }
    }

    setSaving(true);
    try {
      const response = await hrAttendanceApi.markBulk({
        dates: dates.map(isoDate),
        entries: filled.map((row) => ({
          employee_id: Number(row.employee_id),
          status: row.status,
          // A day with no hours — leave, a week off — carries no times, and
          // sending 09:00 anyway would invent a shift nobody worked.
          check_in: row.status === "present" || row.status === "half_day" ? row.check_in : "",
          check_out: row.status === "present" || row.status === "half_day" ? row.check_out : "",
        })),
      });

      const { created = 0, updated = 0, failed = 0, failures = [] } = response.data ?? {};
      if (failed > 0) {
        toast.error(`${failed} row${failed === 1 ? "" : "s"} did not save`, {
          description: failures.slice(0, 3).join(" · "),
        });
      }
      if (created + updated > 0) {
        // Replacing an existing day is a different thing from filling a blank
        // one, and somebody re-running a catch-up needs to know which happened.
        toast.success(
          [created && `${created} recorded`, updated && `${updated} updated`]
            .filter(Boolean).join(" · "),
        );
        onSaved();
        onOpenChange(false);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save attendance");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-4xl" onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Log Attendance</DialogTitle>
          <DialogDescription>
            Select one or more past dates, add staff, set their times — then save all at once.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5 py-1 md:grid-cols-2">
          {/* ── the dates ───────────────────────────────────────────────── */}
          <div className="space-y-2">
            <Label>Select dates</Label>
            <div className="rounded-xl border p-2">
              <Calendar
                mode="multiple"
                selected={dates}
                onSelect={(next) => setDates(next ?? [])}
                // The future has not happened, so it cannot be attended. The
                // server refuses it too; disabling it here means nobody fills
                // in a whole sheet before finding that out.
                disabled={{ after: new Date() }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {dates.length === 0
                ? "No dates chosen yet."
                : `${dates.length} date${dates.length === 1 ? "" : "s"} — these apply to everyone below.`}
            </p>
          </div>

          {/* ── the people ──────────────────────────────────────────────── */}
          <div className="space-y-2">
            <Label>Staff &amp; times</Label>
            <div className="max-h-[19rem] space-y-2 overflow-y-auto pr-1">
              {rows.map((row) => (
                <div key={row.key} className="rounded-xl border p-3">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <RecordCombobox
                        value={row.employee_id}
                        onChange={(value) => setRow(row.key, { employee_id: value })}
                        options={employees
                          .filter((e) => e.id === Number(row.employee_id) || !taken.has(String(e.id)))
                          .map((e) => ({
                            value: String(e.id),
                            label: e.name,
                            hint: humanise(e.staff_role),
                            meta: e.hub_name,
                          }))}
                        placeholder="Select staff…"
                        searchPlaceholder="Search staff…"
                        emptyText="No staff matches"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="shrink-0"
                      aria-label="Remove this row"
                      disabled={rows.length === 1}
                      onClick={() => removeRow(row.key)}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>

                  <div className="mt-2 grid grid-cols-3 gap-2">
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Check in</Label>
                      <Input
                        type="time"
                        value={row.check_in}
                        disabled={row.status !== "present" && row.status !== "half_day"}
                        onChange={(event) => setRow(row.key, { check_in: event.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Check out</Label>
                      <Input
                        type="time"
                        value={row.check_out}
                        disabled={row.status !== "present" && row.status !== "half_day"}
                        onChange={(event) => setRow(row.key, { check_out: event.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Status</Label>
                      <Select value={row.status} onValueChange={(value) => setRow(row.key, { status: value })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {STATUS_OPTIONS.map((status) => (
                            <SelectItem key={status} value={status} className="capitalize">
                              {humanise(status)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <Button
              type="button"
              variant="outline"
              className="w-full border-dashed"
              onClick={addRow}
              disabled={taken.size >= employees.length}
            >
              <Plus className="h-4 w-4" /> Add staff
            </Button>
          </div>
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          {/* What Save is about to do, before it does it — forty writes is a
              thing worth seeing the size of first. */}
          <p className="text-xs text-muted-foreground">
            {total === 0
              ? "Nothing to save yet"
              : `${total} record${total === 1 ? "" : "s"} will be written`}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void save()} disabled={saving || total === 0}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default BulkAttendanceDialog;
