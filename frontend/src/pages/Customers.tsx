import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Building2, CircleDot, Layers, Pencil, Plus, Power, PowerOff, Search, Trash2,
  MapPin, Video,
} from "lucide-react";
import { toast } from "sonner";
import { RecordListPage } from "@/components/RecordListPage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { customerApi } from "@/lib/api/mptv/customers";
import { hubApi } from "@/lib/api/mptv/hubs";
import { dash, humanise, LINE_TYPE_LABELS } from "@/lib/mptv";
import type { Customer } from "@/types/mptv/customers";
import type { Hub } from "@/types/mptv/hubs";
import { useServerList } from "@/hooks/useServerList";
import { SortableHeader } from "@/components/SortableHeader";
import { PaginationBar } from "@/components/PaginationBar";
import { useAuth } from "@/contexts/AuthContext";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { FilterSelect } from "@/components/FilterSelect";
import { ListAvatar } from "@/components/ListAvatar";
import { StackedCell } from "@/components/StackedCell";
import { StatusPill } from "@/components/StatusPill";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { customerFacets } from "@/lib/api/mptv/customers";

/**
 * Customers (req.md §1) — MP TV Direct only.
 *
 * An operator's customers are the operator's list, not MP TV's. They are still
 * in the database, still carry tickets and machines, and are still reachable on
 * that operator's own record (§1.14, Operators → an operator → Customer list).
 * They are simply not part of this master, which is the list of people MP TV
 * serves and bills directly (§8.1).
 *
 * Paged and sorted on the server. The header used to read "N Direct · M active",
 * both counted from the fetched array; with a page of 25 that count would have
 * silently become "25". The status filter answers the same question honestly.
 */
export default function Customers() {
  const navigate = useNavigate();
  const { staffRole } = useAuth();
  // Export carries every customer's contact details out of the system, so it
  // stays with the roles that own the relationship rather than the ones that
  // only log against it.
  const canExportCustomers = staffRole === "admin" || staffRole === "l3_lead";

  const [hubs, setHubs]             = useState<Hub[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  /** Which row is mid-toggle, so its button cannot be pressed twice. */
  const [toggling, setToggling]     = useState<number | null>(null);
  const [areas, setAreas]           = useState<string[]>([]);
  const [types, setTypes]           = useState<string[]>([]);
  const [subTypes, setSubTypes]     = useState<string[]>([]);
  // One confirm for the page rather than one mounted inside every row's menu.
  const [deleteTarget, setDeleteTarget] = useState<Customer | null>(null);

  const list = useServerList<Customer>(customerApi.list, {
    defaultSort: "id",
    defaultDir: "desc",
    filterKeys: ["status", "hub_id", "customer_type", "customer_sub_type", "area"],
  });

  useEffect(() => {
    hubApi.list({ per_page: "all" }).then((res) => setHubs(res.data ?? [])).catch(() => undefined);
    // Area, type and sub type are free text, so the pickers offer what is on
    // file — a filter offering a value nobody is on reads as broken.
    customerFacets()
      .then((res) => {
        setAreas(res.data?.areas ?? []);
        setTypes(res.data?.types ?? []);
        setSubTypes(res.data?.sub_types ?? []);
      })
      .catch(() => undefined);
  }, []);

  const handleDelete = async (id: number) => {
    try {
      await customerApi.remove(id);
      toast.success("Customer deleted");
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    }
  };

  /*
   * Active and inactive are a state, not a deletion.
   *
   * Deleting used to BE deactivating — one button doing the milder thing under
   * the harsher name, with no way back short of editing the record. They are
   * now two controls: this one can be undone, the other cannot.
   */
  const setActive = async (c: Customer, active: boolean) => {
    /*
     * Finish draft tries to finish it, and only opens the form if it cannot.
     *
     * It used to navigate to the edit form every time, without asking. But a
     * draft is not necessarily incomplete — Save as Draft is also how somebody
     * parks a finished record they are not ready to publish — and for one of
     * those, "Finish draft" opened a form with nothing to fill in, where the
     * only thing left to do was press Save. That reads as the button not
     * working.
     *
     * The server already decides this properly: promoting a draft re-checks
     * every field the draft was allowed to skip and refuses with the missing
     * ones named. So the promotion is attempted, and its own refusal — which is
     * a better message than any guess made here — becomes the reason for
     * opening the form.
     *
     * Same as the operators list.
     */
    if (c.status === "draft") {
      setToggling(c.id);
      try {
        await customerApi.update(c.id, { status: "active" });
        toast.success(`${c.name} is now active`);
        list.reload();
      } catch (err) {
        toast.info(err instanceof Error ? err.message : "Finish this draft to make it active");
        navigate(`/customers/${c.id}/edit`);
      } finally {
        setToggling(null);
      }
      return;
    }
    setToggling(c.id);
    try {
      await customerApi.update(c.id, { status: active ? "active" : "inactive" });
      toast.success(active ? `${c.name} is active again` : `${c.name} is now inactive`);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the status");
    } finally {
      setToggling(null);
    }
  };

  /*
   * Both open a page. Editing used to open the dialog copy of the form over
   * this list, on the reading that a correction should not cost the filters —
   * but a customer is twenty-six fields across six sections, which is a record,
   * and the form's own note already said the list did not open it that way any
   * more. It did. The two halves of the same form behaved differently depending
   * on which button you pressed: the row menu's "Finish draft" went to the page
   * and "Edit" opened the box.
   */
  const openCreate = () => navigate("/customers/new");
  const openEdit   = (c: Customer) => navigate(`/customers/${c.id}/edit`);

  /** §1 — the customer master, in the words the list uses. */
  const EXPORT_COLUMNS: Array<ExportColumn<Customer>> = [
    { key: "customer_code", label: "Customer ID",  value: (c) => c.customer_code },
    { key: "code",          label: "Code",         value: (c) => c.code ?? "" },
    { key: "name",          label: "Name",         value: (c) => c.name },
    { key: "phone",         label: "Phone",        value: (c) => c.phone },
    { key: "email",         label: "Email",        value: (c) => c.email ?? "" },
    { key: "area",          label: "Area",         value: (c) => c.area ?? "" },
    { key: "hub_name",      label: "Hub",          value: (c) => c.hub_name ?? "" },
    { key: "customer_type", label: "Type",         value: (c) => c.customer_type ?? "" },
    { key: "line_type",     label: "Line type",    value: (c) => c.line_type ?? "" },
    { key: "is_cctv",       label: "CCTV",         value: (c) => (c.is_cctv ? "Yes" : "No"), offByDefault: true },
    { key: "connection",    label: "Connected on", value: (c) => c.connection_date ?? "" },
    { key: "status",        label: "Status",       value: (c) => c.status },
    { key: "address",       label: "Address",      value: (c) => c.address ?? "", offByDefault: true },
    { key: "lat",           label: "Latitude",     value: (c) => c.latitude ?? "", offByDefault: true },
    { key: "lng",           label: "Longitude",    value: (c) => c.longitude ?? "", offByDefault: true },
    /* The fields the Customers report offers and this list did not. The two
       were written separately and drifted, so the same question asked from
       the page and from Reports produced different spreadsheets. All of this
       is already on the row; nothing extra is fetched. */
    { key: "contact_person", label: "Contact person", value: (c) => c.contact_person ?? "", offByDefault: true },
    { key: "sub_type",      label: "Sub type",     value: (c) => c.customer_sub_type ?? "", offByDefault: true },
    { key: "city",          label: "City",         value: (c) => c.city ?? "", offByDefault: true },
    { key: "district",      label: "District",     value: (c) => c.district ?? "", offByDefault: true },
    { key: "state",         label: "State",        value: (c) => c.state ?? "", offByDefault: true },
    { key: "pincode",       label: "Pincode",      value: (c) => c.pincode ?? "", offByDefault: true },
    { key: "billing_cycle", label: "Billing cycle", value: (c) => c.billing_cycle ?? "", offByDefault: true },
    { key: "billing_day",   label: "Billing day",  value: (c) => String(c.billing_day ?? ""), offByDefault: true },
    { key: "billing_anchor", label: "Cycle from",  value: (c) => c.billing_anchor_date ?? "", offByDefault: true },
    { key: "recharge_amount", label: "Monthly amount", value: (c) => String(c.recharge_amount ?? 0), offByDefault: true },
    { key: "notes",         label: "Notes",        value: (c) => c.notes ?? "", offByDefault: true },
    { key: "updated_at",    label: "Last updated", value: (c) => c.updated_at ?? "", offByDefault: true },
  ];

  const total = list.pagination?.total ?? list.rows.length;

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Customers</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {total.toLocaleString("en-IN")} MP TV Direct customer{total === 1 ? "" : "s"}
            {list.isFiltered && " matching"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* The customer master is the most sensitive list MP TV holds — every
              name, phone and address. Reading it on screen is one thing; walking
              out with the file is another, so the export is the owner's and the
              L3 Lead's. The server scopes what each role can read in the first
              place; this only stops the rest being handed a download button for
              the rows they legitimately see. */}
          <Button onClick={openCreate}>
            <Plus className="h-4 w-4" /> Add Customer
          </Button>
          {canExportCustomers && <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More customer actions" />}
        </div>
      </div>

      <ExportDialog
        open={exportOpen} onOpenChange={setExportOpen}
        reportKey="list-customers"
        title="Customers"
        filename={`mptv-customers-${new Date().toISOString().slice(0, 10)}`}
        columns={EXPORT_COLUMNS}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={total}
        dateRange={{ label: "Added", value: (customer) => customer.created_at }}
      />
      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        {/* Same row of marks as Operators, so the two lists are read the same
            way: filters left, search right, each pill carrying its own icon. */}
        <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center gap-3">
          <FilterSelect
            icon={MapPin}
            allLabel="All hubs"
            value={list.filters.hub_id}
            onChange={(v) => list.setFilter("hub_id", v)}
            options={hubs.map((h) => ({ value: String(h.id), label: h.name }))}
          />
          <FilterSelect
            icon={CircleDot}
            allLabel="All statuses"
            value={list.filters.status}
            onChange={(v) => list.setFilter("status", v)}
            options={[
              { value: "active", label: "Active" },
              { value: "inactive", label: "Inactive" },
              { value: "draft", label: "Draft" },
            ]}
          />
          <FilterSelect
            icon={Layers}
            allLabel="All types"
            value={list.filters.customer_type}
            onChange={(v) => list.setFilter("customer_type", v)}
            options={types.map((t) => ({ value: t, label: t }))}
          />
          <FilterSelect
            icon={Layers}
            allLabel="All sub types"
            value={list.filters.customer_sub_type}
            onChange={(v) => list.setFilter("customer_sub_type", v)}
            options={subTypes.map((t) => ({ value: t, label: t }))}
          />
          <FilterSelect
            icon={Building2}
            allLabel="All areas"
            value={list.filters.area}
            onChange={(v) => list.setFilter("area", v)}
            options={areas.map((a) => ({ value: a, label: a }))}
          />
          <div className="relative ml-auto w-full min-w-[16rem] sm:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              className="h-10 pl-9"
              placeholder="Search name, code, phone…"
              value={list.search}
              onChange={(e) => list.setSearch(e.target.value)}
            />
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {/* Paired the same way as Operators: the code sits under the name,
                    the sub type under the type, the TCCL code under the area. Ten
                    columns became seven without losing a value. */}
                <SortableHeader label="Customer" sortKey="name"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                {/* The code the office allocates and quotes on the phone. It
                    was rendered as the small grey line UNDER Location, which is
                    where an area's name belongs — so the one identifier people
                    actually read a customer out by was the least findable thing
                    on the row, filed under a heading it has nothing to do with. */}
                <SortableHeader label="Code" />
                <SortableHeader label="Type"     sortKey="type"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Line" />
                <SortableHeader label="Location" sortKey="area"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Hub"      sortKey="hub"    activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Phone"    sortKey="phone"  activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Status"   sortKey="status" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Actions" align="right" className="w-20" />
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
                <EmptyTableRow colSpan={9} message="No MP TV Direct customers found" />
              )}
              {!list.loading && list.rows.map((c) => (
                <tr
                  key={c.id}
                  className={ROW_OPEN_CLASS}
                  {...rowOpenProps(() => navigate(`/customers/${c.id}`))}
                >
                  <td className="py-3 px-4">
                    <div data-list-cell="">
                      <ListAvatar name={c.name} id={c.id} />
                      <p>
                        <strong>
                          <span className="inline-flex items-center gap-1.5">
                            {c.name}
                            {c.is_cctv && <Video className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="CCTV line" />}
                          </span>
                        </strong>
                        {/* The generated id only when the office has not coded this customer yet. */}
                        <small>{(c.code ?? "").trim() ? null : c.customer_code}</small>
                      </p>
                    </div>
                  </td>
                  {/* Its own column, in monospace-ish tabular figures: a code is
                      read character by character off a screen or a phone call,
                      not skimmed like a name. */}
                  <td className="py-3 px-4">
                    {c.code?.trim()
                      ? <span className="font-medium tabular-nums text-card-foreground">{c.code}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="py-3 px-4">
                    <StackedCell primary={dash(c.customer_type)} secondary={c.customer_sub_type} />
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">
                    {c.line_type ? LINE_TYPE_LABELS[c.line_type] ?? humanise(c.line_type) : "—"}
                  </td>
                  <td className="py-3 px-4">
                    <StackedCell primary={dash(c.area)} secondary={null} />
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">{dash(c.hub_name)}</td>
                  <td className="py-3 px-4 text-card-foreground">{dash(c.phone)}</td>
                  <td className="py-3 px-4"><StatusPill status={c.status} /></td>
                  <td className="py-3 px-4">
                    <RowActionsMenu ariaLabel={`Actions for ${c.name}`}>
                      <DropdownMenuItem onClick={() => openEdit(c)}>
                        <Pencil className="h-4 w-4" /> Edit
                      </DropdownMenuItem>
                      {/* The reversible act, and it says which way it goes. */}
                      <DropdownMenuItem
                        disabled={toggling === c.id}
                        onClick={() => void setActive(c, c.status !== "active")}
                      >
                        {c.status === "active"
                          ? <PowerOff className="h-4 w-4" />
                          : <Power className="h-4 w-4" />}
                        {c.status === "draft"
                          ? "Finish draft"
                          : c.status === "active" ? "Make inactive" : "Make active"}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onClick={() => setDeleteTarget(c)}
                      >
                        <Trash2 className="h-4 w-4" /> Delete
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
              itemLabel="customers"
            />
          </div>
        )}
      </div>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the customer for good and cannot be undone. A customer
              with tickets, recharges or machines on record cannot be deleted —
              make them inactive instead, which keeps the history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault();
                if (deleteTarget) void handleDelete(deleteTarget.id);
                setDeleteTarget(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </RecordListPage>
  );
}
