import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { StageDots } from "@/components/erp/StageRow";
import { RecordPicker } from "@/components/erp/Pickers";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { formatDate } from "@/lib/format";
import { JOB, stepWord, type Job, type JobKind } from "./jobTypes";

const fetchers = { new: listFetcher<Job, { counts: Record<string, number> }>(JOB.new.api), shifting: listFetcher<Job, { counts: Record<string, number> }>(JOB.shifting.api) };

function JobList({ kind }: { kind: JobKind }) {
  const { canEdit } = useAuth();
  const J = JOB[kind]; const isNew = kind === "new";
  const list = useServerList(fetchers[kind], { defaultSort: "number", defaultDir: "desc", filterKeys: ["status", "hub_id", "employee_id"], tabKeys: ["status"], defaultFilters: { status: "open" } });
  const n = (k: string) => list.summary?.counts[k] ?? 0;
  return (
    <Screen code={isNew ? "CU-02" : "CU-03"} title={J.title} description={isNew ? "From the application to a running connection. It cannot be finished without the map location, power level, make and MAC." : "A customer moves to another address. The old address stays in the history."}
      actions={<>{canEdit(J.module) && <Button asChild><Link to={`${J.url}/new`}><Plus className="h-4 w-4" /> {isNew ? "New connection" : "New shifting"}</Link></Button>}
        <ListExport list={list} spec={{ key: kind === "new" ? "new-connections" : "shifting", title: J.title, columns: [["no", "Number", (j) => j.job_no], ["customer", "Customer", (j) => j.customer_name], ["phone", "Mobile", (j) => j.customer_phone], ["service", "Service", (j) => j.service], ["area", "Area", (j) => j.hub_name], ["staff", "Staff", (j) => j.staff.map((s) => s.name).join(" and ")], ["visit", "Visit date", (j) => formatDate(j.visit_on)], ["step", "Step", (j) => stepWord(kind, j.status)]] }} /></>}>
      <TabbedList>
        <ListTabs ariaLabel={J.title} value={list.filters.status} onValueChange={(v) => list.setFilter("status", v)} tabs={[{ value: "open", label: "Open", count: n("open") }, ...J.steps.map(([value, label]) => ({ value, label, count: n(value) })), { value: "cancelled", label: "Cancelled", count: n("cancelled") }]} />
        <ListShell list={list} rowHref={(j) => `${J.url}/${j.id}`} searchPlaceholder="Number, customer, mobile or user ID…" itemLabel={isNew ? "applications" : "jobs"} empty={isNew ? "No applications here" : "No shifting here"} rowLabel={(j) => j.job_no}
          mainFilter={<RecordPicker kind="area" aria-label="Area" value={list.filters.hub_id} clearLabel="All areas" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} />}
          moreFilters={<Field label="Staff"><RecordPicker kind="staff" value={list.filters.employee_id} clearLabel="All staff" onChange={(o) => list.setFilter("employee_id", o?.value ?? "")} /></Field>}
          columns={[
            { key: "customer", label: "Customer", sortKey: "customer", render: (j) => <><span className="font-medium text-foreground">{j.customer_name}</span><small className="block text-xs text-muted-foreground">{j.job_no} · {j.customer_phone}</small></> },
            { key: "service", label: "Service", render: (j) => <>{j.service}<small className="block text-xs text-muted-foreground">{isNew ? j.plan_name || "No plan" : j.user_ref}</small></> },
            { key: "address", label: isNew ? "Address" : "New address", minor: true, render: (j) => <>{j.address || "—"}{j.hub_name && <small className="block text-xs text-muted-foreground">{j.hub_name}</small>}</> },
            { key: "staff", label: "Staff", render: (j) => (j.staff.length ? j.staff.map((s) => s.name).join(" and ") : <span className="text-warning">Nobody yet</span>) }, { key: "visit", label: "Visit date", sortKey: "visit", render: (j) => formatDate(j.visit_on) },
            { key: "steps", label: "Steps", minor: true, render: (j) => <StageDots at={j.status === "cancelled" ? -1 : J.steps.findIndex(([k]) => k === j.status)} of={J.steps.length} /> },
            { key: "status", label: "Status", sortKey: "status", render: (j) => <StatusBadge value={j.status} label={stepWord(kind, j.status)} /> },
          ]} />
      </TabbedList>
    </Screen>
  );
}

export default function NewConnections() { return <JobList kind="new" />; }
export function Shifting() { return <JobList kind="shifting" />; }
