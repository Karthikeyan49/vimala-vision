import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CalendarCheck, Clock, IndianRupee, Phone, Ticket, UserCog } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { DrawerSection, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DateRangeInput } from "@/components/forms";
import { ListExport } from "@/components/list/ListExport";
import { StatusBadge } from "@/components/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { formatDate, inr, monthStartIso, todayIso } from "@/lib/format";
import { payWord } from "@/lib/money";
import { useService } from "@/lib/service";

interface Figures { id: number; name: string; active: boolean; given: number; fixed: number; issues: number; collections: number; recoveries: number; office: number; temporary: number; open: number; overdue: number; minutes: number | null; installed: number; shifted: number; bills: number; collected: number; present: number; late_days: number; lunch_over_days: number }
const long = (m: number | null) => (m === null ? "—" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`);
/** The dates live in the address, so a person's page and the way back keep them. */
function useRange() { const [p, set] = useSearchParams(); return { from: p.get("from") ?? monthStartIso(), to: p.get("to") ?? todayIso(), set: (from: string, to: string) => set({ from, to }, { replace: true }) }; }

export default function Performance() {
  const { from, to, set } = useRange(); const service = useService(); const { data: d, error } = useFetch<{ staff: Figures[] }>("/admin/performance", { from, to, service }); const navigate = useNavigate(); const rows = d?.staff ?? [];
  return (
    <Screen code="ST-06" title="Performance" description="Counted from the tickets, jobs, bills and attendance themselves. When two people were on a ticket, both get it."
      actions={<ListExport rows={rows} spec={{ key: "performance", title: `Performance ${formatDate(from)} to ${formatDate(to)}`, columns: [["name", "Technician", (x) => x.name], ["given", "Tickets given", (x) => x.given], ["fixed", "Finished", (x) => x.fixed], ["issues", "Issues", (x) => x.issues], ["coll", "Collection tickets", (x) => x.collections], ["rec", "Recovery", (x) => x.recoveries], ["off", "Office", (x) => x.office], ["temp", "Temporary fixes", (x) => x.temporary], ["min", "Time for an issue, minutes", (x) => x.minutes], ["open", "Open now", (x) => x.open], ["late", "Temporary, overdue", (x) => x.overdue], ["new", "New connections", (x) => x.installed], ["shift", "Shifted", (x) => x.shifted], ["bills", "Bills", (x) => x.bills], ["money", "Collected", (x) => x.collected], ["days", "Days here", (x) => x.present], ["lated", "Late days", (x) => x.late_days], ["lunch", "Long lunches", (x) => x.lunch_over_days]] }} />}>
      <div className="space-y-5">
        <DateRangeInput presets={["today", "week", "month", "lastMonth"]} from={from} to={to} onChange={set} />
        {error ? <p className="text-sm text-destructive">{error}</p> : <Panel title="Technicians" icon={UserCog} flush><MiniTable rows={rows} defaultSort="fixed" empty={d ? "No technicians yet" : "Loading…"} onRowClick={(x) => navigate(`/performance/${x.id}?from=${from}&to=${to}`)} columns={[
          { label: "Technician", sortKey: "name", render: (x) => <span className="font-medium">{x.name}</span> }, { label: "Finished", sortKey: "fixed", align: "right", render: (x) => <span className="font-semibold">{x.fixed}</span> }, { label: "Issues", sortKey: "issues", align: "right", render: (x) => x.issues }, { label: "Time for an issue", sortKey: "minutes", align: "right", render: (x) => long(x.minutes) }, { label: "Temporary", sortKey: "temporary", align: "right", render: (x) => x.temporary },
          { label: "New and shifted", sortKey: "installed", sortValue: (x) => x.installed + x.shifted, align: "right", render: (x) => x.installed + x.shifted }, { label: "Collected", sortKey: "collected", align: "right", render: (x) => inr(x.collected) }, { label: "Open now", sortKey: "open", align: "right", render: (x) => <>{x.open}{x.overdue > 0 && <small className="block text-xs text-destructive">{x.overdue} overdue</small>}</> }, { label: "Days here", sortKey: "present", align: "right", render: (x) => <>{x.present}{x.late_days > 0 && <small className="block text-xs text-warning">{x.late_days} late</small>}</> },
        ]} /></Panel>}
      </div>
    </Screen>
  );
}

interface Detail { name: string; phone: string; figures: Figures | null; tickets: { id: number; ticket_number: string; kind: string; title: string; found: string; status: string; created_at: string; resolved_at: string; temp_count: number; customer_name: string | null; minutes: number | null; people: number }[]; jobs: { id: number; job_no: string; kind: string; service: string; installed_at: string; customer_name: string }[]; bills: { id: number; receipt_no: string; collected_on: string; amount: number; method: string; customer_name: string }[] }
export function PerformancePage() {
  const id = Number(useParams().id); const { from, to, set } = useRange(); const service = useService(); const { data: d, error } = useFetch<Detail>(`/admin/performance/${id}`, { from, to, service }); const f = d?.figures; const navigate = useNavigate(); const { modules } = useAuth(); const may = (m: string) => !modules || modules.includes(m);
  return (
    <RecordRoute backTo={`/performance?from=${from}&to=${to}`} backLabel="Performance">
      <RecordDrawer open onOpenChange={() => undefined} loading={!d && !error} error={error} icon={UserCog} title={d?.name ?? "Technician"} eyebrow={`${formatDate(from)} to ${formatDate(to)}`} subtitle="Technician" facts={d && f ? [{ icon: Phone, label: "Mobile", value: d.phone, href: d.phone ? `tel:${d.phone}` : undefined }, { icon: Ticket, label: "Given in these days", value: `${f.given} tickets` }, { icon: Ticket, label: "Open now", value: `${f.open}${f.overdue ? `, ${f.overdue} overdue` : ""}` }, { icon: CalendarCheck, label: "Late days", value: `${f.late_days} late, ${f.lunch_over_days} long lunches` }] : undefined}
        figures={f ? [{ label: "Tickets finished", value: f.fixed, sub: `${f.issues} issues, ${f.collections} collections, ${f.recoveries} recovery`, icon: Ticket }, { label: "Time for an issue", value: long(f.minutes), sub: f.temporary ? `${f.temporary} temporary fix${f.temporary === 1 ? "" : "es"}` : "From call to finish", icon: Clock }, { label: "Collected", value: inr(f.collected), sub: `${f.bills} bills`, icon: IndianRupee }, { label: "Days here", value: f.present, sub: `${f.installed} new, ${f.shifted} shifted`, icon: CalendarCheck }] : undefined}>
        {d && <>
          <DateRangeInput presets={["today", "week", "month", "lastMonth"]} from={from} to={to} onChange={set} />
          <DrawerSection title={`Finished tickets (${d.tickets.length})`} aside={false}><MiniTable rows={d.tickets} empty="No ticket finished in these days" onRowClick={may("tickets") ? (t) => navigate(`/tickets/${t.id}`) : undefined} columns={[{ label: "Ticket", render: (t) => <span className="whitespace-nowrap">{t.ticket_number}<small className="block text-xs text-muted-foreground">{formatDate(t.resolved_at)}</small></span> }, { label: "Customer", render: (t) => <>{t.customer_name ?? t.title}<small className="block text-xs text-muted-foreground">{t.found || t.title}</small></> }, { label: "Kind", render: (t) => <StatusBadge value={t.kind} /> }, { label: "Took", align: "right", render: (t) => long(t.minutes) }, { label: "People", align: "right", render: (t) => t.people }]} /></DrawerSection>
          <DrawerSection title={`New connections and shifting (${d.jobs.length})`} aside={false}><MiniTable rows={d.jobs} empty="None in these days" onRowClick={may("new_connections") ? (j) => navigate(`${j.kind === "new" ? "/new-connections" : "/shifting"}/${j.id}`) : undefined} columns={[{ label: "Job", render: (j) => j.job_no }, { label: "Customer", render: (j) => j.customer_name }, { label: "Service", render: (j) => j.service }, { label: "Finished", render: (j) => formatDate(j.installed_at) }]} /></DrawerSection>
          <DrawerSection title={`Bills (${d.bills.length})`} aside={false}><MiniTable rows={d.bills} empty="No bill in these days" onRowClick={may("collections") ? (b) => navigate(`/collections/${b.id}`) : undefined} columns={[{ label: "Bill", render: (b) => b.receipt_no }, { label: "Customer", render: (b) => b.customer_name }, { label: "Date", render: (b) => formatDate(b.collected_on) }, { label: "Paid by", render: (b) => payWord(b.method) }, { label: "Amount", align: "right", render: (b) => inr(b.amount) }]} footer={d.bills.length ? [{ label: "Total", value: inr(d.bills.reduce((n, b) => n + b.amount, 0)), strong: true }] : undefined} /></DrawerSection>
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}
