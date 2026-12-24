import { useEffect, useState } from "react";
import { useAutoRefresh } from "@/hooks/useAutoRefresh";
import { useNavigate } from "react-router-dom";
import { Radio, Search } from "lucide-react";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { TechHeading, TechPortalScreen } from "@/components/TechPortalScreen";
import { JobCard } from "@/components/TechJobCard";
import { attendanceApi } from "@/lib/api/mptv/attendance";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { needsAcceptance } from "@/lib/api/techPortal";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import type { AttendanceLog } from "@/types/mptv/attendance";
import type { Ticket } from "@/types/mptv/tickets";

/*
 * Three tabs, not four.
 *
 * Finished work is not a queue — nothing on it is waiting on the technician —
 * and it was sharing the row with the three things that are, taking a quarter
 * of the width on a phone from the tabs that carry the day's work. It has its
 * own destination in the bottom bar now, where "what did I close" is a
 * question you go and ask rather than one that sits in front of you all day.
 */
type JobTab = "accept" | "site" | "todo";

const JOB_TABS: Array<{ id: JobTab; label: string; compactLabel: string }> = [
  { id: "accept", label: "Waiting for you to accept", compactLabel: "Waiting" },
  { id: "site", label: "On site now", compactLabel: "On site" },
  { id: "todo", label: "To do", compactLabel: "To do" },
];

/**
 * The technician's job list — req.md §3.
 *
 * Every ticket here is one the server has already scoped to this person
 * (Mptv::scopeToOwnEmployee); the page never filters by employee itself, so
 * there is no client-side rule that could be wrong about whose work this is.
 *
 * Ordered by what to do next rather than by date. Jobs waiting to be accepted
 * come first, because nothing else on them can start until they are: GPS, photo
 * and marking solved are all blocked behind that one tap. Then the job with GPS
 * running — the one in hand — then everything still to do, then today's finished
 * work, which is kept visible because "did I already close that one" is a
 * question worth answering without a phone call.
 */
export default function TechJobs() {
  const navigate = useNavigate();
  const { employeeId } = useAuth();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [open, setOpen]       = useState<AttendanceLog[]>([]);
  /*
   * Photos the office looked at and sent back.
   *
   * These have to reach the queue, not only the job screen. A photo is normally
   * sent back after the job is already `resolved`, and a resolved job sits at the
   * bottom of this list under "Finished" — so without a section of its own the
   * technician has no reason to ever open the one screen that would tell them
   * work is owed.
   */
  const [sentBack, setSentBack] = useState<AttendanceLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<JobTab>("accept");
  const [query, setQuery] = useState("");

  /** `quiet` is the auto-refresh path — no skeleton, no toast. See Dashboard. */
  const load = async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      // skipCache on the quiet path: apiFetch holds a GET for 60s, so an
      // auto-refresh without this returns the same rows it already had and the
      // queue silently stops updating.
      const init = quiet ? { skipCache: true } : undefined;
      const [list, live, returned] = await Promise.all([
        ticketApi.list({ per_page: "all" }, init),
        attendanceApi.open(init).catch(() => ({ data: [] as AttendanceLog[] })),
        attendanceApi.list({ proof: "sent_back" }, init)
          .catch(() => ({ data: [] as AttendanceLog[] })),
      ]);
      setTickets(list.data ?? []);
      setOpen(live.data ?? []);
      setSentBack(returned.data ?? []);
    } catch (err) {
      if (!quiet) {
        toast.error("Could not load your jobs: " + (err instanceof Error ? err.message : "Unknown error"));
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);
  // A technician switches away to call the customer and comes straight back;
  // the queue they return to has to be the current one.
  useAutoRefresh(() => load(true), 20_000);

  const liveTicketIds = new Set(open.map((s) => s.ticket_id).filter(Boolean) as number[]);
  const sentBackIds   = new Set(sentBack.map((s) => s.ticket_id).filter(Boolean) as number[]);

  const isDone   = (t: Ticket) => ["resolved", "closed"].includes(t.status);
  // Ahead of every other bucket, including acceptance: this is work the office
  // has already refused once and is waiting on.
  const returned = tickets.filter((t) => sentBackIds.has(t.id));
  const rest     = tickets.filter((t) => !sentBackIds.has(t.id));
  const toAccept = rest.filter((t) => !isDone(t) && needsAcceptance(t, employeeId));
  const onSite   = rest.filter((t) => liveTicketIds.has(t.id) && !toAccept.includes(t));
  const todo     = rest.filter((t) =>
    !liveTicketIds.has(t.id) && !isDone(t) && !toAccept.includes(t));

  /*
   * A returned photo is not really finished work: the office is waiting for
   * the technician to put something right. Keep it with the actionable work
   * in To do, rather than silently growing a fifth tab that a technician may
   * never notice. Returned jobs lead this list so the correction is visible.
   */
  const jobsByTab: Record<JobTab, Ticket[]> = {
    accept: toAccept,
    site: onSite,
    todo: [...returned, ...todo],
  };
  const activeTabMeta = JOB_TABS.find((tab) => tab.id === activeTab)!;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleJobs = jobsByTab[activeTab].filter((ticket) => {
    if (!normalizedQuery) return true;
    return [
      ticket.ticket_number,
      ticket.subject_name,
      ticket.customer_name,
      ticket.title,
      ticket.customer_area,
      ticket.customer_address,
    ].filter(Boolean).join(" ").toLocaleLowerCase().includes(normalizedQuery);
  });

  if (loading) {
    return (
      <TechPortalScreen>
        <Skeleton className="h-7 w-40" />
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}
      </TechPortalScreen>
    );
  }

  const waiting = todo.length + onSite.length + toAccept.length + returned.length;

  return (
    <TechPortalScreen className="space-y-6">
      {/* No "start a job" action.
          A technician's queue is what the office has given them: work is raised
          at the desk, where it can be checked against the customer, the operator
          and the hub before anyone is sent out. A fault found in the field is
          phoned in and logged there. */}
      <TechHeading
        title="My jobs"
        subtitle={waiting === 0 ? "Nothing waiting on you" : `${waiting} to do`}
      />

      {tickets.length > 0 && (
        <section aria-label="My job categories" className="space-y-4">
          <div
            role="tablist"
            aria-label="Job status"
            className="grid grid-cols-3 gap-1 rounded-xl border bg-muted/40 p-1"
          >
            {JOB_TABS.map((tab) => {
              const selected = tab.id === activeTab;
              const count = jobsByTab[tab.id].length;
              return (
                <button
                  key={tab.id}
                  id={`tech-jobs-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls="tech-jobs-tabpanel"
                  onClick={() => setActiveTab(tab.id)}
                  /*
                   * The selected tab takes the brand fill.
                   *
                   * It used to be white-on-light-grey, which is a shadow's
                   * worth of difference — on a phone held at arm's length in
                   * daylight, at a customer's door, the four tabs read as
                   * identical and nobody could tell which list they were
                   * looking at. Blue is the same signal the sidebar gives its
                   * open item everywhere else in this app.
                   */
                  className={cn(
                    "min-h-12 rounded-lg px-1.5 py-2 text-center text-[11px] font-semibold leading-tight transition-colors",
                    selected
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
                  )}
                >
                  <span className="block truncate">{tab.compactLabel}</span>
                  <span className={cn(
                    "mt-0.5 block text-[10px] font-medium",
                    selected ? "text-primary-foreground/80" : "text-muted-foreground",
                  )}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <label className="relative block">
            <span className="sr-only">Search {activeTabMeta.label.toLocaleLowerCase()} jobs</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Search ${activeTabMeta.compactLabel.toLocaleLowerCase()} jobs`}
              className="h-11 w-full rounded-xl border bg-card py-2 pl-10 pr-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>

          <div
            id="tech-jobs-tabpanel"
            role="tabpanel"
            aria-labelledby={`tech-jobs-tab-${activeTab}`}
            className="space-y-3"
          >
            <h2 className={cn(
              "text-xs font-medium uppercase tracking-wider",
              activeTab === "site" && "text-success",
              activeTab === "accept" && "text-primary",
              activeTab === "todo" && returned.length > 0 && "text-destructive",
            )}>
              {activeTabMeta.label}
            </h2>

            {visibleJobs.map((ticket) => {
              const sentBackEntry = sentBack.find((entry) => entry.ticket_id === ticket.id);
              return (
                <JobCard
                  key={ticket.id}
                  ticket={ticket}
                  needsAccept={activeTab === "accept"}
                  live={activeTab === "site"}
                  sentBack={Boolean(sentBackEntry)}
                  reason={sentBackEntry?.proof_rejected_note ?? null}
                  onClick={() => navigate(`/tech/jobs/${ticket.id}`)}
                />
              );
            })}

            {visibleJobs.length === 0 && (
              <EmptyTab tab={activeTabMeta.label} searched={Boolean(normalizedQuery)} />
            )}
          </div>
        </section>
      )}

      {tickets.length === 0 && (
        <div className="rounded-xl border bg-card p-8 text-center shadow-sm">
          <Radio className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm text-muted-foreground">
            No jobs assigned to you yet. New work will show up here.
          </p>
        </div>
      )}
    </TechPortalScreen>
  );
}

function EmptyTab({ tab, searched }: { tab: string; searched: boolean }) {
  return (
    <div className="rounded-xl border border-dashed bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
      {searched ? `No ${tab.toLocaleLowerCase()} jobs match that search.` : `No ${tab.toLocaleLowerCase()} jobs right now.`}
    </div>
  );
}
