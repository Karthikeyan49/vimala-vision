import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight, Cable, CircleDot, MapPin, Pencil, Plus, Power, Search, Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { RecordListPage } from "@/components/RecordListPage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { hubApi } from "@/lib/api/mptv/hubs";
import { trunkLinkApi, trunkLinkFacets } from "@/lib/api/mptv/trunkLinks";
import { publishDataChange } from "@/lib/dataRefresh";
import { dash } from "@/lib/mptv";
import type { Hub } from "@/types/mptv/hubs";
import type { TrunkLink } from "@/types/mptv/trunkLinks";
import { useServerList } from "@/hooks/useServerList";
import { SortableHeader } from "@/components/SortableHeader";
import { PaginationBar } from "@/components/PaginationBar";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { FilterSelect } from "@/components/FilterSelect";
import { StackedCell } from "@/components/StackedCell";
import { StatusPill } from "@/components/StatusPill";
import { RowActionsMenu } from "@/components/RowActionsMenu";

/**
 * Trunk Links — the named fibre runs between hubs.
 *
 * A backbone fault is a fault on a stretch of fibre, and that stretch is always
 * the same handful of runs: Nemili to Senthamangalam, Arakkonam to Tiruttani.
 * Naming the pair once means raising a fault is choosing one name instead of
 * two hubs, and — because a link is now a row — it becomes possible to ask how
 * often a given trunk has failed. The fault count on each row is that question,
 * answered; clicking the row is the follow-up.
 *
 * Built on the same shape as Operators and Customers: server paging, icon
 * filter pills, stacked cells, a coloured status pill and one row menu. It was
 * a client-side list with a dialog form, which read as a different application
 * from the two pages either side of it in the same module.
 */
export default function TrunkLinks() {
  const navigate = useNavigate();
  const [hubs, setHubs]             = useState<Hub[]>([]);
  const [fibreTypes, setFibreTypes] = useState<string[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  // One dialog for the page rather than one per row: a confirm rendered inside
  // every row's menu is 25 mounted dialogs on a 25-row page.
  const [deleteTarget, setDeleteTarget] = useState<TrunkLink | null>(null);

  const list = useServerList<TrunkLink>(trunkLinkApi.list, {
    // Newest first by code, like every other register (checklist 4.3).
    defaultSort: "code",
    defaultDir: "desc",
    filterKeys: ["status", "hub_id", "fibre_type"],
  });

  useEffect(() => {
    // The hub filter needs every hub, not a page of them.
    hubApi.list({ per_page: "all" }).then((res) => setHubs(res.data ?? [])).catch(() => undefined);
    // Fibre type is typed by hand, so the picker offers what is on file.
    trunkLinkFacets()
      .then((res) => setFibreTypes(res.data?.fibre_types ?? []))
      .catch(() => undefined);
  }, []);

  const handleDelete = async (link: TrunkLink) => {
    try {
      await trunkLinkApi.remove(link.id);
      toast.success("Trunk link deleted");
      list.reload();
    } catch (err) {
      // The server refuses when tickets name it, and says to retire it instead.
      toast.error(err instanceof Error ? err.message : "Could not delete the trunk link");
    }
  };

  /**
   * Retire a run, or put it back, without opening the form.
   *
   * This is the answer to a trunk that cannot be deleted because faults name
   * it: inactive stops it being offered on new tickets while leaving every past
   * fault still saying what it was about.
   */
  const toggleStatus = async (link: TrunkLink) => {
    const next = link.status === "active" ? "inactive" : "active";
    try {
      await trunkLinkApi.update(link.id, { status: next });
      toast.success(`${link.name} is now ${next}`);
      // The ticket form reads this list for its picker.
      publishDataChange("trunk_links", "tickets");
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change status");
    }
  };

  const EXPORT_COLUMNS: Array<ExportColumn<TrunkLink>> = [
    { key: "link_code",    label: "Code",        value: (l) => l.link_code },
    { key: "name",         label: "Trunk link",  value: (l) => l.name },
    { key: "from_hub",     label: "From hub",    value: (l) => l.from_hub_name ?? "" },
    { key: "to_hub",       label: "To hub",      value: (l) => l.to_hub_name ?? "" },
    { key: "fibre_type",   label: "Fibre",       value: (l) => l.fibre_type ?? "" },
    { key: "length_km",    label: "Length (km)", value: (l) => l.length_km ?? "" },
    { key: "ticket_count", label: "Faults",      value: (l) => Number(l.ticket_count ?? 0) },
    { key: "status",       label: "Status",      value: (l) => l.status },
    { key: "from_hub_code", label: "From hub code", value: (l) => l.from_hub_code ?? "", offByDefault: true },
    { key: "to_hub_code",   label: "To hub code",   value: (l) => l.to_hub_code ?? "", offByDefault: true },
    { key: "notes",        label: "Notes",       value: (l) => l.notes ?? "", offByDefault: true },
    { key: "created_at",   label: "Added",       value: (l) => l.created_at ?? "", offByDefault: true },
    /* The three the Trunk links report offered and this list did not — the
       areas at either end and the district the run is filed under. Newly on
       the row; see the two hub joins the list was already making. */
    { key: "from_area",    label: "From area",   value: (l) => l.from_hub_area ?? "", offByDefault: true },
    { key: "to_area",      label: "To area",     value: (l) => l.to_hub_area ?? "", offByDefault: true },
    { key: "district",     label: "District",    value: (l) => l.hub_district ?? "", offByDefault: true },
    { key: "updated_at",   label: "Last changed", value: (l) => l.updated_at ?? "", offByDefault: true },
  ];

  const total = list.pagination?.total ?? list.rows.length;

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Trunk Links</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {total.toLocaleString("en-IN")} trunk link{total === 1 ? "" : "s"}
            {list.isFiltered && " matching"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/trunk-links/new")}>
            <Plus className="h-4 w-4" /> Add Trunk Link
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More trunk link actions" />
        </div>
      </div>

      {/* `fetchAll` is not optional here. Without it the dialog would export the
          25 rows on screen and report that it exported everything. */}
      <ExportDialog
        open={exportOpen} onOpenChange={setExportOpen}
        reportKey="list-trunk-links"
        title="Trunk Links"
        filename={`mptv-trunk-links-${new Date().toISOString().slice(0, 10)}`}
        columns={EXPORT_COLUMNS}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={total}
        dateRange={{ label: "Added", value: (link) => link.created_at ?? "" }}
      />

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        {/* Each filter carries the mark of what it narrows, so the row reads as
            three distinct controls rather than three identical "All …" pills. */}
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
            ]}
          />
          <FilterSelect
            icon={Cable}
            allLabel="All fibre"
            value={list.filters.fibre_type}
            onChange={(v) => list.setFilter("fibre_type", v)}
            options={fibreTypes.map((f) => ({ value: f, label: f }))}
          />
          <div className="relative ml-auto w-full min-w-[16rem] sm:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              className="h-10 pl-9"
              placeholder="Search link or hub name…"
              value={list.search}
              onChange={(e) => list.setSearch(e.target.value)}
            />
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {/* Name over code, and each hub over its own code: the second
                    value in a pair confirms a row rather than finds it, so it
                    sits under its partner instead of costing a column. */}
                <SortableHeader label="Trunk link" sortKey="name"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="From"       sortKey="from"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="To"         sortKey="to"     activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Fibre" />
                <SortableHeader label="Faults" align="right" />
                <SortableHeader label="Status"     sortKey="status" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Actions" align="right" className="w-20" />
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
                <EmptyTableRow
                  colSpan={7}
                  message="No trunk links found. Add one — e.g. “Nemili to Senthamangalam Trunk” — so backbone faults can be raised against it."
                />
              )}
              {!list.loading && list.rows.map((link) => (
                <tr
                  key={link.id}
                  className={ROW_OPEN_CLASS}
                  {...rowOpenProps(() => navigate(`/trunk-links/${link.id}`))}
                >
                  <td className="py-3 px-4">
                    <StackedCell primary={link.name} secondary={link.link_code} />
                  </td>
                  <td className="py-3 px-4">
                    <StackedCell primary={dash(link.from_hub_name)} secondary={link.from_hub_code} />
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2">
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <StackedCell primary={dash(link.to_hub_name)} secondary={link.to_hub_code} />
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <StackedCell
                      primary={link.fibre_type || "—"}
                      secondary={link.length_km === null ? undefined : `${link.length_km} km`}
                    />
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">
                    {link.ticket_count ? link.ticket_count.toLocaleString("en-IN") : "—"}
                  </td>
                  <td className="py-3 px-4"><StatusPill status={link.status} /></td>
                  <td className="py-3 px-4">
                    <RowActionsMenu ariaLabel={`Actions for ${link.name}`}>
                      <DropdownMenuItem onClick={() => navigate(`/trunk-links/${link.id}/edit`)}>
                        <Pencil className="h-4 w-4" /> Edit
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => toggleStatus(link)}>
                        <Power className="h-4 w-4" />
                        {link.status === "active" ? "Make inactive" : "Make active"}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onClick={() => setDeleteTarget(link)}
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
              itemLabel="trunk links"
            />
          </div>
        )}
      </div>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteTarget?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.ticket_count > 0
                ? `${deleteTarget.ticket_count} ticket(s) name this trunk, so it cannot be deleted — those faults would stop saying what they were about. Make it inactive instead and it will stop being offered on new tickets.`
                : "It will no longer be offered when raising a backbone fault. This cannot be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (deleteTarget) void handleDelete(deleteTarget);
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
