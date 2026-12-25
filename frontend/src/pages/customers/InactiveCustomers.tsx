import { useNavigate } from "react-router-dom";
import { Phone, Undo2 } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { ListShell } from "@/components/list/ListShell";
import { ListExport } from "@/components/list/ListExport";
import { RecordPicker } from "@/components/erp/Pickers";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { daysBetween, todayIso } from "@/lib/format";
import type { CustomerRow } from "@/types/vv";
import { customerColumns, customerExport } from "./Customers";

const fetchInactive = listFetcher<CustomerRow>("/admin/customers/inactive");
const shown = customerColumns.filter((c) => !["state", "plan"].includes(c.key));

/** Customers whose plan ended 3 months ago or more. The count is from the plan's end date, so a 6 or 12 month plan is never early. */
export default function InactiveCustomers() {
  const navigate = useNavigate();
  const { canEdit } = useAuth();
  const list = useServerList(fetchInactive, { defaultSort: "plan_end", filterKeys: ["hub_id"] });
  return (
    <Screen code="CU-05" title="Inactive customers" subtitle="Plan ended 3 months ago or more" description="Counted from the plan's end date, not from the last recharge. Call the customer, or raise a recovery ticket to bring our items back."
      actions={<ListExport spec={{ ...customerExport, key: "inactive-customers", title: "Inactive customers" }} list={list} />}>
      <ListShell list={list} rowHref={(c) => `/customers/${c.id}`} searchPlaceholder="Name, mobile, user ID or landline…" itemLabel="customers" empty="No inactive customers" rowLabel={(c) => c.name}
        columns={[...shown, { key: "days", label: "Ended", render: (c) => c.plan_end ? `${daysBetween(c.plan_end, todayIso())} days ago` : "—" }]}
        mainFilter={<RecordPicker kind="area" value={list.filters.hub_id} clearLabel="All areas" create={false} aria-label="Area" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} />}
        rowActions={(c) => <>
          <DropdownMenuItem asChild><a href={`tel:${c.phone}`}><Phone className="h-4 w-4" /> Call {c.phone}</a></DropdownMenuItem>
          {canEdit("tickets") && <DropdownMenuItem onSelect={() => navigate(`/tickets/new?kind=recovery&connection=${c.connection_id}`)}><Undo2 className="h-4 w-4" /> Recover our items</DropdownMenuItem>}
        </>} />
    </Screen>
  );
}
