import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Building2, IndianRupee, Loader2, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ListAvatar } from "@/components/ListAvatar";
import { RecordListPage } from "@/components/RecordListPage";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { StatCard } from "@/components/StatCard";
import { PaginationBar } from "@/components/PaginationBar";
import { SortableHeader } from "@/components/SortableHeader";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useServerList } from "@/hooks/useServerList";
import { vendorApi } from "@/lib/api/mptv/vendors";
import { dash, formatDate, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import type { Vendor } from "@/types/mptv/vendors";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Vendors — who the business buys from, and what is still owed to them. Migration 156.
 *
 * The supplier used to be free text on the purchase request, which is why
 * "Sun Cables" and "SUN CABLES " were two suppliers and nobody could be asked
 * what had been bought from either, or what was still owed.
 *
 * THE SIGN IS THE MEANING, exactly as on Customer dues:
 *   positive  the business still owes the vendor
 *   negative  the vendor is in credit with the business — usually an overpayment
 *
 * Every balance is summed from the ledger on read. Nothing is stored, so a
 * corrected line corrects the total and the two cannot drift apart.
 *
 * Both create and edit use the dialog rather than a page. A vendor is fourteen
 * fields in one section — small enough that a page would be more travel than
 * the edit is worth — and the same dialog is what a purchase opens inline when
 * a bill arrives from somebody new.
 */
export default function Vendors() {
  const navigate = useNavigate();

  const fetchVendors = useCallback((params: Record<string, string>) => vendorApi.list(params), []);
  const list = useServerList<Vendor>(fetchVendors, {
    // Newest first by code, like every other register (checklist 4.3).
    defaultSort: "code",
    defaultDir: "desc",
    filterKeys: ["status"],
  });

  const [exportOpen, setExportOpen] = useState(false);
  const [deleting, setDeleting]     = useState<Vendor | null>(null);
  const [removing, setRemoving]     = useState(false);

  /**
   * Delete a vendor, once the confirm has been answered.
   *
   * The server refuses one that has purchases or ledger lines against it and
   * says how many and what to do instead, so its refusal is passed straight to
   * the toast rather than replaced with a guess made here.
   */
  const remove = async () => {
    if (!deleting) return;
    setRemoving(true);
    try {
      await vendorApi.remove(deleting.id);
      toast.success(`${deleting.name} deleted`);
      setDeleting(null);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setRemoving(false);
    }
  };
  const exportColumns: Array<ExportColumn<Vendor>> = [
    { key: "code", label: "Code", value: (r) => r.vendor_code },
    { key: "vendor", label: "Supplier", value: (r) => r.name },
    { key: "contact", label: "Contact person", value: (r) => r.contact_person, offByDefault: true },
    { key: "phone", label: "Phone", value: (r) => r.phone, offByDefault: true },
    { key: "gstin", label: "GSTIN", value: (r) => r.gstin, offByDefault: true },
    { key: "city", label: "City", value: (r) => r.city },
    { key: "purchases", label: "Purchases", value: (r) => Number(r.purchase_total ?? 0) },
    { key: "balance", label: "Balance", value: (r) => Number(r.balance ?? 0) },
    { key: "status", label: "Status", value: (r) => r.status },
    /* The fields the matching report offers and this list did not. The two
       were written separately and drifted, so the same question asked from
       the page and from Reports gave different spreadsheets. Already on
       the row; nothing extra is fetched. */
    { key: "email",    label: "Email",    value: (r) => r.email ?? "", offByDefault: true },
    { key: "address",  label: "Address",  value: (r) => r.address ?? "", offByDefault: true },
    { key: "state",    label: "State",    value: (r) => r.state ?? "", offByDefault: true },
    { key: "pincode",  label: "Pincode",  value: (r) => r.pincode ?? "", offByDefault: true },
    { key: "terms",    label: "Payment terms", value: (r) => r.payment_terms ?? "", offByDefault: true },
    { key: "credit",   label: "Credit limit", value: (r) => String(r.credit_limit ?? 0), offByDefault: true },
    { key: "notes",    label: "Notes",    value: (r) => r.notes ?? "", offByDefault: true },
    { key: "created_at", label: "Added",  value: (r) => r.created_at ?? "", offByDefault: true },
  ];

  const owed   = list.rows.filter((v) => v.balance > 0).reduce((s, v) => s + v.balance, 0);
  const bought = list.rows.reduce((s, v) => s + v.purchase_total, 0);

  return (
    <RecordListPage>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Suppliers</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Who we buy from, what has been bought, and what is still owed.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/vendors/new")}>
            <Plus className="h-4 w-4" /> New supplier
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More supplier actions" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <StatCard title="Suppliers" value={String(list.pagination?.total ?? list.rows.length)}
                  subtitle="on the list" icon={Building2} />
        <StatCard title="Owed to suppliers" value={inr(owed)}
                  subtitle="bills not yet settled" icon={IndianRupee}
                  subtitleColor={owed > 0 ? "primary" : "muted"} />
      </div>


      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <div>
            <h2 className="text-base font-semibold text-card-foreground">All suppliers</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {inr(bought)} bought from the vendors on this page
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 w-full sm:w-64" placeholder="Name, code, phone or GSTIN…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
            <Select value={list.filters.status || "all"}
                    onValueChange={(v) => list.setFilter("status", v)}>
              <SelectTrigger className="w-full sm:w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <SortableHeader label="Code"   sortKey="code"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Supplier" sortKey="name"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Contact</th>
                <SortableHeader label="City"   sortKey="city"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">GSTIN</th>
                <SortableHeader label="Purchases" sortKey="purchases" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Balance"   sortKey="balance"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Status" sortKey="status" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Actions" align="right" className="w-44" />
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 9 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))}

              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow colSpan={9} message="No suppliers yet" />
              )}

              {!list.loading && list.rows.map((v) => (
                <tr key={v.id} className={ROW_OPEN_CLASS}
                    {...rowOpenProps(() => navigate(`/vendors/${v.id}`))}>
                  <td className="py-3 px-4 font-medium text-card-foreground">{v.vendor_code}</td>
                  <td className="py-3 px-4 text-card-foreground">
                    <div data-list-cell="">
                      <ListAvatar name={v.name} id={v.id} />
                      <p>
                        <strong>{v.name}</strong>
                        {v.last_purchase_on && <small>last bought {formatDate(v.last_purchase_on)}</small>}
                      </p>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">
                    <div data-list-cell="quiet">
                      <p>
                        <strong>{dash(v.contact_person)}</strong>
                        {v.phone && <small>{v.phone}</small>}
                      </p>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">{dash(v.city)}</td>
                  <td className="py-3 px-4 text-xs text-muted-foreground">{dash(v.gstin)}</td>
                  <td className="py-3 px-4 text-card-foreground tabular-nums">
                    {inr(v.purchase_total)}
                    <span className="block text-xs text-muted-foreground">
                      {v.purchase_count} bill{v.purchase_count === 1 ? "" : "s"}
                    </span>
                  </td>
                  {/* The sign carries the meaning, so it is spelled out rather
                      than left as a minus sign somebody reads past. */}
                  <td className={cn(
                    "py-3 px-4 tabular-nums font-medium",
                    v.balance > 0 && "text-warning",
                    v.balance < 0 && "text-success",
                    v.balance === 0 && "text-muted-foreground",
                  )}>
                    {v.balance === 0 ? "—" : inr(Math.abs(v.balance))}
                    {v.balance !== 0 && (
                      <span className="block text-xs font-normal">
                        {v.balance > 0 ? "we owe" : "in credit"}
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border capitalize", statusClass(v.status))}>{v.status}</Badge>
                  </td>
                  {/* The row's own actions, in the shape Operators and Customers
                      already use. The row itself opens the vendor, so the menu
                      stops the click — reaching for Edit and landing on the
                      detail page is the bug RowActionsMenu exists to prevent. */}
                  <td className="py-3 px-4">
                    <RowActionsMenu ariaLabel={`Actions for ${v.name}`}>
                      <DropdownMenuItem onClick={() => navigate(`/vendors/${v.id}/edit`)}>
                        <Pencil className="h-4 w-4" /> Edit supplier
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onClick={() => setDeleting(v)}
                      >
                        <Trash2 className="h-4 w-4" /> Delete vendor
                      </DropdownMenuItem>
                    </RowActionsMenu>
                  </td>
                </tr>
              ))}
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
              itemLabel="vendors"
            />
          </div>
        )}
      </div>

      {/* Written out rather than reusing <ConfirmDeleteDialog>: the delete is a
          server round trip that can be refused, so the dialog has to stay open
          and busy until it answers, which that component does not do. */}
      <AlertDialog open={deleting !== null}
                   onOpenChange={(open) => { if (!open && !removing) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              A vendor with purchases or ledger entries against it cannot be deleted —
              set it to inactive instead, and its history stays readable. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={removing}
              /* preventDefault keeps Radix from closing the dialog on the click:
                 it closes when the server has answered, not before. */
              onClick={(e) => { e.preventDefault(); void remove(); }}
            >
              {removing ? <><Loader2 className="h-4 w-4 animate-spin" /> Deleting…</> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-vendors"
        title="Suppliers"
        filename={`vendors-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
      />
    </RecordListPage>
  );
}
