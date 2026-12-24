import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import {
  Building2,
  ChevronDown,
  Eye,
  List,
  Map,
  MapPin,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  UserRound,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { RecordListPage } from "@/components/RecordListPage";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { HubCoverage } from "@/components/coverage/HubCoverage";
import { PaginationBar } from "@/components/PaginationBar";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Skeleton } from "@/components/ui/skeleton";
import { usePagedRows } from "@/hooks/usePagedRows";
import { useSearchParamQuery } from "@/hooks/useSearchParamQuery";
import { hubApi } from "@/lib/api/mptv/hubs";
import { coords, dash } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { ROW_OPEN_CLASS, rowOpenProps, stopRowOpen } from "@/lib/rowNav";
import type { HubMapData, HubMapEntry } from "@/types/mptv/hubs";
import "./Hubs.css";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

type HubView = "list" | "map";
type OperatorFilter = "all" | "with" | "without";
type HubSort = "code-asc" | "code-desc" | "name-asc" | "operators-desc";

/** Coverage hubs presented as a compact operational register. */
export default function Hubs() {
  const navigate = useNavigate();
  const [items, setItems] = useState<HubMapEntry[]>([]);
  const [coverage, setCoverage] = useState<HubMapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [talukFilter, setTalukFilter] = useState("all");
  const [operatorFilter, setOperatorFilter] = useState<OperatorFilter>("all");
  const [sort, setSort] = useState<HubSort>("code-asc");
  const [view, setView] = useState<HubView>("list");
  const [deleting, setDeleting] = useState<HubMapEntry | null>(null);

  useSearchParamQuery(setSearch);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await hubApi.map();
      setItems(response.data?.hubs ?? []);
      setCoverage(response.data ?? null);
    } catch (error) {
      toast.error("Failed to load hubs: " + (error instanceof Error ? error.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const taluks = useMemo(
    () => [...new Set(items.map((hub) => hub.taluk.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [items],
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const rows = items.filter((hub) => {
      const matchesSearch = !query || [hub.hub_code, hub.name, hub.area, hub.taluk, hub.technician_name]
        .some((value) => String(value ?? "").toLowerCase().includes(query));
      const matchesStatus = statusFilter === "all" || hub.status === statusFilter;
      const matchesTaluk = talukFilter === "all" || hub.taluk === talukFilter;
      const matchesOperators = operatorFilter === "all"
        || (operatorFilter === "with" ? hub.operator_count > 0 : hub.operator_count === 0);
      return matchesSearch && matchesStatus && matchesTaluk && matchesOperators;
    });

    return [...rows].sort((a, b) => {
      if (sort === "code-desc") return b.hub_code.localeCompare(a.hub_code, undefined, { numeric: true });
      if (sort === "name-asc") return a.name.localeCompare(b.name);
      if (sort === "operators-desc") return b.operator_count - a.operator_count || a.name.localeCompare(b.name);
      return a.hub_code.localeCompare(b.hub_code, undefined, { numeric: true });
    });
  }, [items, operatorFilter, search, sort, statusFilter, talukFilter]);

  const paging = usePagedRows(filtered);
  const isFiltered = Boolean(search) || statusFilter !== "all" || talukFilter !== "all" || operatorFilter !== "all";
  // Hubs is an all-rows client-side register, so its summary can safely answer
  // for the same result set as the table and map. A status or taluk filter that
  // leaves four hubs must not keep saying there are forty above it.
  const summaryRows = isFiltered ? filtered : items;
  const activeCount = summaryRows.filter((hub) => hub.status === "active").length;
  const inactiveCount = summaryRows.length - activeCount;
  const operatorTotal = summaryRows.reduce((total, hub) => total + hub.operator_count, 0);
  const customerTotal = summaryRows.reduce((total, hub) => total + hub.customer_count, 0);
  const newThisMonth = summaryRows.filter((hub) => {
    const created = new Date(hub.created_at);
    const today = new Date();
    return !Number.isNaN(created.getTime())
      && created.getFullYear() === today.getFullYear()
      && created.getMonth() === today.getMonth();
  }).length;

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<(typeof filtered)[number]>> = [
    { key: "code", label: "Code", value: (r) => r.hub_code },
    { key: "name", label: "Hub", value: (r) => r.name },
    { key: "area", label: "Area", value: (r) => r.area },
    { key: "taluk", label: "Taluk", value: (r) => r.taluk },
    { key: "technician", label: "Technician", value: (r) => r.technician_name },
    { key: "radius", label: "Radius (km)", value: (r) => r.radius_km },
    { key: "operators", label: "Operators", value: (r) => r.operator_count },
    { key: "customers", label: "Customers", value: (r) => r.customer_count },
    { key: "tickets", label: "Open tickets", value: (r) => r.open_ticket_count },
    { key: "status", label: "Status", value: (r) => r.status },
    /* The fields the matching report offers and this list did not. The two
       were written separately and drifted, so the same question asked from
       the page and from Reports produced different spreadsheets. All of
       this is already on the row; nothing extra is fetched. */
    { key: "district",  label: "District",  value: (r) => r.district ?? "", offByDefault: true },
    { key: "state",     label: "State",     value: (r) => r.state ?? "", offByDefault: true },
    { key: "address",   label: "Address",   value: (r) => r.address ?? "", offByDefault: true },
    { key: "tcoa",      label: "TCOA incharge", value: (r) => r.tcoa_incharge ?? "", offByDefault: true },
    { key: "phone",     label: "Phone",     value: (r) => r.phone ?? "", offByDefault: true },
    { key: "latitude",  label: "Latitude",  value: (r) => (r.latitude ? String(r.latitude) : ""), offByDefault: true },
    { key: "longitude", label: "Longitude", value: (r) => (r.longitude ? String(r.longitude) : ""), offByDefault: true },
    { key: "eb_number", label: "EB service number", value: (r) => r.eb_service_number ?? "", offByDefault: true },
    { key: "rent",      label: "Rent",      value: (r) => String(r.rent_amount ?? 0), offByDefault: true },
    { key: "rent_day",  label: "Rent due day", value: (r) => String(r.rent_due_day ?? ""), offByDefault: true },
    { key: "landlord",  label: "Landlord",  value: (r) => r.landlord_name ?? "", offByDefault: true },
    { key: "landlord_phone", label: "Landlord phone", value: (r) => r.landlord_phone ?? "", offByDefault: true },
    { key: "notes",     label: "Notes",     value: (r) => r.notes ?? "", offByDefault: true },
    { key: "created_at", label: "Added",    value: (r) => r.created_at ?? "", offByDefault: true },
  ];

  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await hubApi.remove(deleting.id);
      toast.success(`${deleting.name} deleted`);
      setDeleting(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Delete failed");
    }
  };

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("all");
    setTalukFilter("all");
    setOperatorFilter("all");
    setSort("code-asc");
  };
  return (
    <RecordListPage className="hubs-page">
      <nav className="hubs-breadcrumb" aria-label="Breadcrumb">
        <MapPin className="h-3.5 w-3.5" />
        <span>Operations</span><span aria-hidden>›</span><strong>Hubs</strong>
      </nav>

      <header className="hubs-page-header">
        <div className="hubs-heading">
          <span className="hubs-heading-icon"><MapPin className="h-7 w-7" /></span>
          <div>
            <h1>Hubs</h1>
            <p>Coverage areas. Every operator, customer and technician belongs to one.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/areas/new")}><Plus className="h-4 w-4" /> Add Hub</Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More hub actions" />
        </div>
      </header>

      <section className="hubs-summary-grid" aria-label="Hub summary">
        <HubMetric
          icon={Building2}
          tone="blue"
          label={isFiltered ? "Matching hubs" : "Total hubs"}
          value={summaryRows.length}
          detail={newThisMonth > 0 ? `${newThisMonth} new this month` : isFiltered ? "No new hubs in this result" : "Coverage locations"}
          detailPositive={newThisMonth > 0}
          loading={loading}
        />
        <HubMetric icon={UsersRound} tone="green" label="Total operators" value={operatorTotal} detail={isFiltered ? "Across matching hubs" : "Across all hubs"} loading={loading} />
        <HubMetric icon={UserRound} tone="violet" label="Total customers" value={customerTotal} detail={isFiltered ? "Across matching hubs" : "Across all hubs"} loading={loading} />
        <HubStatusSummary total={summaryRows.length} active={activeCount} inactive={inactiveCount} loading={loading} filtered={isFiltered} />
      </section>

      <section className="hubs-register">
        <div className="hubs-view-tabs" role="tablist" aria-label="Hub views">
          <button type="button" role="tab" aria-selected={view === "list"} className={cn(view === "list" && "is-active")} onClick={() => setView("list")}><List className="h-4 w-4" /> List</button>
          <button type="button" role="tab" aria-selected={view === "map"} className={cn(view === "map" && "is-active")} onClick={() => setView("map")}><Map className="h-4 w-4" /> Coverage Map</button>
        </div>

        <div data-list-filters="" className="hubs-filter-bar">
          <label className="hubs-search">
            <Search className="h-4 w-4" /><span className="sr-only">Search hubs</span>
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search hub, area, taluk or code…" />
          </label>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All statuses</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="inactive">Inactive</SelectItem></SelectContent>
          </Select>
          <Select value={talukFilter} onValueChange={setTalukFilter}>
            <SelectTrigger><SelectValue placeholder="All taluks" /></SelectTrigger>
            <SelectContent><SelectItem value="all">All taluks</SelectItem>{taluks.map((taluk) => <SelectItem key={taluk} value={taluk}>{taluk}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={operatorFilter} onValueChange={(value) => setOperatorFilter(value as OperatorFilter)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All operators</SelectItem><SelectItem value="with">With operators</SelectItem><SelectItem value="without">No operators</SelectItem></SelectContent>
          </Select>
          <div className="hubs-filter-spacer" />
          {view === "list" && (
            <label className="hubs-sort">
              <span>Sort by</span>
              <select value={sort} onChange={(event) => setSort(event.target.value as HubSort)}>
                <option value="code-asc">Code (A–Z)</option><option value="code-desc">Code (Z–A)</option><option value="name-asc">Hub name</option><option value="operators-desc">Most operators</option>
              </select>
              <ChevronDown className="h-4 w-4" />
            </label>
          )}
          <Button variant="outline" size="icon" aria-label="Clear hub filters" title="Clear filters" disabled={!isFiltered} onClick={clearFilters}><SlidersHorizontal className="h-4 w-4" /></Button>
        </div>

        {view === "map" ? (
          <div className="hubs-coverage-panel"><HubCoverage hubs={filtered} areas={coverage?.areas ?? []} operators={coverage?.operators ?? []} loading={loading} /></div>
        ) : (
          <>
            <div className="hubs-table-shell">
              <ScrollableX>
                <table className="hubs-table">
                  <thead>
                    <tr>
                      <th>Code</th><th>Hub</th><th>Area</th><th>Taluk</th><th>Technician</th><th>Radius</th><th>Location</th><th>Operators</th><th>Customers</th><th>Open tickets</th><th>Status</th><th className="hubs-actions-cell">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading && Array.from({ length: 7 }).map((_, row) => <tr key={row}>{Array.from({ length: 12 }).map((__, cell) => <td key={cell}><Skeleton className="h-4 w-16" /></td>)}</tr>)}
                    {!loading && paging.rows.length === 0 && <EmptyTableRow colSpan={12} message="No hubs match these filters" />}
                    {!loading && paging.rows.map((hub) => (
                      <tr key={hub.id} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(`/areas/${hub.id}`))}>
                        <td><strong className="hubs-code">{hub.hub_code}</strong></td>
                        <td><span className="hubs-name"><MapPin className="h-3.5 w-3.5" />{hub.name}</span></td>
                        <td className="hubs-muted">{dash(hub.area)}</td><td className="hubs-muted">{dash(hub.taluk)}</td>
                        <td><Technician name={hub.technician_name} count={hub.technician_count} /></td>
                        <td>{hub.radius_km} km</td><td><Coordinate value={coords(hub.latitude, hub.longitude)} /></td>
                        <td>{hub.operator_count.toLocaleString("en-IN")}</td><td>{hub.customer_count.toLocaleString("en-IN")}</td><td>{hub.open_ticket_count.toLocaleString("en-IN")}</td>
                        <td><span className={cn("hubs-status", `hubs-status--${hub.status}`)}><i />{hub.status === "active" ? "Active" : "Inactive"}</span></td>
                        <td className="hubs-actions-cell" {...stopRowOpen<HTMLTableCellElement>()}><HubActions hub={hub} onView={() => navigate(`/areas/${hub.id}`)} onEdit={() => navigate(`/areas/${hub.id}/edit`)} onDelete={() => setDeleting(hub)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollableX>
            </div>
            <div className="hubs-pagination">
              <span>{paging.total === 0 ? "No hubs to show" : `Showing ${(paging.page - 1) * paging.size + 1}–${Math.min(paging.page * paging.size, paging.total)} of ${paging.total} hubs`}</span>
              <PaginationBar page={paging.page} totalPages={paging.totalPages} total={paging.total} itemLabel="hubs" onPage={paging.setPage} perPage={paging.size} onPerPage={paging.setSize} />
            </div>
          </>
        )}
      </section>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle><AlertDialogDescription>A hub carrying operators, customers or technicians cannot be deleted. Reassign them first. This action cannot be undone.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={handleDelete}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-hubs"
        title="Hubs"
        filename={`mptv-hubs-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={filtered}
        totalRows={paging.total}
      />
    </RecordListPage>
  );
}

function HubMetric({ icon: Icon, tone, label, value, detail, detailPositive = false, loading }: { icon: LucideIcon; tone: "blue" | "green" | "violet"; label: string; value: number; detail: string; detailPositive?: boolean; loading: boolean }) {
  return <article className="hubs-metric"><span className={cn("hubs-metric-icon", `hubs-metric-icon--${tone}`)}><Icon className="h-5 w-5" /></span><div className="hubs-metric-copy"><p>{label}</p>{loading ? <Skeleton className="mt-2 h-7 w-16" /> : <strong>{value.toLocaleString("en-IN")}</strong>}<small className={cn(detailPositive && "is-positive")}>{detailPositive && "↑ "}{detail}</small></div></article>;
}

function HubStatusSummary({ total, active, inactive, loading, filtered }: { total: number; active: number; inactive: number; loading: boolean; filtered: boolean }) {
  const activePercent = total > 0 ? (active / total) * 100 : 0;
  const style = { background: `conic-gradient(#10b981 0 ${activePercent}%, #fb923c ${activePercent}% 100%)` } as CSSProperties;
  return <article className="hubs-status-summary"><div className="hubs-donut" style={style}><span>{loading ? "…" : total.toLocaleString("en-IN")}<small>{filtered ? "Matched" : "Hubs"}</small></span></div><div className="hubs-status-legend"><LegendRow color="green" label="Active" value={active} /><LegendRow color="orange" label="Inactive" value={inactive} /></div></article>;
}

function LegendRow({ color, label, value }: { color: "green" | "orange"; label: string; value: number }) {
  return <p><i className={`is-${color}`} /><span>{label}</span><strong>{value.toLocaleString("en-IN")}</strong></p>;
}

function Technician({ name, count }: { name: string | null; count: number }) {
  if (!name) return <span className="hubs-muted">—</span>;
  return <span className="hubs-technician"><i>{name.trim().charAt(0).toUpperCase()}</i><span>{name}{count > 1 && <small>+{count - 1}</small>}</span></span>;
}

function Coordinate({ value }: { value: string }) {
  const [latitude, longitude] = value.split(",").map((part) => part.trim());
  if (!longitude) return <span className="hubs-muted">{value}</span>;
  return <span className="hubs-coordinate"><span>{latitude},</span><span>{longitude}</span></span>;
}

function HubActions({ hub, onView, onEdit, onDelete }: { hub: HubMapEntry; onView: () => void; onEdit: () => void; onDelete: () => void }) {
  return <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`Actions for ${hub.name}`}><MoreVertical className="h-4 w-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={onView}><Eye className="mr-2 h-4 w-4" /> View hub</DropdownMenuItem><DropdownMenuItem onSelect={onEdit}><Pencil className="mr-2 h-4 w-4" /> Edit hub</DropdownMenuItem><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={onDelete}><Trash2 className="mr-2 h-4 w-4" /> Delete hub</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;
}
