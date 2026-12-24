import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Copy,
  ExternalLink,
  MapPin,
  MoreVertical,
  Pencil,
  Plus,
  RadioTower,
  RefreshCcw,
  TicketCheck,
  Trash2,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { RecordListPage } from "@/components/RecordListPage";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { PaginationBar } from "@/components/PaginationBar";
import { FilterSelect } from "@/components/FilterSelect";
import { SearchInput } from "@/components/SearchInput";
import { SortableHeader } from "@/components/SortableHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableSkeleton } from "@/components/TableSkeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { useServerList } from "@/hooks/useServerList";
import { pulseClock, useTicketPulse } from "@/hooks/useTicketPulse";
import { hubApi } from "@/lib/api/mptv/hubs";
import { ticketApi } from "@/lib/api/mptv/tickets";
import type { ExportColumn } from "@/lib/exportCsv";
import { dash, formatDateTime, humanise, mayDoTicketAction, ticketTeamLabel } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import type { Hub } from "@/types/mptv/hubs";
import type { Ticket, TicketBoardCounts } from "@/types/mptv/tickets";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import "./Tickets.css";

type Lifecycle = "live" | "resolved";

const LIVE_STATUSES = [
  { value: "open", label: "Open" },
  { value: "assigned", label: "Assigned" },
  { value: "accepted", label: "Accepted" },
  { value: "in_progress", label: "In progress" },
];
const RESOLVED_STATUSES = [
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
];

function isPast(value: string | null): boolean {
  if (!value) return false;
  const time = new Date(value.replace(" ", "T")).getTime();
  return !Number.isNaN(time) && time < Date.now();
}

/** Live ticket board with an intentionally dense, operational row design. */
export default function Tickets() {
  const navigate = useNavigate();
  const { staffRole } = useAuth();
  const [exportOpen, setExportOpen] = useState(false);
  const [deleting, setDeleting] = useState<Ticket | null>(null);
  const [sweeping, setSweeping] = useState(false);

  /* The server decides what may go; its refusal is the message shown. */
  const handleDelete = async (ticket: Ticket) => {
    try {
      await ticketApi.remove(ticket.id);
      toast.success(`Ticket ${ticket.ticket_number} deleted`);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete this ticket");
    } finally {
      setDeleting(null);
    }
  };
  const [hubs, setHubs] = useState<Hub[]>([]);

  useEffect(() => {
    hubApi.list({ per_page: "all" }).then((res) => setHubs(res.data ?? [])).catch(() => undefined);
  }, []);

  const fetchTickets = useCallback(
    (params: Record<string, string>) => ticketApi.list(params, { skipCache: true }),
    [],
  );

  const list = useServerList<Ticket>(fetchTickets, {
    defaultSort: "id",
    defaultDir: "desc",
    filterKeys: ["lifecycle", "status", "resolution_type", "priority", "subject_type", "awaiting_accept", "escalated", "hub_id"],
    defaultFilters: { lifecycle: "live" },
  });

  const lifecycle = (list.filters.lifecycle || "live") as Lifecycle;
  const isLive = lifecycle === "live";

  const switchPanel = (next: Lifecycle) => {
    if (next === lifecycle) return;
    list.setFilters({ lifecycle: next, status: "", awaiting_accept: "", escalated: "" });
  };

  const showLiveQueue = (focus: "all" | "awaiting" | "escalated") => {
    list.setFilters({
      lifecycle: "live",
      status: "",
      awaiting_accept: focus === "awaiting" ? "1" : "",
      escalated: focus === "escalated" ? "1" : "",
    });
  };

  const [patched, setPatched] = useState<Record<number, Ticket>>({});
  const [counts, setCounts] = useState<TicketBoardCounts | null>(null);
  const lastCounts = useRef<TicketBoardCounts | null>(null);
  useEffect(() => { setPatched({}); }, [list.rows]);

  const pulse = useTicketPulse((batch) => {
    setCounts(batch.counts);
    const before = lastCounts.current;
    lastCounts.current = batch.counts;
    if (!batch.primed) return;
    const membershipMoved = !!before && (
      before.total !== batch.counts.total || before.open !== batch.counts.open || before.resolved !== batch.counts.resolved
    );
    if (batch.truncated || membershipMoved) { list.reload(); return; }
    if (batch.changed.length === 0) return;
    setPatched((current) => {
      const next = { ...current };
      for (const ticket of batch.changed) next[ticket.id] = ticket;
      return next;
    });
  }, { enabled: !exportOpen && !sweeping });

  const rows = useMemo(
    () => Object.keys(patched).length === 0 ? list.rows : list.rows.map((row) => (patched[row.id] ? { ...row, ...patched[row.id] } : row)),
    [list.rows, patched],
  );

  const refresh = () => { list.reload(); pulse.refresh(); };
  const runSweep = async () => {
    // Only a role that may escalate runs the sweep; for everyone else this is a
    // plain refresh. (It used to call the sweep for all, so L1 and L2 got
    // "Could not refresh" and no refresh. The sweep itself runs on a 5-minute
    // cron now, so nobody depends on this button for it.)
    if (!mayDoTicketAction(staffRole, "escalate")) {
      refresh();
      toast.success("Queue refreshed");
      return;
    }
    setSweeping(true);
    try {
      const res = await ticketApi.runEscalations();
      const { level_1, level_2 } = res.data.escalated;
      // Worded for the button's new name. The escalation count is still
      // reported when there is one — it is the part a refresh cannot show you
      // by itself — but "no tickets crossed an escalation deadline" was an
      // answer to a question nobody asked by pressing Refresh.
      toast.success(level_1 + level_2 === 0
        ? "Queue refreshed"
        : `Queue refreshed — escalated ${level_1 + level_2} ticket(s) to L2 and L3`);
      refresh();
    } catch (error) {
      toast.error("Could not refresh: " + (error instanceof Error ? error.message : "Unknown error"));
    } finally {
      setSweeping(false);
    }
  };

  const total = list.pagination?.total ?? rows.length;
  const openCount = counts?.open ?? list.pagination?.open_total ?? 0;
  const resolvedCount = counts?.resolved ?? list.pagination?.resolved_total ?? 0;
  const escalatedCount = counts?.escalated ?? list.pagination?.escalated_total ?? 0;
  const awaitingCount = counts?.awaiting_accept ?? 0;
  // Live: Ticket, Problem, Customer, Technician, Acceptance, Status, Escalation,
  // Actions. Resolved swaps Acceptance and Escalation for a Resolved date.
  const columnCount = isLive ? 8 : 7;

  const exportColumns: Array<ExportColumn<Ticket>> = [
    { key: "ticket_number", label: "Ticket", value: (ticket) => ticket.ticket_number },
    { key: "title", label: "Problem summary", value: (ticket) => ticket.title },
    { key: "subject", label: "Customer or operator", value: (ticket) => ticket.subject_name ?? "" },
    { key: "hub_name", label: "Hub", value: (ticket) => ticket.hub_name ?? "" },
    { key: "technician", label: "Assigned technician", value: (ticket) => ticketTeamLabel(ticket, "full") },
    { key: "status", label: "Lifecycle status", value: (ticket) => humanise(ticket.status) },
    { key: "accepted_at", label: "Accepted at", value: (ticket) => ticket.accepted_at ?? "" },
    { key: "accept_due_at", label: "Accept deadline", value: (ticket) => ticket.accept_due_at ?? "" },
    { key: "escalation", label: "Escalation level", value: (ticket) => ticket.escalation_level > 0 ? `L${ticket.escalation_level + 1}` : "" },
    { key: "priority", label: "Urgency", value: (ticket) => humanise(ticket.priority) },
    { key: "resolution", label: "Fix method", value: (ticket) => humanise(ticket.resolution_type) },
    { key: "created_at", label: "Raised at", value: (ticket) => ticket.created_at },
    { key: "resolved_at", label: "Resolved at", value: (ticket) => ticket.resolved_at ?? "" },

    /*
     * ── The rest of the ticket ─────────────────────────────────────────────
     *
     * The Tickets report offered 43 fields and this export 13, so the same
     * question asked from two places gave two different files — and the thin
     * one was on the page the desk actually lives in. Anyone wanting a
     * technician's closed tickets with the fault category, or a hub's tickets
     * with who raised them, had to leave and rebuild the question in Reports.
     *
     * Everything below is already on the row the list returns; nothing extra
     * is fetched to write it out.
     */
    { key: "subject_type",  label: "Belongs to",     value: (t) => humanise(t.subject_type ?? ""), offByDefault: true },
    { key: "subject_code",  label: "Customer code",  value: (t) => t.subject_code ?? "", offByDefault: true },
    { key: "subject_phone", label: "Phone",          value: (t) => t.subject_phone ?? "", offByDefault: true },
    { key: "customer_area", label: "Customer area",  value: (t) => t.customer_area ?? "", offByDefault: true },
    { key: "customer_address", label: "Address",     value: (t) => t.customer_address ?? "", offByDefault: true },
    { key: "operator_name", label: "Operator",       value: (t) => t.operator_name ?? "", offByDefault: true },
    { key: "operator_code", label: "Operator TCCL ID",  value: (t) => t.operator_tccl ?? t.operator_code ?? "", offByDefault: true },
    { key: "machine_code",  label: "Asset",          value: (t) => t.machine_code ?? "", offByDefault: true },
    { key: "machine_model", label: "Asset model",    value: (t) => t.machine_model ?? "", offByDefault: true },
    { key: "trunk_link",    label: "Trunk link",     value: (t) => t.trunk_link_name ?? "", offByDefault: true },
    { key: "description",   label: "About",          value: (t) => t.description ?? "", offByDefault: true },
    { key: "line_category", label: "Line at fault",  value: (t) => humanise(t.line_category ?? ""), offByDefault: true },
    { key: "defect_category", label: "Defect",       value: (t) => humanise(t.defect_category ?? ""), offByDefault: true },
    { key: "raised_by",     label: "Raised by",      value: (t) => humanise(t.raised_by ?? ""), offByDefault: true },
    { key: "raised_by_name", label: "Raised by name", value: (t) => t.raised_by_name ?? "", offByDefault: true },
    { key: "accepted_by",   label: "Accepted by",    value: (t) => t.accepted_by_name ?? "", offByDefault: true },
    // Yes/No rather than true/false: a spreadsheet is read by a person, and a
    // filter on "Yes" is something they can type.
    { key: "self_assigned", label: "Self assigned",  value: (t) => (t.self_assigned ? "Yes" : "No"), offByDefault: true },
    { key: "within_window", label: "In raising hours", value: (t) => (t.within_window ? "Yes" : "No"), offByDefault: true },
    { key: "first_viewed_at", label: "First viewed", value: (t) => t.first_viewed_at ?? "", offByDefault: true },
    { key: "followup_started_at", label: "Follow-up started", value: (t) => t.followup_started_at ?? "", offByDefault: true },
    { key: "assigned_at",   label: "Assigned at",    value: (t) => t.assigned_at ?? "", offByDefault: true },
    { key: "escalated_at",  label: "Escalated at",   value: (t) => t.escalated_at ?? "", offByDefault: true },
    { key: "closed_at",     label: "Closed at",      value: (t) => t.closed_at ?? "", offByDefault: true },
    { key: "work_notes",    label: "Work notes",     value: (t) => t.work_notes ?? "", offByDefault: true },
    { key: "resolution_notes", label: "Resolution notes", value: (t) => t.resolution_notes ?? "", offByDefault: true },
  ];

  return (
    <RecordListPage className="tickets-page">
      <header className="tickets-page-header">
        <div>
          <h1>Tickets</h1>
          <p>Office queue for logging, assigning, and monitoring service complaints.</p>
        </div>
        <div className="tickets-page-actions">
          {/* Renamed from "Check escalations". It is now the page's only
              manual refresh — Refresh queue was removed from the ⋮ menu — so it
              is named for the thing everyone presses it for. The escalation
              sweep it also runs is kept: this button is how a deadline that has
              passed actually becomes an escalation, and dropping that would
              have quietly retired the feature rather than renamed a control. */}
          <Button variant="outline" onClick={runSweep} disabled={sweeping}>
            <RefreshCcw className={cn("h-4 w-4", sweeping && "animate-spin")} />
            {sweeping ? "Refreshing…" : "Refresh"}
          </Button>
          <Button onClick={() => navigate("/tickets/new")}><Plus className="h-4 w-4" /> Raise Ticket</Button>
          {/* Refresh queue was here. The Refresh button above is the one
              manual refresh now, so the menu is left holding Export alone. */}
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More ticket actions" />
        </div>
      </header>

      <section className="tickets-metric-grid" aria-label="Ticket queue summary">
        <QueueMetric icon={TicketCheck} tone="blue" label="Open work" value={openCount} detail="Not resolved or closed" onClick={() => showLiveQueue("all")} />
        <QueueMetric icon={UsersRound} tone="violet" label="Awaiting technician acceptance" value={awaitingCount} detail="Assigned does not mean accepted" onClick={() => showLiveQueue("awaiting")} />
        <QueueMetric icon={AlertTriangle} tone="rose" label="Escalated" value={escalatedCount} detail="Waiting on L2 or L3" onClick={() => showLiveQueue("escalated")} />
      </section>

      <ConfirmDeleteDialog
        open={!!deleting}
        onOpenChange={(open) => { if (!open) setDeleting(null); }}
        onConfirm={() => { if (deleting) void handleDelete(deleting); }}
        title={`Delete ticket ${deleting?.ticket_number ?? ""}?`}
        description="This removes the ticket and everything recorded on it — notes, materials and the escalation trail — for good. Resolving or closing a ticket keeps that history; deleting does not."
      />

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-tickets"
        title="Tickets"
        filename={`mptv-tickets-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={rows}
        fetchAll={list.fetchAll}
        totalRows={total}
        dateRange={{ label: "Raised", value: (ticket) => ticket.created_at }}
      />

      <section className="tickets-board">
        <div className="tickets-board-tabs-row">
          <div className="tickets-tabs" role="tablist" aria-label="Ticket panels">
            <button type="button" role="tab" aria-selected={isLive} onClick={() => switchPanel("live")} className={cn(isLive && "is-active")}>
              Live tickets
            </button>
            <button type="button" role="tab" aria-selected={!isLive} onClick={() => switchPanel("resolved")} className={cn(!isLive && "is-active")}>
              Resolved tickets
            </button>
          </div>
          {pulse.lastChangeAt !== null && <p className="tickets-live-update"><RadioTower className="h-3.5 w-3.5" /> Updated {pulseClock(pulse.lastChangeAt)} · {pulse.lastChangeCount} changed</p>}
        </div>

        <div data-list-filters="" className="tickets-filter-bar">
          {isLive && <>
            <Select value={list.filters.awaiting_accept || "all"} onValueChange={(value) => list.setFilter("awaiting_accept", value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Accepted or not</SelectItem><SelectItem value="1">Not accepted yet</SelectItem></SelectContent></Select>
            <Select value={list.filters.escalated || "all"} onValueChange={(value) => list.setFilter("escalated", value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Escalated or not</SelectItem><SelectItem value="1">Escalated only</SelectItem></SelectContent></Select>
          </>}
          <Select value={list.filters.status || "all"} onValueChange={(value) => list.setFilter("status", value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Any status</SelectItem>{(isLive ? LIVE_STATUSES : RESOLVED_STATUSES).map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select>
          <Select value={list.filters.resolution_type || "all"} onValueChange={(value) => list.setFilter("resolution_type", value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Fixed any way</SelectItem><SelectItem value="remote">Fixed without a visit</SelectItem><SelectItem value="in_person">Technician visited</SelectItem></SelectContent></Select>
          <Select value={list.filters.priority || "all"} onValueChange={(value) => list.setFilter("priority", value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Any urgency</SelectItem><SelectItem value="urgent">Urgent</SelectItem><SelectItem value="high">High</SelectItem><SelectItem value="medium">Medium</SelectItem><SelectItem value="low">Low</SelectItem></SelectContent></Select>
          {/* The shared filter, like every other control in this bar. It was
              a bare MapPin icon button opening a plain menu of all 44 hubs:
              unlabelled, unsearchable, and tall enough that it opened UPWARDS
              over the page. FilterSelect carries its label, caps the list at
              18rem so it drops down, and brings the search box. */}
          <FilterSelect
            icon={MapPin}
            allLabel="All hubs"
            ariaLabel="Filter by hub"
            value={list.filters.hub_id || ""}
            onChange={(value) => list.setFilter("hub_id", value)}
            options={hubs.map((hub) => ({ value: String(hub.id), label: hub.name }))}
          />
          <Select value={list.filters.subject_type || "all"} onValueChange={(value) => list.setFilter("subject_type", value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Customers and operators</SelectItem><SelectItem value="customer">Customers only</SelectItem><SelectItem value="operator">Operators only</SelectItem></SelectContent></Select>
          <SearchInput containerClassName="tickets-search" placeholder="Search ticket, problem, name or TCCL ID…" value={list.search} onChange={(event) => list.setSearch(event.target.value)} />
        </div>

        <ScrollableX>
          <table className="tickets-table">
            <thead><tr>
              <SortableHeader label="Ticket" sortKey="number" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
              <SortableHeader label="Problem" sortKey="title" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
              <SortableHeader label="Customer / operator" sortKey="customer" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
              <SortableHeader label="Technician" sortKey="technician" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
              {isLive && <SortableHeader label="Acceptance" sortKey="accepted" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />}
              <SortableHeader label="Status" sortKey="status" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
              {isLive && <SortableHeader label="Escalation" sortKey="escalation" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />}
              {/* Urgency and Age are gone from the board. Urgency stays as a
                  filter above and a column in the export; Age is derivable from
                  the Acceptance deadline that is already on the row, and the two
                  of them together were what made this table wider than the
                  screen. Resolved keeps its date — that panel has no deadline
                  column to read the timing off instead. */}
              {!isLive && <SortableHeader label="Resolved" sortKey="resolved" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />}
              <th className="tickets-actions-cell">Actions</th>
            </tr></thead>
            <tbody>
              {list.loading && <TableSkeleton rows={6} cols={columnCount} />}
              {!list.loading && rows.length === 0 && <EmptyTableRow colSpan={columnCount} message={isLive ? "No live tickets match these filters" : "No resolved tickets match these filters"} />}
              {!list.loading && rows.map((ticket) => {
                const waiting = Boolean(ticket.assigned_employee_id && !ticket.accepted_at && !["resolved", "closed"].includes(ticket.status));
                const overdue = waiting && isPast(ticket.accept_due_at);
                return <tr key={ticket.id} className={cn(ROW_OPEN_CLASS, "tickets-table-row", overdue && "tickets-table-row--overdue", !overdue && ticket.escalation_level > 0 && "tickets-table-row--escalated")} {...rowOpenProps(() => navigate(`/tickets/${ticket.id}`))}>
                  <td className="tickets-number">{ticket.ticket_number}</td>
                  <td className="tickets-problem"><strong>{ticket.title || "Ticket"}</strong><span><MapPin className="h-3.5 w-3.5" /> {humanise(ticket.resolution_type)} · {dash(ticket.hub_name)}</span></td>
                  <td className="tickets-subject"><strong>{dash(ticket.subject_name ?? ticket.customer_name)}</strong><span>{humanise(ticket.subject_type)}</span></td>
                  <td className="tickets-tech" title={ticketTeamLabel(ticket, "full") || undefined}>{dash(ticketTeamLabel(ticket))}</td>
                  {isLive && <td><AcceptanceCell ticket={ticket} waiting={waiting} overdue={overdue} /></td>}
                  <td><StatusBadge value={ticket.status} /></td>
                  {isLive && <td>{ticket.escalation_level > 0 ? <Badge className="border border-destructive/20 bg-destructive/10 text-destructive">L{ticket.escalation_level + 1}</Badge> : <span className="tickets-none">None</span>}</td>}
                  {!isLive && <td className="tickets-age">{ticket.resolved_at ? formatDateTime(ticket.resolved_at) : "—"}</td>}
                  <td className="tickets-actions-cell" onClick={(event) => event.stopPropagation()}><TicketRowMenu ticket={ticket} onOpen={() => navigate(`/tickets/${ticket.id}`)} onDelete={() => setDeleting(ticket)} /></td>
                </tr>;
              })}
            </tbody>
          </table>
        </ScrollableX>
        {list.pagination && list.pagination.total_pages > 0 && <div className="tickets-pagination"><PaginationBar page={list.pagination.page} totalPages={list.pagination.total_pages} total={list.pagination.total} onPage={list.setPage} perPage={list.perPage} onPerPage={list.setPerPage} loading={list.loading} itemLabel={isLive ? "live tickets" : "resolved tickets"} /></div>}
      </section>
    </RecordListPage>
  );
}

function QueueMetric({ icon: Icon, tone, label, value, detail, onClick }: {
  icon: typeof TicketCheck;
  tone: "blue" | "violet" | "rose";
  label: string;
  value: number;
  detail: string;
  onClick: () => void;
}) {
  return <button type="button" onClick={onClick} className={`tickets-queue-metric tickets-queue-metric--${tone}`}><span><Icon className="h-5 w-5" /></span><div><small>{label}</small><strong>{value.toLocaleString("en-IN")}</strong><p>{detail}</p></div><ChevronRightIcon /></button>;
}

function AcceptanceCell({ ticket, waiting, overdue }: { ticket: Ticket; waiting: boolean; overdue: boolean }) {
  if (!ticket.assigned_employee_id) return <span className="tickets-acceptance tickets-acceptance--muted"><Clock3 className="h-4 w-4" /><span>Not assigned</span></span>;
  if (ticket.accepted_at) return <span className="tickets-acceptance tickets-acceptance--accepted"><CheckCircle2 className="h-4 w-4" /><span><strong>Accepted</strong><small>{formatDateTime(ticket.accepted_at)}</small></span></span>;
  if (overdue) return <span className="tickets-acceptance tickets-acceptance--overdue"><AlertTriangle className="h-4 w-4" /><span><strong>Acceptance overdue</strong><small>{ticket.accept_due_at ? formatDateTime(ticket.accept_due_at) : "Deadline missed"}</small><em>Assigned is not accepted.</em></span></span>;
  if (waiting) return <span className="tickets-acceptance tickets-acceptance--waiting"><Clock3 className="h-4 w-4" /><span><strong>Waiting for acceptance</strong><small>{ticket.accept_due_at ? `Accept by ${formatDateTime(ticket.accept_due_at)}` : "Assigned to technician"}</small></span></span>;
  return <span className="tickets-none">—</span>;
}

/**
 * A ticket row's actions.
 *
 * Edit is deliberately "Open ticket" rather than a form: a ticket is edited in
 * place on its own page, beside the notes, materials and escalation history
 * that give the change its meaning. There is no /tickets/:id/edit route to send
 * anybody to, and inventing a bare field form would be editing a ticket with
 * its context stripped off.
 *
 * Delete is here because every other register has it and this one did not —
 * but it is the last item, separated, and the confirmation says what goes with
 * it, because a ticket is not a master record: it carries notes, materials and
 * an escalation trail that die with it.
 */
function TicketRowMenu({ ticket, onOpen, onDelete }: { ticket: Ticket; onOpen: () => void; onDelete: () => void }) {
  const copyNumber = async () => {
    try { await navigator.clipboard.writeText(ticket.ticket_number); toast.success("Ticket number copied"); }
    catch { toast.error("Could not copy ticket number"); }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="icon" aria-label={`Actions for ${ticket.ticket_number}`}>
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onOpen}><ExternalLink className="h-4 w-4" /> Open ticket</DropdownMenuItem>
        <DropdownMenuItem onClick={onOpen}><Pencil className="h-4 w-4" /> Edit ticket</DropdownMenuItem>
        <DropdownMenuItem onClick={copyNumber}><Copy className="h-4 w-4" /> Copy ticket number</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={onDelete}>
          <Trash2 className="h-4 w-4" /> Delete ticket
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ChevronRightIcon() {
  return <span className="tickets-queue-arrow" aria-hidden="true">›</span>;
}
