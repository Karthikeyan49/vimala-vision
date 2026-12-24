import { useEffect, useState } from "react";
import { Boxes, Car, HardDrive, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { UomCombobox } from "@/components/UomCombobox";
import { cn } from "@/lib/utils";
import type { PurchaseItemKind } from "@/types/mptv/purchases";

/**
 * Add New Item — the one place a thing enters the system.
 *
 * MP TV buys three kinds of thing and each ends up somewhere different: cable
 * and connectors become a quantity in Stocks and Assets, a set-top box becomes
 * a serial-numbered machine, a van becomes a vehicle. Until now each of those
 * was created on its own page, so the make and serial typed onto a purchase
 * were typed again on the Machines form a week later, and the two records
 * disagreed by the second week.
 *
 * Nothing is created here. The details are handed back to the purchase form as
 * a line, and the server creates the record inside the transaction that saves
 * the request — so a purchase that fails to save leaves no half-made machine
 * behind, and a line that is deleted before saving never existed.
 */
export type NewItemDraft = {
  kind: PurchaseItemKind;
  /** What to show on the line before the record exists. */
  label: string;
  /** Stock: the catalogue entry to create. */
  product?: {
    name: string;
    /** Free text about the item; the SKU is always auto-allocated now. */
    description: string;
    unit: string;
    unit_price: number;
    category: string;
    /** Always true from this form — the serial is captured per unit at receiving. */
    is_serialised: boolean;
    /** null means "no rate recorded" and falls back to the company default. */
    gst_rate: number | null;
    hsn_code: string;
  };
  machine?: {
    // No Asset ID and no Serial No: the code is auto-allocated and the serial is
    // captured per unit at receiving (migration 171).
    make: string;
    model: string;
    category: string;
    name: string;
    unit: string;
    unit_price: number;
    /** null means "no rate recorded" and falls back to the company default. */
    gst_rate: number | null;
    hsn_code: string;
    /** Always "asset": a machine line IS an asset, so it takes an AST- code and
     *  lands on the Assets page rather than defaulting to the stock pool. */
    inventory_class: "asset";
  };
  vehicle?: {
    registration: string;
    make: string;
    model: string;
    vehicle_type: string;
    unit_price: number;
    /** null means no vehicle-specific rate was entered. */
    gst_rate: number | null;
  };
  /** Seeds the line's unit and amount, so the row is not empty on arrival. */
  uom: string;
  unit_price: number;
  /*
   * Seeds the line's GST %, alongside the price.
   *
   * The dialog has always ASKED for a GST rate — it goes on the catalogue
   * record the server creates — but it was only ever sent inside `product` /
   * `machine`, which the purchase line does not read. So the rate typed here
   * reached the item and not the row, and the same number had to be typed a
   * second time into the line to get any tax on the bill.
   *
   * null means "none given", which is not the same as 0: the line leaves the
   * GST box empty and the company default applies, exactly as it does for an
   * item picked from the catalogue.
   */
  gst_rate: number | null;
};

const KINDS: Array<{ value: PurchaseItemKind; label: string; hint: string; icon: typeof Boxes }> = [
  { value: "stock",   label: "Stock",    hint: "Counted by quantity — cable, connectors, spares", icon: Boxes },
  { value: "machine", label: "Assets",   hint: "One serial number per unit — set-top boxes, modems, nodes", icon: HardDrive },
  { value: "vehicle", label: "Vehicles", hint: "One registration per unit — bikes, vans", icon: Car },
];

const EMPTY_STOCK   = {
  is_serialised: true,
  name: "", description: "", unit: "", unit_price: "", category: "", gst_rate: "", hsn_code: "",
};
const EMPTY_MACHINE = {
  make: "", model: "", category: "", name: "",
  unit: "", unit_price: "", gst_rate: "", hsn_code: "",
};
// No registration here: the number plate and the rest of the vehicle's
// operational details are confirmed together when it is received.
const EMPTY_VEHICLE = { make: "", model: "", vehicle_type: "bike", unit_price: "", gst_rate: "" };

export function AddInventoryItemDialog({ open, onOpenChange, onAdd }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onAdd: (draft: NewItemDraft) => void;
}) {
  const [kind, setKind]       = useState<PurchaseItemKind>("stock");
  const [stock, setStock]     = useState(EMPTY_STOCK);
  const [machine, setMachine] = useState(EMPTY_MACHINE);
  const [vehicle, setVehicle] = useState(EMPTY_VEHICLE);

  useEffect(() => {
    if (!open) return;
    setKind("stock");
    setStock(EMPTY_STOCK);
    setMachine(EMPTY_MACHINE);
    setVehicle(EMPTY_VEHICLE);
  }, [open]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();

    if (kind === "stock") {
      const name = stock.name.trim();
      if (!name) { toast.error("What is the stock item called?"); return; }
      onAdd({
        kind: "stock",
        label: name,
        product: {
          name,
          description: stock.description.trim(),
          unit: stock.unit.trim(),
          unit_price: Number(stock.unit_price) || 0,
          category: stock.category.trim(),
          // Serial-tracked unless switched off: on, receiving asks one Serial No
          // per unit; off (cable, remotes), it is received as a quantity.
          is_serialised: stock.is_serialised,
          gst_rate: stock.gst_rate.trim() === "" ? null : Number(stock.gst_rate),
          hsn_code: stock.hsn_code.trim(),
        },
        uom: stock.unit.trim(),
        unit_price: Number(stock.unit_price) || 0,
        gst_rate: stock.gst_rate.trim() === "" ? null : Number(stock.gst_rate),
      });
      onOpenChange(false);
      return;
    }

    if (kind === "machine") {
      // Nothing is required when adding — make, model and name may all be blank;
      // the code is auto-allocated and the Serial No is captured per unit at
      // receiving. The line just falls back to "Asset" for a label.
      onAdd({
        kind: "machine",
        label: [machine.make.trim(), machine.model.trim() || machine.name.trim()]
          .filter(Boolean).join(" ") || machine.name.trim() || "Asset",
        machine: {
          make: machine.make.trim(),
          model: machine.model.trim(),
          category: machine.category.trim(),
          name: machine.name.trim(),
          unit: machine.unit.trim(),
          unit_price: Number(machine.unit_price) || 0,
          // Blank is not 0 — see the note on the field.
          gst_rate: machine.gst_rate.trim() === "" ? null : Number(machine.gst_rate),
          hsn_code: machine.hsn_code.trim(),
          // A machine line is an asset — takes an AST- code, shows on Assets.
          inventory_class: "asset",
        },
        // The line picks up the asset's own unit and price, so the row arrives
        // priced instead of empty.
        uom: machine.unit.trim() || "nos",
        unit_price: Number(machine.unit_price) || 0,
        gst_rate: machine.gst_rate.trim() === "" ? null : Number(machine.gst_rate),
      });
      onOpenChange(false);
      return;
    }

    const price = vehicle.unit_price.trim() === "" ? 0 : Number(vehicle.unit_price);
    const gst = vehicle.gst_rate.trim() === "" ? null : Number(vehicle.gst_rate);
    if (!Number.isFinite(price) || price < 0) { toast.error("Vehicle price must be zero or more"); return; }
    if (gst !== null && (!Number.isFinite(gst) || gst < 0 || gst > 100)) {
      toast.error("Vehicle GST must be between 0 and 100"); return;
    }

    onAdd({
      kind: "vehicle",
      label: [`${vehicle.make.trim()} ${vehicle.model.trim()}`.trim(), vehicle.vehicle_type]
        .filter(Boolean).join(" · ") || vehicle.vehicle_type,
      vehicle: {
        // Blank: the registration is captured when the vehicle is received.
        registration: "",
        make: vehicle.make.trim(),
        model: vehicle.model.trim(),
        vehicle_type: vehicle.vehicle_type,
        unit_price: price,
        gst_rate: gst,
      },
      uom: "nos",
      // Seed the purchase line exactly as stock and assets do, so the same price
      // and GST do not have to be typed a second time in the table.
      unit_price: price,
      gst_rate: gst,
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg max-h-[90vh] overflow-y-auto"
        // Every kind here contains a Select; without this a click on an option
        // reaches the dialog's outside-press handler and closes the form.
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>New Item</DialogTitle>
          <p className="text-sm text-muted-foreground">
            Add something MP TV buys. It is created when the purchase is saved and
            lands in Stock, Assets or Vehicles once it is received.
          </p>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label>Type</Label>
            {/* Three cards rather than a dropdown: the choice decides which
                half of this form you get, so it should not be hidden inside a
                closed list. */}
            <div className="grid gap-2">
              {KINDS.map((k) => {
                const Icon = k.icon;
                const active = kind === k.value;
                return (
                  <button
                    key={k.value}
                    type="button"
                    onClick={() => setKind(k.value)}
                    className={cn(
                      "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                      active ? "border-primary bg-primary/5" : "hover:bg-muted/50",
                    )}
                  >
                    <Icon className={cn("h-5 w-5 shrink-0 mt-0.5", active ? "text-primary" : "text-muted-foreground")} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-card-foreground">{k.label}</span>
                      <span className="block text-xs text-muted-foreground">{k.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {kind === "stock" && (
            <section className="space-y-3 border-t pt-4">
              <div className="space-y-1.5">
                <Label htmlFor="ni-name">Stock name</Label>
                <Input id="ni-name" placeholder="6F OFC cable" value={stock.name}
                       onChange={(e) => setStock((f) => ({ ...f, name: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ni-desc">Description</Label>
                {/* Replaces SKU: the code is always allocated from the ITM
                    sequence now, and what the desk actually wants to note is
                    what the thing is. */}
                <Textarea id="ni-desc" rows={2} placeholder="Spec, gauge, colour — anything worth noting"
                          value={stock.description}
                          onChange={(e) => setStock((f) => ({ ...f, description: e.target.value }))} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Unit</Label>
                  <UomCombobox value={stock.unit} onChange={(v) => setStock((f) => ({ ...f, unit: v }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ni-gst">GST %</Label>
                  {/* Stock carries a rate like anything else, and blank is a
                      real answer — it falls back to the company default at
                      print time, which is not the same as a stored 0%. */}
                  <Input id="ni-gst" type="number" min="0" max="100" step="0.01" placeholder="Default"
                         value={stock.gst_rate}
                         onChange={(e) => setStock((f) => ({ ...f, gst_rate: e.target.value }))} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ni-price">Price</Label>
                  <Input id="ni-price" type="number" min="0" step="0.01" value={stock.unit_price}
                         onChange={(e) => setStock((f) => ({ ...f, unit_price: e.target.value }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ni-hsn">HSN / SAC</Label>
                  <Input id="ni-hsn" inputMode="numeric" maxLength={8} placeholder="4 to 8 digits"
                         value={stock.hsn_code}
                         onChange={(e) => setStock((f) => ({
                           ...f,
                           hsn_code: e.target.value.replace(/\D/g, "").slice(0, 8),
                         }))} />
                </div>
              </div>
              <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                <div className="pr-2">
                  <Label htmlFor="ni-serialised" className="text-sm font-medium text-card-foreground">Tracked by serial number</Label>
                  <p className="text-xs text-muted-foreground">
                    {stock.is_serialised
                      ? "Each unit is booked in with its own Serial No when the goods are received."
                      : "Received as a quantity — no serial number per unit (cable, remotes)."}
                  </p>
                </div>
                <Switch id="ni-serialised" checked={stock.is_serialised}
                        onCheckedChange={(v) => setStock((f) => ({ ...f, is_serialised: v }))} />
              </div>
            </section>
          )}

          {kind === "machine" && (
            <section className="space-y-3 border-t pt-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ni-model">Model</Label>
                  <Input id="ni-model" placeholder="SR-2000" value={machine.model}
                         onChange={(e) => setMachine((f) => ({ ...f, model: e.target.value }))} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Make</Label>
                  <CreatableCombobox
                    optionsKey="mptv_machine_make"
                    value={machine.make}
                    onChange={(v) => setMachine((f) => ({ ...f, make: v }))}
                    placeholder="Syrotech"
                    className="h-10"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ni-name-asset">Name</Label>
                  <Input id="ni-name-asset" placeholder="24-port node" value={machine.name}
                         onChange={(e) => setMachine((f) => ({ ...f, name: e.target.value }))} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground -mt-1">
                The Asset ID is allocated automatically. The Serial No — and the
                Make, if you leave it blank — are captured per unit when the goods
                are received.
              </p>
              {/* Item type is gone: it and Category asked the same question in
                  two boxes — "ONT, EDL, battery" against "Set-top Box, Modem,
                  Amplifier, Node" — and two lists for one answer is two lists
                  that disagree. Category is the one that survives, being the
                  column the rest of the system already groups and reports on.

                  Inventory class is gone too. The three kinds are chosen at the
                  top of this form, so asking again at the bottom whether an
                  asset is an asset was the same question twice. The column keeps
                  its default. */}
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label>Unit</Label>
                  <UomCombobox value={machine.unit} onChange={(v) => setMachine((f) => ({ ...f, unit: v }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ni-aprice">Price</Label>
                  <Input id="ni-aprice" type="number" min="0" step="0.01" placeholder="0.00"
                         value={machine.unit_price}
                         onChange={(e) => setMachine((f) => ({ ...f, unit_price: e.target.value }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ni-agst">GST %</Label>
                  <Input id="ni-agst" type="number" min="0" max="100" step="0.01" placeholder="Default"
                         value={machine.gst_rate}
                         onChange={(e) => setMachine((f) => ({ ...f, gst_rate: e.target.value }))} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ni-ahsn">HSN / SAC</Label>
                {/* Expiry is no longer asked here — like the serial, it belongs to
                    the physical unit and is captured per unit when the goods are
                    received. */}
                <Input id="ni-ahsn" inputMode="numeric" maxLength={8} placeholder="4 to 8 digits" value={machine.hsn_code}
                       onChange={(e) => setMachine((f) => ({ ...f, hsn_code: e.target.value.replace(/\D/g, "").slice(0, 8) }))} />
              </div>
              {/* CGST/SGST versus IGST is NOT asked here. It is derived from the
                  place of supply when the purchase saves — migration 160 — and
                  a typed answer can put the wrong pair of taxes on a legal
                  document. */}
              <p className="text-xs text-muted-foreground">
                Leave GST blank to fall back to the company default rate. The
                expiry, where it goes, who has it and its maintenance schedule are
                set when the asset is received.
              </p>
            </section>
          )}

          {kind === "vehicle" && (
            <section className="space-y-3 border-t pt-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ni-vmake">Make</Label>
                  <Input id="ni-vmake" placeholder="Hero, Bajaj…" value={vehicle.make}
                         onChange={(e) => setVehicle((f) => ({ ...f, make: e.target.value }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ni-vmodel">Model</Label>
                  <Input id="ni-vmodel" value={vehicle.model}
                         onChange={(e) => setVehicle((f) => ({ ...f, model: e.target.value }))} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Type</Label>
                <Select value={vehicle.vehicle_type}
                        onValueChange={(v) => setVehicle((f) => ({ ...f, vehicle_type: v }))}>
                  <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bike">Bike</SelectItem>
                    <SelectItem value="car">Car</SelectItem>
                    <SelectItem value="van">Van</SelectItem>
                    <SelectItem value="truck">Truck</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ni-vprice">Price</Label>
                  <Input id="ni-vprice" type="number" min="0" step="0.01" placeholder="0.00"
                         value={vehicle.unit_price}
                         onChange={(e) => setVehicle((f) => ({ ...f, unit_price: e.target.value }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ni-vgst">GST %</Label>
                  <Input id="ni-vgst" type="number" min="0" max="100" step="0.01" placeholder="Default"
                         value={vehicle.gst_rate}
                         onChange={(e) => setVehicle((f) => ({ ...f, gst_rate: e.target.value }))} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Leave GST blank to use the company default. Registration, papers
                and service details are confirmed when the vehicle is received.
              </p>
            </section>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit"><Plus className="h-4 w-4" /> Add to purchase</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
