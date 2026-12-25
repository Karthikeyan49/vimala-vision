import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { MapPinned, Phone, RefreshCw, Route, UserCog } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { MapView, type Pin } from "@/components/erp/MapView";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { DrawerSection, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DateInput } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { formatDate, formatTime, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";

type State = "working" | "waiting" | "lunch" | "off" | "done" | "not_in";
interface Person { id: number; name: string; phone: string; state: State; in: string | null; out: string | null; latitude: number | null; longitude: number | null; accuracy: number | null; at: string | null; open: number }
interface Office { id: number; name: string; latitude: number; longitude: number; radius_m: number }
const STATE: Record<State, { value: string; label: string; color: string }> = { working: { value: "active", label: "At work", color: "#15803d" }, waiting: { value: "pending", label: "No place yet", color: "#64748b" }, lunch: { value: "pending", label: "Lunch", color: "#b45309" }, off: { value: "absent", label: "Location off", color: "#dc2626" }, done: { value: "closed", label: "Gone home", color: "#64748b" }, not_in: { value: "inactive", label: "Not punched in", color: "#64748b" } };
const letters = (n: string) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
const ago = (at: string) => { const m = Math.max(0, Math.round((Date.now() - new Date(at.replace(" ", "T")).getTime()) / 60_000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `at ${formatTime(at)}`; };
const circlesOf = (o?: Office[]) => (o ?? []).map((x) => ({ latitude: x.latitude, longitude: x.longitude, radius: x.radius_m, title: x.name }));

/** Where every technician at work is now. Nobody is shown before the morning or after the evening punch. */
export default function LiveMap() {
  const { data: d, error, reload } = useFetch<{ staff: Person[]; offices: Office[]; keep_days: number }>("/admin/live-map"); const navigate = useNavigate(); const [fit, setFit] = useState("start");
  useEffect(() => { const t = window.setInterval(() => { if (document.visibilityState === "visible") void reload(); }, 30_000); return () => window.clearInterval(t); }, [reload]);
  const open = useCallback((id: number) => navigate(`/live-map/${id}`), [navigate]);
  const pins = useMemo<Pin[]>(() => (d?.staff ?? []).filter((p) => p.latitude !== null).map((p) => ({ id: p.id, latitude: p.latitude!, longitude: p.longitude!, mark: letters(p.name), title: `${p.name}, ${STATE[p.state].label}`, color: STATE[p.state].color, onClick: () => open(p.id) })), [d, open]); const circles = useMemo(() => circlesOf(d?.offices), [d]);
  const off = d?.staff.filter((p) => p.state === "off") ?? []; const loaded = !!d; useEffect(() => { if (loaded) setFit("all"); }, [loaded]);
  return (
    <Screen code="ST-05" title="Live map" description={`Technicians send their place only between the morning and the evening punch. The places are deleted after ${d?.keep_days ?? 90} days.`} actions={<Button variant="outline" onClick={() => { void reload(); setFit(`all-${Date.now()}`); }}><RefreshCw className="h-4 w-4" /> Refresh</Button>}>
      {error && <p className="mb-4 text-sm text-destructive">{error}</p>}
      {off.length > 0 && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm"><span className="font-medium">Location is off: {off.map((p) => p.name).join(", ")}.</span> No place came for 20 minutes or more. Call them.</p>}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <MapView label="Map of technicians" pins={pins} circles={circles} fit={fit} className="h-[55dvh] lg:h-[calc(100dvh-15rem)] lg:min-h-96" />
        <Panel title="Technicians" icon={UserCog} flush>
          {d?.staff.length ? <ul className="divide-y">{d.staff.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-4 py-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-semibold text-white" style={{ background: STATE[p.state].color }}>{letters(p.name)}</span>
              <button type="button" onClick={() => open(p.id)} className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium hover:text-primary">{p.name}<StatusBadge value={STATE[p.state].value} label={STATE[p.state].label} /></span><span className="block text-xs text-muted-foreground">{[p.at ? `Seen ${ago(p.at)}` : p.in ? `In at ${formatTime(p.in)}` : "", p.out ? `Out at ${formatTime(p.out)}` : "", `${p.open} open ticket${p.open === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</span></button>
              {p.phone && <Button size="icon" variant="ghost" asChild><a href={`tel:${p.phone}`} aria-label={`Call ${p.name}`}><Phone className="h-4 w-4" /></a></Button>}</li>))}</ul> : <p className="px-4 py-8 text-center text-sm text-muted-foreground">{d ? "No technicians yet" : "Loading…"}</p>}
        </Panel>
      </div>
    </Screen>
  );
}

interface RouteData { id: number; name: string; phone: string; date: string; punches: { in: string | null; out: string | null }; points: { at: string; latitude: number; longitude: number }[]; km: number; stops: { from: string; to: string; minutes: number; latitude: number; longitude: number }[]; gaps: { from: string; to: string; minutes: number }[]; finished: { id: number; ticket_number: string; title: string; customer_name: string | null; at: string; latitude: number | null; longitude: number | null }[]; offices: Office[] }
/** The way of one technician on one day, with the stops and the tickets finished on it. */
export function RoutePage() {
  const id = Number(useParams().id); const [params, setParams] = useSearchParams(); const date = params.get("date") ?? todayIso(); const { data: d, error } = useFetch<RouteData>(`/admin/live-map/${id}`, { date }); const navigate = useNavigate(); const { modules } = useAuth(); const tickets = !modules || modules.includes("tickets");
  const pins = useMemo<Pin[]>(() => !d ? [] : [
    ...(d.points.length ? [{ id: "start", latitude: d.points[0].latitude, longitude: d.points[0].longitude, mark: "A", title: `Start ${formatTime(d.points[0].at)}`, color: "#15803d" }, { id: "end", latitude: d.points[d.points.length - 1].latitude, longitude: d.points[d.points.length - 1].longitude, mark: "B", title: `Last place ${formatTime(d.points[d.points.length - 1].at)}`, color: "#dc2626" }] : []),
    ...d.stops.map((s, i) => ({ id: `s${i}`, latitude: s.latitude, longitude: s.longitude, mark: String(i + 1), title: `Stop ${i + 1}: ${s.minutes} min`, note: `${formatTime(s.from)} to ${formatTime(s.to)}`, color: "#b45309" })),
    ...d.finished.filter((t) => t.latitude !== null).map((t) => ({ id: `t${t.id}`, latitude: t.latitude!, longitude: t.longitude!, mark: "✓", title: t.ticket_number, note: `${t.customer_name ?? t.title}, ${formatTime(t.at)}`, color: "#31349c" })),
  ], [d]); const circles = useMemo(() => circlesOf(d?.offices), [d]);
  return (
    <RecordRoute backTo="/live-map" backLabel="Live map">
      <RecordDrawer open onOpenChange={() => undefined} loading={!d && !error} error={error} icon={Route} title={d?.name ?? "Route"} eyebrow={formatDate(date)} subtitle={d && (d.punches.in ? `At work from ${formatTime(d.punches.in)}${d.punches.out ? ` to ${formatTime(d.punches.out)}` : ""}` : "Did not punch in on this day")}
        actions={<DateInput aria-label="Date" value={date} max={todayIso()} onChange={(v) => setParams({ date: v }, { replace: true })} presets={["today", "yesterday"]} />}
        figures={d ? [{ label: "Distance", value: `${d.km} km`, sub: `${d.points.length} places received`, icon: Route }, { label: "Stops", value: d.stops.length, sub: "10 minutes or longer", icon: MapPinned }, { label: "Finished", value: d.finished.length, sub: "Tickets on this day" }, { label: "Without a place", value: d.gaps.length ? `${d.gaps.reduce((n, g) => n + g.minutes, 0)} min` : "None", sub: d.gaps.length ? `${d.gaps.length} time${d.gaps.length === 1 ? "" : "s"} over 20 min` : "Whole day covered", tone: d.gaps.length ? "warn" : "default" }] : undefined}>
        {d && <>
          <DrawerSection title="Map" aside={false}>{d.points.length ? <MapView label={`Route of ${d.name}`} pins={pins} circles={circles} line={d.points} fit={`${id}-${date}`} className="h-[55dvh]" /> : <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">No places for this day. They are deleted after 90 days.</p>}</DrawerSection>
          <DrawerSection title="Stops" aside={false}><MiniTable rows={d.stops.map((s, i) => ({ ...s, n: i + 1 }))} empty="No stop of 10 minutes or longer" columns={[{ label: "Stop", render: (s) => s.n }, { label: "From", render: (s) => formatTime(s.from) }, { label: "To", render: (s) => formatTime(s.to) }, { label: "Minutes", align: "right", render: (s) => s.minutes }]} /></DrawerSection>
          <DrawerSection title="Finished tickets" aside={false}><MiniTable rows={d.finished} empty="No ticket finished on this day" onRowClick={tickets ? (t) => navigate(`/tickets/${t.id}`) : undefined} columns={[{ label: "Ticket", render: (t) => t.ticket_number }, { label: "Customer", render: (t) => t.customer_name ?? t.title }, { label: "Time", render: (t) => formatTime(t.at) }]} /></DrawerSection>
          {d.gaps.length > 0 && <DrawerSection title="Without a place"><MiniTable rows={d.gaps} columns={[{ label: "From", render: (g) => formatTime(g.from) }, { label: "To", render: (g) => formatTime(g.to) }, { label: "Minutes", align: "right", render: (g) => <span className={cn(g.minutes >= 60 && "text-destructive")}>{g.minutes}</span> }]} /></DrawerSection>}
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}
