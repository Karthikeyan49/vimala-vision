import { Link } from "react-router-dom";
import { Bell, CheckCircle2, ChevronRight, ClipboardCheck, ListChecks, MapPinned, Navigation, Target, UserCheck } from "lucide-react";
import {
  Avatar, Count, greeting, HeroAvatar, HeroBar, HeroStats, List, Loading, Pill, Row, type Tone,
} from "@/components/mobile/Mobile";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { formatDate, formatTime, inrCompact } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { cn } from "@/lib/utils";
import { KIND_LABEL, km, orgLabel, pct, type Lead, type MyWorkData, type TodayData, type Trip, type Visit } from "./shared";
import { CheckInCard } from "./StaffHr";

interface FieldMeData {
  me: { id: number; name: string; role_title: string | null } | null;
  trip: Trip | null;
  visits: Visit[];
  today: { km: number; visits: number; trips: number };
  month: { km: number; visits: number; days: number };
}

interface StaffAlert {
  key: string;
  type: string;
  title: string;
  message: string;
  link: string;
  read: boolean;
}

const ALERT_TONE: Record<string, Tone> = {
  danger: "danger",
  task_overdue: "danger",
  checklist_missed: "danger",
  lead_overdue: "danger",
  opp_overdue: "danger",
  sample_kit_overdue: "danger",
  warning: "warning",
  checklist_verify: "warning",
  task_check: "warning",
  work_request: "warning",
  sample_write_off: "warning",
  campaign_approval: "warning",
  head_report: "warning",
  info: "sky",
  success: "success",
};

function mapAlertLink(link: string): string {
  if (link.startsWith("/teams/checklists")) return "/staff-app/tasks?tab=verify";
  if (link.startsWith("/teams/tasks")) {
    return link.includes("status=reported") || link.includes("view=to_decide")
      ? "/staff-app/tasks?tab=verify"
      : "/staff-app/tasks";
  }
  if (link.startsWith("/teams/leads")) return "/staff-app/leads";
  return link;
}

const RUN_TONE: Record<string, Tone> = {
  pending: "warning",
  in_progress: "sky",
  done: "sky",
  verified: "success",
  returned: "warning",
  missed: "danger",
};

const TASK_TONE: Record<string, Tone> = {
  pending: "warning",
  in_progress: "sky",
  reported_done: "sky",
  verified: "success",
  returned: "warning",
  cancelled: "muted",
};

const isRunOpen = (status: string) => status === "pending" || status === "in_progress" || status === "returned";

/** Staff phone app — Today tab: greeting, my checklists & assigned tasks, field km/visits for agents, and "To verify" count for supervisors. */
export default function StaffToday() {
  const { user, can } = useAuth();
  const canChecklists = can(["checklists.do", "checklists.verify", "checklists.manage"]);
  const canVerify = can(["checklists.verify", "checklists.manage"]);
  const canTasks = can(["tasks.do", "tasks.manage", "checklists.do"]);
  const canField = can("field.log");
  const canLeads = can("leads.view");

  const checklists = useFetch<TodayData>(canChecklists ? "/checklists/today" : null);
  const myWork = useFetch<MyWorkData>(canTasks ? "/my-work" : null, canTasks && canChecklists ? { no_ensure: 1 } : undefined);
  const field = useFetch<FieldMeData>(canField ? "/field/me" : null);
  const leads = useFetch<Lead[]>(canLeads ? "/leads" : null, canLeads ? { mine: 1, stage: "open", per_page: 5 } : undefined);
  const notifications = useFetch<StaffAlert[]>("/notifications");

  const cl = checklists.data;
  const fm = field.data;
  const mine = cl?.mine ?? [];
  const myTasks = myWork.data?.tasks ?? [];
  const totalTasks = mine.reduce((s, r) => s + r.total_count, 0);
  const doneTasks = mine.reduce((s, r) => s + r.done_count, 0);
  const toVerifyCount = cl?.summary.to_verify ?? 0;
  const reviewCount = (myWork.data?.to_check.length ?? 0) + (myWork.data?.to_decide.length ?? 0);
  const signOffTotal = toVerifyCount + reviewCount;
  const alerts = (notifications.data ?? []).slice(0, 5);

  const firstName = (cl?.me?.name ?? myWork.data?.me?.name ?? fm?.me?.name ?? user?.name ?? "Staff").split(" ")[0];
  const place = cl?.me?.location_name ?? user?.locations?.[0]?.name ?? "RV Clothing";

  const stats = [
    ...(canChecklists ? [{ label: "Checklists today", value: totalTasks > 0 ? `${doneTasks}/${totalTasks}` : `${mine.length} lists` }] : []),
    ...(canTasks && myTasks.length > 0 ? [{ label: "Assigned tasks", value: myTasks.length }] : []),
    ...(canField ? [
      { label: "Today's km", value: km(fm?.today.km ?? 0) },
      { label: "Client visits", value: fm?.today.visits ?? 0 },
    ] : []),
    ...(canVerify || reviewCount > 0 ? [{ label: "To verify", value: signOffTotal }] : []),
  ];

  const loading = (canChecklists && checklists.loading && !cl) || (canTasks && myWork.loading && !myWork.data) || (canField && field.loading && !fm);

  return (
    <div className="space-y-5">
      <HeroBar eyebrow={greeting()} title={firstName} place={place} right={<HeroAvatar name={user?.name} to="/staff-app/me" />}>
        {stats.length > 0 && stats.length <= 3 && <HeroStats items={stats} />}
        {stats.length > 3 && (
          <div className="grid grid-cols-2 gap-2">
            {stats.map((s) => (
              <div key={s.label} className="min-w-0 rounded-2xl bg-white/15 px-3 py-2.5">
                <p className="break-words text-xl font-bold tabular-nums leading-tight">{s.value}</p>
                <p className="truncate text-xs text-white/80">{s.label}</p>
              </div>
            ))}
          </div>
        )}
      </HeroBar>

      <CheckInCard />

      {loading ? (
        <Loading />
      ) : (
        <>
          {/* Field agent's day status card (modelled on BranchDashboardPage MyDayCard) */}
          {canField && fm && (
            <FieldStatusCard data={fm} />
          )}

          {/* Supervisor's "To verify" alert list */}
          {(canVerify || reviewCount > 0) && signOffTotal > 0 && (
            <List title="Needs your sign-off">
              <Row to="/staff-app/tasks?tab=verify"
                avatar={<Avatar icon={UserCheck} tone="warning" />}
                title="Waiting for your check"
                sub={[
                  toVerifyCount > 0 ? `${toVerifyCount} ${toVerifyCount === 1 ? "checklist" : "checklists"}` : null,
                  (myWork.data?.to_check.length ?? 0) > 0 ? `${myWork.data!.to_check.length} ${myWork.data!.to_check.length === 1 ? "task" : "tasks"}` : null,
                  (myWork.data?.to_decide.length ?? 0) > 0 ? `${myWork.data!.to_decide.length} ${myWork.data!.to_decide.length === 1 ? "request" : "requests"}` : null,
                ].filter(Boolean).join(" · ")}
                end={<Count n={signOffTotal} />} />
            </List>
          )}

          {/* Scoped "Needs attention" alerts (GA4B-17 / D-B5) */}
          {alerts.length > 0 && (
            <List title="Needs attention">
              {alerts.map((a) => (
                <Row key={a.key} to={mapAlertLink(a.link)}
                  avatar={<Avatar icon={Bell} tone={ALERT_TONE[a.type] ?? "warning"} />}
                  title={a.title}
                  sub={a.message}
                  end={<ChevronRight className="h-5 w-5 text-muted-foreground" />} />
              ))}
            </List>
          )}

          {/* My daily checklists */}
          {canChecklists && (
            mine.length > 0 ? (
              <List title="My checklists today">
                {mine.map((r) => (
                  <Row key={r.id} to={`/staff-app/tasks?run=${r.id}`}
                    avatar={<Avatar icon={ClipboardCheck} tone={RUN_TONE[r.status] ?? "primary"} />}
                    title={r.template_name}
                    meta={`${pct(r.done_count, r.total_count)}%`}
                    sub={
                      isRunOpen(r.status) && r.verify_note
                        ? `Sent back: ${r.verify_note}`
                        : `${KIND_LABEL[r.kind]} · ${r.done_count} of ${r.total_count} tasks done`
                    }
                    end={<Pill tone={RUN_TONE[r.status] ?? "muted"}>{statusLabel(r.status)}</Pill>} />
                ))}
              </List>
            ) : (
              <p className="flex items-center gap-2 rounded-2xl bg-success/10 px-4 py-3 text-sm font-medium text-success">
                <CheckCircle2 className="h-5 w-5 shrink-0" /> No checklists pending for you right now
              </p>
            )
          )}

          {/* Assigned tasks from My Work */}
          {canTasks && myTasks.length > 0 && (
            <List title="My assigned tasks">
              {myTasks.slice(0, 5).map((t) => (
                <Row key={t.id} to="/staff-app/tasks"
                  avatar={<Avatar icon={ListChecks} tone={t.overdue || t.blocked ? "danger" : (TASK_TONE[t.status] ?? "primary")} />}
                  title={t.title}
                  meta={t.due_date ? formatDate(t.due_date) : t.task_no}
                  sub={
                    t.status === "returned" && t.return_reason
                      ? `Sent back: ${t.return_reason}`
                      : [t.overdue ? "Overdue" : null, t.blocked ? "Blocked" : null, t.expected_result].filter(Boolean).join(" · ") || t.task_no
                  }
                  end={<Pill tone={TASK_TONE[t.status] ?? "muted"}>{statusLabel(t.status)}</Pill>} />
              ))}
              <Row to="/staff-app/tasks"
                avatar={<Avatar icon={ListChecks} tone="sky" />}
                title="Open checklists & tasks"
                end={<ChevronRight className="h-5 w-5 text-muted-foreground" />} />
            </List>
          )}

          {/* Field agent's open leads for quick follow-up */}
          {canLeads && (leads.data?.length ?? 0) > 0 && (
            <List title="My open leads">
              {leads.data!.slice(0, 4).map((l) => (
                <Row key={l.id} to={`/staff-app/leads?lead=${l.id}`}
                  avatar={<Avatar name={l.name} />}
                  title={l.name}
                  meta={l.est_value ? inrCompact(l.est_value) : l.lead_no}
                  sub={[orgLabel(l.org_type), l.city, l.next_followup ? `Follow-up ${formatDate(l.next_followup)}` : null].filter(Boolean).join(" · ")}
                  end={<Pill tone={l.overdue ? "danger" : "primary"}>{statusLabel(l.stage)}</Pill>} />
              ))}
              <Row to="/staff-app/leads"
                avatar={<Avatar icon={Target} tone="sky" />}
                title="View all leads & quotations"
                end={<ChevronRight className="h-5 w-5 text-muted-foreground" />} />
            </List>
          )}
        </>
      )}
    </div>
  );
}

function FieldStatusCard({ data }: { data: FieldMeData }) {
  const open = data.trip?.status === "open";
  const doneToday = !open && data.today.trips > 0;
  const title = open
    ? `On the road since ${formatTime(data.trip?.start_at)}`
    : doneToday
      ? "Field day complete"
      : "Not started on the road yet";
  const sub = open
    ? `Start ${km(data.trip?.start_km)} · ${data.visits.length} ${data.visits.length === 1 ? "visit" : "visits"} logged`
    : doneToday
      ? `${km(data.today.km)} travelled today · ${data.today.visits} ${data.today.visits === 1 ? "visit" : "visits"}`
      : "Tap to enter your odometer reading and start your day";
  const action = open ? "Log visit / End" : doneToday ? "Open" : "Start day";

  return (
    <Link to="/staff-app/visits" className="flex items-center gap-3 rounded-2xl border bg-card p-4 shadow-sm active:bg-muted/70">
      <span className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-full",
        open ? "bg-success/10 text-success" : doneToday ? "bg-primary/10 text-primary" : "bg-warning/15 text-warning")}>
        {doneToday ? <CheckCircle2 className="h-6 w-6" /> : open ? <Navigation className="h-6 w-6" /> : <MapPinned className="h-6 w-6" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold" title={title}>{title}</span>
        <span className="block text-sm text-muted-foreground">{sub}</span>
      </span>
      <span className={cn("shrink-0 rounded-full px-3 py-1.5 text-sm font-semibold",
        open ? "bg-primary text-primary-foreground" : doneToday ? "bg-muted text-foreground" : "bg-primary text-primary-foreground")}>
        {action}
      </span>
    </Link>
  );
}
