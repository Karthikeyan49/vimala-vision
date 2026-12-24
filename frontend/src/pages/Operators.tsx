import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Eye,
  MapPin,
  MoreVertical,
  Pencil,
  Phone,
  Plus,
  Power,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { hubApi } from "@/lib/api/mptv/hubs";
import { operatorApi } from "@/lib/api/mptv/operators";
import { dash, humanise, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Hub } from "@/types/mptv/hubs";
import type { Operator } from "@/types/mptv/operators";
import { maskAadhaar } from "@/lib/mptv";
import { useServerList } from "@/hooks/useServerList";
import { SortableHeader } from "@/components/SortableHeader";
import { PaginationBar } from "@/components/PaginationBar";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";
import { ROW_OPEN_CLASS, rowOpenProps, stopRowOpen } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import "./Operators.css";

/**
 * Operators (req.md §1) — the Local Cable Operators who are MP TV's clients.
 * Each holds their own separate customer list (§1.7), viewable from the operator
 * record (§1.14 — the row click opens the detail page).
 *
 * Paged, sorted and filtered on the SERVER. This list is 555 rows today and the
 * remaining sheet import takes it past 800; fetching all of them to filter in
 * the browser cost a multi-second load on every visit. The trade is that `rows`
 * is now one page, so Export must be handed `fetchAll` — see below.
 */
/** A count that may not have been fetched. Blank beats a zero nobody asked for. */
function num(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

export default function Operators() {
  const navigate = useNavigate();
  const [hubs, setHubs]             = useState<Hub[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [deleting, setDeleting]     = useState<Operator | null>(null);

  const list = useServerList<Operator>(operatorApi.list, {
    defaultSort: "id",
    defaultDir: "desc",
    filterKeys: ["status", "hub_id", "area", "taluk", "stb"],
  });

  useEffect(() => {
    // The hub filter needs every hub, not a page of them.
    hubApi.list({ per_page: "all" }).then((res) => setHubs(res.data ?? [])).catch(() => undefined);
  }, []);

  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await operatorApi.remove(deleting.id);
      toast.success("Operator deleted");
      setDeleting(null);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    }
  };

  /**
   * Flip an operator between active and inactive without opening the form.
   *
   * Deliberately not behind a confirm: it is one click to undo, and a dialog on
   * a reversible switch trains people to dismiss dialogs. The activation and
   * deactivation DATES are a separate record of what happened and are not
   * touched here — suspending somebody must not rewrite when they were first
   * connected.
   */
  const toggleStatus = async (op: Operator) => {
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
     */
    if (op.status === "draft") {
      try {
        await operatorApi.update(op.id, { status: "active" });
        toast.success(`${op.name} is now active`);
        list.reload();
      } catch (err) {
        toast.info(err instanceof Error ? err.message : "Finish this draft to make it active");
        navigate(`/operators/${op.id}/edit`);
      }
      return;
    }
    const next = op.status === "active" ? "inactive" : "active";
    try {
      await operatorApi.update(op.id, { status: next });
      toast.success(`${op.name} is now ${next}`);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change status");
    }
  };

  const openCreate = () => navigate("/operators/new");
  const openEdit   = (op: Operator) => navigate(`/operators/${op.id}/edit`);

  const EXPORT_COLUMNS: Array<ExportColumn<Operator>> = [
    { key: "tccl", label: "TCCL ID", value: (o) => o.code || o.operator_code },
    { key: "name",          label: "Name",        value: (o) => o.name },
    { key: "contact",       label: "Contact person", value: (o) => o.contact_person ?? "" },
    { key: "phone",         label: "Phone",       value: (o) => o.phone },
    { key: "email",         label: "Email",       value: (o) => o.email ?? "" },
    { key: "area",          label: "Area",        value: (o) => o.area ?? "" },
    { key: "hub_name",      label: "Hub",         value: (o) => o.hub_name ?? "" },
    { key: "status",        label: "Status",      value: (o) => o.status },
    { key: "address",       label: "Address",     value: (o) => o.address ?? "", offByDefault: true },
    { key: "city",          label: "City",        value: (o) => o.city ?? "", offByDefault: true },
    { key: "district",      label: "District",    value: (o) => o.district ?? "", offByDefault: true },
    { key: "state",         label: "State",       value: (o) => o.state ?? "", offByDefault: true },
    { key: "pincode",       label: "Pincode",     value: (o) => o.pincode ?? "", offByDefault: true },

    // ── the client's own sheet columns ────────────────────────────────────
    { key: "code_tccl",     label: "TCCL ID",     value: (o) => o.code ?? "" },
    { key: "taluk",         label: "Taluk",       value: (o) => o.taluk ?? "" },
    { key: "incharge",      label: "Service incharge", value: (o) => o.service_incharge_name ?? "" },
    { key: "stb_count",     label: "STB count",   value: (o) => String(o.stb_count ?? 0) },
    { key: "setup_box_count", label: "Setup box count", value: (o) => String(o.setup_box_count ?? 0), offByDefault: true },
    { key: "tcoa_id",       label: "TCOA ID",     value: (o) => o.tcoa_id ?? "", offByDefault: true },
    { key: "tic_id",        label: "TIC ID",      value: (o) => o.tic_id ?? "", offByDefault: true },
    { key: "railwire_id",   label: "RailWire ID", value: (o) => o.railwire_id ?? "", offByDefault: true },
    { key: "bsnl_id",       label: "BSNL ID",     value: (o) => o.bsnl_id ?? "", offByDefault: true },
    { key: "network_name",  label: "Network name", value: (o) => o.network_name ?? "", offByDefault: true },
    // Masked. An export leaves the building — full Aadhaar numbers stay on the
    // operator's own detail page, where somebody had to navigate to see one.
    { key: "aadhaar_no",    label: "Aadhaar (masked)", value: (o) => maskAadhaar(o.aadhaar_no), offByDefault: true },
    { key: "pan_no",        label: "PAN",         value: (o) => o.pan_no ?? "", offByDefault: true },
    { key: "date_of_birth", label: "Date of birth", value: (o) => o.date_of_birth ?? "", offByDefault: true },
    { key: "blood_group",   label: "Blood group", value: (o) => o.blood_group ?? "", offByDefault: true },
    { key: "internet_count", label: "Internet connections", value: (o) => String(o.internet_count ?? 0), offByDefault: true },
    // Derived from the internet breakdown (migration 153), not typed.
    { key: "railwire_count", label: "RailWire count", value: (o) => String(o.railwire_count ?? 0), offByDefault: true },
    { key: "line_provider", label: "Internet line", value: (o) => o.line_provider ?? "", offByDefault: true },
    { key: "activation_date", label: "Activated on", value: (o) => o.activation_date ?? "", offByDefault: true },
    { key: "deactivation_date", label: "Deactivated on", value: (o) => o.deactivation_date ?? "", offByDefault: true },
    { key: "service_date",  label: "Next service", value: (o) => o.service_date ?? "", offByDefault: true },

    /*
     * ── The rest of the record, and the activity ───────────────────────────
     *
     * This list and the Operators report were written separately and drifted:
     * the report offered 56 fields and this export 33, so the same question
     * asked from two places gave two different spreadsheets, and the narrower
     * one was the one on the page people actually work from.
     *
     * These close that gap. Everything here already comes back on the list row,
     * so nothing new is fetched to draw them.
     */
    { key: "hub_district",  label: "Hub district", value: (o) => o.hub_district ?? "", offByDefault: true },
    { key: "latitude",      label: "Latitude",     value: (o) => (o.latitude ? String(o.latitude) : ""), offByDefault: true },
    { key: "longitude",     label: "Longitude",    value: (o) => (o.longitude ? String(o.longitude) : ""), offByDefault: true },
    { key: "gstin",         label: "GSTIN",        value: (o) => o.gstin ?? "", offByDefault: true },
    { key: "olt_count",     label: "OLTs",         value: (o) => String(o.olt_count ?? 0), offByDefault: true },
    { key: "activated_count",   label: "Activated",   value: (o) => String(o.activated_count ?? 0), offByDefault: true },
    { key: "deactivated_count", label: "Deactivated", value: (o) => String(o.deactivated_count ?? 0), offByDefault: true },
    // The figure the report calls "Total lines" — spelt out here rather than
    // left to the reader to add two columns up in the spreadsheet.
    { key: "total_lines",   label: "Total lines",
      value: (o) => String((o.stb_count ?? 0) + (o.internet_count ?? 0)), offByDefault: true },
    { key: "pon_amount",    label: "PON amount",   value: (o) => String(o.pon_amount ?? 0), offByDefault: true },
    { key: "notes",         label: "Notes",        value: (o) => o.notes ?? "", offByDefault: true },
    { key: "created_at",    label: "Added",        value: (o) => o.created_at ?? "", offByDefault: true },
    { key: "updated_at",    label: "Last updated", value: (o) => o.updated_at ?? "", offByDefault: true },

    /*
     * What they hold and what has been done for them.
     *
     * The four numbers the operator's own page opens with. A dash rather than a
     * 0 when the count is missing: an operator the server did not compute this
     * for has an unknown number of boxes, not none, and a spreadsheet full of
     * confident zeroes is the kind of wrong nobody checks.
     */
    { key: "boxes_held",     label: "Boxes with them", value: (o) => num(o.boxes_held), offByDefault: true },
    { key: "box_adjustments", label: "Box adjustments", value: (o) => num(o.box_adjustments), offByDefault: true },
    { key: "service_calls",  label: "Service calls",  value: (o) => num(o.service_calls), offByDefault: true },
    { key: "service_calls_open", label: "Open calls", value: (o) => num(o.service_calls_open), offByDefault: true },
    { key: "last_service_call",  label: "Last call raised",
      value: (o) => o.last_service_call ?? "", offByDefault: true },
  ];

  const total = list.pagination?.total ?? list.rows.length;
  const areas = useMemo(
    () => [...new Set([...hubs.map((hub) => hub.area), ...list.rows.map((operator) => operator.area)].map((value) => value?.trim()).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b)),
    [hubs, list.rows],
  );
  const taluks = useMemo(
    () => [...new Set([...hubs.map((hub) => hub.taluk), ...list.rows.map((operator) => operator.taluk)].map((value) => value?.trim()).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b)),
    [hubs, list.rows],
  );
  return (
    <main className="operators-page">
      <header className="operators-page-header">
        <div>
          <h1>Operators</h1>
          <p>
            {total.toLocaleString("en-IN")} operator{total === 1 ? "" : "s"}
            {list.isFiltered && " matching"}
          </p>
        </div>
        <div className="operators-page-actions">
          <Button onClick={openCreate}><Plus /> Add Operator</Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More operator actions" />
        </div>
      </header>

      {/* `fetchAll` is not optional here. Without it the dialog would export the
          25 rows on screen and report that it exported everything. */}
      <ExportDialog
        open={exportOpen} onOpenChange={setExportOpen}
        reportKey="list-operators"
        title="Operators"
        filename={`mptv-operators-${new Date().toISOString().slice(0, 10)}`}
        columns={EXPORT_COLUMNS}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={total}
        dateRange={{ label: "Added", value: (operator) => operator.created_at }}
      />

      <ConfirmDeleteDialog
        open={deleting !== null}
        onOpenChange={(open) => { if (!open) setDeleting(null); }}
        onConfirm={() => void handleDelete()}
        title={deleting ? `Delete ${deleting.name}?` : "Delete operator?"}
        description="This removes the operator record and every document filed against it. This cannot be undone."
      />

      <section className="operators-register">
        <div className="operators-filter-bar">
          <Select value={list.filters.hub_id || "all"} onValueChange={(value) => list.setFilter("hub_id", value)}>
            <SelectTrigger><MapPin /><SelectValue placeholder="All hubs" /></SelectTrigger>
            <SelectContent searchPlaceholder="Search hubs…" emptyText="No hub matches"><SelectItem value="all">All hubs</SelectItem>{hubs.map((hub) => <SelectItem key={hub.id} value={String(hub.id)}>{hub.name}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={list.filters.status || "all"} onValueChange={(value) => list.setFilter("status", value)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All statuses</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="inactive">Inactive</SelectItem><SelectItem value="draft">Draft</SelectItem></SelectContent>
          </Select>
          <Select value={list.filters.area || "all"} onValueChange={(value) => list.setFilter("area", value)}>
            <SelectTrigger><MapPin /><SelectValue placeholder="All areas" /></SelectTrigger>
            <SelectContent searchPlaceholder="Search areas…" emptyText="No area matches"><SelectItem value="all">All areas</SelectItem>{areas.map((area) => <SelectItem key={area} value={area}>{area}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={list.filters.taluk || "all"} onValueChange={(value) => list.setFilter("taluk", value)}>
            <SelectTrigger><MapPin /><SelectValue placeholder="All taluks" /></SelectTrigger>
            <SelectContent searchPlaceholder="Search taluks…" emptyText="No taluk matches"><SelectItem value="all">All taluks</SelectItem>{taluks.map((taluk) => <SelectItem key={taluk} value={taluk}>{taluk}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={list.filters.stb || "all"} onValueChange={(value) => list.setFilter("stb", value)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All STB</SelectItem><SelectItem value="with">With STB</SelectItem><SelectItem value="without">No STB</SelectItem></SelectContent>
          </Select>
          <label className="operators-search">
            <Search /><span className="sr-only">Search operators</span>
            <input placeholder="Search name, code, phone…" value={list.search} onChange={(event) => list.setSearch(event.target.value)} />
          </label>
        </div>

        <ScrollableX className="operators-table-scroll">
          <table className="operators-table">
            <thead>
              <tr>
                <SortableHeader label="Operator" sortKey="tccl" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Location"    sortKey="area"      activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Hub"         sortKey="hub"       activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Phone"       sortKey="phone"     activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="STB"         sortKey="stb_count" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} align="center" />
                <SortableHeader label="Status"      sortKey="status"    activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <th className="operators-actions-heading">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i}>
                  {Array.from({ length: 7 }).map((__, j) => (
                    <td key={j}><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))}
              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow colSpan={7} message="No operators found" />
              )}
              {!list.loading && list.rows.map((op) => (
                <tr
                  key={op.id}
                  className={ROW_OPEN_CLASS}
                  {...rowOpenProps(() => navigate(`/operators/${op.id}`))}
                >
                  <td>
                    <div className="operators-name-cell">
                      <span className={`operators-avatar operators-avatar--${op.id % 6}`}>{op.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</span>
                      <p><strong>{op.name}</strong><small>{dash(op.code) || op.operator_code}</small></p>
                    </div>
                  </td>
                  <td><div className="operators-location-cell"><MapPin /><p><strong>{dash(op.area)}</strong><small>{dash(op.taluk)}</small></p></div></td>
                  <td className="operators-muted">{dash(op.hub_name)}</td>
                  <td><div className="operators-phone-cell"><Phone />{dash(op.phone)}</div></td>
                  <td className="operators-stb-cell">{op.stb_count ? op.stb_count.toLocaleString("en-IN") : "—"}</td>
                  <td><Badge className={cn("operators-status", `operators-status--${op.status}`, statusClass(op.status))}><i />{humanise(op.status)}</Badge></td>
                  <td className="operators-row-actions" {...stopRowOpen<HTMLTableCellElement>()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><button type="button" aria-label={`Actions for ${op.name}`}><MoreVertical /></button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => navigate(`/operators/${op.id}`)}><Eye /> View operator</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openEdit(op)}><Pencil /> Edit operator</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void toggleStatus(op)}><Power />{op.status === "draft" ? "Finish draft" : op.status === "active" ? "Make inactive" : "Make active"}</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleting(op)}><Trash2 /> Delete operator</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>

        {list.pagination && list.pagination.total_pages > 0 && (
          <footer className="operators-pagination">
            <PaginationBar
              page={list.pagination.page}
              totalPages={list.pagination.total_pages}
              total={list.pagination.total}
              onPage={list.setPage}
              perPage={list.perPage}
              onPerPage={list.setPerPage}
              loading={list.loading}
              itemLabel="operators"
            />
          </footer>
        )}
      </section>
    </main>
  );
}
