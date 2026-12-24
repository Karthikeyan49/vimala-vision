import { useEffect, useState } from "react";
import { CalendarCheck, LogIn, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";
import {
  TechCard, TechHeading, TechPortalScreen, TechPrimaryAction,
} from "@/components/TechPortalScreen";
import { hrAttendanceApi } from "@/lib/api/mptv/hrAttendance";
import { getPosition } from "@/lib/geo";
import type { HrAttendanceMe } from "@/types/mptv/hrAttendance";

/**
 * Check in, check out — the technician's own tab.
 *
 * ## Why this is not a card on Me any more
 *
 * It is the most-tapped thing in the portal and it was the least reachable.
 * Starting and ending a shift happens twice a day, every day, from a doorstep
 * or a van — and both taps sat inside Me, a screen otherwise made of things
 * opened roughly never: a login form, a hub list, a sign-out button. So the one
 * action with a clock attached was filed behind the settings drawer.
 *
 * Its own destination puts it one thumb-reach from anywhere in the app, which
 * is what a twice-daily action with a deadline on it deserves. Me goes back to
 * being what its name says: the account, not the day.
 *
 * ## The record this writes
 *
 * A technician's day and their job visits are deliberately separate records.
 * Somebody can complete several GPS-backed jobs and still leave early, so this
 * daily check-in/out is what HR and leave read; a job visit stays proof of work
 * at one particular customer and says nothing about the shift around it.
 */
export default function TechAttendance() {
  const [daily, setDaily]     = useState<HrAttendanceMe | null>(null);
  const [loading, setLoading] = useState(true);
  const [marking, setMarking] = useState<"in" | "out" | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const dailyAttendance = await hrAttendanceApi.me().catch(() => ({ data: null }));
      setDaily(dailyAttendance.data);
    } catch (err) {
      toast.error("Could not load your day: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  if (loading) {
    return (
      <TechPortalScreen>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-56 w-full rounded-xl" />
      </TechPortalScreen>
    );
  }

  const today = daily?.today ?? null;

  const markDay = async (direction: "in" | "out") => {
    setMarking(direction);
    try {
      const position = await getPosition();
      const res = direction === "in"
        ? await hrAttendanceApi.checkIn(position)
        : await hrAttendanceApi.checkOut(position);
      if (res.data) setDaily((current) => current ? { ...current, today: res.data } : current);
      toast.success(direction === "in" ? "Checked in for today" : "Checked out for today");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not mark attendance");
    } finally {
      setMarking(null);
    }
  };

  return (
    <TechPortalScreen className="space-y-6">
      <TechHeading
        title="Attendance"
        subtitle="Start and end your workday."
      />

      <TechCard>
        <div className="border-b p-4">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <CalendarCheck className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-card-foreground">Today’s attendance</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                GPS is saved when you start and end your workday.
              </p>
            </div>
          </div>
        </div>
        <div className="space-y-3 p-4">
          {!daily?.linked ? (
            <p className="text-sm text-warning">Your login is not linked to a staff record. Ask the office to link it before marking attendance.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-lg border p-3">
                  <p className="text-xs text-muted-foreground">Checked in</p>
                  <p className="mt-1 font-medium text-card-foreground">
                    {today?.check_in ? new Date(today.check_in.replace(" ", "T")).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "Not yet"}
                  </p>
                </div>
                <div className="rounded-lg border p-3">
                  <p className="text-xs text-muted-foreground">Checked out</p>
                  <p className="mt-1 font-medium text-card-foreground">
                    {today?.check_out ? new Date(today.check_out.replace(" ", "T")).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "Not yet"}
                  </p>
                </div>
              </div>
              {!today?.check_in ? (
                <TechPrimaryAction icon={LogIn} busy={marking === "in"} onClick={() => void markDay("in")}>
                  {marking === "in" ? "Checking in…" : "Check in with GPS"}
                </TechPrimaryAction>
              ) : !today.check_out ? (
                <TechPrimaryAction icon={LogOut} busy={marking === "out"} onClick={() => void markDay("out")}>
                  {marking === "out" ? "Checking out…" : "Check out with GPS"}
                </TechPrimaryAction>
              ) : (
                <p className="rounded-lg border border-success/20 bg-success/10 p-3 text-sm text-success">Your attendance is complete for today.</p>
              )}
            </>
          )}
        </div>
      </TechCard>
    </TechPortalScreen>
  );
}
