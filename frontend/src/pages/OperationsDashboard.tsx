import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle, BarChart3, CalendarDays, ChevronRight, Clock3, FileText, MapPin,
  PieChart as PieIcon, Plus, RadioTower, UserX,
} from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer,
  Tooltip as RTooltip, XAxis, YAxis,
} from "recharts";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/PageHeader";
import { mergeTicketChanges, pulseClock, useTicketPulse } from "@/hooks/useTicketPulse";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { ACCENTS, type Accent } from "@/lib/accents";
import { formatDate, formatDateTime, humanise, shortMonth, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Ticket } from "@/types/mptv/tickets";

/**
 * The Operations module's own front page — the desk's view of the ticket queue.
 *
 * The Dashboard at "/" answers "how is the company doing" and changes shape per
 * role. This answers one question, the same way for everybody who can open it:
 * what is in front of Operations right now, and what is nobody holding.
 *
 * It exists because the Help Desk works in this module all day and the module
 * had no way in — only Tickets, Work Board, Hubs and Patrol Days, each a list you
 * have to already know to filter. The queue is long before it is interesting.
 *
 * ## Everything is derived from one list
 *
 * One `ticketApi.list` call, counted client-side. There is a /tickets/escalated
 * endpoint, but it is guarded to a legacy role list that does not include
 * l1_helpdesk — the role this page is mostly for — so using it would 403 the
 * intended reader. `escalation_level` is on every ticket row anyway, and the
 * list endpoint already scopes itself per role server-side, so one request is
 * both simpler and correct for everyone.
 *
 * The same call carries `created_at`, `assigned_at`, `accepted_at`, `resolved_at`
 * and `escalated_at` on every row, which is where the trend chart, the status
 * ring and the Today panel come from. None of them costs a second request.
 *
 * ## Every number is a way in
 *
 * A count somebody cannot act on is decoration. Each tile, each ring segment and
 * each hub row navigates to the Tickets board already filtered to exactly the
 * rows it counted, so the figure and the list can never disagree about what they
 * mean.
 */

const DONE: string[] = ["resolved", "closed"];
/** Enough to act on without turning the page into the Tickets list again. */
const ATTENTION_LIMIT = 6;
/** The hub panel is a glance, not a directory — the rest are behind "View all". */
const HUB_LIMIT = 8;

/**
 * Chart colours, as raw values.
 *
 * CLAUDE.md forbids hardcoded colour in `className` and allows it for SVG, which
 * is what recharts draws. They are the same hues as the `sky` / `emerald` /
 * `violet` / `amber` / `rose` accents so a bar and the tile above it are visibly
 * the same colour, but a Tailwind class cannot be handed to a `fill`.
 */
const CHART = {
  raised:   "hsl(var(--primary))",
  resolved: "#10b981",
  violet:   "#8b5cf6",
  amber:    "#f59e0b",
  rose:     "#ef4444",
  slate:    "#94a3b8",
} as const;

function isOverdue(value: string | null): boolean {
  if (!value) return false;
  const t = new Date(value.replace(" ", "T")).getTime();
  return Number.isFinite(t) && t < Date.now();
}

function parse(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

function isToday(value: string | null | undefined): boolean {
  const d = parse(value);
  if (!d) return false;
  const now = new Date();
  return d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
}

/** `2026-08` — the bucket a timestamp belongs to. Local, like everything else here. */
function monthKey(value: string | null | undefined): string | null {
  const d = parse(value);
  return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : null;
}

export default function OperationsDashboard() {
  const navigate = useNavigate();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [trendMonths, setTrendMonths] = useState(6);

  /** `quiet` is the auto-refresh path — no skeleton, no toast. */
  const load = async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      // skipCache on the quiet path: apiFetch holds a GET for 60s, which would
      // make a desk screen that refreshes itself show the same rows all morning.
      const res = await ticketApi.list({ per_page: "all" }, quiet ? { skipCache: true } : undefined);
      setTickets(res.data ?? []);
    } catch (err) {
      if (!quiet) {
        toast.error("Could not load the queue: " + (err instanceof Error ? err.message : "Unknown error"));
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  /*
   * ── Keeping the page live ────────────────────────────────────────────────
   *
   * The desk leaves this open all day, so it used to re-download every ticket
   * the business has every twenty seconds — the single heaviest recurring read in the
   * app, and paid for once per open tab.
   *
   * It now asks the server what CHANGED and lays those rows over the ones it is
   * holding; a quiet poll is a couple of hundred bytes. Every figure on this
   * page is derived from `tickets`, so patching the array is enough to move all
   * of them at once. A creation or a deletion cannot be expressed as a patch —
   * `counts.total` disagreeing with what we hold, or a changed id we have never
   * seen, is what reveals it, and that is when we re-fetch properly.
   */
  const ticketsRef = useRef<Ticket[]>(tickets);
  ticketsRef.current = tickets;

  const pulse = useTicketPulse((batch) => {
    if (!batch.primed) return;
    const held = ticketsRef.current;
    const merged = mergeTicketChanges(held, batch.changed);
    if (batch.truncated || merged.unknown > 0 || batch.counts.total !== held.length) {
      void load(true);
      return;
    }
    if (merged.patched > 0) setTickets(merged.rows);
  });

  const live           = tickets.filter((t) => !DONE.includes(String(t.status)));
  const unassigned     = live.filter((t) => !t.assigned_employee_id);
  const awaitingAccept = live.filter((t) => t.assigned_employee_id && !t.accepted_at);
  const acceptOverdue  = awaitingAccept.filter((t) => isOverdue(t.accept_due_at));
  const escalated      = live.filter((t) => (t.escalation_level ?? 0) > 0);
  const raisedToday    = tickets.filter((t) => isToday(t.created_at)).length;

  /*
   * Ordered by who is waiting on whom, not by age.
   *
   * A ticket nobody holds is the desk's own job and comes first. An acceptance
   * that has run out of time is somebody else's job that has stalled, and is
   * next. Anything already moving is not "attention".
   *
   * Escalated tickets are NOT a third tier. An escalation is a timer firing on
   * work that is already in one of these two states, so listing it separately
   * would print the same ticket twice; it shows as a red mark on the row it is
   * already on, and has its own tile and its own filtered view besides.
   */
  const attention = [
    ...unassigned,
    ...acceptOverdue.filter((t) => !unassigned.includes(t)),
  ];

  /**
   * The ring: the open queue, every ticket in exactly one segment.
   *
   * Segments have to be mutually exclusive or the ring lies about proportion —
   * an escalated ticket is also assigned and also unaccepted, and counting it
   * three times would make the parts add up to more than the whole. Escalation
   * wins, because it is the thing that changes what anybody does about it.
   *
   * Resolved work is deliberately NOT a segment. Every ticket the business has ever
   * closed is in this list, so a "Done" slice is four fifths of the ring on any
   * mature install and grows every week — the four segments the desk can act on
   * were squeezed into the last twenty per cent and the chart said nothing.
   * Throughput is the trend chart's question; this one is "what is the queue
   * made of", and its total is the Open work tile above by construction.
   */
  const statusRing = useMemo(() => {
    const escalatedIds = new Set(escalated.map((t) => t.id));
    const rest = live.filter((t) => !escalatedIds.has(t.id));
    const nobody   = rest.filter((t) => !t.assigned_employee_id);
    const waiting  = rest.filter((t) => t.assigned_employee_id && !t.accepted_at);
    const working  = rest.filter((t) => t.assigned_employee_id && t.accepted_at);

    return [
      { name: "Escalated",         value: escalated.length, color: CHART.rose,     to: "/tickets?lifecycle=live&escalated=1" },
      { name: "Nobody assigned",   value: nobody.length,    color: CHART.violet,   to: "/tickets?lifecycle=live&status=open" },
      { name: "Waiting to accept", value: waiting.length,   color: CHART.amber,    to: "/tickets?lifecycle=live&awaiting_accept=1" },
      { name: "In progress",       value: working.length,   color: CHART.raised,   to: "/tickets?lifecycle=live&status=in_progress" },
    ];
  }, [live, escalated]);

  const ringTotal = statusRing.reduce((sum, slice) => sum + slice.value, 0);

  /**
   * Raised against resolved, by month.
   *
   * Built from a fixed run of months ending with this one rather than from the
   * months that happen to have tickets in them: a quiet month has to appear as a
   * gap in the chart, and dropping it would silently redraw the x-axis into a
   * shape that suggests the work never stopped.
   */
  const trend = useMemo(() => {
    const buckets = new Map<string, { label: string; Raised: number; Resolved: number }>();
    const now = new Date();
    for (let back = trendMonths - 1; back >= 0; back -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
      buckets.set(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, {
        // shortMonth, not toLocaleDateString: ICU renders September as "Sept" in
        // this locale, which is the one four-letter tick on an axis of three.
        label: shortMonth(d),
        Raised: 0,
        Resolved: 0,
      });
    }
    for (const t of tickets) {
      const raised = monthKey(t.created_at);
      if (raised && buckets.has(raised)) buckets.get(raised)!.Raised += 1;
      const done = monthKey(t.resolved_at);
      if (done && buckets.has(done)) buckets.get(done)!.Resolved += 1;
    }
    return [...buckets.values()];
  }, [tickets, trendMonths]);

  /** Today, counted from the stamp for each event rather than from status. */
  const today = [
    { label: "Raised",    value: raisedToday },
    { label: "Assigned",  value: tickets.filter((t) => isToday(t.assigned_at)).length },
    { label: "Accepted",  value: tickets.filter((t) => isToday(t.accepted_at)).length },
    { label: "Resolved",  value: tickets.filter((t) => isToday(t.resolved_at)).length },
    { label: "Escalated", value: tickets.filter((t) => isToday(t.escalated_at)).length },
  ];

  const hubs = useMemo(() => {
    const byHub = new Map<string, { id: number | null; name: string; count: number }>();
    for (const t of live) {
      const id = t.hub_id ?? null;
      const key = id === null ? "none" : String(id);
      const name = t.hub_name?.trim() || "No area";
      const row = byHub.get(key) ?? { id, name, count: 0 };
      row.count += 1;
      byHub.set(key, row);
    }
    return [...byHub.values()].sort((a, b) => b.count - a.count);
  }, [live]);

  const hubMax = hubs[0]?.count ?? 0;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Tickets overview"
        subtitle="The ticket queue right now — what is open, what nobody has picked up, and what has run late."
        action={(
          <div className="flex flex-wrap items-center gap-3">
            {/* Figures that change while somebody is reading them have to say
                when they changed, or the reader cannot tell a live page from a
                stuck one. */}
            {pulse.lastChangeAt !== null && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <RadioTower className="h-3.5 w-3.5" />
                Updated {pulseClock(pulse.lastChangeAt)} · {pulse.lastChangeCount} ticket
                {pulse.lastChangeCount === 1 ? "" : "s"} changed
              </p>
            )}
            <Button onClick={() => navigate("/tickets/new")}>
              <Plus className="h-4 w-4" /> Create Ticket
            </Button>
          </div>
        )}
      />

      {/* ── The four things the desk is answerable for ─────────────────────── */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[104px] w-full rounded-xl" />)
        ) : (
          <>
            <StatTile
              accent="sky" icon={FileText} label="Open work" value={live.length}
              note={raisedToday > 0 ? `${raisedToday} raised today` : "nothing raised today"}
              noteTone={raisedToday > 0 ? "emerald" : "muted"}
              onClick={() => navigate("/tickets?lifecycle=live")}
            />
            <StatTile
              accent="violet" icon={UserX} label="Nobody assigned" value={unassigned.length}
              note={unassigned.length > 0 ? "waiting for the desk" : "all picked up"}
              noteTone={unassigned.length > 0 ? "violet" : "muted"}
              onClick={() => navigate("/tickets?lifecycle=live&status=open")}
            />
            <StatTile
              accent="amber" icon={Clock3} label="Waiting to accept" value={awaitingAccept.length}
              note={acceptOverdue.length > 0 ? `${acceptOverdue.length} past the deadline` : "all within time"}
              noteTone={acceptOverdue.length > 0 ? "amber" : "muted"}
              onClick={() => navigate("/tickets?lifecycle=live&awaiting_accept=1")}
            />
            <StatTile
              accent="rose" icon={AlertTriangle} label="Escalated" value={escalated.length}
              note={escalated.length > 0 ? "with L2 or L3" : "nothing escalated"}
              noteTone={escalated.length > 0 ? "rose" : "muted"}
              alert={escalated.length > 0}
              onClick={() => navigate("/tickets?lifecycle=live&escalated=1")}
            />
          </>
        )}
      </div>

      {/*
        `min-w-0` on every grid child, all the way down to the panel holding the
        chart.

        A grid track is min-content wide by default, and recharts' chart has a
        min-content width of its own — so on a phone the whole page laid itself
        out 513px wide inside a 420px viewport and the right-hand edge of every
        card was simply cut off. Letting the tracks shrink below their content is
        what makes the chart size to the card instead of the card to the chart.
      */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* ── Left: the shape of the work, then the work itself ───────────── */}
        <div className="min-w-0 space-y-4 lg:col-span-9">
          <div className="grid gap-4 xl:grid-cols-5">
            <Panel
              className="min-w-0 xl:col-span-3"
              icon={BarChart3} accent="sky"
              title="Tickets trend" subtitle="Raised against resolved, month by month"
              action={(
                <div className="flex items-center gap-2">
                  <span className="hidden text-xs text-muted-foreground sm:inline">Trend range</span>
                  <Select value={String(trendMonths)} onValueChange={(v) => setTrendMonths(Number(v))}>
                    <SelectTrigger aria-label="Ticket trend range" className="h-8 w-[150px] text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="3">Last 3 months</SelectItem>
                      <SelectItem value="6">Last 6 months</SelectItem>
                      <SelectItem value="12">Last 12 months</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
            >
              {loading ? <Skeleton className="h-[232px] w-full" /> : (
                <>
                  <ResponsiveContainer width="100%" height={210}>
                    {/* An explicit barSize rather than maxBarSize: maxBarSize shrinks each bar
                        but leaves it centred in its own half of the category, so the two
                        stood 40px apart and read as two separate months rather than as
                        the pair they are. */}
                    <BarChart data={trend} margin={{ top: 8, right: 4, left: -22, bottom: 0 }}
                              barGap={3} barCategoryGap="34%">
                      <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
                      <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12 }} />
                      <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 12 }} width={44} />
                      <RTooltip
                        cursor={{ fill: "rgba(148,163,184,0.12)" }}
                        contentStyle={{
                          borderRadius: 12, fontSize: 12,
                          border: "1px solid hsl(var(--border))",
                          background: "hsl(var(--card))", color: "hsl(var(--card-foreground))",
                        }}
                        itemStyle={{ color: "hsl(var(--card-foreground))" }}
                        labelStyle={{ color: "hsl(var(--muted-foreground))" }}
                      />
                      <Bar dataKey="Raised"   fill={CHART.raised}   radius={[3, 3, 0, 0]} barSize={16} />
                      <Bar dataKey="Resolved" fill={CHART.resolved} radius={[3, 3, 0, 0]} barSize={16} />
                    </BarChart>
                  </ResponsiveContainer>
                  <div className="mt-1 flex items-center justify-center gap-5">
                    <LegendDot color={CHART.raised} label="Raised" />
                    <LegendDot color={CHART.resolved} label="Resolved" />
                  </div>
                </>
              )}
            </Panel>

            <Panel
              className="min-w-0 xl:col-span-2"
              icon={PieIcon} accent="violet"
              title="Ticket status" subtitle="The open queue, in one state each"
            >
              {loading ? <Skeleton className="h-[232px] w-full" /> : ringTotal === 0 ? (
                <p className="py-14 text-center text-sm text-muted-foreground">The queue is empty.</p>
              ) : (
                <div className="flex flex-wrap items-center gap-4">
                  <div className="relative h-[170px] w-[170px] shrink-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={statusRing.filter((s) => s.value > 0)}
                          dataKey="value" nameKey="name"
                          cx="50%" cy="50%" innerRadius={52} outerRadius={82} paddingAngle={2} stroke="none"
                        >
                          {statusRing.filter((s) => s.value > 0).map((slice) => (
                            <Cell key={slice.name} fill={slice.color} />
                          ))}
                        </Pie>
                        <RTooltip
                          contentStyle={{
                          borderRadius: 12, fontSize: 12,
                          border: "1px solid hsl(var(--border))",
                          background: "hsl(var(--card))", color: "hsl(var(--card-foreground))",
                        }}
                        itemStyle={{ color: "hsl(var(--card-foreground))" }}
                        labelStyle={{ color: "hsl(var(--muted-foreground))" }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                    {/* The total lives in the hole rather than in a <text> inside
                        the SVG, so it inherits the app's type and its colour
                        follows the theme like every other number on the page. */}
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-2xl font-bold text-card-foreground">
                        {ringTotal.toLocaleString("en-IN")}
                      </span>
                      <span className="text-xs text-muted-foreground">Open</span>
                    </div>
                  </div>

                  <ul className="min-w-[150px] flex-1 space-y-2">
                    {statusRing.map((slice) => (
                      <li key={slice.name}>
                        <button
                          type="button"
                          onClick={() => navigate(slice.to)}
                          className="flex w-full items-center gap-2 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-muted/50"
                        >
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: slice.color }} />
                          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{slice.name}</span>
                          <span className="text-xs font-semibold tabular-nums text-card-foreground">{slice.value}</span>
                          <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">
                            {ringTotal ? Math.round((slice.value / ringTotal) * 100) : 0}%
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Panel>
          </div>

          <Panel
            icon={AlertTriangle} accent="rose"
            title="Needs attention" subtitle="Unassigned first, then acceptances that have run out of time."
            action={(
              <Button variant="outline" size="sm" onClick={() => navigate("/tickets?lifecycle=live")}>
                View all
              </Button>
            )}
            bodyPadding="p-0"
          >
            <div className="divide-y">
              {loading && Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="p-4"><Skeleton className="h-10 w-full" /></div>
              ))}

              {!loading && attention.length === 0 && (
                <p className="p-8 text-center text-sm text-muted-foreground">
                  Nothing is waiting. Every open ticket is with somebody and inside its deadline.
                </p>
              )}

              {!loading && attention.slice(0, ATTENTION_LIMIT).map((t) => {
                const isEscalated = (t.escalation_level ?? 0) > 0;
                const held = Boolean(t.assigned_employee_id);
                const accent: Accent = isEscalated ? "rose" : held ? "amber" : "violet";
                const Icon = isEscalated ? AlertTriangle : held ? Clock3 : UserX;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => navigate(`/tickets/${t.id}`)}
                    className="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-muted/30"
                  >
                    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", ACCENTS[accent].tile)}>
                      <Icon className={cn("h-4 w-4", ACCENTS[accent].icon)} />
                    </span>

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-card-foreground">{t.title}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {t.ticket_number}
                        {t.subject_name ? ` · ${t.subject_name}` : ""}
                        {t.hub_name ? ` · ${t.hub_name}` : ""}
                      </p>
                    </div>

                    {/* Who is holding it and until when — the two facts that
                        decide whether this row is the desk's problem or a
                        technician's. */}
                    <div className="hidden min-w-0 text-right sm:block">
                      <p className="truncate text-xs text-card-foreground">
                        {held ? (t.employee_name ?? "Assigned") : "Unassigned"}
                      </p>
                      {held && t.accept_due_at && (
                        <p className={cn("truncate text-xs", isOverdue(t.accept_due_at) ? "text-destructive" : "text-muted-foreground")}>
                          {formatDateTime(t.accept_due_at)}
                        </p>
                      )}
                    </div>

                    <Badge className={cn("shrink-0 border capitalize", statusClass(t.status))}>
                      {humanise(t.status)}
                    </Badge>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </button>
                );
              })}

              {!loading && attention.length > ATTENTION_LIMIT && (
                <button
                  type="button"
                  onClick={() => navigate("/tickets?lifecycle=live")}
                  className="w-full p-3 text-center text-xs text-primary transition-colors hover:bg-muted/30"
                >
                  {attention.length - ATTENTION_LIMIT} more waiting — open the full queue
                </button>
              )}
            </div>
          </Panel>
        </div>

        {/* ── Right rail: what happened today, and where the work is ───────── */}
        <div className="min-w-0 space-y-4 lg:col-span-3">
          <Panel
            icon={CalendarDays} accent="sky" title="Today"
            action={<span className="text-xs text-muted-foreground">{formatDate(new Date().toISOString().slice(0, 10))}</span>}
            bodyPadding="p-0"
          >
            <div className="divide-y">
              {today.map((row) => (
                <div key={row.label} className="flex items-center justify-between px-4 py-2.5">
                  <span className="text-sm text-muted-foreground">{row.label}</span>
                  <span className="text-sm font-semibold tabular-nums text-card-foreground">
                    {loading ? "—" : row.value}
                  </span>
                </div>
              ))}
            </div>
          </Panel>

          <Panel
            icon={MapPin} accent="emerald" title="Open by area" subtitle="Where the open work actually is."
            action={(
              <Button variant="outline" size="sm" onClick={() => navigate("/areas")}>
                View all
              </Button>
            )}
            bodyPadding="p-0"
          >
            <div className="divide-y">
              {loading && <div className="p-4"><Skeleton className="h-4 w-full" /></div>}

              {!loading && hubs.length === 0 && (
                <p className="p-6 text-center text-sm text-muted-foreground">No open work.</p>
              )}

              {!loading && hubs.slice(0, HUB_LIMIT).map((hub) => (
                <button
                  key={hub.id ?? "none"}
                  type="button"
                  disabled={hub.id === null}
                  onClick={() => navigate(`/tickets?lifecycle=live&hub_id=${hub.id}`)}
                  className="flex w-full items-center gap-2 px-4 py-2.5 text-left transition-colors enabled:hover:bg-muted/30 disabled:cursor-default"
                >
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm text-card-foreground">{hub.name}</span>
                  {/* Length against the busiest hub, not against the total: the
                      question a desk asks here is which hub is worst, and a bar
                      scaled to the total is all stub and no difference. */}
                  <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted sm:w-20">
                    <span
                      className="block h-full rounded-full bg-primary"
                      style={{ width: `${hubMax ? Math.max(8, (hub.count / hubMax) * 100) : 0}%` }}
                    />
                  </span>
                  <span className="w-4 shrink-0 text-right text-sm font-semibold tabular-nums text-card-foreground">
                    {hub.count}
                  </span>
                  {hub.id !== null && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
                </button>
              ))}

              {!loading && hubs.length > HUB_LIMIT && (
                <button
                  type="button"
                  onClick={() => navigate("/areas")}
                  className="w-full p-3 text-center text-xs text-primary transition-colors hover:bg-muted/30"
                >
                  {hubs.length - HUB_LIMIT} more hubs
                </button>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

/**
 * One of the four tiles across the top.
 *
 * Tinted rather than white, because these four are the page's argument and the
 * cards below are its evidence — on a screen of eight white cards the eye had
 * nowhere to land first. The tint carries the meaning too: the same accent as
 * the ring segment and the row icon for the same kind of work, so a colour means
 * one thing everywhere on the page.
 */
function StatTile({ icon: Icon, label, value, note, accent, noteTone = "muted", alert = false, onClick }: {
  icon: typeof FileText;
  label: string;
  value: number;
  note: string;
  accent: Accent;
  noteTone?: Accent | "muted";
  /** Colours the label too. For the one tile that is bad news when it is not zero. */
  alert?: boolean;
  onClick: () => void;
}) {
  const tone = ACCENTS[accent];
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-4 rounded-xl border p-5 text-left transition-shadow hover:shadow-sm",
        tone.tile, tone.border,
      )}
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-card shadow-sm">
        <Icon className={cn("h-5 w-5", tone.icon)} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm font-medium", alert ? tone.icon : "text-muted-foreground")}>{label}</span>
        <span className="block text-3xl font-bold leading-tight text-card-foreground">
          {value.toLocaleString("en-IN")}
        </span>
        <span className={cn("block truncate text-xs", noteTone === "muted" ? "text-muted-foreground" : ACCENTS[noteTone].icon)}>
          {note}
        </span>
      </span>
      <ChevronRight className={cn("h-5 w-5 shrink-0", tone.icon)} />
    </button>
  );
}

/**
 * A titled card with its subject's glyph beside the title.
 *
 * SectionCard takes a plain string title, so it cannot carry the icon chip the
 * rest of this page is built on. Kept local rather than widened globally: this
 * is a dashboard convention, and every list page in the app deliberately does
 * not have it.
 */
function Panel({ icon: Icon, accent, title, subtitle, action, children, className, bodyPadding = "p-4" }: {
  icon: typeof FileText;
  accent: Accent;
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyPadding?: string;
}) {
  const tone = ACCENTS[accent];
  return (
    <div className={cn("rounded-xl border bg-card shadow-sm", className)}>
      <div className="flex items-center justify-between gap-3 border-b p-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", tone.tile)}>
            <Icon className={cn("h-4 w-4", tone.icon)} />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-card-foreground">{title}</h2>
            {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className={bodyPadding}>{children}</div>
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
      {label}
    </span>
  );
}
