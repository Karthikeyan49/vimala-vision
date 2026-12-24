import { useRef, useState } from "react";
import { CalendarDays, Camera, ChevronRight, Clock, FileText, LogIn, LogOut, Plus, Printer, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Avatar, BigButton, Block, List, Pill, Row } from "@/components/mobile/Mobile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { filesApi } from "@/lib/api/files";
import { formatDate, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { type Balance, type LeaveRequest } from "./Leave";
import { SlipView, type Slip } from "./SalarySlipPrint";
import { notifyDutyLocationRefresh } from "./DutyLocationTracker";

/** The Staff app's HR parts (HR-a, HR-b, HR-d): check in / out on Today; my month, leave and payslips on Me. */

interface Cell { record_id?: number | null; status: string; check_in_at: string | null; check_out_at: string | null; late_minutes: number; worked_minutes: number; leave_code: string | null; code: string; date: string }
interface ShiftInfo { id: number; name: string; start_time: string; end_time: string; grace_minutes: number }
interface MeData {
  me: { id: number; code: string; name: string; role_title?: string | null; department?: string | null; location_name: string | null; supervisor_name?: string | null; shift_hours: number } | null;
  shift?: ShiftInfo | null;
  state: "in" | "out" | "leave" | "off" | "not_in" | "no_staff";
  today: (Cell & { open_since: string | null; open_date: string | null }) | null;
  rules: { work_start_time: string; late_after_minutes: number; weekly_off_name: string };
  month: { month: string; days: Cell[]; totals: { present: number; half_day: number; absent: number; leave: number; late: number; not_marked: number } | null };
}

/** "25 min late", "2 h 05 min late". */
const lateText = (m: number) => (m < 60 ? `${m} min late` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min late`);
const time = (dt: string | null) => (dt ? new Date(dt.replace(" ", "T")).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "—");

/** Where the phone is, if the person allows it — never blocks the check-in. */
function position(): Promise<{ lat: number; lng: number; accuracy: number } | null> {
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: +p.coords.latitude.toFixed(7), lng: +p.coords.longitude.toFixed(7), accuracy: Math.round(p.coords.accuracy) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
    );
  });
}

/** Today tab: check in / check out with the time, GPS when allowed and an optional selfie. */
export function CheckInCard() {
  const { can } = useAuth();
  const { data, reload } = useFetch<MeData>(can("attendance.mark") ? "/attendance/me" : null);
  const [busy, setBusy] = useState(false);
  const photo = useRef<HTMLInputElement>(null);
  const pending = useRef<{ recordId: number; when: "in" | "out" } | null>(null);
  if (!can("attendance.mark") || !data || data.state === "no_staff" || !data.me) return null;
  const t = data.today;
  const act = async (kind: "in" | "out") => {
    setBusy(true);
    try {
      const where = await position();
      const r = await api.post<{ id: number }>(kind === "in" ? "/attendance/check-in" : "/attendance/check-out", where ?? {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message ?? (kind === "in" ? "Checked in" : "Checked out"));
      pending.current = { recordId: r.data.id, when: kind };
      if (!where) toast.info("Location was not shared — the check-in is saved without it.");
      notifyDutyLocationRefresh();
      void reload();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const sendPhoto = async (file: File | undefined) => {
    const fallbackId = t?.record_id ?? 0;
    const p = pending.current ?? (t?.check_in_at && fallbackId ? { recordId: fallbackId, when: (t.check_out_at ? "out" : "in") as "in" | "out" } : null);
    if (!file || !p || !p.recordId) { if (file) toast.error("Check in first, then add the photo"); return; }
    try {
      const f = await filesApi.upload({ entityType: "attendance", entityId: p.recordId, kind: "photo", file });
      await api.post(`/attendance/records/${p.recordId}/photo`, { file_id: f.id, when: p.when });
      toast.success("Photo added");
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const state = data.state;
  const shift = data.shift;
  return (
    <Block title="Attendance today" icon={Clock} right={t?.late_minutes ? <Pill tone="warning">{lateText(t.late_minutes)}</Pill> : state === "in" ? <Pill tone="success">At work</Pill> : null}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-xl bg-muted/60 px-3 py-2"><p className="text-xs text-muted-foreground">In</p><p className="text-lg font-semibold">{time(t?.open_since ?? t?.check_in_at ?? null)}</p></div>
          <div className="rounded-xl bg-muted/60 px-3 py-2"><p className="text-xs text-muted-foreground">Out</p><p className="text-lg font-semibold">{time(t?.check_out_at ?? null)}</p></div>
        </div>
        {state === "not_in" && <BigButton busy={busy} onClick={() => act("in")}><LogIn className="h-5 w-5" /> Check in</BigButton>}
        {state === "in" && <BigButton busy={busy} variant="outline" onClick={() => act("out")}><LogOut className="h-5 w-5" /> Check out</BigButton>}
        {state === "out" && <p className="text-center text-sm text-muted-foreground">Done for today{t?.worked_minutes ? ` — ${Math.floor(t.worked_minutes / 60)}h ${t.worked_minutes % 60}m` : ""}.</p>}
        {state === "leave" && <p className="text-center text-sm text-accent-foreground">You are on leave today{t?.leave_code ? ` (${t.leave_code})` : ""}.</p>}
        {state === "off" && <p className="text-center text-sm text-muted-foreground">{t?.status === "holiday" ? "Holiday today." : `Weekly off (${data.rules.weekly_off_name}).`} Check in only if you are working.</p>}
        {state === "off" && <BigButton busy={busy} variant="outline" onClick={() => act("in")}><LogIn className="h-5 w-5" /> Check in anyway</BigButton>}
        {(state === "in" || state === "out") && (
          <Button type="button" size="sm" variant="outline" className="w-full" onClick={() => photo.current?.click()}><Camera className="h-4 w-4" /> Add a selfie (optional)</Button>
        )}
        <input ref={photo} type="file" accept="image/*" capture="user" className="hidden" onChange={(e) => { void sendPhoto(e.target.files?.[0]); e.target.value = ""; }} />
        <p className="text-center text-xs text-muted-foreground">
          {shift
            ? `${shift.name}: ${shift.start_time}–${shift.end_time} (${shift.grace_minutes} min grace).`
            : `Work starts ${data.rules.work_start_time}; after ${data.rules.late_after_minutes} minutes it counts as late.`}
        </p>
      </div>
    </Block>
  );
}

/** Me tab: my month at a glance, leave balances and requests, my payslips. */
export function MyHr() {
  const { can } = useAuth();
  const att = useFetch<MeData>(can("attendance.mark") ? "/attendance/me" : null);
  const leave = useFetch<{ me: { id: number } | null; year: number; balances: Balance[]; requests: LeaveRequest[]; holidays: { holiday_date: string; name: string }[] }>(can("leave.request") ? "/leave/me" : null);
  const slips = useFetch<{ id: number; month: string; month_label?: string; run_no: string; net_pay: number; paid_days: number; paid: boolean; days_in_month: number }[]>(can(["attendance.mark", "leave.request", "payroll.view"]) ? "/payroll/my" : null);
  const [slipId, setSlipId] = useState<number | null>(null);
  const t = att.data?.month.totals;
  const balances = (leave.data?.balances ?? []).filter((b) => !b.unlimited);
  return (
    <>
      {t && att.data?.me && (
        <List title={`My attendance · ${new Date(`${att.data.month.month}-01T12:00:00`).toLocaleDateString("en-IN", { month: "long" })}`}>
          <div className="grid grid-cols-4 gap-2 px-4 py-3 text-center text-sm">
            {[["Present", t.present + t.half_day * 0.5], ["Leave", t.leave], ["Absent", t.absent], ["Late", t.late]].map(([l, v]) => <div key={l as string}><p className="text-lg font-semibold">{v}</p><p className="text-xs text-muted-foreground">{l}</p></div>)}
          </div>
          <div className="flex flex-wrap gap-1 px-4 pb-3">
            {att.data.month.days.map((d) => <span key={d.date} title={d.date} className={`flex h-7 w-7 items-center justify-center rounded-md text-xs font-semibold ${d.code === "A" ? "bg-destructive/10 text-destructive" : d.code.startsWith("P") ? "bg-success/10 text-success" : d.code === "L" || d.code === "HL" ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground"}`}>{Number(d.date.slice(8))}</span>)}
          </div>
        </List>
      )}
      {leave.data?.me && (
        <List title="My leave">
          {balances.length > 0 && <div className="flex flex-wrap gap-2 px-4 py-3">{balances.map((b) => <span key={b.leave_type_id} className="rounded-lg bg-muted px-2.5 py-1 text-xs"><strong>{b.code}</strong> {b.balance} left</span>)}</div>}
          <Row to="/staff-app/leave/new" avatar={<Avatar icon={Plus} tone="primary" />} title="Ask for leave" sub="Your manager approves it" end={<ChevronRight className="h-4 w-4 text-muted-foreground" />} />
          {(leave.data.requests ?? []).slice(0, 5).map((r) => (
            <Row key={r.id} to={`/staff-app/leave/${r.id}`} avatar={<Avatar icon={CalendarDays} tone={r.status === "approved" ? "success" : r.status === "pending_approval" ? "warning" : "muted"} />}
              title={`${r.type_name} · ${r.days} day${r.days === 1 ? "" : "s"}`} sub={`${formatDate(r.from_date)}${r.to_date !== r.from_date ? ` – ${formatDate(r.to_date)}` : ""}`}
              end={<Pill tone={r.status === "approved" ? "success" : r.status === "pending_approval" ? "warning" : "muted"}>{statusLabel(r.status)}</Pill>} />
          ))}
        </List>
      )}
      {!!slips.data?.length && (
        <List title="My payslips">
          {slips.data.slice(0, 6).map((s) => (
            <Row key={s.id} onClick={() => setSlipId(s.id)} avatar={<Avatar icon={Wallet} tone="sky" />} title={s.month_label ?? s.month} sub={`${s.paid_days} paid days · ${s.paid ? "paid" : "to be paid"}`}
              end={<span className="flex items-center gap-1 font-semibold">{inr(s.net_pay, 0)}<ChevronRight className="h-4 w-4 text-muted-foreground" /></span>} />
          ))}
        </List>
      )}
      {slipId && <SlipSheet id={slipId} onClose={() => setSlipId(null)} />}
    </>
  );
}

function SlipSheet({ id, onClose }: { id: number; onClose: () => void }) {
  const { data } = useFetch<Slip & { business?: { name: string | null; address: string | null } }>(`/payroll/my/${id}`);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2"><FileText className="h-4 w-4" /> Payslip</DialogTitle>
            {data && (
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                <Printer className="h-3.5 w-3.5" /> Print
              </Button>
            )}
          </div>
        </DialogHeader>
        {data ? <SlipView s={data} business={data.business} /> : <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
      </DialogContent>
    </Dialog>
  );
}
