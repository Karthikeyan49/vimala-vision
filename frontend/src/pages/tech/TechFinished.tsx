import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CheckCircle2, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { toast } from "sonner";

import { Skeleton } from "@/components/ui/skeleton";
import { TechHeading, TechPortalScreen } from "@/components/TechPortalScreen";
import { JobCard } from "@/components/TechJobCard";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { cn } from "@/lib/utils";
import type { Ticket } from "@/types/mptv/tickets";

/**
 * Finished — the work this technician has actually closed.
 *
 * It used to be the fourth tab on My jobs, capped at ten and sharing the tab
 * row with the three lists that carry the day's work. Two things were wrong
 * with that: it took a quarter of the width on a phone for a list nothing is
 * waiting on, and the cap meant "did I close that one last week" — the only
 * question this list answers — could not be answered past the tenth job.
 *
 * It replaces Machines in the bottom bar. A technician looks up what they have
 * finished far more often than they browse the machine catalogue, and the
 * machines they are actually holding are on Me, where they belong.
 *
 * Every ticket here is one the server has already scoped to this person
 * (Mptv::scopeToOwnEmployee) — the page never filters by employee itself.
 */
const PER_PAGE = 10;

export default function TechFinished() {
  const navigate = useNavigate();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => {
    let alive = true;
    ticketApi.list({ per_page: "all" })
      .then((res) => { if (alive) setTickets(res.data ?? []); })
      .catch((err) => {
        if (alive) toast.error("Could not load your finished jobs: " + (err instanceof Error ? err.message : "Unknown error"));
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  /*
   * Newest first. A finished list read in the order the jobs were raised puts
   * last month's work at the top, which is the wrong end of it — what somebody
   * checks is what they closed today or yesterday.
   */
  const done = useMemo(() => {
    const closed = tickets.filter((t) => ["resolved", "closed"].includes(t.status));
    return closed.sort((a, b) => {
      const at = new Date(a.resolved_at ?? a.updated_at ?? a.created_at).getTime();
      const bt = new Date(b.resolved_at ?? b.updated_at ?? b.created_at).getTime();
      return bt - at;
    });
  }, [tickets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return done;
    return done.filter((t) => [
      t.ticket_number, t.subject_name, t.customer_name, t.title, t.customer_area, t.customer_address,
    ].filter(Boolean).join(" ").toLocaleLowerCase().includes(q));
  }, [done, query]);

  // A search that narrows the list past the page you are on has to take you
  // back to the first one, or the screen goes blank and looks broken.
  useEffect(() => { setPage(0); }, [query]);

  const pages   = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const current = Math.min(page, pages - 1);
  const shown   = filtered.slice(current * PER_PAGE, current * PER_PAGE + PER_PAGE);

  if (loading) {
    return (
      <TechPortalScreen>
        <Skeleton className="h-7 w-40" />
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28 w-full rounded-xl" />)}
      </TechPortalScreen>
    );
  }

  return (
    <TechPortalScreen className="space-y-6">
      <TechHeading
        title="Finished"
        subtitle={done.length === 0
          ? "Nothing closed yet"
          : `${done.length} job${done.length === 1 ? "" : "s"} closed`}
      />

      {done.length === 0 ? (
        <div className="rounded-xl border bg-card p-8 text-center shadow-sm">
          <CheckCircle2 className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm text-muted-foreground">
            Jobs you mark solved will be listed here.
          </p>
        </div>
      ) : (
        <>
          <label className="relative block">
            <span className="sr-only">Search finished jobs</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search finished jobs"
              className="h-11 w-full rounded-xl border bg-card py-2 pl-10 pr-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>

          <div className="space-y-3">
            {shown.map((ticket) => (
              <JobCard
                key={ticket.id}
                ticket={ticket}
                muted
                onClick={() => navigate(`/tech/jobs/${ticket.id}`)}
              />
            ))}

            {filtered.length === 0 && (
              <div className="rounded-xl border border-dashed bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
                No finished jobs match that search.
              </div>
            )}
          </div>

          {/*
           * Paged, not infinite.
           *
           * Two full-width thumb targets and a count between them: on a phone
           * that is one tap either way, and unlike a growing list it can be
           * walked backwards without losing your place. Hidden entirely on a
           * single page, where it would be two dead buttons.
           */}
          {pages > 1 && (
            <nav aria-label="Finished jobs pages" className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={current === 0}
                className={cn(
                  "flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-xl border bg-card text-sm font-medium transition-colors",
                  current === 0 ? "text-muted-foreground/50" : "text-card-foreground active:bg-muted/40",
                )}
              >
                <ChevronLeft className="h-4 w-4" /> Newer
              </button>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {current + 1} / {pages}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
                disabled={current >= pages - 1}
                className={cn(
                  "flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-xl border bg-card text-sm font-medium transition-colors",
                  current >= pages - 1 ? "text-muted-foreground/50" : "text-card-foreground active:bg-muted/40",
                )}
              >
                Older <ChevronRight className="h-4 w-4" />
              </button>
            </nav>
          )}
        </>
      )}
    </TechPortalScreen>
  );
}
