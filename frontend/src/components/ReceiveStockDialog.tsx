import { useEffect, useMemo, useState } from "react";
import { Boxes, Car, CheckCircle2, HardDrive, Loader2, PackageCheck, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SerialUploadButton } from "@/components/SerialUploadButton";
import { goodsReceiptApi } from "@/lib/api/mptv/goodsReceipts";
import { publishDataChange } from "@/lib/dataRefresh";
import { todayIso } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { SerialSheetRow } from "@/lib/serialSheet";
import type { VehicleType } from "@/types/mptv/common";
import type { GoodsReceiptDraftLine } from "@/types/mptv/goodsReceipts";
import type { PurchaseItemKind, PurchaseRequestDetail, PurchaseRequestItem } from "@/types/mptv/purchases";

/**
 * Receive Goods — what actually turned up today.
 *
 * Receiving used to be all or nothing: one press inwarded every line and closed
 * the purchase. Deliveries do not arrive that way. Two of the eight lines come
 * today, five next week, one never — so every line gets its own box, pre-filled
 * with what is still outstanding and freely reduced to zero.
 *
 * Each press writes one numbered goods receipt. Nothing enters inventory until
 * that document exists, and what is still owed is the ordered quantity minus
 * every receipt that has not been voided.
 *
 * What a line asks for depends on what it is. Serial-tracked stock asks for one
 * Serial No per unit. An asset asks for its Serial No too — captured here, not
 * when it was ordered, since a box being ordered has not been made yet — plus
 * its Make when the order left that blank. A vehicle opens its own focused setup
 * form so its identity, papers and service details are confirmed together before
 * it joins the fleet. Plain stock — cable, a drum of wire — is a quantity,
 * because asking for serial numbers on a drum is how people learn to type
 * anything into the box to get past it.
 */
interface UnitRow {
  make: string;
  serial_no: string;
  model: string;
  /** Captured at receiving now, like the serial (stock + asset). */
  expiry: string;
  /** How often an asset is serviced; sets its next-service date. */
  frequency: string;
  /** The latest completed service when this asset is received. */
  lastMaintenance: string;
}

const EMPTY_UNIT: UnitRow = {
  make: "", serial_no: "", model: "", expiry: "", frequency: "", lastMaintenance: "",
};

interface VehicleReceiptDetails {
  registration: string;
  make: string;
  model: string;
  vehicle_type: VehicleType;
  insurance_provider: string;
  insurance_policy_no: string;
  insurance_expiry: string;
  fitness_expiry: string;
  maintenance_required: boolean;
  maintenance_frequency: string;
  last_maintenance_date: string;
  notes: string;
  /** The user opened the focused form and explicitly confirmed these details. */
  confirmed: boolean;
}

const VEHICLE_TYPES: Array<{ value: VehicleType; label: string }> = [
  { value: "bike", label: "Bike" },
  { value: "car", label: "Car" },
  { value: "van", label: "Van" },
  { value: "truck", label: "Truck" },
];

const EMPTY_VEHICLE_DETAILS: VehicleReceiptDetails = {
  registration: "",
  make: "",
  model: "",
  vehicle_type: "bike",
  insurance_provider: "",
  insurance_policy_no: "",
  insurance_expiry: "",
  fitness_expiry: "",
  maintenance_required: false,
  maintenance_frequency: "monthly",
  last_maintenance_date: "",
  notes: "",
  confirmed: false,
};

const vehicleDefaults = (item: PurchaseRequestItem): VehicleReceiptDetails => {
  const rawType = item.vehicle_type ?? "bike";
  const vehicleType = VEHICLE_TYPES.some((option) => option.value === rawType) ? rawType : "bike";
  return {
    ...EMPTY_VEHICLE_DETAILS,
    registration: item.registration ?? EMPTY_VEHICLE_DETAILS.registration,
    make: item.vehicle_make ?? EMPTY_VEHICLE_DETAILS.make,
    model: item.vehicle_model ?? EMPTY_VEHICLE_DETAILS.model,
    vehicle_type: vehicleType,
  };
};

/**
 * How many unit blocks a line opens with.
 *
 * Every line is pre-filled with what is still owed, because that is what
 * usually turns up — but a line for 500 set-top boxes cannot lay out 500 serial
 * boxes on a dialog. Past this the line opens on an empty count, and the desk
 * says how many of them actually arrived today.
 */
const PREFILL_UNITS_MAX = 10;

/** `owed` blank unit rows, up to the cap. */
const blankUnits = (owed: number, model: string, lastMaintenance: string): UnitRow[] =>
  Array.from(
    { length: Math.min(Math.max(0, Math.floor(owed)), PREFILL_UNITS_MAX) },
    () => ({ ...EMPTY_UNIT, model, lastMaintenance }),
  );

/**
 * The service intervals offered at receiving. `yearly` was added for MP TV's
 * annual-service kit (migration to Mptv::MAINTENANCE_MONTHS). Blank is a real
 * answer — "no schedule" — and is why it leads the list.
 */
const FREQUENCY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "none",        label: "No service schedule" },
  { value: "monthly",     label: "Every 1 month" },
  { value: "quarterly",   label: "Every 3 months" },
  { value: "half_yearly", label: "Every 6 months" },
  { value: "yearly",      label: "Every 1 year" },
];

/** A serial-capturing line: serialised stock, or an asset booked in per unit. */
const capturesSerial = (kind: PurchaseItemKind, isSerialised: boolean) =>
  kind === "machine" || (kind === "stock" && isSerialised);

/** A caption above each receiving field, so a bare date input reads as what it is. */
function FieldLabel({ children }: { children: string }) {
  return <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{children}</span>;
}

/**
 * "96 of 100 serial numbers filled" — shown once a line is long enough to scroll,
 * when a blank box somewhere in the middle is no longer visible at a glance.
 */
function UnitCount({ rows }: { rows: UnitRow[] }) {
  if (rows.length <= PREFILL_UNITS_MAX) return null;
  const filled = rows.filter((u) => u.serial_no.trim()).length;
  return (
    <p className={cn("text-xs", filled === rows.length ? "text-emerald-600" : "text-amber-600")}>
      {filled} of {rows.length} serial numbers filled
      {filled < rows.length && " — a unit left blank is not received"}
    </p>
  );
}

const KIND_ICON: Record<PurchaseItemKind, typeof Boxes> = {
  stock: Boxes, machine: HardDrive, vehicle: Car,
};

/**
 * The word for each kind. `machine` is the stored value — the business calls it
 * an asset, and interpolating the raw key printed "A single machine" on screen.
 */
const KIND_NOUN: Record<PurchaseItemKind, string> = {
  stock: "stock item", machine: "asset", vehicle: "vehicle",
};

/** `2.000` → `2`, `90.273` → `90.273`. Quantities are read by people. */
const qtyText = (n: number) => String(Number(n.toFixed(3)));

export function ReceiveStockDialog({ pr, open, onOpenChange, onReceived }: {
  pr: PurchaseRequestDetail | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onReceived: () => void;
}) {
  const [receivedOn, setReceivedOn] = useState(todayIso);
  const [notes, setNotes]   = useState("");
  /** The vendor's own bill / invoice number — it arrives with the goods (migration 207). */
  const [supplierBill, setSupplierBill] = useState("");
  const [units, setUnits]   = useState<Record<number, UnitRow[]>>({});
  const [vehicleDetails, setVehicleDetails] = useState<Record<number, VehicleReceiptDetails>>({});
  const [vehicleEditorId, setVehicleEditorId] = useState<number | null>(null);
  const [qty, setQty]       = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);

  // Only the lines that still owe something. A fully received line on a
  // part-delivered purchase is noise on this screen.
  const outstandingItems = useMemo(
    () => (pr?.items ?? []).filter((i) => (i.outstanding ?? i.quantity) > 0),
    [pr],
  );

  // Start each line at what is still outstanding, since that is what usually
  // turns up, and it makes the common case one press.
  useEffect(() => {
    if (!open || !pr) return;
    const today = todayIso();
    setReceivedOn(today);
    setNotes("");
    setSupplierBill("");
    const u: Record<number, UnitRow[]> = {};
    const vehicles: Record<number, VehicleReceiptDetails> = {};
    const q: Record<number, string> = {};
    for (const item of outstandingItems) {
      const owed = item.outstanding ?? item.quantity;
      const kind = (item.item_kind ?? "stock") as PurchaseItemKind;
      if (kind === "stock" && item.is_serialised) {
        // One Serial No box per unit still owed, ready to fill.
        //
        // These lines used to open EMPTY while every other line opened at its
        // outstanding quantity. A blank line contributes nothing to the receipt
        // and is dropped without a word, so the obvious press — open Receive
        // goods, press Record — booked in the plain lines, left the serialised
        // ones untouched, and dropped the purchase into "partially received".
        // The delivery then had to be received a SECOND time to close, writing a
        // second GRN for goods that arrived in one van.
        u[item.id!] = blankUnits(owed, item.product_name ?? "", today);
      } else if (kind === "machine") {
        // Assets are fungible — a line buys N of the same thing, each serialised
        // one by one — so they open the same way: a block per unit owed. (A line
        // for more than one used to open empty, with the same silent-drop
        // consequence as serialised stock above.)
        u[item.id!] = blankUnits(owed, item.product_name ?? "", today);
      } else if (kind === "vehicle") {
        // One registered unit. It has a focused form rather than squeezing a
        // vehicle record into the receiving table's final cell.
        vehicles[item.id!] = vehicleDefaults(item);
      } else {
        q[item.id!] = qtyText(owed);
      }
    }
    setUnits(u);
    setVehicleDetails(vehicles);
    setVehicleEditorId(null);
    setQty(q);
  }, [open, pr, outstandingItems]);

  if (!pr) return null;

  const setUnit = (itemId: number, i: number, key: keyof UnitRow, value: string) =>
    setUnits((prev) => {
      const rows = [...(prev[itemId] ?? [])];
      rows[i] = { ...rows[i], [key]: value };
      return { ...prev, [itemId]: rows };
    });

  const removeUnit = (itemId: number, i: number) =>
    setUnits((prev) => ({ ...prev, [itemId]: (prev[itemId] ?? []).filter((_, x) => x !== i) }));

  /**
   * Grow or shrink a serialised line's Serial No fields to the quantity being
   * received in this batch. Existing serials are kept as the count changes, so
   * typing 5 then 3 does not wipe the first three that were already entered.
   */
  const setSerialCount = (itemId: number, value: string, owed: number, model: string) =>
    setUnits((prev) => {
      const n = Math.max(0, Math.min(Math.floor(owed), Math.floor(Number(value) || 0)));
      const cur = prev[itemId] ?? [];
      const next = Array.from(
        { length: n },
        (_, i) => cur[i] ?? { ...EMPTY_UNIT, model, lastMaintenance: todayIso() },
      );
      return { ...prev, [itemId]: next };
    });

  /**
   * Fill a line from an uploaded sheet — one unit per serial, exactly as if each
   * had been typed. The sheet sets how many arrive now: 100 serials for a line
   * owing 100 receives all of it; 60 receives 60 and the rest stays outstanding.
   * (The upload has already refused a file holding more than is owed.)
   */
  const loadSerials = (item: PurchaseRequestItem, rows: SerialSheetRow[], fileName: string) => {
    const itemId = item.id!;
    const owed   = Math.floor(item.outstanding ?? item.quantity);
    const today  = todayIso();
    setUnits((prev) => ({
      ...prev,
      [itemId]: rows.map((r) => ({
        ...EMPTY_UNIT,
        model: item.product_name ?? "",
        serial_no: r.serial_no,
        make: r.make ?? "",
        expiry: r.expiry ?? "",
        frequency: r.frequency ?? "",
        lastMaintenance: r.last_maintenance ?? today,
      })),
    }));
    const rest = owed - rows.length;
    toast.success(`${rows.length} serial number${rows.length === 1 ? "" : "s"} loaded from ${fileName}`, {
      description: rest > 0
        ? `${rest} more stay outstanding on ${item.product_name ?? "this line"} for a later receipt.`
        : `Every outstanding unit of ${item.product_name ?? "this line"} is covered.`,
    });
  };

  /** Serials typed or loaded on every OTHER line — one receipt cannot repeat a serial. */
  const serialsOutside = (itemId: number) =>
    Object.entries(units)
      .filter(([id]) => Number(id) !== itemId)
      .flatMap(([, rows]) => rows.map((u) => u.serial_no))
      .filter((s) => s.trim());

  /*
   * The lines this press will NOT book in, and why they are worth naming.
   *
   * A line whose identity fields are blank is deliberately dropped rather than
   * refused: a part delivery is the normal case, and "not that one today" has
   * to be sayable. But dropped SILENTLY it is indistinguishable from a bug —
   * the press appears to work, the purchase stays open, and the same delivery
   * is receivable again. Saying it up front turns a second receipt into a
   * choice instead of a surprise.
   *
   * The test is the same one submit() applies below, so what this warns about
   * and what actually happens can never drift apart.
   */
  const leftBehind = outstandingItems.filter((item) => {
    const itemId = item.id!;
    const kind   = (item.item_kind ?? "stock") as PurchaseItemKind;
    if (kind === "vehicle") {
      const details = vehicleDetails[itemId];
      return !details?.confirmed
        || !details.registration.trim()
        || !details.make.trim()
        || !details.model.trim();
    }
    if (kind === "machine" || (kind === "stock" && item.is_serialised)) {
      return (units[itemId] ?? []).every((u) => !u.serial_no.trim());
    }
    return !(Number(qty[itemId] ?? 0) > 0);
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();

    const lines: GoodsReceiptDraftLine[] = [];
    for (const item of outstandingItems) {
      const itemId = item.id!;
      const owed   = item.outstanding ?? item.quantity;
      const kind   = (item.item_kind ?? "stock") as PurchaseItemKind;

      if (kind === "stock" && item.is_serialised) {
        // A blank row is somebody who added one and did not use it, not an error.
        // Stock has no make — only the Serial No is asked for, and required.
        const rows = (units[itemId] ?? []).filter((u) => u.serial_no.trim());
        if (rows.length === 0) continue;
        if (rows.length > owed) {
          toast.error(`${item.product_name}: only ${qtyText(owed)} outstanding`);
          return;
        }
        lines.push({
          item_id: itemId,
          quantity: rows.length,
          // Stock carries only its Serial No — no make, expiry or schedule.
          units: rows.map((u) => ({
            serial_no: u.serial_no.trim(),
            model: u.model,
          })),
        });
        continue;
      }

      if (kind === "machine") {
        // N fungible units. Each filled Serial No is one unit received now; a
        // blank row is "not that one today", so it stays outstanding for a later
        // receipt. A single-unit line has one row.
        const rows = (units[itemId] ?? []).filter((u) => u.serial_no.trim());
        if (rows.length === 0) continue;
        if (rows.length > owed) {
          toast.error(`${item.product_name}: only ${qtyText(owed)} outstanding`);
          return;
        }
        const needMake = !(item.machine_make ?? "").trim();
        for (let i = 0; i < rows.length; i++) {
          if (needMake && !rows[i].make.trim()) {
            toast.error(`${item.product_name}: unit ${i + 1} needs a Make`);
            return;
          }
        }
        lines.push({
          item_id: itemId,
          quantity: rows.length,
          units: rows.map((u) => {
            const freq = u.frequency && u.frequency !== "none" ? u.frequency : undefined;
            return {
              serial_no: u.serial_no.trim(),
              ...(needMake ? { make: u.make.trim() } : {}),
              ...(u.expiry ? { expiry_date: u.expiry } : {}),
              ...(freq ? { maintenance_frequency: freq } : {}),
              last_maintenance_date: u.lastMaintenance || null,
            };
          }),
        });
        continue;
      }

      if (kind === "vehicle") {
        // One unit. Leaving its details unconfirmed means "not this one today",
        // just like leaving a serialised unit blank.
        const details = vehicleDetails[itemId];
        if (!details?.confirmed) continue;
        lines.push({
          item_id: itemId,
          quantity: 1,
          units: [{
            registration: details.registration.trim().toUpperCase(),
            make: details.make.trim(),
            model: details.model.trim(),
            vehicle_type: details.vehicle_type,
            insurance_provider: details.insurance_provider.trim(),
            insurance_policy_no: details.insurance_policy_no.trim(),
            insurance_expiry: details.insurance_expiry || null,
            fitness_expiry: details.fitness_expiry || null,
            maintenance_required: details.maintenance_required,
            maintenance_frequency: details.maintenance_frequency,
            last_maintenance_date: details.last_maintenance_date || null,
            notes: details.notes.trim(),
            details_confirmed: true,
          }],
        });
        continue;
      }

      const value = Number(qty[itemId] ?? 0);
      if (!value) continue;
      if (value < 0) { toast.error(`${item.product_name}: a receipt cannot be negative`); return; }
      if (value > owed) {
        toast.error(`${item.product_name}: only ${qtyText(owed)} outstanding, cannot receive ${qtyText(value)}`);
        return;
      }
      lines.push({ item_id: itemId, quantity: value });
    }

    if (lines.length === 0) {
      toast.error("Nothing to receive — fill in or confirm at least one line");
      return;
    }

    setSaving(true);
    try {
      const res = await goodsReceiptApi.create({
        purchase_request_id: pr.id,
        received_on: receivedOn,
        supplier_bill_no: supplierBill.trim(),
        notes: notes.trim(),
        lines,
      });
      toast.success(res.message ?? "Goods receipt recorded");
      // Stock, machines and vehicles can all have moved in one press.
      publishDataChange("purchases", "inventory", "stock", "products", "machines", "vehicles", "payables", "ledger");
      onOpenChange(false);
      onReceived();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the receipt");
    } finally {
      setSaving(false);
    }
  };

  const vehicleEditorItem = vehicleEditorId === null
    ? null
    : outstandingItems.find((item) => item.id === vehicleEditorId) ?? null;

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (saving) return;
          if (!next) setVehicleEditorId(null);
          onOpenChange(next);
        }}
      >
        <DialogContent
          className="max-w-5xl max-h-[92vh] overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
        >
        <DialogHeader>
          <DialogTitle>Receive goods against {pr.pr_number}</DialogTitle>
          <p className="text-sm text-muted-foreground">
            Record what physically arrived. Receive in as many batches as it takes —
            whatever is left stays outstanding.
          </p>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4 py-2">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="grn-date">Received on</Label>
              {/* The day the goods arrived, which is not always the day
                  somebody got round to keying it in. */}
              <Input id="grn-date" type="date" max={todayIso()}
                     value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              {/* The number the vendor put on the bill that came with these
                  goods. The first one given also becomes the order's supplier
                  bill and the vendor-ledger reference. */}
              <Label htmlFor="grn-supplier-bill">Supplier bill / invoice no.</Label>
              <Input id="grn-supplier-bill" placeholder={pr?.bill_no || "From the vendor's bill"} maxLength={60}
                     value={supplierBill} onChange={(e) => setSupplierBill(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="grn-notes">Notes</Label>
              <Input id="grn-notes" placeholder="Vehicle no., condition…"
                     value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>

          {outstandingItems.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              Everything on this purchase has been received.
            </p>
          ) : (
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["Item", "Ordered", "Outstanding", "Receive now"].map((h) => (
                      <th key={h} className="text-left py-2 px-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {outstandingItems.map((item) => {
                    const itemId = item.id!;
                    const owed   = item.outstanding ?? item.quantity;
                    const kind   = (item.item_kind ?? "stock") as PurchaseItemKind;
                    const Icon      = KIND_ICON[kind];
                    const serial    = kind === "stock" && !!item.is_serialised;
                    const machine   = kind === "machine";
                    const vehicle   = kind === "vehicle";
                    const needMake  = machine && !(item.machine_make ?? "").trim();
                    const details   = vehicle ? vehicleDetails[itemId] : undefined;
                    const freqSelect = (i: number) => (
                      <Select value={(units[itemId] ?? [])[i]?.frequency || "none"}
                              onValueChange={(v) => setUnit(itemId, i, "frequency", v)}>
                        <SelectTrigger className="h-9"><SelectValue placeholder="Service schedule" /></SelectTrigger>
                        <SelectContent>
                          {FREQUENCY_OPTIONS.map((o) => (
                            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    );

                    return (
                      <tr key={itemId} className="border-b align-top">
                        <td className="py-3 px-3">
                          <div className="flex items-start gap-2">
                            <Icon className="h-4 w-4 shrink-0 mt-0.5 text-muted-foreground" />
                            <div className="min-w-0">
                              <p className="truncate text-card-foreground">{item.product_name}</p>
                              {serial && (
                                <p className="text-xs text-muted-foreground">
                                  One Serial No per unit. If only part of it arrived, lower the
                                  count — the rest stays outstanding for a later receipt.
                                </p>
                              )}
                              {machine && (
                                <p className="text-xs text-muted-foreground">
                                  {owed > 1
                                    ? `A Serial No${needMake ? " and Make" : ""} per unit. If only part of it arrived, lower the count — the rest stays outstanding.`
                                    : `Enter its Serial No${needMake ? " and Make" : ""} to book it in. Leave blank to receive it later.`}
                                </p>
                              )}
                              {vehicle && (
                                <p className="text-xs text-muted-foreground">
                                  Confirm the vehicle identity, papers and service details before
                                  booking it in. Leave it unconfirmed to receive it later.
                                </p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-muted-foreground whitespace-nowrap">
                          {qtyText(item.quantity)} {item.uom}
                        </td>
                        <td className={cn("py-3 px-3 font-medium", owed > 0 ? "text-amber-600" : "text-muted-foreground")}>
                          {qtyText(owed)}
                        </td>
                        <td className="py-3 px-3 w-[30rem]">
                          {serial ? (
                            // Stock is identified by its Serial No alone. Make,
                            // expiry and a service schedule belong to assets, not
                            // to a boxed ONT or set-top box, so they are not asked
                            // here. The desk enters how many arrived in THIS batch
                            // and a Serial No appears for each; the rest stays
                            // outstanding for the next receipt.
                            <div className="space-y-2.5">
                              <div>
                                <FieldLabel>Receiving now</FieldLabel>
                                <Input type="number" min="0" step="1" max={owed} className="h-9 w-40"
                                       placeholder={`How many? (max ${qtyText(owed)})`}
                                       value={(units[itemId] ?? []).length ? String((units[itemId] ?? []).length) : ""}
                                       onChange={(e) => setSerialCount(itemId, e.target.value, owed, item.product_name ?? "")} />
                              </div>
                              {/* A delivery of many: upload the supplier's sheet
                                  instead of typing a serial per box. */}
                              {owed > 1 && (
                                <SerialUploadButton
                                  max={Math.floor(owed)}
                                  maxLabel="are outstanding on this line"
                                  usedElsewhere={serialsOutside(itemId)}
                                  disabled={saving}
                                  onLoaded={(rows, file) => loadSerials(item, rows, file)}
                                />
                              )}
                              <UnitCount rows={units[itemId] ?? []} />
                              <div className={cn("space-y-2.5", (units[itemId] ?? []).length > PREFILL_UNITS_MAX && "max-h-80 overflow-y-auto pr-1")}>
                                {(units[itemId] ?? []).map((u, i) => (
                                  <div key={i} className="flex items-end gap-2">
                                    <div className="flex-1">
                                      <FieldLabel>{`Serial No · unit ${i + 1}`}</FieldLabel>
                                      <Input placeholder="Serial No" value={u.serial_no} className="h-9"
                                             onChange={(e) => setUnit(itemId, i, "serial_no", e.target.value)} />
                                    </div>
                                    <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0"
                                            aria-label="Remove unit" onClick={() => removeUnit(itemId, i)}>
                                      <Trash2 className="h-4 w-4 text-destructive" />
                                    </Button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : machine ? (
                            // Assets: one Serial No per unit. A line for several
                            // grows a block per unit off a "how many arrived" count
                            // (like serialised stock); a single unit shows one block.
                            <div className="space-y-2.5">
                              {owed > 1 && (
                                <div>
                                  <FieldLabel>Receiving now</FieldLabel>
                                  <Input type="number" min="0" step="1" max={owed} className="h-9 w-40"
                                         placeholder={`How many? (max ${qtyText(owed)})`}
                                         value={(units[itemId] ?? []).length ? String((units[itemId] ?? []).length) : ""}
                                         onChange={(e) => setSerialCount(itemId, e.target.value, owed, item.product_name ?? "")} />
                                </div>
                              )}
                              {owed > 1 && (
                                <SerialUploadButton
                                  max={Math.floor(owed)}
                                  maxLabel="are outstanding on this line"
                                  assetColumns
                                  usedElsewhere={serialsOutside(itemId)}
                                  disabled={saving}
                                  onLoaded={(rows, file) => loadSerials(item, rows, file)}
                                />
                              )}
                              {owed > 1 && <UnitCount rows={units[itemId] ?? []} />}
                              <div className={cn("space-y-2.5", (units[itemId] ?? []).length > PREFILL_UNITS_MAX && "max-h-[28rem] overflow-y-auto pr-1")}>
                                {(units[itemId] ?? []).map((u, i) => (
                                  <div key={i} className="rounded-lg border p-3">
                                    {owed > 1 && (
                                      <div className="mb-2 flex items-center justify-between">
                                        <span className="text-xs font-medium text-muted-foreground">Unit {i + 1}</span>
                                        <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0"
                                                aria-label="Remove unit" onClick={() => removeUnit(itemId, i)}>
                                          <Trash2 className="h-4 w-4 text-destructive" />
                                        </Button>
                                      </div>
                                    )}
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                      <div>
                                        <FieldLabel>Serial No</FieldLabel>
                                        <Input placeholder="Serial No" value={u.serial_no} className="h-9"
                                               onChange={(e) => setUnit(itemId, i, "serial_no", e.target.value)} />
                                      </div>
                                      {needMake && (
                                        <div>
                                          <FieldLabel>Make</FieldLabel>
                                          <Input placeholder="Make" value={u.make} className="h-9"
                                                 onChange={(e) => setUnit(itemId, i, "make", e.target.value)} />
                                        </div>
                                      )}
                                      <div>
                                        <FieldLabel>Expiry date</FieldLabel>
                                        <Input type="date" className="h-9" value={u.expiry}
                                               onChange={(e) => setUnit(itemId, i, "expiry", e.target.value)} />
                                      </div>
                                      <div>
                                        <FieldLabel>Maintenance frequency</FieldLabel>
                                        {freqSelect(i)}
                                      </div>
                                      <div>
                                        <FieldLabel>Last maintenance date</FieldLabel>
                                        <Input
                                          type="date"
                                          className="h-9"
                                          max={todayIso()}
                                          value={u.lastMaintenance}
                                          onChange={(e) => setUnit(itemId, i, "lastMaintenance", e.target.value)}
                                        />
                                      </div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : vehicle ? (
                            <div className="space-y-2">
                              <Button
                                type="button"
                                variant={details?.confirmed ? "outline" : "default"}
                                onClick={() => setVehicleEditorId(itemId)}
                              >
                                {details?.confirmed
                                  ? <><Pencil className="h-4 w-4" /> Edit vehicle details</>
                                  : <><Car className="h-4 w-4" /> Enter vehicle details</>}
                              </Button>
                              {details?.confirmed && (
                                <p className="flex items-center gap-1.5 text-xs text-emerald-600">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {details.registration} · {details.make} {details.model}
                                </p>
                              )}
                            </div>
                          ) : (
                            <Input type="number" min="0" step="1" max={owed}
                                   value={qty[itemId] ?? ""}
                                   onChange={(e) => setQty((q) => ({ ...q, [itemId]: e.target.value }))} />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ScrollableX>
          )}

          {/* Said before the press, not discovered after it. */}
          {outstandingItems.length > 0 && leftBehind.length > 0 && (
            <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
              <span className="font-medium">
                {leftBehind.length === outstandingItems.length
                  ? "Nothing is filled in yet"
                  : `${leftBehind.length} line${leftBehind.length === 1 ? "" : "s"} will stay outstanding`}
              </span>
              {": "}
              {leftBehind.map((i) => i.product_name).join(", ")}
              {". "}
              {leftBehind.length === outstandingItems.length
                ? "Fill in what arrived — a line left blank is not received."
                : "This purchase stays open, and you will be asked to receive again to close it."}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || outstandingItems.length === 0}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Recording…</>
                      : <><PackageCheck className="h-4 w-4" /> Record receipt</>}
            </Button>
          </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <VehicleDetailsDialog
        open={vehicleEditorItem !== null}
        itemName={vehicleEditorItem?.product_name ?? "Vehicle"}
        initial={vehicleEditorId === null ? null : vehicleDetails[vehicleEditorId] ?? null}
        onOpenChange={(next) => { if (!next) setVehicleEditorId(null); }}
        onSave={(details) => {
          if (vehicleEditorId === null) return;
          setVehicleDetails((current) => ({ ...current, [vehicleEditorId]: details }));
          setVehicleEditorId(null);
        }}
      />
    </>
  );
}

function VehicleDetailsDialog({ open, itemName, initial, onOpenChange, onSave }: {
  open: boolean;
  itemName: string;
  initial: VehicleReceiptDetails | null;
  onOpenChange: (open: boolean) => void;
  onSave: (details: VehicleReceiptDetails) => void;
}) {
  const [form, setForm] = useState<VehicleReceiptDetails>(() => initial ?? EMPTY_VEHICLE_DETAILS);

  useEffect(() => {
    if (open && initial) setForm(initial);
  }, [open, initial]);

  const set = <K extends keyof VehicleReceiptDetails>(key: K, value: VehicleReceiptDetails[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const registration = form.registration.trim().toUpperCase();
    const make = form.make.trim();
    const model = form.model.trim();
    if (!registration) { toast.error("Registration number is required"); return; }
    if (!make) { toast.error("Vehicle make is required"); return; }
    if (!model) { toast.error("Vehicle model is required"); return; }

    onSave({
      ...form,
      registration,
      make,
      model,
      insurance_provider: form.insurance_provider.trim(),
      insurance_policy_no: form.insurance_policy_no.trim(),
      notes: form.notes.trim(),
      confirmed: true,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Vehicle details — {itemName}</DialogTitle>
          <p className="text-sm text-muted-foreground">
            Confirm the complete vehicle record before it joins the fleet.
          </p>
        </DialogHeader>

        <form onSubmit={save} className="space-y-5 pt-2">
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-card-foreground">Identity</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="receive-vehicle-registration">Registration number <span className="text-destructive">*</span></Label>
                <Input
                  id="receive-vehicle-registration"
                  maxLength={40}
                  placeholder="TN 20 AB 1234"
                  value={form.registration}
                  onChange={(event) => set("registration", event.target.value.toUpperCase())}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="receive-vehicle-type">Vehicle type</Label>
                <Select value={form.vehicle_type} onValueChange={(value) => set("vehicle_type", value as VehicleType)}>
                  <SelectTrigger id="receive-vehicle-type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {VEHICLE_TYPES.map((option) => (
                      <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="receive-vehicle-make">Make <span className="text-destructive">*</span></Label>
                <Input id="receive-vehicle-make" maxLength={120} value={form.make}
                       onChange={(event) => set("make", event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="receive-vehicle-model">Model <span className="text-destructive">*</span></Label>
                <Input id="receive-vehicle-model" maxLength={120} value={form.model}
                       onChange={(event) => set("model", event.target.value)} />
              </div>
            </div>
          </section>

          <section className="space-y-3 border-t pt-4">
            <h3 className="text-sm font-semibold text-card-foreground">Papers</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="receive-vehicle-insurer">Insurer</Label>
                <Input id="receive-vehicle-insurer" maxLength={120} value={form.insurance_provider}
                       onChange={(event) => set("insurance_provider", event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="receive-vehicle-policy">Policy number</Label>
                <Input id="receive-vehicle-policy" maxLength={60} value={form.insurance_policy_no}
                       onChange={(event) => set("insurance_policy_no", event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="receive-vehicle-insurance-expiry">Insurance expires</Label>
                <Input id="receive-vehicle-insurance-expiry" type="date" value={form.insurance_expiry}
                       onChange={(event) => set("insurance_expiry", event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="receive-vehicle-fitness-expiry">Fitness (FC) expires</Label>
                <Input id="receive-vehicle-fitness-expiry" type="date" value={form.fitness_expiry}
                       onChange={(event) => set("fitness_expiry", event.target.value)} />
              </div>
            </div>
          </section>

          <section className="space-y-3 border-t pt-4">
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="pr-4">
                <p className="text-sm font-medium text-card-foreground">Needs scheduled maintenance</p>
                <p className="text-xs text-muted-foreground">Set the service interval before receiving.</p>
              </div>
              <Switch checked={form.maintenance_required}
                      onCheckedChange={(value) => set("maintenance_required", value)} />
            </div>
            {form.maintenance_required && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="receive-vehicle-frequency">Frequency</Label>
                  <Select value={form.maintenance_frequency}
                          onValueChange={(value) => set("maintenance_frequency", value)}>
                    <SelectTrigger id="receive-vehicle-frequency"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {FREQUENCY_OPTIONS.filter((option) => option.value !== "none").map((option) => (
                        <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="receive-vehicle-last-service">Last maintenance date</Label>
                  <Input id="receive-vehicle-last-service" type="date" value={form.last_maintenance_date}
                         onChange={(event) => set("last_maintenance_date", event.target.value)} />
                </div>
              </div>
            )}
          </section>

          <div className="space-y-1.5 border-t pt-4">
            <Label htmlFor="receive-vehicle-notes">Notes</Label>
            <Textarea id="receive-vehicle-notes" rows={2} value={form.notes}
                      onChange={(event) => set("notes", event.target.value)} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit"><CheckCircle2 className="h-4 w-4" /> Use these details</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
