import { StaffPhotoThumb } from "./StaffPhotoThumb";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { CalendarDays, MapPin, Navigation, Phone, Plus, RotateCcw, Route, Satellite, UserRound, Users } from "lucide-react";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { DrawerSection, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { Panel } from "@/components/erp/Panel";
import { DateInput, MonthInput } from "@/components/forms";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { NativeSelect } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { formatDate, formatTime, inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import { km, MapsLink, type Trip } from "./shared";
import { DutyLocationPanel } from "./DutyLocationPanel";

type Tab = "today" | "day" | "month";

interface AgentTodayRow {
  staff_id: number; code: string; name: string; phone: string | null; role_title: string | null; location_name: string | null;
  status: "on_road" | "done" | "not_started"; trips: number; km: number; gps_km: number; visits: number;
  due_count?: number; due_visited?: number;
  started_at: string | null; ended_at: string | null;
  last_visit: { place_name: string; visited_at: string; lat: number | null; lng: number | null } | null;
}

interface FieldTodayData {
  date: string;
  agents: AgentTodayRow[];
  summary: { agents: number; on_road: number; km: number; visits: number; due_count?: number; due_visited?: number };
}

interface FieldDayData {
  date: string;
  staff: { id: number; code: string; name: string; phone: string | null; role_title: string | null };
  trips: Trip[];
}

interface AgentMonthRow {
  staff_id: number; code: string; name: string; user_id: number | null;
  days: number; trips: number; km: number; visits: number; leads_visited: number; new_leads: number; quotations: number; quoted_value: number;
}

interface FieldSummaryData {
  month: string; from: string; to: string;
  agents: AgentMonthRow[];
  totals: { days: number; km: number; visits: number; quotations: number; quoted_value: number };
  days: { date: string; trips: number; km: number; visits: number }[] | null;
}

const AGENT_STATUS_STYLES: Record<string, string> = {
  on_road: "bg-success/10 text-success border-success/30",
  done: "bg-primary/10 text-primary border-primary/30",
  not_started: "bg-muted text-muted-foreground border-border",
};

const AGENT_STATUS_LABELS: Record<string, string> = {
  on_road: "On the road",
  done: "Done",
  not_started: "Not started",
};

/** TM-02 Field Marketing — today's agents on the road, a day's route with GPS map links, and monthly km & visits. */
export default function Field() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>("today");
  const navigate = useNavigate();
  useOpenRedirect((id) => `/teams/field/${id}`);
  const [daySelection, setDaySelection] = useState<{ staffId: number | null; date: string }>({ staffId: null, date: todayIso() });

  const openAgentDay = (staffId: number, date: string) => {
    setDaySelection({ staffId, date });
    navigate(`/teams/field/${staffId}?date=${date}`);
  };

  return (
    <Screen
      code="TM-02"
      title="Field Marketing"
      subtitle="Trips, visits and distance of each agent" description="Agents log their trips and client visits in the Staff app. The distance comes from the odometer; GPS is a check."
      actions={
        can("staff.manage") || can("field.log") ? (
          <div className="flex items-center gap-2">
            {can("staff.manage") && (
              <Button variant="outline" asChild>
                <Link to="/teams/staff/new"><Plus className="h-4 w-4" /> Add field agent</Link>
              </Button>
            )}
            {can("field.log") && (
              <Button variant="outline" asChild>
                <Link to="/staff-app/visits">Log a visit in the Staff app</Link>
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      <div>
        <ListTabs ariaLabel="Field marketing views" value={tab} onValueChange={(v) => setTab(v as Tab)}
          tabs={[
            { value: "today", label: "Today" },
            { value: "day", label: "One agent" },
            { value: "month", label: "Month" },
          ]} />
        <div data-list-card="" className="rounded-xl border bg-card shadow-sm">
          {tab === "today" && <TodayTab onOpenDay={openAgentDay} />}
          {tab === "day" && <DayTab selection={daySelection} onChangeSelection={setDaySelection} />}
          {tab === "month" && <MonthTab onOpenDay={openAgentDay} />}
        </div>
      </div>
    </Screen>
  );
}

// ── Today's agents ───────────────────────────────────────────────────────────

function TodayTab({ onOpenDay }: { onOpenDay: (staffId: number, date: string) => void }) {
  const [date, setDate] = useState(todayIso());
  const { data, loading, reload } = useFetch<FieldTodayData>("/field/today", { date });
  const s = data?.summary;

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
          Day <DateInput aria-label="Field activity date" className="w-40" value={date} max={todayIso()} onChange={(v) => v && setDate(v)} />
        </label>
        {date !== todayIso() && <Button variant="outline" size="sm" onClick={() => setDate(todayIso())}>Back to today</Button>}
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => void reload()} disabled={loading}>
          <RotateCcw className="h-4 w-4" /> Refresh
        </Button>
        <ListExport
          rows={data?.agents ?? []}
          spec={{
            key: "field-today",
            title: "Field Marketing Today",
            columns: [
              { key: "name", label: "Agent", value: (r) => (r as AgentTodayRow).name },
              { key: "code", label: "Code", value: (r) => (r as AgentTodayRow).code },
              { key: "status", label: "Status", value: (r) => AGENT_STATUS_LABELS[(r as AgentTodayRow).status] ?? (r as AgentTodayRow).status },
              { key: "km", label: "Odometer km", value: (r) => (r as AgentTodayRow).km },
              { key: "gps_km", label: "GPS km", value: (r) => (r as AgentTodayRow).gps_km },
              { key: "visits", label: "Visits", value: (r) => (r as AgentTodayRow).visits },
              { key: "due", label: "Due Visited / Planned", value: (r) => `${(r as AgentTodayRow).due_visited ?? 0}/${(r as AgentTodayRow).due_count ?? 0}` },
            ],
          }}
        />
      </div>

      <FigureRow items={[
        { label: "Field agents", value: s?.agents ?? "—", icon: Users },
        { label: "On the road now", value: s?.on_road ?? "—", tone: (s?.on_road ?? 0) > 0 ? "good" : "default", icon: Navigation },
        { label: "Distance", value: s ? km(s.km) : "—", sub: "from the odometer", icon: Route },
        { label: "Clients visited", value: s?.visits ?? "—", sub: s && (s.due_count ?? 0) > 0 ? `${s.due_visited ?? 0} of ${s.due_count} planned visits done` : "no visits planned", icon: MapPin },
      ]} />

      {!data && loading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
      ) : !data?.agents.length ? (
        <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
          No field agents yet. Add marketing people on the Staff page.
        </p>
      ) : (
        <MiniTable rows={data.agents} onRowClick={(a) => onOpenDay(a.staff_id, date)} columns={[
          { label: "Agent", render: (a) => <div><p className="font-medium">{a.name}</p><p className="text-xs text-muted-foreground">{[a.role_title ?? a.code, a.location_name, a.phone].filter(Boolean).join(" · ")}</p></div> },
          { label: "Status", render: (a) => <StatusBadge value={a.status} label={AGENT_STATUS_LABELS[a.status]} styleMap={AGENT_STATUS_STYLES} /> },
          { label: "Started", render: (a) => a.started_at ? <div className="tabular-nums">{formatTime(a.started_at)}<p className="text-xs text-muted-foreground">{a.ended_at ? `ended ${formatTime(a.ended_at)}` : "still on the road"}</p></div> : "—" },
          { label: "Distance", align: "right", render: (a) => a.trips > 0 || a.gps_km > 0 ? <div className="tabular-nums"><span className="font-medium">{a.trips > 0 ? km(a.km) : "—"}</span>{a.gps_km > 0 && <p className="text-xs text-muted-foreground">GPS {km(a.gps_km)}</p>}</div> : "—" },
          { label: "Visits", align: "right", render: (a) => <div className="tabular-nums">{a.visits}{(a.due_count ?? 0) > 0 && <p className="text-xs text-muted-foreground">{a.due_visited ?? 0} of {a.due_count} planned</p>}</div> },
          { label: "Last client", render: (a) => a.last_visit ? (
            <div className="space-y-0.5">
              <p className="font-medium">{a.last_visit.place_name}</p>
              <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{formatTime(a.last_visit.visited_at)} <MapsLink lat={a.last_visit.lat} lng={a.last_visit.lng} /></p>
            </div>
          ) : "—" },
        ]} />
      )}
    </div>
  );
}

// ── Agent's Day view (tab + reusable body for drawer) ────────────────────────

function DayTab({ selection, onChangeSelection }: {
  selection: { staffId: number | null; date: string };
  onChangeSelection: (next: { staffId: number | null; date: string }) => void;
}) {
  const today = useFetch<FieldTodayData>("/field/today", { date: selection.date });
  const agents = useMemo(() => today.data?.agents ?? [], [today.data?.agents]);
  const activeStaffId = selection.staffId ?? agents[0]?.staff_id ?? null;

  useEffect(() => {
    if (selection.staffId === null && agents.length > 0) {
      onChangeSelection({ staffId: agents[0].staff_id, date: selection.date });
    }
  }, [agents, selection.staffId, selection.date, onChangeSelection]);

  const day = useFetch<FieldDayData>(activeStaffId ? "/field/day" : null, activeStaffId ? { staff_id: activeStaffId, date: selection.date } : undefined);

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
          Day <DateInput aria-label="Agent day date" className="w-40" value={selection.date} max={todayIso()}
            onChange={(v) => v && onChangeSelection({ ...selection, date: v })} />
        </label>
        <NativeSelect aria-label="Agent" value={activeStaffId ? String(activeStaffId) : ""}
          onChange={(v) => onChangeSelection({ ...selection, staffId: v ? Number(v) : null })}
          placeholder="Choose agent"
          options={agents.map((a) => ({ value: String(a.staff_id), label: `${a.name} (${a.visits} visits)` }))} />
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => void day.reload()} disabled={day.loading}>
          <RotateCcw className="h-4 w-4" /> Refresh
        </Button>
      </div>

      {!activeStaffId ? (
        <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">Choose an agent to see their route and client visits.</p>
      ) : day.loading && !day.data ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
      ) : day.data ? (
        <AgentDayBody data={day.data} />
      ) : null}
    </div>
  );
}

export function AgentDayDrawer({ target, onClose }: { target: { staffId: number; date: string } | null; onClose: () => void }) {
  const { data, loading, error } = useFetch<FieldDayData>(target ? "/field/day" : null, target ? { staff_id: target.staffId, date: target.date } : undefined);
  return (
    <RecordDrawer open={target !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error}
      title={data ? data.staff.name : "Agent's day"}
      icon={Navigation} eyebrow="Field day"
      subtitle={data?.staff ? [data.staff.role_title, data.staff.code].filter(Boolean).join(" · ") : undefined}
      facts={data ? [
        { icon: CalendarDays, label: "Day", value: formatDate(data.date) },
        ...(data.staff.phone ? [{ icon: Phone, label: "Mobile", value: data.staff.phone, href: `tel:${data.staff.phone}` }] : []),
      ] : undefined}
      wide>
      {data && <AgentDayBody data={data} />}
    </RecordDrawer>
  );
}

function AgentDayBody({ data }: { data: FieldDayData }) {
  const totalKm = data.trips.reduce((s, t) => s + (t.total_km ?? 0), 0);
  const totalGps = data.trips.reduce((s, t) => s + (t.gps_km ?? 0), 0);
  const totalVisits = data.trips.reduce((s, t) => s + (t.visits?.length ?? t.visits_count ?? 0), 0);

  return (
    <div className="space-y-5">
      <FigureRow items={[
        { label: "Distance", value: km(totalKm), sub: "from the odometer", icon: Route },
        { label: "GPS distance", value: km(totalGps), sub: "straight line, to check", icon: Satellite },
        { label: "Clients visited", value: qty(totalVisits), icon: MapPin },
        { label: "Trips", value: qty(data.trips.length), icon: Navigation },
      ]} />
      {data.trips.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          {data.staff.name} has not started a trip on {formatDate(data.date)}.
        </p>
      ) : (
        data.trips.map((trip, idx) => (
          <DrawerSection key={trip.id}
            title={`Trip ${idx + 1} · ${trip.status === "open" ? "On the road" : "Finished"}${trip.vehicle ? ` · ${trip.vehicle}` : ""}`}
            action={<span className="flex items-center gap-2"><Link className="text-sm font-medium text-primary hover:underline" to={`/teams/field/trips/${trip.id}`}>View trip</Link><StatusBadge value={trip.status} /></span>}>
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-sm">
                <div className="rounded-lg border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">Start of day</p>
                  <p className="mt-0.5 font-medium tabular-nums">{formatTime(trip.start_at)} · Odometer {km(trip.start_km)}</p>
                  <div className="mt-1"><MapsLink lat={trip.start_lat} lng={trip.start_lng} label="Open start in Maps" /></div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">End of day</p>
                  {trip.status === "closed" ? (
                    <>
                      <p className="mt-0.5 font-medium tabular-nums">{formatTime(trip.end_at)} · Odometer {km(trip.end_km)}</p>
                      <div className="mt-1"><MapsLink lat={trip.end_lat} lng={trip.end_lng} label="Open end in Maps" /></div>
                    </>
                  ) : (
                    <p className="mt-0.5 text-sm font-medium text-success">Still on the road</p>
                  )}
                </div>
                <div className="rounded-lg border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">Distance and purpose</p>
                  <p className="mt-0.5 font-medium tabular-nums">
                    {trip.total_km !== null ? km(trip.total_km) : "In progress"}
                    {trip.gps_km > 0 && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(GPS {km(trip.gps_km)})</span>}
                  </p>
                  {trip.purpose && <p className="mt-0.5 text-xs text-muted-foreground">{trip.purpose}</p>}
                </div>
              </div>

              {!trip.visits?.length ? (
                <p className="py-4 text-center text-xs text-muted-foreground">No client visits logged on this trip yet.</p>
              ) : (
                <div className="rounded-lg bg-card">
                  <MiniTable
                    rows={trip.visits.map((v, i) => ({ v, idx: i + 1 }))}
                    columns={[
                      { label: "#", render: ({ idx }) => <span className="text-xs tabular-nums text-muted-foreground">{idx}</span> },
                      { label: "Time", render: ({ v }) => <span className="whitespace-nowrap text-xs tabular-nums">{formatTime(v.visited_at)}</span> },
                      {
                        label: "Client or place",
                        render: ({ v }) => {
                          const vv = v as typeof v & { opportunity_id?: number | null; opp_no?: string | null; opp_season?: string | null };
                          return (
                            <div>
                              <p className="font-medium">{v.place_name}</p>
                              {(v.lead_no || vv.opp_no) && (
                                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                  {v.lead_no && (
                                    v.lead_id ? (
                                      <Link className="text-primary hover:underline" to={`/teams/leads/${v.lead_id}`}>
                                        {v.lead_no}
                                      </Link>
                                    ) : (
                                      <span>{v.lead_no}</span>
                                    )
                                  )}
                                  {vv.opp_no && (
                                    vv.opportunity_id ? (
                                      <Link className="font-mono text-xs text-primary hover:underline" to={`/teams/leads/opportunities/${vv.opportunity_id}`}>
                                        {vv.opp_no}{vv.opp_season ? ` (${vv.opp_season})` : ""}
                                      </Link>
                                    ) : (
                                      <span className="font-mono text-xs text-primary">{vv.opp_no}{vv.opp_season ? ` (${vv.opp_season})` : ""}</span>
                                    )
                                  )}
                                  {v.lead_stage && <StatusBadge value={v.lead_stage} />}
                                </p>
                              )}
                            </div>
                          );
                        },
                      },
                      {
                        label: "Purpose and result",
                        render: ({ v }) => (
                          <div>
                            {v.purpose && <p className="text-xs font-medium">{v.purpose}</p>}
                            {v.met_with && <p className="text-xs">Met {v.met_with}</p>}
                            {v.outcome && <p className="text-xs text-muted-foreground">{v.outcome}</p>}
                            {v.notes && <p className="mt-0.5 text-xs text-muted-foreground italic">{v.notes}</p>}
                            {!v.purpose && !v.outcome && !v.notes && <span className="text-xs text-muted-foreground">—</span>}
                          </div>
                        ),
                      },
                      { label: "Follow-up", render: ({ v }) => <span className="whitespace-nowrap text-xs tabular-nums">{v.next_followup ? formatDate(v.next_followup) : "—"}</span> },
                      { label: "Photo", render: ({ v }) => v.photo_ids?.length ? <span className="flex flex-wrap gap-1">{v.photo_ids.map((id) => <StaffPhotoThumb key={id} fileId={id} label="Card" />)}</span> : <span className="text-xs text-muted-foreground">—</span> },
                      {
                        label: "Map",
                        render: ({ v }) => (
                          <div className="whitespace-nowrap">
                            <MapsLink lat={v.lat} lng={v.lng} label="Open in Maps" />
                            {v.accuracy_m !== null && v.lat !== null && (
                              <span className="block text-xs text-muted-foreground">±{Math.round(v.accuracy_m)} m</span>
                            )}
                          </div>
                        ),
                      },
                    ]}
                  />
                </div>
              )}
            </div>
          </DrawerSection>
        ))
      )}
      <DutyLocationPanel staffId={data.staff.id} date={data.date} />
    </div>
  );
}

// ── Monthly summary per agent ────────────────────────────────────────────────

function MonthTab({ onOpenDay }: { onOpenDay: (staffId: number, date: string) => void }) {
  const [month, setMonth] = useState(() => todayIso().slice(0, 7));
  const [staffId, setStaffId] = useState<number | null>(null);
  const { data, loading, reload } = useFetch<FieldSummaryData>("/field/summary", { month, staff_id: staffId ?? undefined });
  const t = data?.totals;
  const selectedAgent = data?.agents.find((a) => a.staff_id === staffId) ?? (data?.agents.length === 1 ? data.agents[0] : null);

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
          Month
          <MonthInput aria-label="Field summary month" value={month} quick={false} onChange={(v) => v && setMonth(v)} />
        </label>
        {staffId !== null && (
          <Button variant="outline" size="sm" onClick={() => setStaffId(null)}>Show all agents</Button>
        )}
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => void reload()} disabled={loading}>
          <RotateCcw className="h-4 w-4" /> Refresh
        </Button>
        <ListExport
          rows={data?.agents ?? []}
          spec={{
            key: "field-month",
            title: "Field Monthly Summary",
            columns: [
              { key: "name", label: "Agent", value: (r) => (r as AgentMonthRow).name },
              { key: "code", label: "Code", value: (r) => (r as AgentMonthRow).code },
              { key: "days", label: "Days on road", value: (r) => (r as AgentMonthRow).days },
              { key: "trips", label: "Trips", value: (r) => (r as AgentMonthRow).trips },
              { key: "km", label: "Total km", value: (r) => (r as AgentMonthRow).km },
              { key: "visits", label: "Client visits", value: (r) => (r as AgentMonthRow).visits },
              { key: "leads_visited", label: "Leads visited", value: (r) => (r as AgentMonthRow).leads_visited },
              { key: "new_leads", label: "New leads", value: (r) => (r as AgentMonthRow).new_leads },
              { key: "quotations", label: "Quotations", value: (r) => (r as AgentMonthRow).quotations },
              { key: "quoted_value", label: "Quoted value", value: (r) => (r as AgentMonthRow).quoted_value },
            ],
          }}
        />
      </div>

      <FigureRow items={[
        { label: "Days on the road", value: t?.days ?? "—", icon: CalendarDays },
        { label: "Distance", value: t ? km(t.km) : "—", sub: "from the odometer", icon: Route },
        { label: "Client visits", value: t?.visits ?? "—", icon: MapPin },
        { label: "Quotations sent", value: t?.quotations ?? "—", sub: t ? `worth ${inr(t.quoted_value)}` : undefined, icon: UserRound },
      ]} />

      {!data && loading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
      ) : !data?.agents.length ? (
        <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">No field marketing activity in this month.</p>
      ) : (
        <MiniTable rows={data.agents} onRowClick={(r) => setStaffId(staffId === r.staff_id ? null : r.staff_id)} columns={[
          { label: "Agent", render: (r) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-muted-foreground">{r.code}</p></div> },
          { label: "Days on road", align: "right", render: (r) => <div className="tabular-nums">{r.days}<p className="text-xs text-muted-foreground">{r.trips} trip{r.trips === 1 ? "" : "s"}</p></div> },
          { label: "Distance", align: "right", render: (r) => <span className="font-medium tabular-nums">{km(r.km)}</span> },
          { label: "Client visits", align: "right", render: (r) => <span className="tabular-nums">{r.visits}</span> },
          { label: "Leads visited", align: "right", render: (r) => <div className="tabular-nums">{r.leads_visited}<p className="text-xs text-muted-foreground">{r.new_leads} new</p></div> },
          { label: "Quotations", align: "right", render: (r) => <div className="tabular-nums">{r.quotations}<p className="text-xs text-muted-foreground">{inr(r.quoted_value)}</p></div> },
        ]} />
      )}

      {data?.days && selectedAgent && (
        <Panel title={`Day by day · ${selectedAgent.name}`} subtitle="Open a day to see its route" icon={Route}>
          <MiniTable rows={data.days} empty="No trips in this month." onRowClick={(d) => onOpenDay(selectedAgent.staff_id, d.date)} columns={[
            { label: "Day", render: (d) => <span className="font-medium">{formatDate(d.date)}</span> },
            { label: "Trips", align: "right", render: (d) => <span className="tabular-nums">{d.trips}</span> },
            { label: "Distance", align: "right", render: (d) => <span className="font-medium tabular-nums">{km(d.km)}</span> },
            { label: "Visits", align: "right", render: (d) => <span className="tabular-nums">{d.visits}</span> },
          ]} />
        </Panel>
      )}
    </div>
  );
}
