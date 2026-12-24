import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Boxes, Car, HardDrive, List, Loader2, NotebookPen, Package, Receipt, Save, Shapes, Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { FormPage } from "@/components/FormPage";
import { FormSection } from "@/components/FormSection";
import { UomCombobox } from "@/components/UomCombobox";
import { markFormSaved, useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { machineApi } from "@/lib/api/mptv/machines";
import { productApi } from "@/lib/api/mptv/products";
import { vehicleApi } from "@/lib/api/mptv/vehicles";
import { publishDataChange } from "@/lib/dataRefresh";
import { cn } from "@/lib/utils";
import type { VehicleType } from "@/types/mptv/common";
import type { Machine } from "@/types/mptv/machines";
import type { Product } from "@/types/mptv/products";
import type { Vehicle } from "@/types/mptv/vehicles";

/**
 * Item create / edit — a full page, both times.
 *
 * An item is one of three different records behind one front door: a stock
 * product, an asset, or a vehicle. The kind decides which half of the form you
 * get, so it is picked from three cards rather than hidden inside a closed
 * dropdown — and on edit it is locked, because an item cannot turn from a
 * vehicle into a stock line. That is a different record.
 *
 * Both used to be a popup over the Items list, and the popup was doing a page's
 * job badly: "add" opened a dialog stretched to the whole viewport, which
 * scrolls inside the page's own scroll, has no address of its own, and stacks a
 * second dialog on top of itself the moment a discard prompt or a select opens.
 * Now they are one page at their own URL, the same shape as Add Vehicle — see
 * `FormPage` for why a record form is never a dialog.
 *
 * The edit route carries the kind (`/inventory/items/:kind/:id/edit`) because
 * these three ids come from three different sequences: 41 is a valid row in all
 * of them, and only the URL says which table to read.
 */

type ItemKind = "asset" | "stock" | "vehicle";

const KIND_META: Record<ItemKind, { label: string; plural: string; hint: string; icon: typeof Boxes }> = {
  asset:   { label: "Asset",   plural: "Assets",   hint: "One serial number per unit — set-top boxes, modems, nodes", icon: HardDrive },
  stock:   { label: "Stock",   plural: "Stock",    hint: "Counted by quantity — cable, connectors, spares",           icon: Boxes },
  vehicle: { label: "Vehicle", plural: "Vehicles", hint: "Bikes, cars and vans on the fleet",                         icon: Car },
};
const KIND_ORDER: ItemKind[] = ["asset", "stock", "vehicle"];
const VEHICLE_TYPES: VehicleType[] = ["bike", "car", "van", "truck"];

// Serial-tracked by default (switch on the form): a unit's Serial No is captured at receiving, so
// every stock item added here asks for one per unit when the goods arrive.
// Stock keeps buying and selling apart (migration 187): `unit_price`/`gst_rate`
// are the SELL figures the sale line and tax invoice read; `buy_price`/`buy_gst_rate`
// are what the supplier charged.
const EMPTY_STOCK = { name: "", description: "", unit: "", buy_price: "", buy_gst_rate: "", unit_price: "", is_serialised: true, gst_rate: "", hsn_code: "" };
// No Asset ID and no Serial No: the code is auto-allocated and the serial is
// captured per unit at receiving (migration 171). Everything else an asset
// carries lives here too, so this form and the Asset edit form ask the same
// questions — only Serial No and Status are held back for the physical unit.
const EMPTY_ASSET = {
  make: "", model: "", name: "", unit: "", unit_price: "", gst_rate: "", hsn_code: "",
  expiry_date: "", maintenance_required: false, maintenance_frequency: "monthly",
  last_maintenance_date: "", notes: "",
};
// No registration either — it comes off the delivery note at receiving.
const EMPTY_VEHICLE = { make: "", model: "", vehicle_type: "bike" as VehicleType, unit_price: "", gst_rate: "", hsn_code: "" };

/**
 * Price and tax, as the API wants them, for any of the three kinds.
 *
 * The one subtlety is `gst_rate`: an empty box sends `null`, not 0. The server
 * treats NULL as "nobody has said" and falls back to the tenant's default rate
 * when the invoice prints, whereas a stored 0 prints a tax invoice showing no
 * tax — which looks finished and is wrong. See migration 160.
 */
function taxBody(f: { unit_price: string; gst_rate: string; hsn_code: string }) {
  return {
    unit_price: Number(f.unit_price) || 0,
    gst_rate: f.gst_rate.trim() === "" ? null : Number(f.gst_rate),
    hsn_code: f.hsn_code.trim(),
  };
}

export default function InventoryItemForm() {
  const { kind: kindParam, id } = useParams();
  const navigate = useNavigate();
  const isEdit = !!id;
  const confirmDiscard = useDiscardConfirm();

  const [kind, setKind]       = useState<ItemKind>(
    KIND_ORDER.includes(kindParam as ItemKind) ? (kindParam as ItemKind) : "stock",
  );
  const [stock, setStock]     = useState(EMPTY_STOCK);
  const [asset, setAsset]     = useState(EMPTY_ASSET);
  const [vehicle, setVehicle] = useState(EMPTY_VEHICLE);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving]   = useState(false);
  const [dirty, setDirty]     = useState(false);
  const [name, setName]       = useState("");
  // What an edited stock item held when it was opened, so switching serial
  // tracking on or off can say what happens to the units already counted.
  const [origStock, setOrigStock] = useState<{ serialised: boolean; count: number } | null>(null);

  useUnsavedChanges(dirty, "inventory-item-form");

  useEffect(() => {
    if (!id) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);

    // Which table to read is carried in the URL, because these three ids come
    // from three different sequences and 41 is a valid row in all of them.
    const fetch = kind === "stock"
      ? productApi.get(id).then((r) => {
          const p = r.data as Product | undefined;
          if (!p || cancelled) return;
          setName(p.name ?? "");
          setOrigStock({
            serialised: !!p.is_serialised,
            count: p.is_serialised ? Number(p.serialised_in_stock ?? 0) : Number(p.stock_qty ?? 0),
          });
          setStock({
            name: p.name ?? "", description: p.description ?? "", unit: p.unit ?? "",
            buy_price: p.buy_price ? String(p.buy_price) : "",
            buy_gst_rate: p.buy_gst_rate === null || p.buy_gst_rate === undefined ? "" : String(p.buy_gst_rate),
            unit_price: p.unit_price ? String(p.unit_price) : "",
            is_serialised: !!p.is_serialised,
            // "" for an unset rate, never "0" — see the note on the GST field.
            gst_rate: p.gst_rate === null || p.gst_rate === undefined ? "" : String(p.gst_rate),
            hsn_code: p.hsn_code ?? "",
          });
        })
      : kind === "asset"
        ? machineApi.get(id).then((r) => {
            const m = r.data as Machine | undefined;
            if (!m || cancelled) return;
            setName(m.name || m.model || "");
            setAsset({
              make: m.make ?? "", model: m.model ?? "",
              name: m.name ?? "", unit: m.unit ?? "",
              unit_price: m.unit_price ? String(m.unit_price) : "",
              gst_rate: m.gst_rate === null || m.gst_rate === undefined ? "" : String(m.gst_rate),
              hsn_code: m.hsn_code ?? "",
              expiry_date: m.expiry_date ?? "",
              maintenance_required: Boolean(m.maintenance_required),
              maintenance_frequency: m.maintenance_frequency ?? "monthly",
              last_maintenance_date: m.last_maintenance_date ?? "",
              notes: m.notes ?? "",
            });
          })
        : vehicleApi.get(id).then((r) => {
            const v = r.data as Vehicle | undefined;
            if (!v || cancelled) return;
            setName(v.registration || [v.make, v.model].filter(Boolean).join(" "));
            setVehicle({
              make: v.make ?? "", model: v.model ?? "",
              vehicle_type: v.vehicle_type,
              unit_price: v.unit_price ? String(v.unit_price) : "",
              gst_rate: v.gst_rate === null || v.gst_rate === undefined ? "" : String(v.gst_rate),
              hsn_code: v.hsn_code ?? "",
            });
          });

    fetch
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Could not load this item");
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        // Loading the record is not the user typing in it.
        setDirty(false);
      });
    return () => { cancelled = true; };
  }, [id, kind]);

  const leave = () => navigate("/inventory/items", { replace: true });
  const kindMeta = KIND_META[kind];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (kind === "stock") {
        if (!stock.name.trim()) { toast.error("What is the stock item called?"); return; }
        const body: Partial<Product> = {
          name: stock.name.trim(),
          // SKU is auto-allocated by the server; the desk describes the item.
          description: stock.description.trim(),
          unit: stock.unit.trim(),
          is_serialised: stock.is_serialised,
          // taxBody carries the SELLING figures (unit_price/gst_rate/hsn); the
          // buying half is stock-only, so it is sent alongside rather than folded in.
          ...taxBody(stock),
          buy_price: Number(stock.buy_price) || 0,
          buy_gst_rate: stock.buy_gst_rate.trim() === "" ? null : Number(stock.buy_gst_rate),
        };
        if (isEdit && id) await productApi.update(Number(id), body);
        else await productApi.create(body);
      } else if (kind === "asset") {
        // Nothing is required when ADDING an asset — make, model and name are
        // all optional; the code is auto-allocated and identity (serial, expiry)
        // is captured at receiving. `inventory_class: "asset"` is what puts it
        // in the asset pool: it takes an AST- code and shows on the Assets page.
        // Without it the server defaults to stock, so the asset would land on
        // the wrong page under a stock code.
        const body: Partial<Machine> & { awaiting_receipt?: boolean } = {
          make: asset.make.trim(),
          model: asset.model.trim(),
          name: asset.name.trim(),
          unit: asset.unit.trim(),
          inventory_class: "asset",
          ...taxBody(asset),
          // The lifecycle an asset carries, asked here so this form and the Asset
          // edit form stay in step. Blank expiry / last-service is null, never a
          // guessed date; frequency only bites once maintenance is switched on.
          expiry_date: asset.expiry_date || null,
          maintenance_required: asset.maintenance_required,
          maintenance_frequency: asset.maintenance_frequency as Machine["maintenance_frequency"],
          last_maintenance_date: asset.last_maintenance_date || null,
          notes: asset.notes.trim(),
        };
        // A new asset here is ordered, not yet received — its code is allocated
        // and its serial waits for receiving. Editing one leaves its serial and
        // code untouched: neither is sent.
        if (isEdit && id) await machineApi.update(Number(id), body);
        else await machineApi.create({ ...body, awaiting_receipt: true });
      } else {
        // Optional when adding — make and model can both be blank; the
        // registration is captured at receiving.
        const body: Partial<Vehicle> & { awaiting_receipt?: boolean } = {
          make: vehicle.make.trim(),
          model: vehicle.model.trim(),
          vehicle_type: vehicle.vehicle_type,
          ...taxBody(vehicle),
        };
        if (isEdit && id) await vehicleApi.update(Number(id), body);
        else await vehicleApi.create({ ...body, awaiting_receipt: true });
      }
      toast.success(isEdit ? "Item updated" : "Item added");
      // The holdings pages and the purchase pickers read these lists too.
      publishDataChange("products", "machines", "vehicles", "inventory", "stock");
      // markFormSaved before setDirty, not instead of it: the state update is
      // async, so at the instant navigate() runs the guard would still read
      // this form as dirty and block the very navigation the save asked for.
      markFormSaved("inventory-item-form");
      setDirty(false);
      navigate("/inventory/items", { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the item");
    } finally {
      setSaving(false);
    }
  };

  /** Price and tax — the same three questions for every kind. */
  const taxFields = (
    prefix: string,
    value: { unit_price: string; gst_rate: string; hsn_code: string },
    patch: (next: { unit_price?: string; gst_rate?: string; hsn_code?: string }) => void,
  ) => (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-price`}>Price</Label>
        <Input id={`${prefix}-price`} type="number" min="0" step="0.01" placeholder="0.00"
               value={value.unit_price} onChange={(e) => patch({ unit_price: e.target.value })} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-gst`}>GST %</Label>
        <Input id={`${prefix}-gst`} type="number" min="0" max="100" step="0.01" placeholder="Default rate"
               value={value.gst_rate} onChange={(e) => patch({ gst_rate: e.target.value })} />
        {/* Blank is a real answer, and a different one from 0. */}
        <p className="text-xs text-muted-foreground">Leave blank to use the company default.</p>
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor={`${prefix}-hsn`}>HSN / SAC code</Label>
        <Input id={`${prefix}-hsn`} inputMode="numeric" maxLength={8} placeholder="4 to 8 digits" value={value.hsn_code}
               onChange={(e) => patch({ hsn_code: e.target.value.replace(/\D/g, "").slice(0, 8) })} />
      </div>
    </div>
  );

  /**
   * Stock keeps buying and selling apart (item request, migration 187): what the
   * supplier charges and what the operator is billed are two different figures,
   * each with its own GST, sharing one HSN. Assets and vehicles keep the single
   * `taxFields` price — only stock is bought to be sold on.
   */
  const stockPriceFields = () => {
    const patch = (n: Partial<typeof stock>) => touch(setStock)({ ...stock, ...n });
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="st-buy-price">Buying price</Label>
          <Input id="st-buy-price" type="number" min="0" step="0.01" placeholder="0.00"
                 value={stock.buy_price} onChange={(e) => patch({ buy_price: e.target.value })} />
          <p className="text-xs text-muted-foreground">What MP TV pays the supplier for one unit.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="st-buy-gst">Buying GST %</Label>
          <Input id="st-buy-gst" type="number" min="0" max="100" step="0.01" placeholder="Default rate"
                 value={stock.buy_gst_rate} onChange={(e) => patch({ buy_gst_rate: e.target.value })} />
          <p className="text-xs text-muted-foreground">The GST the supplier charges. Blank uses the company default.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="st-sell-price">Selling price</Label>
          <Input id="st-sell-price" type="number" min="0" step="0.01" placeholder="0.00"
                 value={stock.unit_price} onChange={(e) => patch({ unit_price: e.target.value })} />
          <p className="text-xs text-muted-foreground">What the operator is billed — fills a sale line's rate.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="st-sell-gst">Selling GST %</Label>
          <Input id="st-sell-gst" type="number" min="0" max="100" step="0.01" placeholder="Default rate"
                 value={stock.gst_rate} onChange={(e) => patch({ gst_rate: e.target.value })} />
          {/* Blank is a real answer, and a different one from 0. */}
          <p className="text-xs text-muted-foreground">Printed on the tax invoice. Blank uses the company default.</p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="st-hsn">HSN / SAC code</Label>
          <Input id="st-hsn" inputMode="numeric" maxLength={8} placeholder="4 to 8 digits" value={stock.hsn_code}
                 onChange={(e) => patch({ hsn_code: e.target.value.replace(/\D/g, "").slice(0, 8) })} />
        </div>
      </div>
    );
  };

  const touch = <T,>(setter: (v: T) => void) => (v: T) => { setDirty(true); setter(v); };

  return (
    <FormPage
      title={isEdit ? `Edit ${name || kindMeta.label}` : "New Item"}
      description={
        isEdit
          ? "Changes apply everywhere this item appears."
          : "Add something MP TV buys, so purchase lines can pick it by name."
      }
      backLabel="Items"
      onBack={() => confirmDiscard(leave)}
      headerIcon={
        <span
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <Package className="h-6 w-6" />
        </span>
      }
      actions={
        <Button type="button" variant="outline" onClick={() => confirmDiscard(leave)}>
          <List className="h-4 w-4" /> View Items
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-5" aria-label="Loading item">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          <FormSection
            icon={Shapes}
            title="Type"
            description={
              isEdit
                ? "Locked — an item cannot change kind. That would be a different record."
                : "The choice decides which half of this form you get."
            }
            tone="slate"
          >
            {/* Three cards rather than a dropdown: the choice decides which half
                of this form you get, so it should not be hidden inside a closed
                list. */}
            <div className="grid gap-3 sm:grid-cols-3">
              {KIND_ORDER.map((k) => {
                const meta = KIND_META[k];
                const Icon = meta.icon;
                const active = kind === k;
                const locked = isEdit && !active;
                return (
                  <button
                    key={k}
                    type="button"
                    disabled={locked}
                    aria-pressed={active}
                    onClick={() => { setDirty(true); setKind(k); }}
                    className={cn(
                      "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                      active ? "border-primary bg-primary/5" : "hover:bg-muted/50",
                      locked && "cursor-not-allowed opacity-40",
                    )}
                  >
                    <Icon className={cn("h-5 w-5 shrink-0 mt-0.5", active ? "text-primary" : "text-muted-foreground")} />
                    <span className="min-w-0">
                      <span className="block font-medium text-card-foreground">{meta.plural}</span>
                      <span className="block text-xs text-muted-foreground">{meta.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </FormSection>

          {kind === "stock" && (
            <FormSection
              icon={Boxes}
              title="Stock item"
              description={stock.is_serialised
                ? "Each unit is booked in with its own Serial No when the goods are received."
                : "Received as a quantity — no serial number per unit."}
              tone="blue"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="it-name">Name *</Label>
                  <Input id="it-name" value={stock.name}
                         onChange={(e) => touch(setStock)({ ...stock, name: e.target.value })} />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="it-desc">Description</Label>
                  {/* Replaces SKU: the code is allocated automatically now, and
                      what the desk wants to record is what the thing is. */}
                  <Textarea id="it-desc" rows={2} placeholder="Spec, gauge, colour — anything worth noting"
                            value={stock.description}
                            onChange={(e) => touch(setStock)({ ...stock, description: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Unit</Label>
                  <UomCombobox value={stock.unit} onChange={(v) => touch(setStock)({ ...stock, unit: v })} />
                </div>
                {/* Restored: whether this item is tracked unit-by-unit. On, receiving
                    asks one Serial No per unit and each becomes its own unit in stock
                    (set-top boxes, modems). Off, it is received as a plain quantity
                    (cable by the metre, remotes, connectors). */}
                <div className="sm:col-span-2 flex items-center justify-between gap-4 rounded-lg border p-3">
                  <div className="pr-2">
                    <Label htmlFor="it-serialised" className="text-sm font-medium text-card-foreground">Tracked by serial number</Label>
                    <p className="text-xs text-muted-foreground">
                      On receipt each unit gets its own Serial No and is listed as its own unit in stock,
                      instead of adding to a quantity. Turn off for items counted in bulk (cable, remotes).
                    </p>
                  </div>
                  <Switch id="it-serialised" checked={stock.is_serialised}
                          onCheckedChange={(v) => touch(setStock)({ ...stock, is_serialised: v })} />
                </div>
                {isEdit && origStock && origStock.count > 0 && stock.is_serialised !== origStock.serialised && (
                  <div className="sm:col-span-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700">
                    {stock.is_serialised
                      ? `${origStock.count} already in stock were counted without serial numbers. After this change the stock count comes from units received with a Serial No, so those ${origStock.count} will not be counted until they are booked in with their serials.`
                      : `${origStock.count} units are in stock with serial numbers. After this change the stock count is the plain quantity instead, and those units stop counting towards it.`}
                  </div>
                )}
              </div>
            </FormSection>
          )}

          {kind === "asset" && (
            <FormSection
              icon={HardDrive}
              title="Asset"
              description="The Asset ID is allocated automatically. The Serial No and expiry — and the Make, if you leave it blank — are captured when the asset is received."
              tone="blue"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="it-model">Model</Label>
                  <Input id="it-model" placeholder="SR-2000" value={asset.model}
                         onChange={(e) => touch(setAsset)({ ...asset, model: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="it-make">Make</Label>
                  <Input id="it-make" placeholder="Syrotech" value={asset.make}
                         onChange={(e) => touch(setAsset)({ ...asset, make: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="it-aname">Name</Label>
                  <Input id="it-aname" placeholder="24-port node" value={asset.name}
                         onChange={(e) => touch(setAsset)({ ...asset, name: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Unit</Label>
                  <UomCombobox value={asset.unit} onChange={(v) => touch(setAsset)({ ...asset, unit: v })} />
                </div>
              </div>
            </FormSection>
          )}

          {kind === "vehicle" && (
            <FormSection
              icon={Car}
              title="Vehicle"
              description="Registration, papers and service details are confirmed together when the vehicle is received."
              tone="blue"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="it-vmake">Make</Label>
                  <Input id="it-vmake" placeholder="Hero, Bajaj…" value={vehicle.make}
                         onChange={(e) => touch(setVehicle)({ ...vehicle, make: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="it-vmodel">Model</Label>
                  <Input id="it-vmodel" value={vehicle.model}
                         onChange={(e) => touch(setVehicle)({ ...vehicle, model: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Vehicle type</Label>
                  <Select value={vehicle.vehicle_type}
                          onValueChange={(v) => touch(setVehicle)({ ...vehicle, vehicle_type: v as VehicleType })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {VEHICLE_TYPES.map((t) => (
                        <SelectItem key={t} value={t} className="capitalize">{t}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </FormSection>
          )}

          <FormSection
            icon={Receipt}
            title="Price and Tax"
            description={
              kind === "stock"
                ? "Buying and selling are two figures for stock — what the supplier charges, and what the operator is billed."
                : "The same questions for every kind, so a purchase line gets the same answer whatever it is buying."
            }
            tone="green"
          >
            {kind === "stock"   && stockPriceFields()}
            {kind === "asset"   && taxFields("as", asset,   (n) => touch(setAsset)({ ...asset, ...n }))}
            {kind === "vehicle" && taxFields("ve", vehicle, (n) => touch(setVehicle)({ ...vehicle, ...n }))}
          </FormSection>

          {/* An asset's lifecycle and service schedule, asked here as well as on
              the Asset edit form so the two never diverge — only Serial No and
              Status are held back for the physical unit. */}
          {kind === "asset" && (
            <FormSection
              icon={Wrench}
              title="Lifecycle & maintenance"
              description="When the unit comes off the network, and how often it is serviced."
              tone="amber"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="as-expiry">Expiry date</Label>
                  <Input id="as-expiry" type="date" value={asset.expiry_date}
                         onChange={(e) => touch(setAsset)({ ...asset, expiry_date: e.target.value })} />
                  <p className="text-xs text-muted-foreground">When this unit comes off the network. Leave blank if it does not expire.</p>
                </div>
              </div>
              <div className="flex items-center justify-between rounded-lg border p-3">
                <div className="pr-4">
                  <p className="text-sm font-medium text-card-foreground">Needs scheduled maintenance</p>
                  <p className="text-xs text-muted-foreground">
                    The next service date is recomputed from the last one whenever the frequency changes.
                  </p>
                </div>
                <Switch checked={asset.maintenance_required}
                        onCheckedChange={(v) => touch(setAsset)({ ...asset, maintenance_required: v })} />
              </div>
              {asset.maintenance_required && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="as-freq">Frequency</Label>
                    <Select value={asset.maintenance_frequency}
                            onValueChange={(v) => touch(setAsset)({ ...asset, maintenance_frequency: v })}>
                      <SelectTrigger id="as-freq"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="monthly">Monthly once</SelectItem>
                        <SelectItem value="quarterly">Quarterly once</SelectItem>
                        <SelectItem value="half_yearly">Every 6 months</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="as-lastmaint">Last maintenance date</Label>
                    <Input id="as-lastmaint" type="date" value={asset.last_maintenance_date}
                           onChange={(e) => touch(setAsset)({ ...asset, last_maintenance_date: e.target.value })} />
                  </div>
                </div>
              )}
            </FormSection>
          )}

          {kind === "asset" && (
            <FormSection
              icon={NotebookPen}
              title="Notes"
              description="Anything worth knowing about this asset."
              tone="slate"
            >
              <Textarea id="as-notes" rows={2} value={asset.notes}
                        onChange={(e) => touch(setAsset)({ ...asset, notes: e.target.value })} />
            </FormSection>
          )}

          <p className="text-xs text-muted-foreground">
            {kindMeta.plural} appear on the {kindMeta.plural} page once saved, and can be picked
            on a purchase line straight away.
          </p>

          <div className="flex items-center justify-start gap-2 pt-4">
            <Button type="button" variant="outline" onClick={() => confirmDiscard(leave)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Saving…</>
                : <><Save className="h-4 w-4" /> {isEdit ? "Save Changes" : "Add Item"}</>}
            </Button>
          </div>
        </form>
      )}
    </FormPage>
  );
}
