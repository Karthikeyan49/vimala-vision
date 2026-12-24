import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Loader2, Plus, Search, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { publishDataChange, useDataRefresh } from "@/lib/dataRefresh";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { purchaseRequestApi } from "@/lib/api/mptv/purchases";
import { dash, formatDate, humanise, inr } from "@/lib/mptv";
import { purchaseStatusClass, purchaseStatusLabel } from "@/lib/purchaseStage";
import { cn } from "@/lib/utils";
import { useServerList } from "@/hooks/useServerList";
import { SortableHeader } from "@/components/SortableHeader";
import { PaginationBar } from "@/components/PaginationBar";
import type { PurchaseRequest } from "@/types/mptv/purchases";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Purchase Requests (req.md §6.8, split by migration 207).
 * Flow: Purchase Request → confirmed as a Purchase Order → received → Inventory.
 *
 * This list is the REQUESTER's side: raise, submit, withdraw, reopen. Confirming
 * (and sending back) belongs to Purchase Orders, under its own grant, so whoever
 * raises a request is not also the one who turns it into an order. A request
 * that has been confirmed stays here showing its PO number, so the requester
 * can follow it through.
 */
const NEXT_STATUS: Record<string, Array<{ value: string; label: string }>> = {
  draft:     [{ value: "submitted", label: "Submit" }],
  submitted: [{ value: "draft", label: "Withdraw" }],
  rejected:  [{ value: "draft", label: "Reopen as draft" }],
};

export default function PurchaseRequests() {
  const navigate = useNavigate();
  const [busyId, setBusyId]     = useState<number | null>(null);

  const list = useServerList<PurchaseRequest>(purchaseRequestApi.list, {
    defaultSort: "id",
    defaultDir: "desc",
    filterKeys: ["status"],
  });

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<PurchaseRequest>> = [
    { key: "pr", label: "PR No.", value: (r) => r.pr_number },
    { key: "po", label: "PO No.", value: (r) => r.po_number ?? "" },
    { key: "date", label: "Date", value: (r) => r.request_date },
    { key: "needed_by", label: "Needed by", value: (r) => r.needed_by ?? "", offByDefault: true },
    { key: "items", label: "Items", value: (r) => Number(r.item_count ?? 0) },
    { key: "total", label: "Total", value: (r) => Number(r.estimated_total ?? 0) },
    { key: "status", label: "Status", value: (r) => purchaseStatusLabel(r) },
    /* The fields the matching report offers and this list did not. Already
       on the row; nothing extra is fetched to write them out. */
    { key: "requested_by", label: "Requested by", value: (r) => r.requested_by_name ?? "", offByDefault: true },
    { key: "vendor",   label: "Supplier",    value: (r) => r.vendor_name ?? r.vendor ?? "", offByDefault: true },
    { key: "taxable",  label: "Taxable",   value: (r) => String(r.taxable_total ?? 0), offByDefault: true },
    { key: "tax",      label: "Tax",       value: (r) => String(r.tax_total ?? 0), offByDefault: true },
    { key: "notes",    label: "Notes",     value: (r) => r.notes ?? "", offByDefault: true },
    { key: "created_at", label: "Logged",  value: (r) => r.created_at ?? "", offByDefault: true },
  ];

  const load = () => list.reload();
  useDataRefresh(["purchases", "inventory", "stock", "payables", "ledger"], load);

  const advance = async (pr: PurchaseRequest, status: string) => {
    setBusyId(pr.id);
    try {
      const res = await purchaseRequestApi.setStatus(pr.id, status);
      toast.success(res.message ?? `Marked ${humanise(status)}`);
      publishDataChange("purchases", "inventory", "stock", "payables", "ledger");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the status");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (id: number) => {
    try {
      await purchaseRequestApi.remove(id);
      toast.success("Purchase request deleted");
      publishDataChange("purchases", "inventory", "stock", "payables", "ledger");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    }
  };

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Purchase Requests</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Purchase Request → Purchased → Inventory → Sales Order → Sales
          </p>
        </div>
        {/* A page, not a dialog: a purchase is a table of line items, and it
            needs room for Add New Item. */}
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/purchase-requests/new")}>
            <Plus className="h-4 w-4" /> New Request
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More purchase request actions" />
        </div>
      </div>

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-card-foreground">All Requests</h2>
          <div className="flex items-center gap-3">
            <Select value={list.filters.status || "all"} onValueChange={(v) => list.setFilter("status", v)}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="submitted">Waiting for confirmation</SelectItem>
                <SelectItem value="rejected">Sent back</SelectItem>
                <SelectItem value="approved">Confirmed as PO</SelectItem>
                <SelectItem value="partially_received">Part received</SelectItem>
                <SelectItem value="purchased">Received</SelectItem>
              </SelectContent>
            </Select>
            <div className="relative w-56">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9" placeholder="PR, PO number or notes…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <SortableHeader label="PR No."           sortKey="pr_number"     activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="PO No." />
                <SortableHeader label="Date"             sortKey="request_date"  activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Items" />
                <SortableHeader label="Total"            sortKey="total"         activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Status"           sortKey="status"        activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Next step" />
                <th className="py-3 px-4 w-16"></th>
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 8 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))}
              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow colSpan={8} message="No purchase requests found" />
              )}
              {!list.loading && list.rows.map((pr) => {
                const nextOptions = NEXT_STATUS[pr.status] ?? [];
                return (
                  <tr key={pr.id} className={ROW_OPEN_CLASS}
                      {...rowOpenProps(() => navigate(`/purchase-requests/${pr.id}`))}>
                    {/* The number used to open the edit form. It now opens the
                        record, which is what clicking an identifier means
                        everywhere else in the app; editing is still one click
                        away from there. */}
                    <td className="py-3 px-4 font-medium text-card-foreground">{pr.pr_number}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(pr.po_number)}</td>
                    <td className="py-3 px-4 text-muted-foreground">
                      {formatDate(pr.request_date)}
                      {pr.needed_by && <p className="text-xs">needed by {formatDate(pr.needed_by)}</p>}
                    </td>
                    <td className="py-3 px-4 text-card-foreground">{pr.item_count}</td>
                    {/* Computed server-side from the lines — never a stored
                        column. Tax included, so it matches the bill total. */}
                    <td className="py-3 px-4 text-card-foreground">{inr(pr.estimated_total)}</td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border", purchaseStatusClass(pr))}>
                        {purchaseStatusLabel(pr)}
                      </Badge>
                      {pr.status === "rejected" && pr.review_note && (
                        <p className="mt-1 max-w-[14rem] truncate text-xs text-muted-foreground" title={pr.review_note}>
                          {pr.review_note}
                        </p>
                      )}
                    </td>
                    {/* Advancing the status is not "open the record". */}
                    <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {nextOptions.length === 0 && (
                          <span className="text-xs text-muted-foreground">
                            {pr.status === "submitted" ? "With the purchasing desk" : pr.po_number ? "Purchasing has it" : "Final"}
                          </span>
                        )}
                        {nextOptions.map((opt) => (
                          <Button
                            key={opt.value}
                            size="sm"
                            variant={opt.value === "draft" ? "outline" : "default"}
                            disabled={busyId === pr.id}
                            onClick={() => advance(pr, opt.value)}
                          >
                            {busyId === pr.id
                              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              : opt.value === "draft"
                                ? <Undo2 className="h-3.5 w-3.5" />
                                : <ArrowRight className="h-3.5 w-3.5" />}
                            {opt.label}
                          </Button>
                        ))}
                      </div>
                    </td>
                    <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                      {["draft", "rejected"].includes(pr.status) && !pr.po_number && (
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button variant="ghost" size="icon">
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Delete {pr.pr_number}?</AlertDialogTitle>
                              <AlertDialogDescription>
                                Only a draft or sent-back request can be deleted. This cannot be undone.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction onClick={() => remove(pr.id)}>Delete</AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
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
              itemLabel="requests"
            />
          </div>
        )}
      </div>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-purchase-requests"
        title="Purchase requests"
        filename={`mptv-purchase-requests-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
        dateRange={{ label: "Request date", value: (r) => r.request_date }}
      />
    </RecordListPage>
  );
}
