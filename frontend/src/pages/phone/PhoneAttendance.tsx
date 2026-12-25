import { useEffect, useState } from "react";
import { Check, LocateFixed, MapPinOff } from "lucide-react";
import { toast } from "sonner";
import { BigButton, Block, Loading, Pill, Row, TopBar } from "@/components/mobile/Mobile";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatTime, todayIso } from "@/lib/format";
import { getPosition } from "@/lib/geo";
import { statusLabel } from "@/lib/status";
import { cn } from "@/lib/utils";
import { PhoneLeave } from "./PhoneLeave";
import { usePhoneData, type DayPunches, type PunchKey } from "./phoneData";

interface Data { today: DayPunches; next: PunchKey[]; offices: { id: number; name: string; latitude: number; longitude: number; radius_m: number }[]; days: (DayPunches & { date: string; status: string })[] }
const WORDS: Record<PunchKey, string> = { in: "Morning in", lunch_out: "Lunch out", lunch_in: "Lunch in", out: "Evening out" };
const ORDER: PunchKey[] = ["in", "lunch_out", "lunch_in", "out"];
const metres = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => { const r = Math.PI / 180; const x = (b.longitude - a.longitude) * r * Math.cos(((a.latitude + b.latitude) / 2) * r); const y = (b.latitude - a.latitude) * r; return Math.round(Math.sqrt(x * x + y * y) * 6371000); };

/** One large button for the next punch. Away from the office it says how far, and the server refuses it as well. */
export default function PhoneAttendance({ onChange, base }: { onChange: () => Promise<void>; /** The office staff's own address for the same thing. */ base?: string }) {
  const { data: d, setData, loading, error, reload } = usePhoneData<Data>(base ? `${base}/me` : "/admin/tech/attendance");
  const [busy, setBusy] = useState<PunchKey | null>(null);
  const [away, setAway] = useState<{ far: number; name: string } | null>(null);
  const [place, setPlace] = useState("");
  const offices = d?.offices; const next = d?.next[0];
  useEffect(() => {
    if (!offices?.length || !next) return;
    let live = true;
    const look = () => getPosition().then((p) => { if (!live) return; const near = offices.map((o) => ({ far: metres(p, o), o })).sort((a, b) => a.far - b.far)[0]; setPlace(""); setAway(near.far > near.o.radius_m ? { far: near.far, name: near.o.name } : null); }).catch((e) => { if (live) setPlace(errorMessage(e, "Location is not available")); });
    void look(); const t = window.setInterval(look, 20_000); return () => { live = false; window.clearInterval(t); };
  }, [offices, next]);
  const punch = async (kind: PunchKey) => {
    setBusy(kind);
    try { const p = await getPosition(); const r = await api.post<Pick<Data, "today" | "next">>(base ? `${base}/punch` : "/admin/tech/attendance/punch", { punch: kind, latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy }); if (d) setData({ ...d, ...r.data }); toast.success(r.message); void reload(); void onChange(); } catch (e) { toast.error(errorMessage(e)); }
    setBusy(null);
  };
  const reason = !offices?.length ? "The office location is not set yet. Tell the office." : place || (away ? `You are ${away.far >= 1000 ? `${(away.far / 1000).toFixed(1)} km` : `${away.far} m`} from ${away.name}` : "");
  return (
    <>
      <TopBar title="Attendance" sub={formatDate(todayIso())} />
      {loading ? <Loading /> : !d ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : (
        <div className="space-y-5 pb-4">
          <ol className="grid grid-cols-4 gap-2">{ORDER.map((k) => <li key={k} className={cn("rounded-xl border p-2 text-center text-xs", d.today[k] ? "border-emerald-300 bg-emerald-50 text-emerald-800" : k === next ? "border-primary bg-primary/5" : "bg-card text-muted-foreground")}><span className="block font-medium">{WORDS[k]}</span><span className="mt-1 block text-sm font-semibold tabular-nums">{d.today[k] ? formatTime(d.today[k]) : "—"}</span></li>)}</ol>
          {next ? (
            <div className="space-y-3 text-center">
              <button type="button" disabled={!!busy || !!reason} onClick={() => void punch(next)} className={cn("mx-auto flex h-48 w-48 flex-col items-center justify-center gap-2 rounded-full text-xl font-bold shadow-lg transition-transform focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring", reason ? "cursor-not-allowed bg-muted text-muted-foreground" : "cursor-pointer bg-primary text-primary-foreground active:scale-95")}>
                {reason ? <MapPinOff className="h-9 w-9" /> : <LocateFixed className={cn("h-9 w-9", busy && "animate-pulse")} />}{busy ? "Saving…" : WORDS[next]}</button>
              {reason ? <p role="status" className="font-medium text-destructive">{reason}</p> : <p className="text-sm text-muted-foreground">Taken only at the office</p>}
              {d.next.includes("out") && next !== "out" && <BigButton variant="outline" disabled={!!busy || !!reason} title={reason || undefined} onClick={() => void punch("out")}>Evening out, no lunch today</BigButton>}
            </div>
          ) : <p className="flex items-center justify-center gap-2 py-6 text-lg font-semibold text-success"><Check className="h-6 w-6" /> Done for today{d.today.hours !== null && `, ${d.today.hours} hours`}</p>}
          <PhoneLeave base={base ? "/admin/leave/mine" : undefined} />
          {d.days.length > 0 && <Block title="Last days"><div className="divide-y">{d.days.map((x) => <Row key={x.date} title={formatDate(x.date)} meta={x.hours !== null ? `${x.hours} h` : undefined} sub={x.in ? `${formatTime(x.in)}${x.out ? ` to ${formatTime(x.out)}` : ""}` : statusLabel(x.status)} end={x.late > 0 ? <Pill tone="warning">{x.late} min late</Pill> : x.lunch_over > 0 ? <Pill tone="warning">Lunch +{x.lunch_over} min</Pill> : undefined} />)}</div></Block>}
        </div>
      )}
    </>
  );
}
