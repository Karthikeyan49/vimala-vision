import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Car, ClipboardCheck, Loader2, LogIn, LogOut, Pencil, Plus, Power, PowerOff, Search, ShieldCheck, Trash2, Wrench } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatCard } from "@/components/StatCard";
import { useServerList } from "@/hooks/useServerList";
import { SortableHeader } from "@/components/SortableHeader";
import { PaginationBar } from "@/components/PaginationBar";
import { SegmentedTabs } from "@/components/SegmentedTabs";
import { employeeApi } from "@/lib/api/mptv/employees";
import { vehicleApi } from "@/lib/api/mptv/vehicles";
import { publishDataChange } from "@/lib/dataRefresh";
import { dash, formatDate, formatDateTime, humanise, statusClass } from "@/lib/mptv";
import { RecordCombobox } from "@/components/RecordCombobox";
import { employeeOption } from "@/lib/employeeOption";
import { cn } from "@/lib/utils";
import type { Employee } from "@/types/mptv/employees";
import type { Vehicle, VehicleMovement, VehicleServiceType } from "@/types/mptv/vehicles";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Company vehicles — req.md v2 §3.5.
 *
 * Two tabs rather than two pages: "what do we own" and "who has it" are the same
 * question at different times of day, and splitting them across routes meant
 * checking a registration in one place and a driver in another.
 *
 * A vehicle being out is derived from its open trip, never a stored flag — the
 * same rule Machines follows. That is why `is_out` is read-only here.
 */
type Tab = "fleet" | "trips";

const EMPTY_TRIP = {
  vehicle_id: "", employee_id: "", ticket_id: "",
  purpose: "", destination: "", odometer_start: "", notes: "",
};

const today = () => new Date().toISOString().slice(0, 10);

/** The three kinds of visit the API accepts — routine, a breakdown, a check. */
const SERVICE_TYPES: VehicleServiceType[] = ["routine", "repair", "inspection"];

const EMPTY_SERVICE = {
  service_date: "", service_type: "routine",
  odometer: "", garage: "", cost: "", notes: "",
};

const EMPTY_INSURANCE = {
  insurance_provider: "", insurance_company: "", insurance_policy_no: "", insurance_expiry: "",
};

/**
 * Is a date due, and how urgently?
 *
 * One rule for both columns, because a lapsed insurance and an overdue service
 * are the same shape of fact: a date that has arrived. Split into "soon" and
 * "due" so the row can warn before the day rather than only after it — an
 * insurance certificate that expires on Friday is a problem on Monday, not on
 * Saturday, and a fleet that only ever learns about a lapse afterwards is one
 * that renews everything late.
 *
 * 30 days for insurance is the notice period a renewal actually needs; a
 * service can be booked in a week.
 */
function dueState(date: string | null | undefined, soonDays: number): "none" | "ok" | "soon" | "due" {
  if (!date) return "none";
  const then = new Date(`${date}T00:00:00`);
  if (Number.isNaN(then.getTime())) return "none";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((then.getTime() - today.getTime()) / 86_400_000);
  if (days <= 0) return "due";
  return days <= soonDays ? "soon" : "ok";
}

/** "in 12 days", "today", "18 days ago" — the gap, not another raw date. */
function dueLabel(date: string | null | undefined): string {
  if (!date) return "";
  const then = new Date(`${date}T00:00:00`);
  if (Number.isNaN(then.getTime())) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((then.getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return "today";
  if (days > 0) return `in ${days} day${days === 1 ? "" : "s"}`;
  return `${-days} day${days === -1 ? "" : "s"} ago`;
}

/**
 * A date cell that turns into a button once the date has arrived.
 *
 * The date alone is a fact nobody acts on — it sat on the detail page and the
 * fleet still ran on expired papers, because seeing "12 Aug" in a column does
 * not tell you it is now September. When it is due the cell offers the one
 * thing somebody would do about it, in the row where they noticed.
 */
function DueCell({
  date, soonDays, actionLabel, actionIcon: Icon, onAct, busy, emptyHint,
}: {
  date: string | null | undefined;
  soonDays: number;
  actionLabel: string;
  actionIcon: typeof Wrench;
  onAct: () => void;
  busy: boolean;
  emptyHint: string;
}) {
  const state = dueState(date, soonDays);

  if (state === "none") {
    return <span className="text-xs text-muted-foreground">{emptyHint}</span>;
  }

  return (
    <div className="min-w-0 space-y-1">
      <div>
        <p className={cn(
          "tabular-nums",
          state === "due" ? "font-medium text-destructive"
            : state === "soon" ? "font-medium text-warning"
              : "text-card-foreground",
        )}>
          {formatDate(date)}
        </p>
        <p className="text-xs text-muted-foreground">{dueLabel(date)}</p>
      </div>
      {/* Only once it is actually due. Offering "Service done" three months
          early is how a schedule gets reset by a mis-click. */}
      {state === "due" && (
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          disabled={busy}
          onClick={(event) => { event.stopPropagation(); onAct(); }}
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Icon className="h-3 w-3" />}
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

export default function Vehicles() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("fleet");

  const [movements, setMovements] = useState<VehicleMovement[]>([]);
  const [staff, setStaff]         = useState<Employee[]>([]);
  const [loading, setLoading]     = useState(true);

  // exclude_on_order: a vehicle bought on a purchase is created `on_order` with
  // no plate and has not arrived — it lives on its purchase request until
  // received, so it is not shown on the fleet list as a real vehicle.
  const list = useServerList<Vehicle>(
    (params) => vehicleApi.list({ ...params, exclude_on_order: "1" }),
    {
      // Oldest first: a fleet list is read as the order vehicles joined it, and
      // newest-first put today's arrival above vans that have been running for
      // years. Any column can still be clicked to ask a different question.
      defaultSort: "created",
      defaultDir: "asc",
      filterKeys: ["status"],
    },
  );

  const [exportOpen, setExportOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Vehicle | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState<number | null>(null);

  /** Paper-record dialogs stay separate so each action asks only what it needs. */
  const [recordingInsurance, setRecordingInsurance] = useState<Vehicle | null>(null);
  const [insuranceForm, setInsuranceForm] = useState(EMPTY_INSURANCE);
  const [recordingFitness, setRecordingFitness] = useState<Vehicle | null>(null);
  const [fitnessExpiry, setFitnessExpiry] = useState("");
  const [paperSaving, setPaperSaving] = useState(false);

  /*
   * "Renew insurance" — asks for the new expiry rather than guessing it.
   *
   * Insurance has no frequency on the record, and a policy is not always
   * twelve months, so there is nothing to derive a new date from. Assuming a
   * year would write a date nobody agreed to onto a legal document's record.
   */
  const suggestedExpiry = () => {
    // A year out is the common case, offered as a starting point that is
    // plainly editable — not as an answer.
    const suggestion = new Date();
    suggestion.setFullYear(suggestion.getFullYear() + 1);
    return suggestion.toISOString().slice(0, 10);
  };

  const openInsurance = (vehicle: Vehicle) => {
    setInsuranceForm({
      insurance_provider: vehicle.insurance_provider ?? "",
      insurance_company: vehicle.insurance_company ?? "",
      insurance_policy_no: vehicle.insurance_policy_no ?? "",
      insurance_expiry: suggestedExpiry(),
    });
    setRecordingInsurance(vehicle);
  };

  const openFitness = (vehicle: Vehicle) => {
    setFitnessExpiry(suggestedExpiry());
    setRecordingFitness(vehicle);
  };

  const saveInsurance = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!recordingInsurance) return;
    if (!insuranceForm.insurance_expiry) { toast.error("Enter the insurance expiry date"); return; }
    setPaperSaving(true);
    try {
      await vehicleApi.recordInsurance(recordingInsurance.id, {
        insurance_provider: insuranceForm.insurance_provider.trim(),
        insurance_company: insuranceForm.insurance_company.trim(),
        insurance_policy_no: insuranceForm.insurance_policy_no.trim(),
        insurance_expiry: insuranceForm.insurance_expiry,
      });
      toast.success(`Insurance recorded for ${recordingInsurance.registration || recordingInsurance.vehicle_code}`);
      setRecordingInsurance(null);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the insurance");
    } finally {
      setPaperSaving(false);
    }
  };

  const saveFitness = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!recordingFitness) return;
    if (!fitnessExpiry) { toast.error("Enter the FC expiry date"); return; }
    setPaperSaving(true);
    try {
      await vehicleApi.recordFitness(recordingFitness.id, { fitness_expiry: fitnessExpiry });
      toast.success(`FC recorded for ${recordingFitness.registration || recordingFitness.vehicle_code}`);
      setRecordingFitness(null);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the FC");
    } finally {
      setPaperSaving(false);
    }
  };
  const exportColumns: Array<ExportColumn<Vehicle>> = [
    { key: "vehicle", label: "Vehicle", value: (r) => r.vehicle_code },
    { key: "registration", label: "Registration", value: (r) => r.registration },
    { key: "type", label: "Type", value: (r) => r.vehicle_type },
    { key: "where", label: "Where", value: (r) => r.is_out ? (r.driver_name ?? "Out") : "In" },
    { key: "status", label: "Status", value: (r) => r.status },
    /* The fields the matching report offers and this list did not. The two
       were written separately and drifted, so the same question asked from
       the page and from Reports produced different spreadsheets. All of
       this is already on the row; nothing extra is fetched. */
    { key: "make",   label: "Make",   value: (r) => r.make ?? "", offByDefault: true },
    { key: "model",  label: "Model",  value: (r) => r.model ?? "", offByDefault: true },
    { key: "hub",    label: "Hub",    value: (r) => r.hub_name ?? "", offByDefault: true },
    { key: "insurer", label: "Insurer", value: (r) => r.insurance_provider ?? "", offByDefault: true },
    { key: "policy", label: "Policy no", value: (r) => r.insurance_policy_no ?? "", offByDefault: true },
    { key: "insurance_to", label: "Insurance to", value: (r) => r.insurance_expiry ?? "", offByDefault: true },
    { key: "fitness_to",   label: "Fitness to",   value: (r) => r.fitness_expiry ?? "", offByDefault: true },
    { key: "service_due",  label: "Service due",  value: (r) => r.next_maintenance_date ?? "", offByDefault: true },
    { key: "last_service", label: "Last service", value: (r) => r.last_maintenance_date ?? "", offByDefault: true },
    { key: "purchased_on", label: "Purchased on", value: (r) => r.purchased_on ?? "", offByDefault: true },
    { key: "cost",   label: "Cost",   value: (r) => String(r.unit_price ?? 0), offByDefault: true },
    { key: "item_code", label: "Item ID", value: (r) => r.item_code ?? "", offByDefault: true },
    { key: "notes",  label: "Notes",  value: (r) => r.notes ?? "", offByDefault: true },
  ];

  /**
   * The fleet counters are their own query, not a reduce over `list.rows`.
   * The table pages at 25; counting what is on screen would make "Fleet: 25"
   * appear the moment a 26th vehicle is added.
   */
  const [allVehicles, setAllVehicles] = useState<Vehicle[]>([]);
  useEffect(() => {
    // Same as the table: on-order placeholders are not fleet yet, so the
    // counters and the trip picker below do not count or offer them.
    vehicleApi.list({ exclude_on_order: "1", per_page: "all" })
      .then((r) => setAllVehicles(r.data ?? []))
      .catch(() => undefined);
  }, [list.pagination?.total]);

  // The trip form's vehicle picker also needs the whole fleet, not a page of it.
  const fleet = {
    total: allVehicles.length,
    out:   allVehicles.filter((v) => v.is_out).length,
  };

  /** Trip dialogs and their current action state. */
  const [tripOpen, setTripOpen]       = useState(false);
  const [tForm, setTForm]             = useState(EMPTY_TRIP);
  const [returning, setReturning]     = useState<VehicleMovement | null>(null);
  const [odoEnd, setOdoEnd]           = useState("");
  const [saving, setSaving]           = useState(false);

  /** The vehicle a service is being recorded against, and what is being said. */
  const [servicing, setServicing]     = useState<Vehicle | null>(null);
  const [sForm, setSForm]             = useState(EMPTY_SERVICE);

  const load = async () => {
    setLoading(true);
    try {
      const m = await vehicleApi.movements();
      setMovements(m.data ?? []);
      list.reload();
    } catch (err) {
      toast.error("Failed to load vehicles: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    vehicleApi.movements()
      .then((m) => setMovements(m.data ?? []))
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    employeeApi.list({ status: "active", per_page: "all" }).then((r) => setStaff(r.data ?? [])).catch(() => undefined);
  }, []);

  const outCount  = fleet.out;
  const openTrips = movements.filter((m) => m.is_open);


  const setT = (k: keyof typeof EMPTY_TRIP, val: string) => setTForm((f) => ({ ...f, [k]: val }));

  const saveTrip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tForm.vehicle_id)  { toast.error("Pick a vehicle"); return; }
    if (!tForm.employee_id) { toast.error("Pick the driver"); return; }
    setSaving(true);
    try {
      await vehicleApi.takeOut({
        vehicle_id:  Number(tForm.vehicle_id),
        employee_id: Number(tForm.employee_id),
        ticket_id:   tForm.ticket_id ? Number(tForm.ticket_id) : undefined,
        purpose:     tForm.purpose.trim(),
        destination: tForm.destination.trim(),
        odometer_start: tForm.odometer_start ? Number(tForm.odometer_start) : undefined,
        notes: tForm.notes.trim(),
      });
      toast.success("Vehicle taken out");
      setTripOpen(false);
      setTForm(EMPTY_TRIP);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not log the trip");
    } finally { setSaving(false); }
  };

  const bringBack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returning) return;
    setSaving(true);
    try {
      await vehicleApi.bringBack(returning.id, { odometer_end: odoEnd ? Number(odoEnd) : undefined });
      toast.success("Vehicle returned");
      setReturning(null);
      setOdoEnd("");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not close the trip");
    } finally { setSaving(false); }
  };

  const setS = (k: keyof typeof EMPTY_SERVICE, val: string) => setSForm((f) => ({ ...f, [k]: val }));

  /** A service is almost always typed up the day it happened, so start there. */
  const openService = (v: Vehicle) => {
    setSForm({ ...EMPTY_SERVICE, service_date: today() });
    setServicing(v);
  };

  const saveService = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!servicing) return;
    if (!sForm.service_date) { toast.error("Pick the service date"); return; }
    if (sForm.cost && Number(sForm.cost) < 0) { toast.error("Cost cannot be negative"); return; }
    setSaving(true);
    try {
      await vehicleApi.addMaintenance(servicing.id, {
        service_date: sForm.service_date,
        service_type: sForm.service_type as VehicleServiceType,
        odometer: sForm.odometer ? Number(sForm.odometer) : undefined,
        garage:   sForm.garage.trim(),
        cost:     sForm.cost ? Number(sForm.cost) : undefined,
        notes:    sForm.notes.trim(),
      });
      toast.success("Service recorded");
      setServicing(null);
      // The server moves the schedule on with the same transaction, so the Due
      // badge on this row is wrong until the list is fetched again.
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the service");
    } finally { setSaving(false); }
  };

  const removeVehicle = async (v: Vehicle) => {
    setLifecycleBusy(v.id);
    try {
      await vehicleApi.remove(v.id);
      toast.success(`${v.registration || v.vehicle_code} permanently deleted`);
      publishDataChange("vehicles", "inventory");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setLifecycleBusy(null);
      setDeleteTarget(null);
    }
  };

  const setVehicleActive = async (vehicle: Vehicle, active: boolean) => {
    setLifecycleBusy(vehicle.id);
    try {
      await vehicleApi.update(vehicle.id, { status: active ? "active" : "retired" });
      toast.success(`${vehicle.registration || vehicle.vehicle_code} is now ${active ? "active" : "inactive"}`);
      publishDataChange("vehicles", "inventory");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the vehicle status");
    } finally {
      setLifecycleBusy(null);
    }
  };

  return (
    <RecordListPage>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Vehicles</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Company vehicles and who has them
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More vehicle actions" />
          <Button variant="outline" onClick={() => { setTForm(EMPTY_TRIP); setTripOpen(true); }}>
            <LogOut className="h-4 w-4" /> Take out
          </Button>
          <Button onClick={() => navigate("/vehicles/new")}>
            <Plus className="h-4 w-4" /> Add Vehicle
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title="Total vehicles" value={String(fleet.total)} subtitle="on the books" icon={Car} />
        <StatCard title="Out now" value={String(outCount)}
                  subtitle={outCount > 0 ? "with a driver" : "all in"} icon={LogOut}
                  subtitleColor={outCount > 0 ? "primary" : "muted"} />
        <StatCard title="Trips logged" value={String(movements.length)} subtitle="all time" icon={LogIn} />
      </div>

      <SegmentedTabs
        tabs={[
          { value: "fleet" as const, label: "Vehicles", count: fleet.total },
          { value: "trips" as const, label: "Trips", count: movements.length },
        ]}
        value={tab}
        onChange={(v) => setTab(v as Tab)}
      />

      {tab === "fleet" && (
        <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
          <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-card-foreground">
              Vehicles ({(list.pagination?.total ?? list.rows.length).toLocaleString("en-IN")})
            </h2>
            <div className="relative w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9" placeholder="Registration, make, driver…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
          </div>
          <ScrollableX>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  <SortableHeader label="Vehicle"      sortKey="code"         activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Registration" sortKey="registration" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Type" sortKey="vehicle_type" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Where" sortKey="out" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Status" sortKey="status" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  {/* The papers and the schedule. "What is due next" is
                      the question this page is opened with, and until now
                      it was the one thing the table could not be asked. */}
                  <SortableHeader label="Insurance" sortKey="insurance" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Fitness (FC)" sortKey="fitness" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Next service" sortKey="next_service" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Actions" align="right" />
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
                  <EmptyTableRow colSpan={9} message="No vehicles found" />
                )}
                {!list.loading && list.rows.map((v) => (
                  <tr key={v.id} className={ROW_OPEN_CLASS}
                      {...rowOpenProps(() => navigate(`/vehicles/${v.id}`))}>
                    <td className="py-3 px-4 font-medium text-card-foreground">{v.vehicle_code}</td>
                    <td className="py-3 px-4 text-card-foreground">{v.registration}</td>
                    <td className="py-3 px-4 text-muted-foreground capitalize">{v.vehicle_type}</td>
                    <td className="py-3 px-4">
                      {v.is_out ? (
                        <span className="text-card-foreground">
                          Out · {dash(v.driver_name)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">In</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border capitalize", statusClass(v.status))}>{v.status === "retired" ? "Inactive" : humanise(v.status)}</Badge>
                    </td>
                    {/* The papers and the schedule, where somebody looking at
                        the fleet will actually see them. Both were recorded and
                        both were invisible outside a vehicle's own page. */}
                    <td className="py-3 px-4">
                      <DueCell
                        date={v.insurance_expiry}
                        soonDays={30}
                        actionLabel="Renew insurance"
                        actionIcon={ShieldCheck}
                        onAct={() => openInsurance(v)}
                        busy={false}
                        emptyHint="Not recorded"
                      />
                    </td>
                    {/* Fitness is the other half of what makes the vehicle
                        legal to be on the road, and it expires on its own
                        schedule — it was recorded, shown on the detail page,
                        and missing from the one screen the fleet is read on. */}
                    <td className="py-3 px-4">
                      <DueCell
                        date={v.fitness_expiry}
                        soonDays={30}
                        actionLabel="Renew fitness"
                        actionIcon={ClipboardCheck}
                        onAct={() => openFitness(v)}
                        busy={false}
                        emptyHint="Not recorded"
                      />
                    </td>
                    <td className="py-3 px-4">
                      <DueCell
                        date={v.next_maintenance_date}
                        soonDays={7}
                        actionLabel="Record service"
                        actionIcon={Wrench}
                        onAct={() => openService(v)}
                        busy={saving && servicing?.id === v.id}
                        emptyHint={v.maintenance_required ? "No date yet" : "Not scheduled"}
                      />
                    </td>
                    {/* Its own click target: opening the record and acting on
                        it are not the same intent. */}
                    <td className="py-3 px-4 text-right">
                      <RowActionsMenu ariaLabel={`Actions for ${v.registration || v.vehicle_code}`}>
                        <DropdownMenuItem onClick={() => navigate(`/vehicles/${v.id}/edit`)}>
                          <Pencil className="h-4 w-4" /> Edit
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => openService(v)}>
                          <Wrench className="h-4 w-4" /> Record service
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => openInsurance(v)}>
                          <ShieldCheck className="h-4 w-4" /> Record insurance
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => openFitness(v)}>
                          <ClipboardCheck className="h-4 w-4" /> Record FC
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          disabled={lifecycleBusy === v.id || v.status === "on_order"}
                          onClick={() => void setVehicleActive(v, v.status === "retired")}
                        >
                          {v.status === "retired"
                            ? <><Power className="h-4 w-4" /> Make active</>
                            : <><PowerOff className="h-4 w-4" /> Make inactive</>}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          disabled={lifecycleBusy === v.id}
                          onClick={() => setDeleteTarget(v)}
                        >
                          <Trash2 className="h-4 w-4" /> Delete permanently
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
                itemLabel="vehicles"
              />
            </div>
          )}
        </div>
      )}

      {tab === "trips" && (
        <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
          <div className="p-4 border-b">
            <h2 className="text-base font-semibold text-card-foreground">Trips</h2>
            <p className="text-xs text-muted-foreground mt-1">
              {openTrips.length} still out. Distance is only known once the closing odometer is entered.
            </p>
          </div>
          <ScrollableX>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  {["Vehicle", "Driver", "Purpose", "Destination", "Out", "Back", "Km", ""].map((h) => (
                    <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading && Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b">
                    {Array.from({ length: 8 }).map((__, j) => (
                      <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                    ))}
                  </tr>
                ))}
                {!loading && movements.length === 0 && (
                  <EmptyTableRow colSpan={8} message="No trips logged yet" />
                )}
                {!loading && movements.map((m) => (
                  <tr key={m.id} className={cn("border-b hover:bg-muted/30 transition-colors", m.is_open && "bg-primary/5")}>
                    <td className="py-3 px-4 font-medium text-card-foreground">{dash(m.registration)}</td>
                    <td className="py-3 px-4 text-card-foreground">{dash(m.employee_name)}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(m.purpose)}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(m.destination)}</td>
                    <td className="py-3 px-4 text-muted-foreground">{formatDateTime(m.taken_at)}</td>
                    <td className="py-3 px-4 text-muted-foreground">
                      {m.returned_at ? formatDateTime(m.returned_at) : <span className="text-primary">still out</span>}
                    </td>
                    <td className="py-3 px-4 text-card-foreground">{m.distance_km ?? "—"}</td>
                    <td className="py-3 px-4">
                      {m.is_open && (
                        <Button variant="outline" size="sm" onClick={() => { setReturning(m); setOdoEnd(""); }}>
                          <LogIn className="h-4 w-4" /> Return
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
        </div>
      )}

      {/* Add vehicle */}

      {/* Take out */}
      <Dialog open={tripOpen} onOpenChange={(v) => { if (!saving) setTripOpen(v); }}>
        <DialogContent className="max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader><DialogTitle>Take a vehicle out</DialogTitle></DialogHeader>
          <form onSubmit={saveTrip} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Vehicle</Label>
              <Select value={tForm.vehicle_id} onValueChange={(v) => setT("vehicle_id", v)}>
                <SelectTrigger><SelectValue placeholder="Only vehicles that are in" /></SelectTrigger>
                <SelectContent>
                  {/* Offering a vehicle that is already out would only produce a
                      409 — the picker filters rather than letting you find out. */}
                  {allVehicles.filter((v) => !v.is_out && v.status === "active").map((v) => (
                    <SelectItem key={v.id} value={String(v.id)}>{v.registration} · {v.make} {v.model}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-driver">Driver</Label>
              {/* Every active employee, deliberately: a vehicle is driven by
                  whoever is going, and narrowing this to field technicians
                  would refuse a trip the manager is actually making. The
                  CONTROL is shared with the box and asset pickers — same
                  staff ID beside the name, same search — so looking a person
                  up works the same wherever the system asks for one. */}
              <RecordCombobox
                id="t-driver"
                options={staff.map(employeeOption)}
                value={tForm.employee_id}
                onChange={(v) => setT("employee_id", v)}
                placeholder="Who is taking it — name or staff ID"
                searchPlaceholder="Name, staff ID, hub or phone…"
                emptyText={staff.length === 0 ? "No active staff" : "Nothing matches"}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="t-purpose">Purpose</Label>
                <Input id="t-purpose" value={tForm.purpose} onChange={(e) => setT("purpose", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="t-dest">Destination</Label>
                <Input id="t-dest" value={tForm.destination} onChange={(e) => setT("destination", e.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-odo">Odometer now</Label>
              <Input id="t-odo" type="number" inputMode="numeric" value={tForm.odometer_start}
                     onChange={(e) => setT("odometer_start", e.target.value)} placeholder="km on the clock" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setTripOpen(false)} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Take out"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Return */}
      <Dialog open={!!returning} onOpenChange={(v) => { if (!saving && !v) setReturning(null); }}>
        <DialogContent className="max-w-md" onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Return {returning?.registration}</DialogTitle>
          </DialogHeader>
          <form onSubmit={bringBack} className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              Taken by {dash(returning?.employee_name ?? null)} on{" "}
              {returning ? formatDateTime(returning.taken_at) : "—"}
              {returning?.odometer_start != null && <> at {returning.odometer_start} km.</>}
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="r-odo">Odometer now</Label>
              <Input id="r-odo" type="number" inputMode="numeric" value={odoEnd}
                     onChange={(e) => setOdoEnd(e.target.value)} placeholder="km on the clock" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setReturning(null)} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Confirm return"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Record a service */}
      <Dialog open={!!servicing} onOpenChange={(v) => { if (!saving && !v) setServicing(null); }}>
        <DialogContent className="max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Record a service — {servicing?.registration}</DialogTitle>
          </DialogHeader>
          <form onSubmit={saveService} className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="s-date">Service date</Label>
                <Input id="s-date" type="date" value={sForm.service_date}
                       onChange={(e) => setS("service_date", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="s-type">Type</Label>
                <Select value={sForm.service_type} onValueChange={(v) => setS("service_type", v)}>
                  <SelectTrigger id="s-type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SERVICE_TYPES.map((t) => (
                      <SelectItem key={t} value={t} className="capitalize">{humanise(t)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="s-odo">Odometer</Label>
                <Input id="s-odo" type="number" inputMode="numeric" value={sForm.odometer}
                       onChange={(e) => setS("odometer", e.target.value)} placeholder="km on the clock" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="s-cost">Cost</Label>
                <Input id="s-cost" type="number" inputMode="decimal" value={sForm.cost}
                       onChange={(e) => setS("cost", e.target.value)} placeholder="what the bill came to" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="s-garage">Garage</Label>
              <Input id="s-garage" value={sForm.garage}
                     onChange={(e) => setS("garage", e.target.value)} placeholder="who did the work" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="s-notes">Notes</Label>
              <Textarea id="s-notes" value={sForm.notes}
                        onChange={(e) => setS("notes", e.target.value)} placeholder="what was actually done" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setServicing(null)} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Record service"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Record insurance */}
      <Dialog open={!!recordingInsurance} onOpenChange={(open) => { if (!open && !paperSaving) setRecordingInsurance(null); }}>
        <DialogContent className="sm:max-w-md" onInteractOutside={(event) => event.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Record insurance — {recordingInsurance?.registration || recordingInsurance?.vehicle_code}</DialogTitle>
          </DialogHeader>
          <form onSubmit={saveInsurance} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="insurance-provider">Insurance provider</Label>
              <Input id="insurance-provider" value={insuranceForm.insurance_provider}
                     onChange={(event) => setInsuranceForm((form) => ({ ...form, insurance_provider: event.target.value }))}
                     placeholder="Company name" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="insurance-company">Policy company</Label>
              <Input id="insurance-company" value={insuranceForm.insurance_company}
                     onChange={(event) => setInsuranceForm((form) => ({ ...form, insurance_company: event.target.value }))}
                     placeholder="Company the policy is held under" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="insurance-policy">Policy number</Label>
              <Input id="insurance-policy" value={insuranceForm.insurance_policy_no}
                     onChange={(event) => setInsuranceForm((form) => ({ ...form, insurance_policy_no: event.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="insurance-expiry">Next expiry date</Label>
              <Input
                id="insurance-expiry"
                type="date"
                value={insuranceForm.insurance_expiry}
                onChange={(event) => setInsuranceForm((form) => ({ ...form, insurance_expiry: event.target.value }))}
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRecordingInsurance(null)} disabled={paperSaving}>Cancel</Button>
              <Button type="submit" disabled={paperSaving}>
                {paperSaving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Record insurance"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Record fitness certificate */}
      <Dialog open={!!recordingFitness} onOpenChange={(open) => { if (!open && !paperSaving) setRecordingFitness(null); }}>
        <DialogContent className="sm:max-w-md" onInteractOutside={(event) => event.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Record FC — {recordingFitness?.registration || recordingFitness?.vehicle_code}</DialogTitle>
          </DialogHeader>
          <form onSubmit={saveFitness} className="space-y-4 py-2">
            {recordingFitness?.fitness_expiry && (
              <p className="text-sm text-muted-foreground">
                Current FC expiry: {formatDate(recordingFitness.fitness_expiry)}
              </p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="fitness-expiry">Next FC expiry date</Label>
              <Input id="fitness-expiry" type="date" value={fitnessExpiry}
                     onChange={(event) => setFitnessExpiry(event.target.value)} required />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRecordingFitness(null)} disabled={paperSaving}>Cancel</Button>
              <Button type="submit" disabled={paperSaving}>
                {paperSaving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Record FC"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* The confirmation was imported and its state was wired up, but the
          dialog itself was never rendered — so Delete on this page set a
          target and did nothing at all. */}
      <ConfirmDeleteDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        onConfirm={() => { if (deleteTarget) void removeVehicle(deleteTarget); }}
        title={`Delete ${deleteTarget?.registration || deleteTarget?.vehicle_code || "this vehicle"}?`}
        description="Permanent deletion is allowed only when this vehicle has no purchase, hub, trip, service, document or other history. If it has been used, the server will refuse deletion; use Make inactive instead."
      />

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-vehicles"
        title="Vehicles"
        filename={`mptv-vehicles-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
      />
    </RecordListPage>
  );
}
