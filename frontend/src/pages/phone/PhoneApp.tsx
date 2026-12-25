import { lazy, Suspense, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { PhoneShell } from "@/components/mobile/PhoneShell";
import { BigButton, Loading } from "@/components/mobile/Mobile";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatDate, todayIso } from "@/lib/format";
import { currentUser } from "@/lib/outbox";
import { LocationTracker } from "./LocationTracker";
import { useOutboxSender, usePhoneData, useWaiting, type Today } from "./phoneData";
import PhoneToday from "./PhoneToday";

const PhoneTicket = lazy(() => import("./PhoneTicket"));
const FinishJob = lazy(() => import("./FinishJob"));
const PhoneJob = lazy(() => import("./PhoneJob"));
const PhoneCollect = lazy(() => import("./PhoneCollect"));
const PhonePayment = lazy(() => import("./PhoneCollect").then((m) => ({ default: m.PhonePayment })));
const PhoneBill = lazy(() => import("./PhoneCollect").then((m) => ({ default: m.PhoneBill })));
const PhoneMaterials = lazy(() => import("./PhoneMaterials"));
const PhoneAsk = lazy(() => import("./PhoneMaterials").then((m) => ({ default: m.PhoneAsk })));
const PhoneAttendance = lazy(() => import("./PhoneAttendance"));
const PhoneMe = lazy(() => import("./PhoneMe"));
const PhoneDone = lazy(() => import("./PhoneToday").then((m) => ({ default: m.PhoneDone })));

/** The technician's app. The server gives these addresses only this person's own work. */
export default function PhoneApp() {
  const today = usePhoneData<Today>("/admin/tech/today", 60_000);
  const waiting = useWaiting();
  useOutboxSender((sent) => { toast.success(sent.length === 1 ? sent[0].message : `${sent.length} jobs sent`); void today.reload(); });
  const t = today.data;
  const collect = t?.tickets.filter((x) => x.kind === "collection").length ?? 0;
  return (
    <PhoneShell badges={{ "/tech": (t?.tickets.length ?? 0) + (t?.jobs.length ?? 0) - collect, "/tech/collect": collect, "/tech/materials": t?.returns ?? 0 }}>
      <LocationTracker working={!!t?.working} />
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/tech" element={<PhoneToday today={today} waiting={waiting} />} />
          <Route path="/tech/done" element={<PhoneDone />} />
          <Route path="/tech/tickets/:id" element={<PhoneTicket onChange={today.reload} />} />
          <Route path="/tech/tickets/:id/finish" element={<FinishJob onChange={today.reload} />} />
          <Route path="/tech/jobs/:id" element={<PhoneJob onChange={today.reload} />} />
          <Route path="/tech/collect" element={<PhoneCollect />} />
          <Route path="/tech/collect/:id" element={<PhonePayment onChange={today.reload} />} />
          <Route path="/tech/bills/:id" element={<PhoneBill />} />
          <Route path="/tech/materials" element={<PhoneMaterials />} />
          <Route path="/tech/materials/ask" element={<PhoneAsk />} />
          <Route path="/tech/attendance" element={<PhoneAttendance onChange={today.reload} />} />
          <Route path="/tech/me" element={<PhoneMe waiting={waiting.length} />} />
          <Route path="*" element={<Navigate to="/tech" replace />} />
        </Routes>
      </Suspense>
      {t && <MorningPopup today={t} />}
    </PhoneShell>
  );
}

/** After the morning punch, yesterday's temporary fixes open by themselves, once a day. They stay on top of Today until done. */
function MorningPopup({ today }: { today: Today }) {
  const navigate = useNavigate();
  const key = `vv.popup:${currentUser()}:${todayIso()}`;
  const [seen, setSeen] = useState(() => { try { return localStorage.getItem(key) === "1"; } catch { return false; } });
  const list = today.tickets.filter((t) => today.temporary.includes(t.id));
  if (seen || !today.punches.in || !list.length) return null;
  const close = () => { try { localStorage.setItem(key, "1"); } catch { /* opens again next time */ } setSeen(true); };
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-sm">
        <DialogTitle className="flex items-center gap-2"><AlertTriangle className="h-5 w-5 text-warning" /> Finish these today</DialogTitle>
        <DialogDescription>They were only fixed for the time being.</DialogDescription>
        <ul className="space-y-2">{list.map((t) => (
          <li key={t.id}><button type="button" onClick={() => { close(); navigate(`/tech/tickets/${t.id}`); }} className="w-full cursor-pointer rounded-xl border bg-amber-50 p-3 text-left active:bg-amber-100">
            <span className="block font-semibold">{t.customer_name ?? t.title}</span><span className="block text-sm text-muted-foreground">{[t.hub_name, t.temp_reason].filter(Boolean).join(" · ")}</span><span className="block text-xs text-warning">Promised for {formatDate(t.temp_date)}</span></button></li>))}</ul>
        <BigButton onClick={() => { close(); navigate("/tech"); }}>I have seen them</BigButton>
      </DialogContent>
    </Dialog>
  );
}
