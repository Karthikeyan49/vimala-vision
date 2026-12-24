import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, HardDrive, Loader2, MapPin, Pencil, Plus, Power, PowerOff, Search, Trash2, Undo2, UserPlus, Wrench } from "lucide-react";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { RecordCombobox } from "@/components/RecordCombobox";
import { employeeOption } from "@/lib/employeeOption";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { StatCard } from "@/components/StatCard";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { PaginationBar } from "@/components/PaginationBar";
import { SortableHeader } from "@/components/SortableHeader";
import { useServerList } from "@/hooks/useServerList";
import { ASSET_STATUS_OPTIONS, AlertPanel, inventoryStatusLabel, MachineForm } from "@/pages/Machines";
import { employeeApi } from "@/lib/api/mptv/employees";
import { hubApi } from "@/lib/api/mptv/hubs";
import { machineApi, machineMovementApi } from "@/lib/api/mptv/machines";
import { publishDataChange } from "@/lib/dataRefresh";
import { dash, formatDate, humanise, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Employee } from "@/types/mptv/employees";
import type { Hub } from "@/types/mptv/hubs";
import type { Machine, MachineAlerts, MachineMovement } from "@/types/mptv/machines";
import type { ExportColumn } from "@/lib/exportCsv";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";

/**
 * Assets — the kit the business owns and keeps.
 *
 * Half of it never moves: OLTs, switches, EDFAs, transmitters, splitters,
 * batteries, UPSs and QAMs sit in a hub and get asked about by location. The
 * other half moves constantly — a splicing machine, an OTDR, a power meter, a
 * cleaver live in whichever technician's bag they were last issued to, and the
 * only question anyone asks about those is who has it.
 *
 * So the page answers both. "Where it is" is derived from the movement ledger,
 * which already records every issue and return — a holder column on the unit as
 * well would give two answers to one question and guarantee that one of them is
 * eventually wrong.
 */
export default function InventoryAssets() {
  const navigate = useNavigate();
  const [alerts, setAlerts]         = useState<MachineAlerts | null>(null);
  const [hubs, setHubs]             = useState<Hub[]>([]);
  const [out, setOut]               = useState<MachineMovement[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [toggling, setToggling] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Machine | null>(null);
  const [formOpen, setFormOpen]     = useState(false);
  const [editing, setEditing]       = useState<Machine | null>(null);

  // §6.3 / §6.4 — recording a service or a new expiry straight off the alert
  // cards. Clicking a unit on either card opens this, prefilled from the record,
  // so the two dates the cards are shouting about can be fixed without hunting
  // the row out of the list below.
  const [maintFor, setMaintFor]         = useState<{ id: number; code: string; expiry: string } | null>(null);
  const [maintExpiry, setMaintExpiry]   = useState("");
  const [maintLast, setMaintLast]       = useState("");
  const [maintLoading, setMaintLoading] = useState(false);
  const [maintSaving, setMaintSaving]   = useState(false);

  // Locked to the asset class. The page IS the filter, so it is not one of the
  // filters somebody can change and then wonder why stock appeared.
  //
  // exclude_on_order: an asset bought on a purchase is created `on_order` — a
  // placeholder with no serial, no hub and no arrival date, which is why such a
  // row draws as a line of dashes here. It is not owned yet; it lives on its
  // purchase request until receiving confirms it, exactly as the fleet list
  // already treats an on-order vehicle. Excluding it server-side also keeps the
  // "Assets" count honest, since that reads the query's total rather than the
  // rows on screen. The status filter never offered `on_order` in the first
  // place, so nothing above can ask for one back.
  const fetchAssets = useCallback(
    (params: Record<string, string>) =>
      machineApi.list({
        ...params,
        inventory_class: "asset",
        exclude_on_order: "1",
        include_summary: "1",
      }),
    [],
  );

  const list = useServerList<Machine>(fetchAssets, {
    // Oldest first. A register is read as a history — what was bought
    // when — and newest-first put the most recent arrival above kit that
    // has been in service for years, which is the opposite of the order
    // somebody counting stock walks the shelves in.
    defaultSort: "created",
    defaultDir: "asc",
    filterKeys: ["status", "hub_id", "item_type"],
  });

  useEffect(() => {
    // "What expires soon" is its own question, not a page of the asset list, so
    // it loads once rather than on every page turn.
    machineApi.alerts(30).then((r) => setAlerts(r.data)).catch(() => undefined);
    hubApi.list({ per_page: "all" }).then((r) => setHubs(r.data ?? [])).catch(() => undefined);
    machineMovementApi.outstanding().then((r) => setOut(r.data ?? [])).catch(() => setOut([]));
  }, []);

  /** machine id to whoever is holding it, from the movement ledger. */
  const holder = useMemo(() => {
    const m = new Map<number, string>();
    for (const mv of out) if (mv.machine_id) m.set(mv.machine_id, mv.employee_name ?? "a technician");
    return m;
  }, [out]);

  /*
   * Who is holding each unit, by id rather than by name.
   *
   * Bringing a unit back is a movement against the SAME technician who took it
   * out — `machine_movements` records a person on both legs — so the return
   * needs the holder's id, and the display name above cannot supply it.
   */
  const holderId = useMemo(() => {
    const m = new Map<number, number>();
    for (const mv of out) if (mv.machine_id && mv.employee_id) m.set(mv.machine_id, mv.employee_id);
    return m;
  }, [out]);

  /*
   * Issuing a unit to a technician, from the list.
   *
   * The asset page has had this since the Movements page went, but a storeman
   * handing out four things has to open four records to do it. `machines` has
   * no technician column — `machine_movements` is the only record of who holds
   * a unit — so both legs are movements, and the list re-reads the outstanding
   * register afterwards so the Where-it-is column tells the truth immediately.
   */
  const [issuing, setIssuing]   = useState<Machine | null>(null);
  const [techId, setTechId]     = useState("");
  const [purpose, setPurpose]   = useState("");
  const [assigningHub, setAssigningHub] = useState<Machine | null>(null);
  const [assignedHubId, setAssignedHubId] = useState("");
  const [busy, setBusy]         = useState(false);
  const [technicians, setTechnicians] = useState<Employee[]>([]);

  useEffect(() => {
    // Field technicians, not everybody. The dialog is headed "Issue to a
    // technician" and the field is labelled Technician, but the list was
    // every active employee — accountants, help desk, the office admin —
    // so the commonest mistake it invited was issuing a box to somebody
    // who never goes out on a job. TicketForm and HubForm already ask the
    // server this way; this is the same question.
    employeeApi.list({ status: "active", staff_role: "field_technician", per_page: "all" })
      .then((r) => setTechnicians(r.data ?? [])).catch(() => setTechnicians([]));
  }, []);

  const reloadHolders = () =>
    machineMovementApi.outstanding().then((r) => setOut(r.data ?? [])).catch(() => undefined);

  const openIssue = (m: Machine) => { setTechId(""); setPurpose(""); setIssuing(m); };

  const openHubAssignment = (m: Machine) => {
    setAssignedHubId(m.hub_id ? String(m.hub_id) : "");
    setAssigningHub(m);
  };

  const assignToHub = async () => {
    if (!assigningHub) return;
    if (!assignedHubId) { toast.error("Pick an area"); return; }
    setBusy(true);
    try {
      await machineApi.assignHub(assigningHub.id, Number(assignedHubId));
      toast.success(`${assigningHub.machine_id} assigned to area`);
      setAssigningHub(null);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not assign the asset to the area");
    } finally {
      setBusy(false);
    }
  };

  const issueToTech = async () => {
    if (!issuing) return;
    if (!techId) { toast.error("Pick a technician"); return; }
    setBusy(true);
    try {
      await machineMovementApi.create({
        machine_id:  issuing.id,
        employee_id: Number(techId),
        direction:   "out",
        purpose:     purpose.trim() || undefined,
      });
      toast.success("Issued to technician");
      setIssuing(null);
      await reloadHolders();
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not issue the unit");
    } finally {
      setBusy(false);
    }
  };

  const markReturned = async (m: Machine) => {
    const who = holderId.get(m.id);
    if (!who) { toast.error("Nobody is holding this unit"); return; }
    setBusy(true);
    try {
      await machineMovementApi.create({ machine_id: m.id, employee_id: who, direction: "in" });
      toast.success("Logged back in");
      await reloadHolders();
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not log it back in");
    } finally {
      setBusy(false);
    }
  };

  /*
   * Active / inactive is the reversible lifecycle action. Permanent Delete is
   * separate below and is reserved for a never-used row.
   *
   * Deleting a unit was the only way to take one out of service, and it is the
   * wrong tool: a machine carries its whole movement history — who held it,
   * which tickets it went out on, what it cost — and deleting it takes all of
   * that with it to retire one box. It was also irreversible, sitting one
   * menu-click from Edit.
   *
   * `scrapped` is the retirement this schema already has, and it is what
   * "inactive" means here: the business still has the record, the unit is simply no
   * longer in service. Reactivating puts it back in store.
   *
   * The server owns the hard rule — a unit that is checked out cannot change
   * status until an "in" movement brings it back (DOMAIN R12) — so this does
   * not re-implement it; it shows the refusal.
   */
  const setUnitActive = async (unit: Machine, active: boolean) => {
    setToggling(unit.id);
    try {
      await machineApi.update(unit.id, { status: active ? "in_stock" : "scrapped" });
      toast.success(`${unit.machine_id} is now ${active ? "active" : "inactive"}`);
      publishDataChange("machines", "inventory");
      await Promise.all([reloadHolders(), reloadAlerts()]);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change this unit");
    } finally {
      setToggling(null);
    }
  };

  const deleteUnit = async (unit: Machine) => {
    setToggling(unit.id);
    try {
      await machineApi.remove(unit.id);
      toast.success(`${unit.machine_id} permanently deleted`);
      setDeleteTarget(null);
      publishDataChange("machines", "inventory");
      await Promise.all([reloadHolders(), reloadAlerts()]);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete this asset");
    } finally {
      setToggling(null);
    }
  };

  const openCreate = () => { setEditing(null); navigate("/inventory/assets/new"); };
  const openEdit   = (m: Machine) => { setEditing(m); setFormOpen(true); };

  const reloadAlerts = () =>
    machineApi.alerts(30).then((r) => setAlerts(r.data)).catch(() => undefined);

  /** Open the record straight off an alert card, prefilled with its two dates. */
  const openMaintExpiry = async (id: number) => {
    const row = [...(alerts?.expiring ?? []), ...(alerts?.maintenance_due ?? [])].find((m) => m.id === id);
    setMaintFor({ id, code: row?.machine_id ?? `#${id}`, expiry: "" });
    setMaintExpiry(""); setMaintLast("");
    setMaintLoading(true);
    try {
      const res = await machineApi.get(id);
      setMaintExpiry(res.data.expiry_date ?? "");
      // This field records a NEW service event. Prefilling the previous date
      // made an expiry-only correction silently duplicate the last service in
      // history.
      setMaintLast("");
      setMaintFor({ id, code: res.data.machine_id ?? row?.machine_id ?? `#${id}`, expiry: res.data.expiry_date ?? "" });
    } catch {
      /* keep the fields blank — the save still works from what is typed */
    } finally {
      setMaintLoading(false);
    }
  };

  const saveMaintExpiry = async () => {
    if (!maintFor) return;
    const expiryChanged = maintExpiry !== maintFor.expiry;
    if (!maintLast && !expiryChanged) {
      toast.error("Enter a maintenance date or change the expiry date");
      return;
    }
    setMaintSaving(true);
    try {
      await machineApi.recordMaintenance(maintFor.id, {
        ...(expiryChanged ? { expiry_date: maintExpiry || null } : {}),
        ...(maintLast ? { maintenance_date: maintLast } : {}),
      });
      toast.success(`${maintFor.code} maintenance record saved`);
      setMaintFor(null);
      void reloadAlerts();
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the unit");
    } finally {
      setMaintSaving(false);
    }
  };

  // The API calculates these over every matching row, not merely the current
  // page. Fall back to the visible rows while an older server is being upgraded.
  const withTechs = list.pagination?.summary?.with_technicians
    ?? list.rows.filter((m) => holder.has(m.id)).length;
  const maintenance = list.pagination?.summary?.maintenance
    ?? list.rows.filter((m) => m.maintenance_required).length;

  const EXPORT_COLUMNS: Array<ExportColumn<Machine>> = [
    { key: "machine_id", label: "Asset ID",  value: (m) => m.machine_id },
    { key: "name",       label: "Name",      value: (m) => m.name || m.item_type || "" },
    { key: "subtype",    label: "Variant",   value: (m) => m.item_subtype ?? "" },
    { key: "brand",      label: "Brand",     value: (m) => m.brand ?? "" },
    { key: "make",       label: "Make",      value: (m) => m.make ?? "" },
    { key: "serial_no",  label: "Serial No", value: (m) => m.serial_no ?? "" },
    { key: "model",      label: "Model",     value: (m) => m.model ?? "" },
    { key: "on_date",    label: "On date",   value: (m) => m.on_date ?? "" },
    { key: "hub_name",   label: "Area",       value: (m) => m.hub_name ?? "" },
    { key: "held_by",    label: "Held by",   value: (m) => holder.get(m.id) ?? "" },
    { key: "status",     label: "Status",    value: (m) => humanise(m.status) },
    { key: "expiry",     label: "Expiry",    value: (m) => m.expiry_date ?? "", offByDefault: true },
    { key: "maintenance", label: "Maintenance due", value: (m) => m.next_maintenance_date ?? "", offByDefault: true },
    /* The fields the matching report offers and this list did not. The two
       were written separately and drifted, so the same question asked from
       the page and from Reports gave different spreadsheets. Already on
       the row; nothing extra is fetched. */
    { key: "category",   label: "Category",  value: (m) => m.category ?? "", offByDefault: true },
    { key: "item_type",  label: "Item type", value: (m) => m.item_type ?? "", offByDefault: true },
    { key: "class",      label: "Class",     value: (m) => m.inventory_class ?? "", offByDefault: true },
    { key: "item_code",  label: "Item ID",   value: (m) => m.item_code ?? "", offByDefault: true },
    { key: "customer",   label: "With customer", value: (m) => m.customer_name ?? "", offByDefault: true },
    { key: "location",   label: "Location",  value: (m) => m.location_name ?? "", offByDefault: true },
    { key: "address",    label: "Address",   value: (m) => m.address ?? "", offByDefault: true },
    { key: "warranty",   label: "Warranty to", value: (m) => m.warranty_expiry ?? "", offByDefault: true },
    { key: "maint_req",  label: "Maintenance?", value: (m) => (m.maintenance_required ? "Yes" : "No"), offByDefault: true },
    { key: "frequency",  label: "Frequency", value: (m) => m.maintenance_frequency ?? "", offByDefault: true },
    { key: "last_maint", label: "Last serviced", value: (m) => m.last_maintenance_date ?? "", offByDefault: true },
    { key: "unit_price", label: "Cost",      value: (m) => String(m.unit_price ?? 0), offByDefault: true },
    { key: "hsn",        label: "HSN / SAC", value: (m) => m.hsn_code ?? "", offByDefault: true },
    { key: "created_at", label: "Added",     value: (m) => m.created_at ?? "", offByDefault: true },
  ];

  const total = list.pagination?.summary?.total ?? list.pagination?.total ?? list.rows.length;
  const summaryScope = list.isFiltered ? "matching these filters" : "owned and on the books";

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Assets</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Headend equipment and technician kit — what we own, where it sits,
            and who is carrying it.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={openCreate}>
            <Plus className="h-4 w-4" /> Add Asset
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More asset actions" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title="Assets" value={total.toLocaleString("en-IN")}
                  subtitle={summaryScope} icon={HardDrive} />
        <StatCard title="Out with technicians" value={String(withTechs)}
                  subtitle={withTechs
                    ? list.isFiltered ? "among matching assets" : "issued and not yet returned"
                    : list.isFiltered ? "none among matching assets" : "everything issued has come back"}
                  icon={Wrench} subtitleColor={withTechs ? "primary" : "muted"} />
        <StatCard title="On a service schedule" value={String(maintenance)}
                  subtitle={list.isFiltered ? "among matching assets" : "across all assets"} icon={Wrench} />
      </div>

      <ExportDialog
        open={exportOpen} onOpenChange={setExportOpen}
        reportKey="list-machines"
        title="Assets"
        filename={`assets-${new Date().toISOString().slice(0, 10)}`}
        columns={EXPORT_COLUMNS}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={total}
        dateRange={{ label: "Installed", value: (machine) => machine.installed_date }}
      />

      {/* Adding is a page now — see MachineFormPage. This is the edit popup,
          which stays a popup so the list keeps its filters and scroll. */}
      {/* Issue-to-technician. Kept out of MachineForm on purpose: that form
          edits what a unit IS, and handing one to somebody is a movement, not
          an edit to the record. */}
      <Dialog open={!!issuing} onOpenChange={(v) => { if (!busy && !v) setIssuing(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Issue {issuing?.machine_id} to a technician</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="issue-tech">Technician</Label>
              {/* Searchable, and every row carries the staff ID — the desk
                  says "issue it to 42" as often as it says a name. The list
                  itself is filtered to field technicians (see the load
                  above), so an empty list means there are none, not that the
                  search found nothing. */}
              <RecordCombobox
                id="issue-tech"
                options={technicians.map(employeeOption)}
                value={techId}
                onChange={setTechId}
                placeholder="Who is taking it — name or staff ID"
                searchPlaceholder="Name, staff ID or phone…"
                emptyText={technicians.length === 0
                  ? "No active field technicians"
                  : "Nothing matches"}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="issue-purpose">What for</Label>
              <Input id="issue-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)}
                     placeholder="The job it is going out on — optional" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIssuing(null)} disabled={busy}>Cancel</Button>
            <Button onClick={() => void issueToTech()} disabled={busy}>
              {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Issuing…</> : "Issue"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!assigningHub} onOpenChange={(open) => { if (!busy && !open) setAssigningHub(null); }}>
        <DialogContent className="sm:max-w-md" onInteractOutside={(event) => event.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Assign {assigningHub?.machine_id} to an area</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="asset-hub">Area</Label>
              <Select value={assignedHubId} onValueChange={setAssignedHubId}>
                <SelectTrigger id="asset-hub"><SelectValue placeholder="Select an area" /></SelectTrigger>
                <SelectContent>
                  {hubs.map((hub) => (
                    <SelectItem key={hub.id} value={String(hub.id)}>{hub.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              The selected area will appear in “Where it is” while the asset is not with a technician.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAssigningHub(null)} disabled={busy}>Cancel</Button>
            <Button onClick={() => void assignToHub()} disabled={busy || !assignedHubId}>
              {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Assign to area"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <MachineForm
        open={formOpen}
        onOpenChange={setFormOpen}
        item={editing}
        defaultClass="asset"
        onSuccess={() => { setFormOpen(false); list.reload(); }}
      />

      {/* §6.4 — a missed maintenance flashes on the dashboard; here it is
          spelled out, against the assets it is actually about. */}
      {(alerts?.expiring_count ?? 0) + (alerts?.maintenance_due_count ?? 0) > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {(alerts?.expiring_count ?? 0) > 0 && (
            <AlertPanel
              title={`${alerts!.expiring_count} unit(s) expiring within 30 days`}
              icon={<AlertTriangle className="h-4 w-4" />}
              onRowClick={openMaintExpiry}
              rows={alerts!.expiring.map((m) => ({
                key: m.id,
                left: `${m.machine_id} · ${m.make} ${m.model}`,
                right: m.days_to_expiry < 0
                  ? `expired ${Math.abs(m.days_to_expiry)}d ago`
                  : `${m.days_to_expiry}d left`,
                sub: `SN ${m.serial_no}${m.customer_name ? ` · ${m.customer_name}` : ""}`,
                danger: m.days_to_expiry <= 7,
              }))}
            />
          )}
          {(alerts?.maintenance_due_count ?? 0) > 0 && (
            <AlertPanel
              title={`${alerts!.maintenance_due_count} maintenance overdue`}
              icon={<Wrench className="h-4 w-4" />}
              onRowClick={openMaintExpiry}
              rows={alerts!.maintenance_due.map((m) => ({
                key: m.id,
                left: `${m.machine_id} · ${m.make} ${m.model}`,
                right: m.days_overdue !== null && m.days_overdue > 0
                  ? `${m.days_overdue}d overdue`
                  : "never done",
                sub: `Last: ${formatDate(m.last_maintenance_date)}`,
                danger: true,
              }))}
            />
          )}
        </div>
      )}

      {/* §6.3 / §6.4 — record a service or a fresh expiry straight off the cards
          above. Prefilled from the record so both dates are correctable here. */}
      <Dialog open={!!maintFor} onOpenChange={(v) => { if (!maintSaving && !v) setMaintFor(null); }}>
        <DialogContent onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Maintenance &amp; expiry — {maintFor?.code}</DialogTitle>
          </DialogHeader>
          {maintLoading ? (
            <div className="space-y-3 py-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : (
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label htmlFor="me-expiry">Next expiry date</Label>
                <Input id="me-expiry" type="date" value={maintExpiry}
                       onChange={(e) => setMaintExpiry(e.target.value)} />
                <p className="text-xs text-muted-foreground">When this unit comes off the network.</p>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="me-last">Maintenance completed on</Label>
                  <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs"
                          onClick={() => setMaintLast(new Date().toISOString().slice(0, 10))}>
                    Mark done today
                  </Button>
                </div>
                <Input id="me-last" type="date" value={maintLast}
                       onChange={(e) => setMaintLast(e.target.value)} />
                <p className="text-xs text-muted-foreground">The next service date is recomputed from this.</p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={maintSaving} onClick={() => setMaintFor(null)}>Cancel</Button>
            <Button disabled={maintSaving || maintLoading} onClick={() => void saveMaintExpiry()}>
              {maintSaving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <h2 className="text-base font-semibold text-card-foreground">
            {total.toLocaleString("en-IN")} assets
          </h2>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 w-full sm:w-64" placeholder="Serial, brand, model…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
            <Select value={list.filters.hub_id || "all"}
                    onValueChange={(v) => list.setFilter("hub_id", v)}>
              <SelectTrigger className="w-full sm:w-44"><SelectValue placeholder="All areas" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All areas</SelectItem>
                {hubs.map((h) => <SelectItem key={h.id} value={String(h.id)}>{h.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={list.filters.status || "all"}
                    onValueChange={(v) => list.setFilter("status", v)}>
              <SelectTrigger className="w-full sm:w-40"><SelectValue placeholder="All statuses" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                {ASSET_STATUS_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {/* Every column sorts. "Asset ID" was already a sortable
                    heading but sent `code`, which is not in the
                    controller's SORTABLE map — ListQuery falls back to
                    the default on an unknown key, so the arrow moved and
                    the rows did not. It sends `machine_id` now. */}
                <SortableHeader label="Asset ID" sortKey="machine_id" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Name" sortKey="name" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Brand / Make" sortKey="brand" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Serial" sortKey="serial" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="On date" sortKey="on_date" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                {/* Sorts by the hub. Who is holding it wins in the CELL,
                    but that comes from a separate movements fetch the
                    server cannot order by — so the heading orders on the
                    thing the row is actually filed under. */}
                <SortableHeader label="Where it is" sortKey="hub" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Status" sortKey="status" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Actions" align="right" />
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 8 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}

              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow colSpan={8} message="No assets found" />
              )}

              {!list.loading && list.rows.map((m) => {
                const heldBy = holder.get(m.id);
                return (
                  <tr key={m.id} className={ROW_OPEN_CLASS}
                      {...rowOpenProps(() => navigate(`/machines/${m.id}`))}>
                    <td className="py-3 px-4 font-medium text-card-foreground">{m.machine_id}</td>
                    <td className="py-3 px-4 text-card-foreground">{dash(m.name || m.item_type)}</td>
                    <td className="py-3 px-4 text-card-foreground">
                      {dash([m.brand, m.make].filter(Boolean).join(" · "))}
                    </td>
                    <td className="py-3 px-4 text-card-foreground">{dash(m.serial_no)}</td>
                    <td className="py-3 px-4 text-muted-foreground">
                      {m.on_date ? formatDate(m.on_date) : "—"}
                    </td>
                    {/* Whoever is holding it wins over wherever it is based: a
                        tool in somebody's bag is not at the hub, whatever the
                        hub column says. */}
                    <td className="py-3 px-4 text-card-foreground">
                      {heldBy
                        ? <span className="inline-flex items-center gap-1.5">
                            <Wrench className="h-3.5 w-3.5 text-primary" /> {heldBy}
                          </span>
                        : dash(m.hub_name)}
                    </td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border capitalize", statusClass(m.status))}>
                        {inventoryStatusLabel(m.status, "asset")}
                      </Badge>
                    </td>
                    <td className="py-3 px-4">
                      <RowActionsMenu ariaLabel={`Actions for ${m.machine_id}`}>
                        {heldBy ? (
                          <DropdownMenuItem disabled={busy} onClick={() => void markReturned(m)}>
                            <Undo2 className="h-4 w-4" /> Log back in
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem disabled={busy || m.status === "scrapped"} onClick={() => openIssue(m)}>
                            <UserPlus className="h-4 w-4" /> Issue to technician
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          disabled={busy || Boolean(heldBy) || m.status === "scrapped"}
                          onClick={() => openHubAssignment(m)}
                        >
                          <MapPin className="h-4 w-4" /> Assign to area
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => openEdit(m)}>
                          <Pencil className="h-4 w-4" /> Edit
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {/* Reversible, and it says which way it goes — the label
                            IS the action, so there is nothing to work out from a
                            state shown somewhere else on the row. */}
                        <DropdownMenuItem
                          disabled={toggling === m.id}
                          onClick={() => void setUnitActive(m, m.status === "scrapped")}
                        >
                          {m.status === "scrapped"
                            ? <><Power className="h-4 w-4" /> Make active</>
                            : <><PowerOff className="h-4 w-4" /> Make inactive</>}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          disabled={toggling === m.id}
                          onClick={() => setDeleteTarget(m)}
                        >
                          <Trash2 className="h-4 w-4" /> Delete permanently
                        </DropdownMenuItem>
                      </RowActionsMenu>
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
              itemLabel="assets"
            />
          </div>
        )}
      </div>

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open && toggling === null) setDeleteTarget(null); }}
        onConfirm={() => { if (deleteTarget) void deleteUnit(deleteTarget); }}
        title={`Delete ${deleteTarget?.machine_id ?? "this asset"}?`}
        description="Permanent deletion is allowed only when this asset has no purchase, area, technician, movement, maintenance, ticket, sale or other history. If it has been used, the server will refuse deletion; use Make inactive instead."
      />
    </RecordListPage>
  );
}
