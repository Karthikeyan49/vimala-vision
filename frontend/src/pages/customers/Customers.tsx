import { Link, useNavigate } from "react-router-dom";
import { Pencil, Plus, Ticket, UserPlus } from "lucide-react";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { ListShell, type Column } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { ListExport, type ExportSpec } from "@/components/list/ListExport";
import { NativeSelect } from "@/components/list/Field";
import { RecordPicker } from "@/components/erp/Pickers";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { formatDate, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import type { CustomerRow } from "@/types/vv";

const TABS = [["", "All"], ["active", "Active"], ["ending", "Ending soon"], ["expired", "Expired"], ["inactive", "Inactive"], ["disconnected", "Disconnected"]] as const;
const fetchCustomers = listFetcher<CustomerRow, { counts: Record<string, number> }>("/admin/customers");

export const customerColumns: Column<CustomerRow>[] = [
  { key: "name", label: "Customer", sortKey: "name", render: (c) => <><span className="font-medium text-foreground">{c.name}</span><small className="block text-xs text-muted-foreground">{c.customer_code}{c.connections > 1 && ` · ${c.connections} connections`}</small></> },
  { key: "ref", label: "Service", sortKey: "user_ref", render: (c) => c.service ? <>{c.service}<small className="block text-xs text-muted-foreground">{c.user_ref ?? "No number yet"}</small></> : "—" },
  { key: "phone", label: "Mobile", sortKey: "phone", render: (c) => c.phone },
  { key: "area", label: "Area", sortKey: "area", minor: true, render: (c) => c.hub_name ?? "—" },
  { key: "plan", label: "Plan", sortKey: "plan", minor: true, render: (c) => c.plan_name ? <>{c.plan_name}<small className="block text-xs text-muted-foreground">{inr(c.amount)}</small></> : "—" },
  { key: "plan_end", label: "Plan ends", sortKey: "plan_end", render: (c) => formatDate(c.plan_end) },
  { key: "due", label: "Amount due", align: "right", minor: true, render: (c) => c.due > 0 ? <span className="font-medium text-warning">{inr(c.due)}</span> : inr(0) },
  { key: "state", label: "Status", render: (c) => <StatusBadge value={c.state} /> },
];

export const customerExport: ExportSpec<CustomerRow> = {
  key: "customers", title: "Customers",
  columns: [
    ["customer_code", "Code", (c) => c.customer_code], ["name", "Name", (c) => c.name], ["service", "Service", (c) => c.service], ["user_ref", "User ID or landline", (c) => c.user_ref], ["phone", "Mobile", (c) => c.phone], ["area", "Area", (c) => c.hub_name],
    ["address", "Installation address", (c) => c.address], ["plan", "Plan", (c) => c.plan_name], ["amount", "Amount", (c) => c.amount], ["plan_end", "Plan ends", (c) => formatDate(c.plan_end)], ["due", "Amount due", (c) => c.due], ["state", "Status", (c) => statusLabel(c.state)],
  ],
};

export default function Customers() {
  const navigate = useNavigate();
  const { canEdit } = useAuth();
  const list = useServerList(fetchCustomers, { defaultSort: "name", filterKeys: ["state", "hub_id", "plan_id", "technology", "no_location"], tabKeys: ["state"] });
  const counts = list.summary?.counts ?? {};
  const edit = canEdit("customers");
  return (
    <Screen code="CU-01" title="Customers" description="Every customer, with the service, plan and end date of their connection. Customers are never deleted." subtitle={list.summary ? `${(counts.all ?? 0).toLocaleString("en-IN")} customers` : undefined}
      actions={<>{edit && <Button asChild><Link to="/customers/new"><Plus className="h-4 w-4" /> Add customer</Link></Button>}<ListExport spec={customerExport} list={list} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Status" value={list.filters.state} onValueChange={(v) => list.setFilter("state", v)} tabs={TABS.map(([value, label]) => ({ value, label, count: list.summary ? counts[value || "all"] ?? 0 : undefined }))} />
        <ListShell list={list} columns={customerColumns} rowHref={(c) => `/customers/${c.id}`} searchPlaceholder="Name, mobile, user ID, landline or MAC…" itemLabel="customers" empty="No customers found" rowLabel={(c) => c.name}
          mainFilter={<RecordPicker kind="area" value={list.filters.hub_id} clearLabel="All areas" create={false} aria-label="Area" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} />}
          moreFilters={<>
            <RecordPicker kind="plan" value={list.filters.plan_id} clearLabel="All plans" create={false} aria-label="Plan" onChange={(o) => list.setFilter("plan_id", o?.value ?? "")} />
            <NativeSelect value={list.filters.technology} placeholder="EPON and GPON" aria-label="EPON or GPON" options={[{ value: "EPON", label: "EPON" }, { value: "GPON", label: "GPON" }]} onChange={(v) => list.setFilter("technology", v)} />
            <label className="flex cursor-pointer items-center gap-2 text-sm"><Checkbox checked={list.filters.no_location === "1"} onCheckedChange={(v) => list.setFilter("no_location", v ? "1" : "")} /> No map location</label>
          </>}
          rowActions={(c) => <>
            {edit && <DropdownMenuItem onSelect={() => navigate(`/customers/${c.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
            {canEdit("tickets") && c.connection_id && <DropdownMenuItem onSelect={() => navigate(`/tickets/new?connection=${c.connection_id}`)}><Ticket className="h-4 w-4" /> New ticket</DropdownMenuItem>}
            {edit && <DropdownMenuItem onSelect={() => navigate(`/customers/${c.id}?add=1`)}><UserPlus className="h-4 w-4" /> Add connection</DropdownMenuItem>}
          </>} />
      </TabbedList>
    </Screen>
  );
}
