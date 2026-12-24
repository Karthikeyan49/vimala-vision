import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Clock3, RadioTower, Wrench } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { SectionCard } from "@/components/SectionCard";
import { PaginationBar } from "@/components/PaginationBar";
import { StatusBadge } from "@/components/StatusBadge";
import { TabStatusBar } from "@/components/TabStatusBar";
import { Skeleton } from "@/components/ui/skeleton";
import { mergeTicketChanges, pulseClock, useTicketPulse } from "@/hooks/useTicketPulse";
import { usePagedRows } from "@/hooks/usePagedRows";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { ageFrom, dash, formatDateTime, ticketTeamLabel } from "@/lib/mptv";
import { rowOpenProps } from "@/lib/rowNav";
import { cn } from "@/lib/utils";
import type { Ticket } from "@/types/mptv/tickets";

type Queue = "active" | "accept" | "on_site" | "done";

/** Multiples of three, so a page fills the three-column card grid. */
const BOARD_PAGE_SIZES = [12, 24, 48, 96] as const;

const isDone = (ticket: Ticket) => ["resolved", "closed"].includes(ticket.status);
const needsAcceptance = (ticket: Ticket) =>
  !isDone(ticket) && ticket.assigned_employee_id != null && !ticket.accepted_at;

/**
 * The office's read-only board for field work.
 *
 * A field technician never reaches this desktop route — they use /tech — so
 * doing technician actions here created a second, confusing workflow. Actions
 * live on the Ticket Detail or technician portal; this page now simply shows
 * work in flight at a glance.
 */
export default function TicketWorkspace() {
  const navigate = useNavigate();
  const [queue, setQueue] = useState<Queue>("active");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);

  const loadJobs = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await ticketApi.list(
        { per_page: "all", sort: "id", dir: "desc" },
        quiet ? { skipCache: true } : undefined,
      );
      setRows(res.data ?? []);
    } catch (error) {
      if (!quiet) toast.error(error instanceof Error ? error.message : "Could not load the job queue");
      setRows([]);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => { void loadJobs(); }, [loadJobs]);

  /*
   * ── Keeping the board live ───────────────────────────────────────────────
   *
   * This screen used to re-download every ticket the business has, seven joins and
   * all, every twenty seconds, for every tab left open on it. On Hostinger
   * shared hosting that is the load, not the feature.
   *
   * It now asks what CHANGED and patches the cards it is already showing. The
   * board holds every ticket (`per_page: all`), so unlike the paginated Tickets
   * list an id it does not recognise really is a NEW ticket, and `counts.total`
   * disagreeing with what it holds really is a creation or a deletion. Either
   * one is a full re-fetch; everything else is a patch.
   */
  const rowsRef = useRef<Ticket[]>(rows);
  rowsRef.current = rows;

  const pulse = useTicketPulse((batch) => {
    if (!batch.primed) return;
    const held = rowsRef.current;
    const merged = mergeTicketChanges(held, batch.changed);
    if (batch.truncated || merged.unknown > 0 || batch.counts.total !== held.length) {
      void loadJobs(true);
      return;
    }
    if (merged.patched > 0) setRows(merged.rows);
  });

  const counts = useMemo(() => ({
    active: rows.filter((ticket) => !isDone(ticket)).length,
    accept: rows.filter(needsAcceptance).length,
    on_site: rows.filter((ticket) => ticket.status === "in_progress").length,
    done: rows.filter(isDone).length,
  }), [rows]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((ticket) => {
      const matchesQueue = queue === "active"
        ? !isDone(ticket)
        : queue === "accept"
          ? needsAcceptance(ticket)
          : queue === "on_site"
            ? ticket.status === "in_progress"
            : isDone(ticket);
      if (!matchesQueue) return false;
      if (!term) return true;
      return [
        ticket.ticket_number,
        ticket.title,
        ticket.subject_name,
        ticket.customer_name,
        ticket.customer_area,
        ticketTeamLabel(ticket, "full"),
        ticket.hub_name,
      ].some((value) => value?.toLowerCase().includes(term));
    });
  }, [queue, rows, search]);

  // Paged on the client. The board keeps every ticket in memory on purpose —
  // the live pulse above patches cards in place and treats an unknown id as a
  // new ticket — so only what is DRAWN is paged, not what is held.
  const paged = usePagedRows(filtered, undefined, {
    sizes: BOARD_PAGE_SIZES as readonly number[],
    storageKey: "mptv.workboard.pageSize",
  });
  const { setPage } = paged;
  // A new tab or search starts at the top, not on page 4 of a different list.
  useEffect(() => { setPage(1); }, [queue, search]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-6">
      <PageHeader
        title="Work Board"
        subtitle="A live view of work in progress. Open any card to see the ticket behind it."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <QueueMetric label="Open work" value={counts.active} />
        <QueueMetric label="Waiting to accept" value={counts.accept} tone={counts.accept > 0 ? "warn" : undefined} />
        <QueueMetric label="Repair in progress" value={counts.on_site} tone="active" />
        <QueueMetric label="Completed" value={counts.done} />
      </div>

      <TabStatusBar
        tabs={[
          { value: "active", label: "Active", count: counts.active },
          { value: "accept", label: "Needs acceptance", count: counts.accept },
          { value: "on_site", label: "On site", count: counts.on_site },
          { value: "done", label: "Completed", count: counts.done },
        ]}
        active={queue}
        onSelect={(value) => setQueue(value as Queue)}
      />

      <SectionCard
        title="Queue board"
        subtitle={`${filtered.length} ticket${filtered.length === 1 ? "" : "s"} shown`}
        // Cards that rearrange themselves need to say so. Not a toast: on a
        // busy morning this board moves several times a minute.
        headerAction={pulse.lastChangeAt !== null ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <RadioTower className="h-3.5 w-3.5" />
            Updated {pulseClock(pulse.lastChangeAt)} · {pulse.lastChangeCount} job
            {pulse.lastChangeCount === 1 ? "" : "s"} changed
          </p>
        ) : undefined}
        bodyPadding="p-3 sm:p-4"
      >
        <SearchInput
          containerClassName="mb-4 w-full"
          placeholder="Search ticket, customer, technician, area…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />

        {loading && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, index) => <Skeleton key={index} className="h-44 w-full" />)}
          </div>
        )}

        {!loading && filtered.length === 0 && (
          <p className="py-12 text-center text-sm text-muted-foreground">No jobs in this view.</p>
        )}

        {!loading && filtered.length > 0 && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {paged.rows.map((ticket) => (
              <QueueCard
                key={ticket.id}
                ticket={ticket}
                onOpen={() => navigate(`/tickets/${ticket.id}`)}
              />
            ))}
          </div>
        )}

        {!loading && filtered.length > 0 && (
          <div className="mt-4 border-t pt-2">
            <PaginationBar
              page={paged.page}
              totalPages={paged.totalPages}
              total={paged.total}
              onPage={paged.setPage}
              perPage={paged.size}
              onPerPage={paged.setSize}
              sizes={BOARD_PAGE_SIZES}
              itemLabel="tickets"
            />
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function QueueMetric({ label, value, tone }: {
  label: string;
  value: number;
  tone?: "active" | "warn";
}) {
  return (
    <div className={cn(
      "rounded-xl border bg-card p-4 shadow-sm",
      tone === "active" && "border-primary/25 bg-primary/5",
      tone === "warn" && "border-warning/40 bg-warning/10",
    )}>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-card-foreground">{value}</p>
    </div>
  );
}

/**
 * One job on the board, and the way into it.
 *
 * The board is read-only, which is not the same as inert: a card was a dead end,
 * so the answer to "what is actually happening on this one" was to read the
 * ticket number off the screen and go and find it in Tickets. Opening the card
 * is the same navigation every list in the app already offers, and it uses the
 * same helper so it answers to Enter and Space as well as the mouse.
 */
function QueueCard({ ticket, onOpen }: { ticket: Ticket; onOpen: () => void }) {
  const waiting = needsAcceptance(ticket);
  const location = [ticket.hub_name, ticket.customer_area].filter(Boolean).join(" · ");

  return (
    <article
      role="button"
      aria-label={`Open ticket ${ticket.ticket_number}`}
      {...rowOpenProps(onOpen)}
      className={cn(
        "min-w-0 rounded-xl border bg-card p-4 shadow-sm cursor-pointer transition-colors",
        "hover:border-primary/40 hover:shadow-md",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        waiting && "border-warning/50 bg-warning/5",
        ticket.escalation_level > 0 && "border-destructive/35",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-card-foreground">{ticket.ticket_number}</p>
          <p className="mt-1 line-clamp-2 text-sm text-card-foreground">{ticket.title}</p>
        </div>
        <StatusBadge value={ticket.status} className="shrink-0 text-[10px]" />
      </div>

      <div className="mt-4 space-y-1.5 text-sm">
        <p className="truncate text-card-foreground">{dash(ticket.subject_name ?? ticket.customer_name)}</p>
        <p className="truncate text-muted-foreground" title={ticketTeamLabel(ticket, "full") || undefined}>{ticketTeamLabel(ticket) || "Unassigned"}</p>
        {location && <p className="truncate text-muted-foreground">{location}</p>}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
        <span>{ageFrom(ticket.created_at)} old</span>
        {ticket.escalation_level > 0 && (
          <span className="inline-flex items-center gap-1 text-destructive">
            <AlertTriangle className="h-3.5 w-3.5" /> L{ticket.escalation_level}
          </span>
        )}
        {waiting && (
          <span className="inline-flex items-center gap-1 text-warning">
            <Clock3 className="h-3.5 w-3.5" /> Due {formatDateTime(ticket.accept_due_at)}
          </span>
        )}
        {ticket.status === "in_progress" && (
          <span className="inline-flex items-center gap-1 text-primary">
            <Wrench className="h-3.5 w-3.5" /> Repairing
          </span>
        )}
      </div>
    </article>
  );
}
