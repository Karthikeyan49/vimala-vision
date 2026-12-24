import { useEffect, useState } from "react";
import { useAutoRefresh } from "@/hooks/useAutoRefresh";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  AlertTriangle, Building2, CalendarClock, CheckCircle2, IndianRupee, MapPin, Radio, RefreshCcw,
  Ticket as TicketIcon, Users, Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { StatCard } from "@/components/StatCard";
import { dashboardApi } from "@/lib/api/mptv/dashboard";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { ageFrom, dash, formatDateTime, humanise, inr, mayDoTicketAction, statusClass } from "@/lib/mptv";
import { useAuth } from "@/contexts/AuthContext";
import { AttendancePunchCard } from "@/components/AttendancePunchCard";
import { LeaveApplyCard } from "@/components/LeaveApplyCard";
import { cn } from "@/lib/utils";
import { ACCENTS, SUBJECT } from "@/lib/accents";
import type { DashboardData } from "@/types/mptv/dashboard";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";

/**
 * MP TV common dashboard (req.md §4).
 *
 * §4.2 — any pending follow-up for today is shown with a flashing highlight in
 *        danger style. That is the `animate-pulse` block below; it is the first
 *        thing on the page for a reason.
 * §4.3 — the same alert is rendered in the Operator portal too, scoped to that
 *        operator's own tickets.
 *
 * The page is one component but four dashboards. Which cards and panels appear
 * is driven by `data.role`, because the four people who sign in here do not have
 * the same job: a Field Technician wants today's jobs and whether GPS is ON, a
 * Report Manager wants escalations and collection, an Executive Manager wants
 * what needs deciding. Showing all of them the MSO overview meant nobody's
 * dashboard was actually about their work.
 *
 * The server decides what the numbers cover, not this file — a technician's
 * payload is already narrowed to their own tickets (Mptv::scopeToOwnEmployee),
 * and the panels a role cannot reach are omitted here only so the page does not
 * offer buttons that lead to a 403.
 */
export default function Dashboard() {
  const navigate = useNavigate();
  const { modules, staffRole } = useAuth();
  // The sweep is the escalate verb's. Called for everybody, it answered 403 to
  // every L1, L2 and account manager who opened the dashboard; the 5-minute
  // cron is what keeps escalations moving for them.
  const mayEscalate = modules === null || mayDoTicketAction(staffRole, "escalate");
  // null = the server was not asked (admin); an empty list is a real "nothing".
  const showPunchCard = modules === null || modules.includes("dashboard_attendance");
  const showLeaveCard = modules === null || modules.includes("dashboard_leave");
  const [data, setData]       = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [sweeping, setSweeping] = useState(false);

  /**
   * `quiet` is the auto-refresh path: no skeleton, no error toast, and no
   * escalation sweep.
   *
   * The skeleton would flash the whole page every half minute. The toast would
   * pile up while a laptop is on a bad connection. And the sweep WRITES — it is
   * the right thing to run when somebody opens the dashboard, and the wrong
   * thing to run every thirty seconds from every open tab, which is what the
   * cron exists for.
   */
  const load = async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      // §2.5 — run the escalation sweep before reading, so the alert row below
      // reflects tickets that have just crossed a timer. The sweep is
      // idempotent (UNIQUE key on ticket_escalations), so this is safe on every
      // page load. A failure here must not blank the dashboard.
      if (!quiet && mayEscalate) await ticketApi.runEscalations().catch(() => undefined);
      // See TechJobs: the 60s GET cache would make a live dashboard a still one.
      const res = await dashboardApi.stats(quiet ? { skipCache: true } : undefined);
      setData(res.data);
    } catch (err) {
      if (!quiet) {
        toast.error("Failed to load dashboard: " + (err instanceof Error ? err.message : "Unknown error"));
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);
  useAutoRefresh(() => load(true));

  const runSweep = async () => {
    setSweeping(true);
    try {
      const res = await ticketApi.runEscalations();
      const { level_1, level_2 } = res.data.escalated;
      toast.success(
        level_1 + level_2 === 0
          ? "No tickets crossed an escalation timer"
          : `Escalated ${level_1} to Report Manager, ${level_2} to Report + Executive Manager`,
      );
      load();
    } catch (err) {
      toast.error("Escalation sweep failed: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setSweeping(false);
    }
  };

  const stats    = data?.stats;
  const recharge = data?.recharge;
  const alerts   = data?.alerts;
  const role     = data?.role ?? "admin";

  // §5.2 — five roles, five dashboards. `focus` carries the figures the server
  // computed for this role specifically; `kind` is what selects the layout.
  const focus   = data?.focus;
  const isTech  = role === "field_technician";
  const isL1    = role === "l1_helpdesk";
  const isL2    = role === "l2_technical";
  const isL3    = role === "l3_lead";
  const isAcct  = role === "account_manager";
  // Who may open the money and the stock rooms — matches the granted modules,
  // so no panel here offers a button that lands on a 403.
  const seesRecharge  = role === "admin" || isL3 || isAcct;
  const seesInventory = role === "admin" || isL1 || isL2 || isL3 || isAcct || isTech;
  // Escalation is an L3 verb. The sweep button would 403 for anyone else.
  const maySweep = role === "admin" || isL3;

  const HEADINGS: Record<string, { title: string; blurb: string }> = {
    admin: {
      title: "Dashboard",
      blurb: "Operators, customers, tickets and recharge — all in one place.",
    },
    l1_helpdesk: {
      title: "Help Desk",
      blurb: "What you logged today, and what is still waiting to be picked up.",
    },
    l2_technical: {
      title: "Technical",
      blurb: "Tickets waiting on a diagnosis, and what is assigned to you.",
    },
    l3_lead: {
      title: "Operations",
      blurb: "What has escalated, what is unassigned, and this month's collection.",
    },
    account_manager: {
      title: "Accounts",
      blurb: "Collection, stock and spend for the month.",
    },
    field_technician: {
      title: "My Work",
      blurb: "Your assigned jobs and today's GPS attendance.",
    },
  };
  const heading = HEADINGS[role] ?? HEADINGS.admin;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{heading.title}</h1>
          <p className="text-sm text-muted-foreground mt-1">{heading.blurb}</p>
        </div>
        {/* §2.5 — the sweep is a manager's action. A technician cannot escalate
            their own overdue job, so the button would only ever confuse them. */}
        {maySweep && (
          <Button variant="outline" onClick={runSweep} disabled={sweeping}>
            <RefreshCcw className={cn("h-4 w-4", sweeping && "animate-spin")} />
            {sweeping ? "Checking…" : "Check escalations"}
          </Button>
        )}
      </div>

      {/* Marking your own day, on the first screen everybody opens.

          It used to live two clicks away inside Attendance → Me, which is a
          long way to go for the one attendance action nearly everybody
          performs every morning. The register stays where it was — that is a
          manager reading everybody else's days, a different job.

          Shown when the owner has granted "Attendance on Dashboard" in Access
          Control. `modules === null` means the server was not asked, which is
          the admin case, so the card shows. The same grant governs the
          check-in/check-out endpoints themselves, so a login that cannot see
          the card cannot punch by any other route either. */}
      {showPunchCard && <AttendancePunchCard />}

      {/* Apply for your own leave — gated by dashboard_leave the same way, and
          the request lands in the Leave Register a manager approves from. */}
      {showLeaveCard && <LeaveApplyCard />}

      {/* §3.1 — a technician's first question is whether GPS is still running. */}
      {!loading && isTech && (
        <div className={cn(
          "rounded-xl border p-4 flex items-center justify-between gap-4 shadow-sm",
          data?.open_session ? "border-success/20 bg-success/10" : "bg-card",
        )}>
          <div className="flex items-center gap-3">
            <MapPin className={cn("h-5 w-5", data?.open_session ? "text-success" : "text-muted-foreground")} />
            <div>
              <p className="text-sm font-semibold text-card-foreground">
                {data?.open_session ? "Site visit GPS is ON" : "Site visit GPS is off"}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {data?.open_session
                  ? `${data.open_session.ticket_number ?? "No ticket"} · started ${formatDateTime(data.open_session.check_in_time)}`
                  : "Switch it on when you reach the customer."}
              </p>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => navigate("/tickets")}>
            {data?.open_session ? "Switch off" : "Open jobs"}
          </Button>
        </div>
      )}

      {/* §4.2 / §4.3 — pending follow-ups, flashing in danger style */}
      {!loading && alerts && alerts.pending_followup_count > 0 && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 shadow-sm">
          <div className="p-4 border-b border-destructive/20 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-destructive" />
              <h2 className="text-base font-semibold text-destructive">
                {alerts.pending_followup_count} {isTech ? "of your jobs" : "pending follow-up"}
                {isTech ? " need follow-up" : alerts.pending_followup_count > 1 ? "s" : ""} today
              </h2>
              {alerts.escalated_count > 0 && (
                <Badge className="border bg-destructive/10 text-destructive border-destructive/20">
                  {alerts.escalated_count} escalated
                </Badge>
              )}
            </div>
            <Button size="sm" variant="outline" onClick={() => navigate("/tickets")}>
              {isTech ? "View my jobs" : "View all tickets"}
            </Button>
          </div>
          <ScrollableX>
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="border-b border-destructive/20">
                  <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-destructive/80">Ticket</th>
                  <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-destructive/80">Customer</th>
                  <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-destructive/80">Operator</th>
                  <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-destructive/80">Assigned to</th>
                  <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-destructive/80">Age</th>
                  <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-destructive/80">Escalation</th>
                </tr>
              </thead>
              <tbody>
                {alerts.pending_followups.map((t) => (
                  <tr
                    key={t.id}
                    className={cn(ROW_OPEN_CLASS, "border-destructive/10 hover:bg-destructive/10")}
                    {...rowOpenProps(() => navigate(`/tickets/${t.id}`))}
                  >
                    <td className="py-3 px-4">
                      <p className="font-medium text-card-foreground">{t.ticket_number}</p>
                      <p className="mt-0.5 max-w-56 truncate text-xs text-muted-foreground">{t.title}</p>
                    </td>
                    {/*
                        Two columns, because a ticket is raised about ONE of
                        them and the other is genuinely blank — not missing
                        data. Half this table was operator calls showing a dash
                        under Customer, which read as a ticket nobody could
                        attribute. The filled cell now says which kind it is
                        without a badge having to say so.
                    */}
                    <td className="py-3 px-4 text-card-foreground">{dash(t.customer_name)}</td>
                    <td className="py-3 px-4 text-card-foreground">{dash(t.operator_name)}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(t.employee_name)}</td>
                    <td className="py-3 px-4 font-medium text-destructive">{ageFrom(t.created_at)}</td>
                    <td className="py-3 px-4">
                      {t.escalation_level > 0 ? (
                        <Badge className="border bg-destructive/10 text-destructive border-destructive/20">
                          L{t.escalation_level + 1}
                        </Badge>
                      ) : (
                        // Not escalated yet — just waiting, so it takes the pending accent.
                        <Badge className={cn("border", ACCENTS[SUBJECT.pending].tile, ACCENTS[SUBJECT.pending].icon, ACCENTS[SUBJECT.pending].border)}>Due</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
        </div>
      )}

      {/* Headline stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="bg-card rounded-xl border p-5 shadow-sm">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-16 mt-2" />
              <Skeleton className="h-3 w-32 mt-2" />
            </div>
          ))
        ) : isTech ? (
          <>
            <StatCard
              title="My open jobs"
              value={String(stats?.open_tickets ?? 0)}
              subtitle={`${stats?.tickets_today ?? 0} came in today`}
              icon={TicketIcon}
              subtitleColor={(stats?.open_tickets ?? 0) > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Solved today"
              value={String(stats?.resolved_today ?? 0)}
              subtitle="by you"
              icon={CheckCircle2}
            />
            <StatCard
              title="Overdue"
              value={String(alerts?.pending_followup_count ?? 0)}
              subtitle={(alerts?.pending_followup_count ?? 0) > 0 ? "needs follow-up now" : "nothing overdue"}
              icon={AlertTriangle}
              subtitleColor={(alerts?.pending_followup_count ?? 0) > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="GPS attendance"
              value={data?.open_session ? "ON" : "Off"}
              subtitle={data?.open_session ? (data.open_session.ticket_number ?? "no ticket") : "not checked in"}
              icon={CalendarClock}
              subtitleColor={data?.open_session ? "primary" : "muted"}
            />
          </>
        ) : isL1 && focus?.kind === "helpdesk" ? (
          /* L1 is measured on what it logs and what is still unclaimed. */
          <>
            <StatCard
              title="Raised today"
              value={String(focus.raised_today)}
              subtitle={`${stats?.open_tickets ?? 0} open in total`}
              icon={TicketIcon}
              subtitleColor={focus.raised_today > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Waiting for pickup"
              value={String(focus.awaiting_pickup)}
              subtitle="open, nobody assigned yet"
              icon={AlertTriangle}
              subtitleColor={focus.awaiting_pickup > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Records added"
              value={String(focus.operators_added + focus.customers_added)}
              subtitle={`${focus.operators_added} operators · ${focus.customers_added} customers`}
              icon={Users}
            />
            <StatCard
              title="Stock out"
              value={String(focus.movements_open + focus.stock_out)}
              subtitle={`${focus.movements_open} machines · ${focus.stock_out} material`}
              icon={Radio}
            />
          </>
        ) : isL2 && focus?.kind === "technical" ? (
          /* L2 is measured on the queue in front of it. */
          <>
            <StatCard
              title="Awaiting diagnosis"
              value={String(focus.awaiting_diagnosis)}
              subtitle="open, not yet started"
              icon={AlertTriangle}
              subtitleColor={focus.awaiting_diagnosis > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Assigned to me"
              value={String(focus.assigned_to_me)}
              subtitle={`${focus.in_progress} in progress overall`}
              icon={TicketIcon}
              subtitleColor={focus.assigned_to_me > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Unassigned"
              value={String(focus.unassigned)}
              subtitle="need a technician"
              icon={Users}
              subtitleColor={focus.unassigned > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Resolved this month"
              value={String(focus.resolved_this_month)}
              subtitle={`${focus.visits_today} job visits today`}
              icon={CalendarClock}
            />
          </>
        ) : isAcct && focus?.kind === "accounts" ? (
          /* The Account Manager sees money and the things money buys. */
          <>
            <StatCard
              title="Collection"
              value={`${recharge?.direct_collection_rate ?? 0}%`}
              subtitle={`${inr(recharge?.collected ?? 0)} · ${recharge?.direct_not_done ?? 0} still to pay`}
              icon={IndianRupee}
              subtitleColor={(recharge?.direct_not_done ?? 0) > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Purchase spend"
              value={inr(focus.asset_spend_month)}
              subtitle={`${focus.asset_bills_month} bills this month`}
              icon={Building2}
            />
            <StatCard
              title="Stock in hand"
              value={String(focus.machines_in_stock)}
              subtitle={`${focus.stock_outstanding} issues outstanding`}
              icon={Radio}
            />
            <StatCard
              title="Open purchases"
              value={String(focus.purchase_requests_open)}
              subtitle="not yet purchased"
              icon={AlertTriangle}
              subtitleColor={focus.purchase_requests_open > 0 ? "primary" : "muted"}
            />
          </>
        ) : isL3 ? (
          <>
            <StatCard
              title="Open Tickets"
              value={String(stats?.open_tickets ?? 0)}
              subtitle={`${stats?.tickets_today ?? 0} raised today · ${stats?.resolved_today ?? 0} solved`}
              icon={TicketIcon}
              subtitleColor={(stats?.open_tickets ?? 0) > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Needs follow-up"
              value={String(alerts?.pending_followup_count ?? 0)}
              subtitle={`${alerts?.escalated_count ?? 0} already escalated`}
              icon={AlertTriangle}
              subtitleColor={(alerts?.pending_followup_count ?? 0) > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Technicians"
              value={String(stats?.technicians ?? 0)}
              subtitle={`across ${stats?.hubs ?? 0} hubs`}
              icon={Users}
            />
            <StatCard
              title="Collected this month"
              value={inr(recharge?.collected ?? 0)}
              subtitle={`${inr(recharge?.pending ?? 0)} still pending`}
              icon={IndianRupee}
            />
          </>
        ) : (
          <>
            <StatCard
              title="Direct Customers"
              value={String(stats?.direct_customers ?? 0)}
              subtitle="served directly by MP TV"
              icon={Users}
            />
            <StatCard
              title="Operators"
              value={String(stats?.operators ?? 0)}
              subtitle={`across ${stats?.hubs ?? 0} hubs`}
              icon={Building2}
            />
            <StatCard
              title="Open Tickets"
              value={String(stats?.open_tickets ?? 0)}
              subtitle={`${stats?.tickets_today ?? 0} raised today · ${stats?.resolved_today ?? 0} solved`}
              icon={TicketIcon}
              subtitleColor={(stats?.open_tickets ?? 0) > 0 ? "primary" : "muted"}
            />
            <StatCard
              title="Collected this month"
              value={inr(recharge?.collected ?? 0)}
              subtitle={`${inr(recharge?.pending ?? 0)} still pending`}
              icon={IndianRupee}
            />
          </>
        )}
      </div>

      {/* §8.2 recharge follow-up position. Hidden from a technician, who has no
          route to /admin/recharges at all — the panel would be a dead end. */}
      {(seesRecharge || seesInventory) && (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {seesRecharge && (
        <div className={cn("bg-card rounded-xl border shadow-sm", seesInventory ? "lg:col-span-2" : "lg:col-span-3")}>
          <div className="p-4 border-b flex items-center justify-between">
            <h2 className="text-base font-semibold text-card-foreground">
              Recharge follow-up — {recharge?.period ?? "this month"}
            </h2>
            <Button size="sm" variant="outline" onClick={() => navigate("/recharges")}>
              Open follow-up
            </Button>
          </div>
          <div className="p-4">
            {loading ? (
              <>
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-24 w-full" />
              </>
            ) : (
              <>
                <RechargeBlock
                  label="Direct Customers"
                  done={recharge?.direct_done ?? 0}
                  notDone={recharge?.direct_not_done ?? 0}
                  rate={recharge?.direct_collection_rate ?? 0}
                />
              </>
            )}
          </div>
        </div>
        )}

        {/* Inventory alerts — §6.1 expiry, §6.4 missed maintenance */}
        {seesInventory && (
        <div className={cn("bg-card rounded-xl border shadow-sm", seesRecharge ? "" : "lg:col-span-3")}>
          <div className="p-4 border-b">
            <h2 className="text-base font-semibold text-card-foreground">Inventory alerts</h2>
          </div>
          <div className="p-4 space-y-3">
            {loading ? (
              <>
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </>
            ) : (
              <>
                <AlertRow
                  icon={<Radio className="h-4 w-4" />}
                  label="Assets expiring in 30 days"
                  count={alerts?.expiring_machines ?? 0}
                  onClick={() => navigate("/inventory/assets")}
                />
                <AlertRow
                  icon={<Wrench className="h-4 w-4" />}
                  label="Maintenance overdue"
                  count={alerts?.maintenance_due ?? 0}
                  onClick={() => navigate("/inventory/assets")}
                />
                <div className="pt-2 border-t text-xs text-muted-foreground">
                  {stats?.machines_in_stock ?? 0} in stock · {stats?.machines_issued ?? 0} out with technicians
                </div>
              </>
            )}
          </div>
        </div>
        )}
      </div>
      )}

      {/* Recent activity */}
      <div className="bg-card rounded-xl border shadow-sm">
        <div className="p-4 border-b flex items-center justify-between">
          <h2 className="text-base font-semibold text-card-foreground">
            {isTech ? "My recent jobs" : "Recent tickets"}
          </h2>
          <Button size="sm" variant="outline" onClick={() => navigate("/tickets")}>View all</Button>
        </div>
        <ScrollableX>
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Ticket</th>
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Title</th>
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Customer</th>
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Operator</th>
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Assigned to</th>
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Type</th>
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Status</th>
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Raised</th>
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  <td className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                  <td className="py-3 px-4"><Skeleton className="h-4 w-40" /></td>
                  <td className="py-3 px-4"><Skeleton className="h-4 w-28" /></td>
                  <td className="py-3 px-4"><Skeleton className="h-4 w-28" /></td>
                  <td className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  <td className="py-3 px-4"><Skeleton className="h-4 w-16" /></td>
                  <td className="py-3 px-4"><Skeleton className="h-4 w-16" /></td>
                  <td className="py-3 px-4"><Skeleton className="h-4 w-28" /></td>
                </tr>
              ))}
              {!loading && (data?.recent_tickets?.length ?? 0) === 0 && (
                <EmptyTableRow colSpan={8} message={isTech ? "No jobs assigned to you yet" : "No tickets yet"} />
              )}
              {!loading && (data?.recent_tickets ?? []).map((t) => (
                <tr
                  key={t.id}
                  className={ROW_OPEN_CLASS}
                  {...rowOpenProps(() => navigate(`/tickets/${t.id}`))}
                >
                  <td className="py-3 px-4 font-medium text-card-foreground">{t.ticket_number}</td>
                  <td className="max-w-72 py-3 px-4 text-card-foreground">
                    <span className="block truncate">{t.title}</span>
                  </td>
                  <td className="py-3 px-4 text-card-foreground">{dash(t.customer_name)}</td>
                  <td className="py-3 px-4 text-card-foreground">{dash(t.operator_name)}</td>
                  <td className="py-3 px-4 text-muted-foreground">
                    {dash(t.employee_name)}
                  </td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border capitalize", statusClass(t.resolution_type))}>
                      {humanise(t.resolution_type)}
                    </Badge>
                  </td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border capitalize", statusClass(t.status))}>
                      {humanise(t.status)}
                    </Badge>
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">{formatDateTime(t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>
      </div>
    </div>
  );
}

function RechargeBlock({ label, done, notDone, rate }: {
  label: string; done: number; notDone: number; rate: number;
}) {
  return (
    <div className="rounded-lg border p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold mt-1 text-card-foreground">{rate}%</p>
      <div className="flex items-center gap-3 mt-2 text-xs">
        <span className="text-success font-medium">{done} done</span>
        <span className={cn("font-medium", notDone > 0 ? "text-destructive" : "text-muted-foreground")}>
          {notDone} not done
        </span>
      </div>
      <div className="mt-3 h-2 w-full rounded-full bg-muted overflow-hidden">
        <div
          className="h-full rounded-full bg-primary transition-all"
          style={{ width: `${Math.min(100, Math.max(0, rate))}%` }}
        />
      </div>
    </div>
  );
}

function AlertRow({ icon, label, count, onClick }: {
  icon: React.ReactNode; label: string; count: number; onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "w-full flex items-center justify-between rounded-lg border p-3 text-left transition-colors",
        count > 0 ? "border-destructive/30 bg-destructive/5 hover:bg-destructive/10" : "hover:bg-muted/30",
      )}
    >
      <span className="flex items-center gap-2 text-sm text-card-foreground">
        <span className={count > 0 ? "text-destructive" : "text-muted-foreground"}>{icon}</span>
        {label}
      </span>
      <span className={cn("text-lg font-bold", count > 0 ? "text-destructive" : "text-muted-foreground")}>
        {count}
      </span>
    </button>
  );
}
