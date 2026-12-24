import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, LogIn, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getPosition } from "@/lib/geo";
import { hrAttendanceApi } from "@/lib/api/mptv/hrAttendance";
import { geofenceVerdict, humanise, statusClass } from "@/lib/mptv";
import { useAuth } from "@/contexts/AuthContext";
import { publishDataChange, useDataRefresh } from "@/lib/dataRefresh";
import { cn } from "@/lib/utils";
import type { HrAttendance, HrAttendanceMe } from "@/types/mptv/hrAttendance";

/**
 * Today's punch card — check in, check out, and what today already says.
 *
 * It lived inside the Attendance page's "Me" tab, which meant marking your own
 * day took a menu, a page load and a tab. It is a component now so the Dashboard
 * can carry it: the first screen everybody opens is the right place for the one
 * attendance action nearly everybody performs, and the register stays where it
 * belongs — a manager's view of everybody else.
 *
 * The card loads its own day rather than taking it as a prop. That keeps the two
 * hosts independent: the Dashboard does not have to know how attendance is
 * fetched, and a punch on either screen refreshes the other through the shared
 * data-refresh channel.
 */
export function AttendancePunchCard({ managerHint = false }: {
  /** Adds the "use the register for other people" line, on the Attendance page. */
  managerHint?: boolean;
}) {
  // Only to pick the right noun for the verdict — a technician is judged
  // against their hub, everybody else against an office boundary.
  const { staffRole } = useAuth();
  const [me, setMe] = useState<HrAttendanceMe | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);

  const load = async () => {
    try {
      setMe((await hrAttendanceApi.me()).data);
    } catch {
      // A failure here is not worth a toast on a dashboard somebody is only
      // passing through; the card simply says nothing rather than shouting.
      setMe(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);
  useDataRefresh(["attendance", "payroll", "people"], load);

  const today: HrAttendance | null = me?.today ?? null;

  const punch = async (dir: "in" | "out") => {
    setActing(true);
    try {
      // Same rule as the technician portal: the server refuses a punch without
      // a position, so it is read here rather than sent as null.
      const pos = await getPosition();
      const row = dir === "in"
        ? (await hrAttendanceApi.checkIn(pos)).data
        : (await hrAttendanceApi.checkOut(pos)).data;

      /*
       * The verdict, in the same words the register uses.
       *
       * It used to say "at {place}" when inside, nothing at all when OUTSIDE,
       * and a sentence about missing setup when there was no verdict. So the
       * one case worth telling somebody about — you marked this from outside
       * your hub — was the only one that passed in silence, and the person
       * found out only if a manager opened the register later.
       */
      const within = dir === "in" ? row?.check_in_within : row?.check_out_within;
      const verdict = geofenceVerdict(within, staffRole);
      toast.success(
        (dir === "in" ? "Checked in" : "Checked out")
        + (verdict ? ` — ${verdict}` : "")
        + (verdict && row?.boundary_name ? ` (${row.boundary_name})` : "")
        + (verdict === null
            ? " — location saved, but nothing is set up to check it against"
            : ""),
      );
      publishDataChange("attendance", "payroll", "people");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setActing(false);
    }
  };

  return (
    <div className="bg-card rounded-xl border shadow-sm">
      <div className="p-4 border-b">
        <h2 className="text-base font-semibold text-card-foreground">Today</h2>
      </div>
      <div className="p-4">
        {loading ? (
          <Skeleton className="h-16 w-full" />
        ) : !me?.linked ? (
          /* An admin has no employee record, so there is nothing of their own to
             mark — say that instead of showing a dead button. */
          <p className="text-sm text-muted-foreground">
            This login is not linked to a staff record, so it has no attendance of its own.
            {managerHint && " Use the register to record other people's days."}
          </p>
        ) : (
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-6">
              <div>
                <p className="text-xs text-muted-foreground uppercase tracking-wider">Checked in</p>
                <p className="text-xl font-bold text-card-foreground mt-0.5">{clock(today?.check_in ?? null)}</p>
                {(today?.late_minutes ?? 0) > 0 && (
                  <p className="text-xs text-destructive mt-0.5">{today?.late_minutes} min late</p>
                )}
              </div>
              <div>
                <p className="text-xs text-muted-foreground uppercase tracking-wider">Checked out</p>
                <p className="text-xl font-bold text-card-foreground mt-0.5">{clock(today?.check_out ?? null)}</p>
                {(today?.early_minutes ?? 0) > 0 && (
                  <p className="text-xs text-warning mt-0.5">{today?.early_minutes} min early</p>
                )}
              </div>
              <div>
                <p className="text-xs text-muted-foreground uppercase tracking-wider">Hours</p>
                <p className="text-xl font-bold text-card-foreground mt-0.5">
                  {today?.hours_worked != null ? today.hours_worked.toFixed(2) : "—"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {today?.status && (
                <Badge className={cn("border capitalize", statusClass(today.status))}>
                  {humanise(today.status)}
                </Badge>
              )}
              {!today?.check_in ? (
                <Button onClick={() => punch("in")} disabled={acting}>
                  {acting ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
                  Check in
                </Button>
              ) : !today?.check_out ? (
                <Button variant="outline" onClick={() => punch("out")} disabled={acting}>
                  {acting ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
                  Check out
                </Button>
              ) : (
                <span className="flex items-center gap-1.5 text-sm text-success font-medium">
                  <CheckCircle2 className="h-4 w-4" /> Day complete
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** "2026-09-06 09:04:11" → "09:04". An em dash for nothing recorded. */
function clock(value: string | null): string {
  if (!value) return "—";
  const at = new Date(value.replace(" ", "T"));
  return Number.isNaN(at.getTime())
    ? "—"
    : `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

export default AttendancePunchCard;
