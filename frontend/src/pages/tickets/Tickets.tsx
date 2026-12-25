import { Link } from "react-router-dom";
import { Pencil, Plus } from "lucide-react";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { RecordPicker, WordSelect } from "@/components/erp/Pickers";
import { DateRangeInput } from "@/components/forms";
import { NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { formatDateTime } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import type { TicketRow } from "@/types/vv";
import { ticketColumns, waitText } from "./ticketParts";

const TABS = [["open", "Open"], ["new", "New"], ["assigned", "Assigned"], ["accepted", "Accepted"], ["temporary", "Temporary fix"], ["fixed", "Fixed"], ["closed", "Closed"], ["cancelled", "Cancelled"]] as const;
const KINDS = ["issue", "collection", "recovery", "recharge", "office"].map((k) => ({ value: k, label: statusLabel(k) }));
const fetchTickets = listFetcher<TicketRow, { counts: Record<string, number> }>("/admin/tickets");

export default function Tickets() {
  const { canEdit } = useAuth();
  const edit = canEdit("tickets");
  const list = useServerList(fetchTickets, { defaultSort: "number", defaultDir: "desc", filterKeys: ["status", "kind", "employee_id", "hub_id", "problem", "urgent", "from", "to"], defaultFilters: { status: "open" }, tabKeys: ["status"] });
  const counts = list.summary?.counts;
  return (
    <Screen code="TK-01" title="All tickets" description="Issues, collections, recovery and office work. One or two people work on a ticket, and both see it on their phone." subtitle={counts ? `${counts.open} open` : undefined}
      actions={<>{edit && <Button asChild><Link to="/tickets/new"><Plus className="h-4 w-4" /> New ticket</Link></Button>}
        <ListExport list={list} spec={{ key: "tickets", title: "Tickets", date: { label: "Raised on", value: (t) => t.created_at }, columns: [
          ["number", "Ticket", (t) => t.ticket_number], ["kind", "Kind", (t) => statusLabel(t.kind)], ["title", "Work", (t) => t.title], ["customer", "Customer", (t) => t.customer_name], ["phone", "Mobile", (t) => t.customer_phone], ["service", "Service", (t) => t.service], ["ref", "User ID or landline", (t) => t.user_ref],
          ["area", "Area", (t) => t.hub_name], ["staff", "Staff", (t) => t.staff.map((s) => s.name).join(", ")], ["created", "Raised", (t) => formatDateTime(t.created_at)], ["fixed", "Fixed", (t) => formatDateTime(t.fixed_at)], ["wait", "Waiting time", (t) => waitText(t.waiting_minutes)], ["found", "What was wrong", (t) => t.found], ["power", "Power reading", (t) => t.power_reading], ["status", "Status", (t) => statusLabel(t.status)],
        ] }} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Status" value={list.filters.status} onValueChange={(v) => list.setFilter("status", v)} tabs={TABS.map(([value, label]) => ({ value, label, count: counts?.[value], badgeTone: value === "temporary" && counts?.temporary ? "danger" : "default" }))} />
        <ListShell list={list} columns={ticketColumns} rowHref={(t) => `/tickets/${t.id}`} searchPlaceholder="Ticket, customer, mobile or user ID…" itemLabel="tickets" empty="No tickets here" rowLabel={(t) => t.ticket_number}
          mainFilter={<NativeSelect aria-label="Kind" value={list.filters.kind} placeholder="All kinds" options={KINDS} onChange={(v) => list.setFilter("kind", v)} />}
          moreFilters={<>
            <RecordPicker kind="staff" value={list.filters.employee_id} clearLabel="All staff" aria-label="Staff" onChange={(o) => list.setFilter("employee_id", o?.value ?? "")} />
            <RecordPicker kind="area" value={list.filters.hub_id} clearLabel="All areas" create={false} aria-label="Area" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} />
            <WordSelect list="problem" value={list.filters.problem} placeholder="All problems" aria-label="Problem" clearable onChange={(v) => list.setFilter("problem", v)} />
            <DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(from, to) => list.setFilters({ from, to })} />
            <label className="flex cursor-pointer items-center gap-2 text-sm"><Checkbox checked={list.filters.urgent === "1"} onCheckedChange={(v) => list.setFilter("urgent", v ? "1" : "")} /> Urgent only</label>
          </>}
          rowActions={edit ? (t) => ["new", "assigned", "accepted"].includes(t.status) ? <DropdownMenuItem asChild><Link to={`/tickets/${t.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></DropdownMenuItem> : null : undefined} />
      </TabbedList>
    </Screen>
  );
}
