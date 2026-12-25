import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { RecordPicker } from "@/components/erp/Pickers";
import { StageDots } from "@/components/erp/StageRow";
import { DateRangeInput } from "@/components/forms";
import { ListExport } from "@/components/list/ListExport";
import { ListShell, type Column } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { NativeSelect } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { formatDate, inr } from "@/lib/format";
import type { PurchaseRequest } from "@/types/mptv/purchases";
import { orderState } from "./purchaseState";

const fetchOrders = listFetcher<PurchaseRequest>("/admin/mptv-purchase-orders");
const fetchWaiting = listFetcher<PurchaseRequest>("/admin/mptv-purchase-orders", { queue: "to_confirm" });
const fetchRequests = listFetcher<PurchaseRequest>("/admin/mptv-purchase-requests");

const status = (p: PurchaseRequest) => { const s = orderState(p); return <span className="inline-flex items-center gap-2">{s.at >= 0 && <StageDots at={s.at} of={4} />}<StatusBadge value={s.tone} label={s.label} /></span>; };
const spec = (key: string, title: string) => ({ key, title, columns: [["po", "Order", (p: PurchaseRequest) => p.po_number], ["pr", "Request", (p: PurchaseRequest) => p.pr_number], ["date", "Date", (p: PurchaseRequest) => formatDate(p.request_date)], ["supplier", "Supplier", (p: PurchaseRequest) => p.vendor_name ?? p.vendor], ["items", "Items", (p: PurchaseRequest) => p.item_summary], ["total", "Total", (p: PurchaseRequest) => p.estimated_total], ["status", "Status", (p: PurchaseRequest) => orderState(p).label]] as never });

const columns: Column<PurchaseRequest>[] = [
  { key: "number", label: "Order", sortKey: "po_number", render: (p) => <><span className="font-medium text-foreground">{p.po_number ?? p.pr_number}</span><small className="block text-xs text-muted-foreground">{p.item_count} item{p.item_count === 1 ? "" : "s"}</small></> },
  { key: "supplier", label: "Supplier", render: (p) => p.vendor_name ?? p.vendor ?? "Not chosen yet" },
  { key: "items", label: "Items", minor: true, render: (p) => <span className="line-clamp-1">{p.item_summary ?? "—"}</span> },
  { key: "date", label: "Date", sortKey: "request_date", render: (p) => formatDate(p.request_date) },
  { key: "needed", label: "Needed by", minor: true, render: (p) => formatDate(p.needed_by) },
  { key: "total", label: "Total", sortKey: "total", align: "right", render: (p) => inr(p.estimated_total) },
  { key: "status", label: "Stage", render: status },
];

/** Purchase orders: the requests waiting to be ordered, then the orders on their way. */
export default function PurchaseOrders() {
  const { canEdit } = useAuth();
  const list = useServerList((p) => (p.tab === "waiting" ? fetchWaiting : fetchOrders)(Object.fromEntries(Object.entries(p).filter(([k]) => k !== "tab"))), { defaultSort: "created", defaultDir: "desc", filterKeys: ["tab", "vendor_id", "status", "from", "to"], tabKeys: ["tab"], byService: false });
  return (
    <Screen code="SR-05" title="Purchase orders" description="A request becomes an order when it is confirmed. Then the goods are received and checked, and the supplier is paid."
      actions={<>{canEdit("purchase_orders") && <Button asChild><Link to="/inventory/purchases/new"><Plus className="h-4 w-4" /> New order</Link></Button>}<ListExport list={list} spec={spec("purchase-orders", "Purchase orders")} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Orders" value={list.filters.tab} onValueChange={(v) => list.setFilter("tab", v)} tabs={[{ value: "", label: "Orders" }, { value: "waiting", label: "Requests to order" }]} />
        <ListShell list={list} columns={columns} rowHref={(p) => `/inventory/purchases/${p.id}`} searchPlaceholder="Order, request, supplier's bill or note…" itemLabel="orders" empty={list.filters.tab === "waiting" ? "No request is waiting" : "No purchase orders yet"} rowLabel={(p) => p.po_number ?? p.pr_number}
          mainFilter={<RecordPicker kind="supplier" value={list.filters.vendor_id} clearLabel="All suppliers" create={false} aria-label="Supplier" onChange={(o) => list.setFilter("vendor_id", o?.value ?? "")} />}
          moreFilters={<>
            {list.filters.tab !== "waiting" && <NativeSelect aria-label="Stage" value={list.filters.status} placeholder="All stages" onChange={(v) => list.setFilter("status", v)} options={[{ value: "approved", label: "Ordered" }, { value: "partially_received", label: "Part received" }, { value: "purchased", label: "Received" }, { value: "rejected", label: "Cancelled" }]} />}
            <DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(from, to) => list.setFilters({ from, to })} />
          </>} />
      </TabbedList>
    </Screen>
  );
}

/** Purchase requests: what staff asked to buy. */
export function PurchaseRequests() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchRequests, { defaultSort: "created", defaultDir: "desc", filterKeys: ["status", "from", "to"], byService: false });
  return (
    <Screen code="SR-06" title="Purchase requests" description="Ask for goods here. Someone else confirms the request as an order."
      actions={<>{canEdit("purchase_requests") && <Button asChild><Link to="/purchase-requests/new"><Plus className="h-4 w-4" /> New request</Link></Button>}<ListExport list={list} spec={spec("purchase-requests", "Purchase requests")} /></>}>
      <ListShell list={list} columns={[{ ...columns[0], label: "Request", sortKey: "pr_number", render: (p) => <><span className="font-medium text-foreground">{p.pr_number}</span><small className="block text-xs text-muted-foreground">{p.po_number ?? `${p.item_count} item${p.item_count === 1 ? "" : "s"}`}</small></> }, { key: "by", label: "Asked by", render: (p) => p.requested_by_name ?? "Owner" }, ...columns.slice(2)]}
        rowHref={(p) => `/purchase-requests/${p.id}`} searchPlaceholder="Request, order or note…" itemLabel="requests" empty="No purchase requests yet" rowLabel={(p) => p.pr_number}
        mainFilter={<NativeSelect aria-label="Status" value={list.filters.status} placeholder="All stages" onChange={(v) => list.setFilter("status", v)} options={[{ value: "draft", label: "Draft" }, { value: "submitted", label: "Sent" }, { value: "approved", label: "Ordered" }, { value: "partially_received", label: "Part received" }, { value: "purchased", label: "Received" }, { value: "rejected", label: "Sent back" }]} />}
        moreFilters={<DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(from, to) => list.setFilters({ from, to })} />} />
    </Screen>
  );
}
