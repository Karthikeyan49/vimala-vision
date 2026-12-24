import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Barcode, Building2, CalendarDays, Cpu, HardDrive, Loader2, Pencil, ReceiptText, Send, ShieldCheck, Undo2, UserRound, Wrench } from "lucide-react";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { DetailTimeline, type TimelineItem } from "@/components/DetailTimeline";
import { PaginationBar } from "@/components/PaginationBar";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { inventoryStatusLabel, MachineForm } from "@/pages/Machines";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { employeeApi } from "@/lib/api/mptv/employees";
import { machineApi, machineMovementApi } from "@/lib/api/mptv/machines";
import { serviceCaseApi } from "@/lib/api/mptv/serviceCases";
import { RecordReturnDialog } from "@/components/ServiceDialogs";
import { dash, formatDate, formatDateTime, humanise, inr, statusClass } from "@/lib/mptv";
import { RecordCombobox } from "@/components/RecordCombobox";
import { employeeOption } from "@/lib/employeeOption";
import { cn } from "@/lib/utils";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { Employee } from "@/types/mptv/employees";
import type { MachineDetail as MachineDetailType, MachineMaintenanceRecord } from "@/types/mptv/machines";
import type { ReturnableUnit, ServiceCase } from "@/types/mptv/serviceCases";

/**
 * Machine detail — §6.
 *
 * Everything the inward-entry form captures, plus the two things a list row can
 * never show: where this unit has physically been, and what it has been broken
 * for. The movement ledger is a timeline rather than a table because an `out`
 * with no matching `in` is the entire point of the record — a unit still in
 * somebody's van.
 */
/** How each derived lifecycle event colours its dot on the timeline. */
const HISTORY_TONE: Record<string, TimelineItem["tone"]> = {
  received: "done",
  sold: "active",
  issued_replacement: "warn",
  returned: "done",
  returned_repair: "warn",
  consumed: "warn",
  // Returns & Service (migration 204).
  service_received: "warn",
  service_sent: "warn",
  service_back: "active",
  service_replacement: "warn",
  service_delivered: "done",
  service_restocked: "done",
  service_old_stock: "done",
  service_scrapped: "done",
};

/** The schedule date with the urgency made visible, matching vehicle detail. */
function MaintenanceDueText({ date }: { date: string | null | undefined }) {
  if (!date) return <span className="text-muted-foreground">Not scheduled</span>;

  const [year, month, day] = date.split("-").map(Number);
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dueUtc = Date.UTC(year, month - 1, day);
  const days = Math.round((dueUtc - todayUtc) / 86_400_000);
  const urgent = days <= 0;
  const near = days > 0 && days <= 30;

  return (
    <span className={cn(
      "inline-flex flex-col rounded-md px-2 py-1 font-medium",
      urgent && "bg-destructive/10 text-destructive",
      near && "bg-amber-500/10 text-amber-700 dark:text-amber-400",
      !urgent && !near && "text-card-foreground",
    )}>
      <span>{formatDate(date)}</span>
      <span className="text-xs font-normal opacity-80">
        {days < 0
          ? `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} overdue`
          : days === 0
            ? "Due today"
            : `Due in ${days} day${days === 1 ? "" : "s"}`}
      </span>
    </span>
  );
}

export default function MachineDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [machine, setMachine] = useState<MachineDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [editOpen, setEditOpen] = useState(false);
  const [maintenanceRows, setMaintenanceRows] = useState<MachineMaintenanceRecord[]>([]);
  const [maintenanceLoading, setMaintenanceLoading] = useState(true);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [maintenanceDate, setMaintenanceDate] = useState("");
  const [maintenanceExpiry, setMaintenanceExpiry] = useState("");
  const [maintenanceExpiryBaseline, setMaintenanceExpiryBaseline] = useState("");
  const [maintenanceFrequency, setMaintenanceFrequency] = useState("monthly");
  const [maintenanceNotes, setMaintenanceNotes] = useState("");
  const [maintenanceSaving, setMaintenanceSaving] = useState(false);

  // Issuing the unit to a technician — the movement flow, driven from the asset
  // now that there is no Movements page. `machine_movements` is the only record
  // of who physically holds a unit; `machines` has no technician column.
  const [assignOpen, setAssignOpen] = useState(false);
  const [techId, setTechId]         = useState("");
  const [purpose, setPurpose]       = useState("");
  const [busy, setBusy]             = useState(false);
  const [technicians, setTechnicians] = useState<Employee[]>([]);
  useEffect(() => {
    // A stock unit is not issued to anybody from here, so it does not ask.
    if (machine?.inventory_class !== "asset") {
      setTechnicians([]);
      return;
    }
    // Same dialog as the Assets list, so the same question: only people
    // who actually go out on jobs can be handed a unit.
    employeeApi.list({ status: "active", staff_role: "field_technician", per_page: "all" })
      .then((r) => setTechnicians(r.data ?? [])).catch(() => setTechnicians([]));
  }, [machine?.inventory_class]);

  // Reads the record on mount and again after an edit saves, so the page a user
  // is looking at is the record as it now stands rather than as it was opened.
  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = await machineApi.get(id);
      setMachine(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Asset not found");
      navigate("/machines");
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => { setLoading(true); void load(); }, [load]);

  // The unit's open Returns & Service case, if it is on one — its status is
  // then moved from the case, not from here.
  const [openCase, setOpenCase] = useState<ServiceCase | null>(null);
  const [returnFor, setReturnFor] = useState<ReturnableUnit | null>(null);
  useEffect(() => {
    if (!id) return;
    serviceCaseApi.list({ unit_id: id, status: "open", per_page: 1 })
      .then((r) => setOpenCase(r.data?.[0] ?? null))
      .catch(() => setOpenCase(null));
  }, [id, machine?.status]);

  const loadMaintenance = useCallback(async () => {
    if (!id || machine?.inventory_class !== "asset") {
      setMaintenanceRows([]);
      setMaintenanceLoading(false);
      return;
    }
    setMaintenanceLoading(true);
    try {
      const response = await machineApi.maintenance(id);
      setMaintenanceRows(response.data ?? []);
    } catch {
      // The identity and movement page remains usable if the history migration
      // has not reached a server yet. Saving names the missing migration.
      setMaintenanceRows([]);
    } finally {
      setMaintenanceLoading(false);
    }
  }, [id, machine?.inventory_class]);

  useEffect(() => { void loadMaintenance(); }, [loadMaintenance]);

  // One timeline for the whole life of the unit: the technician out/in ledger
  // and the derived commercial events (received, sold, swapped, re-issued,
  // consumed), merged and shown newest first.
  const historyItems: TimelineItem[] = useMemo(() => {
    if (!machine) return [];
    const fromMovements: TimelineItem[] = (machine.movements ?? []).map((m) => ({
      label: m.direction === "out" ? "Issued out" : "Returned in",
      at: m.moved_at,
      sortAt: m.moved_at,
      by: [m.employee_name, m.ticket_number].filter(Boolean).join(" · ") || null,
      tone: m.direction === "out" ? "warn" : "done",
      description: (
        <>
          {m.purpose && <span className="block">{m.purpose}</span>}
          <span className="block text-xs text-muted-foreground">
            Verified {dash(m.verified_make)} / {dash(m.verified_serial_no)}
            {m.serial_matched === false && (
              <span className="text-destructive"> &middot; serial did not match the record</span>
            )}
          </span>
          {m.notes && <span className="block text-xs text-muted-foreground">{m.notes}</span>}
        </>
      ),
    }));
    const fromHistory: TimelineItem[] = (machine.history ?? []).map((h) => ({
      label: h.title,
      at: h.at,
      sortAt: h.sort_at ?? h.at,
      by: null,
      tone: HISTORY_TONE[h.kind] ?? "done",
      description: h.detail
        ? <span className="block text-xs text-muted-foreground">{h.detail}</span>
        : null,
    }));
    return [...fromMovements, ...fromHistory].sort((a, b) =>
      String(b.sortAt ?? b.at ?? "").localeCompare(String(a.sortAt ?? a.at ?? "")));
  }, [machine]);

  const movementPage = useCardPagedRows(historyItems);
  const maintenancePage = useCardPagedRows(maintenanceRows);

  if (loading) return <PageLoadingSkeleton />;
  if (!machine) return null;

  const isStock = machine.inventory_class === "stock";
  const recordName = isStock ? "stock unit" : "asset";

  // Who has it now: the open "out" with no matching "in". The backend flags it
  // with still_out; the newest movement's direction is the fallback.
  const heldBy = (machine.movements ?? []).find((m) => m.still_out)
    ?? (machine.movements?.[0]?.direction === "out" ? machine.movements[0] : undefined);
  const currentlyOut = !!heldBy;
  // Only a received unit can be handed out; on-order and scrapped are refused by
  // the server anyway, and a sold unit is already with an operator or customer.
  const canIssue = !currentlyOut && machine.status === "in_stock";

  const openMaintenance = () => {
    setMaintenanceDate("");
    setMaintenanceExpiry(machine.expiry_date ?? "");
    setMaintenanceExpiryBaseline(machine.expiry_date ?? "");
    setMaintenanceFrequency(machine.maintenance_frequency ?? "monthly");
    setMaintenanceNotes("");
    setMaintenanceOpen(true);
  };

  const saveMaintenance = async () => {
    const expiryChanged = maintenanceExpiry !== maintenanceExpiryBaseline;
    if (!maintenanceDate && !expiryChanged) {
      toast.error("Enter a maintenance date or change the expiry date");
      return;
    }
    setMaintenanceSaving(true);
    try {
      await machineApi.recordMaintenance(machine.id, {
        ...(maintenanceDate ? {
          maintenance_date: maintenanceDate,
          maintenance_frequency: maintenanceFrequency as MachineDetailType["maintenance_frequency"],
        } : {}),
        ...(expiryChanged ? { expiry_date: maintenanceExpiry || null } : {}),
        notes: maintenanceNotes.trim(),
      });
      toast.success("Maintenance record saved");
      setMaintenanceOpen(false);
      await Promise.all([load(), loadMaintenance()]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record maintenance");
    } finally {
      setMaintenanceSaving(false);
    }
  };

  const issueToTech = async () => {
    if (!techId) { toast.error("Pick a technician"); return; }
    setBusy(true);
    try {
      await machineMovementApi.create({
        machine_id: machine.id,
        employee_id: Number(techId),
        direction: "out",
        purpose: purpose.trim() || undefined,
      });
      toast.success("Issued to technician");
      setAssignOpen(false); setTechId(""); setPurpose("");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not issue the unit");
    } finally { setBusy(false); }
  };

  const markReturned = async () => {
    if (!heldBy) return;
    setBusy(true);
    try {
      await machineMovementApi.create({
        machine_id: machine.id,
        employee_id: heldBy.employee_id,
        direction: "in",
      });
      toast.success("Marked returned");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not log the return");
    } finally { setBusy(false); }
  };

  return (
    <RecordDetailPage>
      {/* A unit is identified by its serial and located by its hub, and those
          are the two things asked about it on the phone. Both were previously
          three cards down. */}
      <RecordProfileHeader
        backTo={isStock ? "/inventory/stock" : "/inventory/assets"}
        backLabel={isStock ? "Stock" : "Assets"}
        crumb={machine.machine_id}
        icon={HardDrive}
        eyebrow={machine.machine_id}
        status={
          <Badge className={cn("border capitalize", statusClass(machine.status))}>
            {inventoryStatusLabel(machine.status, machine.inventory_class)}
          </Badge>
        }
        title={isStock ? (machine.name || machine.item_type || machine.machine_id) : machine.machine_id}
        subtitle={isStock ? undefined : (
          <>
            <Cpu className="h-3.5 w-3.5" aria-hidden />
            <span>{`${dash(machine.make)} ${dash(machine.model)}`}</span>
            <span aria-hidden>·</span>
            <span>{humanise(machine.inventory_class)}</span>
          </>
        )}
        facts={isStock
          ? [
              { icon: Barcode, label: "Serial no", value: machine.serial_no ?? "" },
              { icon: ReceiptText, label: "Sale", value: machine.sold_to?.sale_code ?? "Not sold" },
              { icon: UserRound, label: "Sold to", value: machine.sold_to?.party_name ?? "" },
            ]
          : [
              { icon: Barcode, label: "Serial no", value: machine.serial_no ?? "" },
              { icon: Building2, label: "Hub", value: machine.hub_name ?? "" },
              { icon: CalendarDays, label: "On date", value: machine.on_date ? formatDate(machine.on_date) : "" },
              {
                icon: ShieldCheck, label: "Expiry",
                value: machine.expiry_date ? formatDate(machine.expiry_date) : "",
              },
            ]}
        actions={
          <>
            {openCase ? (
              <Button size="sm" variant="outline" onClick={() => navigate(`/inventory/service/${openCase.id}`)}>
                <Wrench className="h-4 w-4" /> In service · {openCase.case_code}
              </Button>
            ) : isStock && (machine.status === "issued" || machine.status === "active") ? (
              <Button size="sm" variant="outline" onClick={() => setReturnFor({
                id: machine.id,
                machine_id: machine.machine_id,
                item_name: machine.name || machine.item_type || machine.model || "",
                serial_no: machine.serial_no ?? null,
                mac_address: machine.mac_address ?? "",
                status: machine.status,
                holder: machine.sold_to ? {
                  party_type: machine.sold_to.party_type,
                  customer_id: machine.sold_to.party_type === "customer" ? machine.sold_to.party_id : null,
                  operator_id: machine.sold_to.party_type === "operator" ? machine.sold_to.party_id : null,
                  party_name: machine.sold_to.party_name,
                  sale_id: machine.sold_to.sale_id,
                  sale_code: machine.sold_to.sale_code,
                  via: "sale",
                } : null,
              })}>
                <Undo2 className="h-4 w-4" /> Record return
              </Button>
            ) : null}
            {currentlyOut ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void markReturned()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />} Mark returned
              </Button>
            ) : !isStock && canIssue ? (
              <Button size="sm" variant="outline" onClick={() => setAssignOpen(true)}>
                <Send className="h-4 w-4" /> Issue to technician
              </Button>
            ) : null}
            <Button size="sm" onClick={() => setEditOpen(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
          </>
        }
      />

      <RecordReturnDialog
        open={!!returnFor}
        preset={returnFor}
        onOpenChange={(v) => { if (!v) setReturnFor(null); }}
        onDone={(created) => { setReturnFor(null); navigate(`/inventory/service/${created.id}`); }}
      />

      {/* Issuing the unit to a technician creates the "out" movement — the same
          record the deleted Movements page wrote, now made from the asset. */}
      {!isStock && (
        <Dialog open={assignOpen} onOpenChange={(v) => { if (!busy) setAssignOpen(v); }}>
          <DialogContent onInteractOutside={(e) => e.preventDefault()}>
            <DialogHeader><DialogTitle>Issue {machine.machine_id} to a technician</DialogTitle></DialogHeader>
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label htmlFor="mv-tech">Technician</Label>
                {/* The same control as the Assets list, so looking a
                    technician up works identically wherever a unit is
                    handed over: searchable, and the staff ID beside the
                    name. The role suffix went with the filter — every row
                    is a field technician now, so printing it on all of
                    them said nothing. */}
                <RecordCombobox
                  id="mv-tech"
                  options={technicians.map(employeeOption)}
                  value={techId}
                  onChange={setTechId}
                  placeholder="Choose a technician — name or staff ID"
                  searchPlaceholder="Name, staff ID or phone…"
                  emptyText={technicians.length === 0
                    ? "No active field technicians"
                    : "Nothing matches"}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mv-purpose">Purpose</Label>
                <Input id="mv-purpose" placeholder="Install, repair visit…" value={purpose}
                       onChange={(e) => setPurpose(e.target.value)} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setAssignOpen(false)}>Cancel</Button>
              <Button disabled={busy} onClick={() => void issueToTech()}>
                {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Issuing…</> : <><Send className="h-4 w-4" /> Issue</>}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {!isStock && (
        <Dialog open={maintenanceOpen} onOpenChange={(open) => { if (!maintenanceSaving) setMaintenanceOpen(open); }}>
          <DialogContent className="sm:max-w-lg" onInteractOutside={(event) => event.preventDefault()}>
            <DialogHeader>
              <DialogTitle>Record maintenance or expiry — {machine.machine_id}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="asset-maintenance-date">Maintenance completed on</Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => setMaintenanceDate(new Date().toISOString().slice(0, 10))}
                  >
                    Mark done today
                  </Button>
                </div>
                <Input
                  id="asset-maintenance-date"
                  type="date"
                  max={new Date().toISOString().slice(0, 10)}
                  value={maintenanceDate}
                  onChange={(event) => setMaintenanceDate(event.target.value)}
                />
              </div>
              {maintenanceDate && (
                <div className="space-y-1.5">
                  <Label htmlFor="asset-maintenance-frequency">Maintenance frequency</Label>
                  <Select value={maintenanceFrequency} onValueChange={setMaintenanceFrequency}>
                    <SelectTrigger id="asset-maintenance-frequency"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="monthly">Monthly once</SelectItem>
                      <SelectItem value="quarterly">Quarterly once</SelectItem>
                      <SelectItem value="half_yearly">Every 6 months</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="asset-expiry-date">Next expiry date</Label>
                <Input
                  id="asset-expiry-date"
                  type="date"
                  value={maintenanceExpiry}
                  onChange={(event) => setMaintenanceExpiry(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">Change this only when the asset's expiry has been renewed or corrected.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="asset-maintenance-notes">Notes</Label>
                <Input
                  id="asset-maintenance-notes"
                  value={maintenanceNotes}
                  onChange={(event) => setMaintenanceNotes(event.target.value)}
                  placeholder="Work completed, supplier, reference… (optional)"
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={maintenanceSaving} onClick={() => setMaintenanceOpen(false)}>
                Cancel
              </Button>
              <Button type="button" disabled={maintenanceSaving} onClick={() => void saveMaintenance()}>
                {maintenanceSaving
                  ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</>
                  : <>Save record</>}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* The same dialog the list page opens, driven from the record already on
          screen — so editing never means going back to find the row again. */}
      <MachineForm
        open={editOpen}
        onOpenChange={setEditOpen}
        item={machine}
        defaultClass={machine.inventory_class}
        onSuccess={() => { setEditOpen(false); void load(); }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title={isStock ? "Stock details" : "Identity"}>
            <DetailFieldGrid>
              <InlineField label={isStock ? "Stock ID" : "Asset ID"} value={machine.machine_id} />
              {isStock && <InlineField label="Stock name" value={machine.name} />}
              {!isStock && <InlineField label="Name" value={machine.name} />}
              <InlineField label="Make" value={machine.make} />
              <InlineField label="Model" value={machine.model} />
              <InlineField label="Serial No" value={machine.serial_no} />
              <InlineField label="Status" display={inventoryStatusLabel(machine.status, machine.inventory_class)} />
              {!isStock && <InlineField label="Unit" value={machine.unit} />}
              {!isStock && <InlineField label="Price" display={machine.unit_price ? inr(machine.unit_price) : "—"} />}
              {!isStock && (
                <InlineField
                  label="GST"
                  display={machine.gst_rate == null ? "Company default" : `${machine.gst_rate}%`}
                />
              )}
              {!isStock && <InlineField label="HSN / SAC" value={machine.hsn_code} />}
              {isStock && <InlineField label="Buying price" display={machine.buy_price ? inr(machine.buy_price) : "—"} />}
              {isStock && (
                <InlineField
                  label="Buying GST"
                  display={machine.buy_gst_rate == null ? "Company default" : `${machine.buy_gst_rate}%`}
                />
              )}
              {isStock && <InlineField label="Selling price" display={machine.unit_price ? inr(machine.unit_price) : "—"} />}
              {isStock && (
                <InlineField
                  label="Selling GST"
                  display={machine.gst_rate == null ? "Company default" : `${machine.gst_rate}%`}
                />
              )}
              {isStock && <InlineField label="HSN / SAC" value={machine.hsn_code} />}
            </DetailFieldGrid>
          </SectionCard>

          {!isStock && <SectionCard title="Placement">
            <DetailFieldGrid>
              {currentlyOut && (
                <InlineField label="Held by" value={`${heldBy?.employee_name ?? "A technician"} (out with a technician)`} />
              )}
              <InlineField label="Hub" value={machine.hub_name} />
            </DetailFieldGrid>
          </SectionCard>}

          {/*
            Only for a unit that has actually gone out on a sale. An unsold unit
            gets no empty "Sold to — —" card: the absence of this card is the
            answer, and a card of dashes reads like missing data rather than a
            unit still on the books.

            The buyer's name links to whichever register they live in — a sale
            names an operator or a customer, never both — so "who has it" is one
            click from here, and the customer and operator pages already list
            what they bought coming back the other way.
          */}
          {isStock && machine.sold_to && (
            <SectionCard title="Sold to" subtitle="This unit has left the business">
              <DetailFieldGrid>
                <InlineField
                  label={machine.sold_to.party_type === "customer" ? "Customer" : "Operator"}
                  display={
                    machine.sold_to.party_name
                      ? <Link
                          className="text-primary hover:underline"
                          to={machine.sold_to.party_type === "customer"
                            ? `/customers/${machine.sold_to.party_id}`
                            : `/operators/${machine.sold_to.party_id}`}>
                          {machine.sold_to.party_name}
                        </Link>
                      : "—"
                  }
                />
                <InlineField
                  label="Sale"
                  display={<Link className="text-primary hover:underline" to={`/sales/${machine.sold_to.sale_id}`}>{machine.sold_to.sale_code}</Link>}
                />
                <InlineField label="Sold on" display={machine.sold_to.sold_on ? formatDate(machine.sold_to.sold_on) : "—"} />
                <InlineField label="Payment" display={dash(machine.sold_to.payment_mode)} />
              </DetailFieldGrid>
            </SectionCard>
          )}

          {!isStock && <SectionCard
            title="Lifecycle and maintenance"
            headerAction={
              <Button type="button" size="sm" onClick={openMaintenance}>
                <Wrench className="h-4 w-4" /> Record maintenance
              </Button>
            }
          >
            <DetailFieldGrid>
              <InlineField label="On date"          display={formatDate(machine.on_date)} />
              <InlineField label="Expiry date"      display={formatDate(machine.expiry_date)} />
              <InlineField label="Maintenance"      value={machine.maintenance_required} />
              <InlineField label="Frequency"        display={humanise(machine.maintenance_frequency)} />
              <InlineField label="Last maintenance" display={formatDate(machine.last_maintenance_date)} />
              <InlineField label="Next maintenance" display={<MaintenanceDueText date={machine.next_maintenance_date} />} />
              <InlineField label="From purchase request" value={machine.purchase_request_id} />
            </DetailFieldGrid>
          </SectionCard>}

          {!isStock && (
            <SectionCard
              title="Maintenance and expiry history"
              subtitle="Every marked service or expiry change, newest first"
              bodyPadding=""
            >
              <ScrollableX>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      {["Recorded", "Action", "Maintenance", "Expiry", "Next maintenance", "Notes"].map((heading) => (
                        <th key={heading} className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {maintenanceLoading && Array.from({ length: 5 }).map((_, index) => (
                      <tr key={index} className="border-b">
                        {Array.from({ length: 6 }).map((__, cell) => (
                          <td key={cell} className="px-4 py-3"><Skeleton className="h-4 w-20" /></td>
                        ))}
                      </tr>
                    ))}
                    {!maintenanceLoading && maintenanceRows.length === 0 && (
                      <EmptyTableRow colSpan={6} message="No maintenance or expiry action has been recorded yet" />
                    )}
                    {!maintenanceLoading && maintenancePage.rows.map((entry) => {
                      const action = entry.maintenance_recorded && entry.expiry_recorded
                        ? "Maintenance + expiry"
                        : entry.maintenance_recorded ? "Maintenance" : "Expiry";
                      return (
                        <tr key={entry.id} className="border-b transition-colors hover:bg-muted/30">
                          <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{formatDateTime(entry.created_at)}</td>
                          <td className="px-4 py-3"><Badge variant="outline">{action}</Badge></td>
                          <td className="px-4 py-3 text-card-foreground whitespace-nowrap">
                            {entry.maintenance_recorded ? formatDate(entry.maintenance_date) : "—"}
                          </td>
                          <td className="px-4 py-3 text-card-foreground whitespace-nowrap">
                            {entry.expiry_recorded
                              ? (entry.expiry_date ? formatDate(entry.expiry_date) : "Cleared")
                              : "—"}
                          </td>
                          <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                            {entry.maintenance_recorded ? formatDate(entry.next_maintenance_date) : "—"}
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">{dash(entry.notes)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollableX>
              {!maintenanceLoading && maintenancePage.total > CARD_PAGE_SIZES[0] && (
                <div className="border-t px-4 py-3">
                  <PaginationBar
                    page={maintenancePage.page}
                    totalPages={maintenancePage.totalPages}
                    total={maintenancePage.total}
                    onPage={maintenancePage.setPage}
                    perPage={maintenancePage.size}
                    onPerPage={maintenancePage.setSize}
                    sizes={CARD_PAGE_SIZES}
                    itemLabel="records"
                  />
                </div>
              )}
            </SectionCard>
          )}

          {machine.notes && (
            <SectionCard title="Notes">
              <p className="text-sm text-card-foreground whitespace-pre-line">{machine.notes}</p>
            </SectionCard>
          )}

        </div>

        <div className="space-y-6">
          <SectionCard
            title="History"
            subtitle={isStock
              ? "Received, sold, swapped back into stock, and re-issued"
              : "Received, issued to technicians, and returned"}
          >
            <DetailTimeline items={movementPage.rows} empty="Nothing has happened to this unit yet" />
            {movementPage.total > 0 && (
              <div className="border-t mt-4 pt-3">
                <PaginationBar
                  page={movementPage.page}
                  totalPages={movementPage.totalPages}
                  total={movementPage.total}
                  onPage={movementPage.setPage}
                  perPage={movementPage.size}
                  onPerPage={movementPage.setSize}
                  sizes={CARD_PAGE_SIZES}
                  itemLabel="events"
                />
              </div>
            )}
          </SectionCard>

          <SectionCard title="Record">
            <DetailFieldGrid cols={2}>
              <InlineField label="Created" display={formatDateTime(machine.created_at)} />
              <InlineField label="Updated" display={formatDateTime(machine.updated_at)} />
            </DetailFieldGrid>
          </SectionCard>
        </div>
      </div>
    </RecordDetailPage>
  );
}
