import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ClipboardCheck, PackageCheck, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { useDataRefresh } from "@/lib/dataRefresh";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { TabStatusBar } from "@/components/TabStatusBar";
import { purchaseOrderApi } from "@/lib/api/mptv/purchases";
import { dash, formatDate, inr } from "@/lib/mptv";
import { purchaseStatusClass, purchaseStatusLabel } from "@/lib/purchaseStage";
import { cn } from "@/lib/utils";
import { useServerList } from "@/hooks/useServerList";
import { SortableHeader } from "@/components/SortableHeader";
import { PaginationBar } from "@/components/PaginationBar";
import type { PurchaseRequest, PurchaseRequestDetail } from "@/types/mptv/purchases";
import { ReceiveStockDialog } from "@/components/ReceiveStockDialog";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Purchase Orders (migration 207) — the purchasing desk's side of a purchase.
 *
 * Anybody with the Purchase Requests grant raises a request; the people here
 * review it, fix what needs fixing (vendor, rates, quantities, terms), confirm
 * it into a PO and send it to the vendor. "To confirm" is that queue; "Orders"
 * is everything that has a PO number, including the ones placed directly.
 */
type Tab = "to_confirm" | "orders";

export default function PurchaseOrders() {
  const navigate = useNavigate();
  const [receiving, setReceiving] = useState<PurchaseRequestDetail | null>(null);
  const [loadingReceive, setLoadingReceive] = useState(false);
  const [waiting, setWaiting] = useState<number | undefined>(undefined);

  const list = useServerList<PurchaseRequest>(purchaseOrderApi.list, {
    defaultSort: "id",
    defaultDir: "desc",
    filterKeys: ["queue", "status"],
  });
  const tab: Tab = list.filters.queue === "to_confirm" ? "to_confirm" : "orders";

  /** The count on the "To confirm" tab, whichever tab is showing. */
  const loadWaiting = useCallback(async () => {
    try {
      const res = await purchaseOrderApi.list({ queue: "to_confirm", per_page: "1" });
      setWaiting(res.pagination?.total ?? res.data.length);
    } catch {
      setWaiting(undefined);
    }
  }, []);
  useEffect(() => { void loadWaiting(); }, [loadWaiting]);

  const load = () => { list.reload(); void loadWaiting(); };
  useDataRefresh(["purchases", "inventory", "stock", "payables", "ledger"], load);

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<PurchaseRequest>> = [
    { key: "po", label: "PO No.", value: (r) => r.po_number ?? "" },
    { key: "pr", label: "Request No.", value: (r) => (r.origin === "order" ? "" : r.pr_number) },
    { key: "date", label: "Date", value: (r) => r.confirmed_at?.slice(0, 10) ?? r.request_date },
    { key: "vendor", label: "Supplier", value: (r) => r.vendor_name ?? r.vendor ?? "" },
    { key: "items", label: "Items", value: (r) => r.item_summary ?? String(r.item_count ?? 0) },
    { key: "total", label: "Total", value: (r) => Number(r.estimated_total ?? 0) },
    { key: "status", label: "Status", value: (r) => purchaseStatusLabel(r) },
    { key: "supplier_bill", label: "Supplier bill", value: (r) => r.bill_no ?? "", offByDefault: true },
    { key: "requested_by", label: "Requested by", value: (r) => r.requested_by_name ?? "", offByDefault: true },
    { key: "confirmed_by", label: "Confirmed by", value: (r) => r.confirmed_by_name ?? "", offByDefault: true },
    { key: "sent_at", label: "Sent to vendor", value: (r) => r.sent_at ?? "", offByDefault: true },
    { key: "needed_by", label: "Needed by", value: (r) => r.needed_by ?? "", offByDefault: true },
  ];

  /** The list row carries no item lines, so fetch the order before receiving. */
  const openReceive = async (id: number) => {
    setLoadingReceive(true);
    try {
      const res = await purchaseOrderApi.get(id);
      setReceiving(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open the order");
    } finally {
      setLoadingReceive(false);
    }
  };

  const switchTab = (next: Tab) => {
    list.setFilters({ status: "all", queue: next === "to_confirm" ? "to_confirm" : "all" });
  };

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Purchase Orders</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Purchase request → confirmed here as a PO → sent to the vendor → goods received
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/inventory/purchases/new")}>
            <Plus className="h-4 w-4" /> New Purchase Order
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More purchase order actions" />
        </div>
      </div>

      <ReceiveStockDialog
        pr={receiving}
        open={!!receiving}
        onOpenChange={(v) => { if (!v) setReceiving(null); }}
        onReceived={load}
      />

      <TabStatusBar<Tab>
        tabs={[
          { value: "to_confirm", label: "To confirm", count: waiting },
          { value: "orders", label: "Orders" },
        ]}
        active={tab}
        onSelect={switchTab}
      />

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-card-foreground">
            {tab === "to_confirm" ? "Requests waiting for confirmation" : "Purchase orders"}
          </h2>
          <div className="flex items-center gap-3">
            {tab === "orders" && (
              <Select value={list.filters.status || "all"} onValueChange={(v) => list.setFilter("status", v)}>
                <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  <SelectItem value="approved">Confirmed / sent</SelectItem>
                  <SelectItem value="partially_received">Part received</SelectItem>
                  <SelectItem value="purchased">Received</SelectItem>
                  <SelectItem value="rejected">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            )}
            <div className="relative w-56">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9" placeholder="PO, request, supplier bill…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {tab === "orders"
                  ? <SortableHeader label="PO No." sortKey="po_number" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  : <SortableHeader label="Request No." sortKey="pr_number" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />}
                <SortableHeader label={tab === "orders" ? "Raised as" : "Requested by"} />
                <SortableHeader label="Supplier" />
                <SortableHeader label="Items" />
                <SortableHeader label="Total" sortKey="total" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label={tab === "orders" ? "Status" : "Needed by"} />
                <SortableHeader label="Next step" />
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 7 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))}
              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow colSpan={7} message={tab === "to_confirm"
                  ? "No request is waiting — everything submitted has been confirmed or sent back."
                  : "No purchase orders yet"} />
              )}
              {!list.loading && list.rows.map((pr) => {
                const receivable = pr.status === "approved" || pr.status === "partially_received";
                return (
                  <tr key={pr.id} className={ROW_OPEN_CLASS}
                      {...rowOpenProps(() => navigate(`/inventory/purchases/${pr.id}`))}>
                    <td className="py-3 px-4">
                      <p className="font-medium text-card-foreground">{tab === "orders" ? dash(pr.po_number) : pr.pr_number}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatDate(tab === "orders" ? (pr.confirmed_at ?? pr.request_date) : pr.request_date)}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-muted-foreground">
                      {tab === "orders"
                        ? (pr.origin === "order" ? "Direct order" : `${pr.pr_number} · ${dash(pr.requested_by_name)}`)
                        : dash(pr.requested_by_name)}
                    </td>
                    <td className="py-3 px-4 text-card-foreground">{dash(pr.vendor_name ?? pr.vendor)}</td>
                    <td className="py-3 px-4 max-w-[16rem]">
                      <p className="truncate text-card-foreground" title={pr.item_summary ?? undefined}>
                        {pr.item_summary ?? `${pr.item_count} item(s)`}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-card-foreground tabular-nums">{inr(pr.estimated_total)}</td>
                    <td className="py-3 px-4">
                      {tab === "orders" ? (
                        <Badge className={cn("border", purchaseStatusClass(pr))}>{purchaseStatusLabel(pr)}</Badge>
                      ) : (
                        <span className="text-muted-foreground">{pr.needed_by ? formatDate(pr.needed_by) : "—"}</span>
                      )}
                    </td>
                    {/* Acting on the order is not "open the record". */}
                    <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                      {tab === "to_confirm" && pr.raised_by_me ? (
                        <span className="text-xs text-muted-foreground">Raised by you — somebody else confirms</span>
                      ) : tab === "to_confirm" ? (
                        <Button size="sm" onClick={() => navigate(`/inventory/purchases/${pr.id}/confirm`)}>
                          <ClipboardCheck className="h-4 w-4" /> Review &amp; confirm
                        </Button>
                      ) : receivable ? (
                        <Button size="sm" disabled={loadingReceive} onClick={() => openReceive(pr.id)}>
                          <PackageCheck className="h-4 w-4" /> Receive goods
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">Final</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableX>

        {list.pagination && list.pagination.total_pages > 0 && (
          <div className="px-4 pb-4">
            <PaginationBar
              page={list.pagination.page}
              totalPages={list.pagination.total_pages}
              total={list.pagination.total}
              onPage={list.setPage}
              perPage={list.perPage}
              onPerPage={list.setPerPage}
              loading={list.loading}
              itemLabel={tab === "orders" ? "orders" : "requests"}
            />
          </div>
        )}
      </div>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-purchase-orders"
        title="Purchase orders"
        filename={`mptv-purchase-orders-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
        dateRange={{ label: "Order date", value: (r) => r.confirmed_at?.slice(0, 10) ?? r.request_date }}
      />
    </RecordListPage>
  );
}
