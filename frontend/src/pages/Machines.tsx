import { useEffect, useState } from "react";
import { HardDrive, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormPage } from "@/components/FormPage";
import { UomCombobox } from "@/components/UomCombobox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { DROPDOWN_KEYS } from "@/lib/api/mptv/dropdowns";
import { machineApi } from "@/lib/api/mptv/machines";
import { productApi } from "@/lib/api/mptv/products";
import { humanise } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Machine } from "@/types/mptv/machines";
import type { Product } from "@/types/mptv/products";

/**
 * Machines / Inventory (req.md §6).
 * §6.1 expiry tracking · §6.3 monthly-once maintenance · §6.4 missed-maintenance
 * alerts · §6.7 Make and Serial No compulsory on inward entry.
 */
/**
 * The Machines LIST page lived here and is gone: it split into the Assets page
 * and the Stock page, which ask the two different questions it was answering at
 * once. What stays is the form both of them open, the alert panel both of them
 * draw, and the shared pieces those need.
 *
 * /machines still resolves — App.tsx redirects it to /inventory/assets — so no
 * existing link or bookmark breaks.
 */

export function AlertPanel({ title, icon, rows, onRowClick }: {
  title: string;
  icon: React.ReactNode;
  rows: Array<{ key: number; left: string; right: string; sub: string; danger: boolean }>;
  /** When set, each row becomes a button that opens the record for its `key`. */
  onRowClick?: (key: number) => void;
}) {
  return (
    <div className="rounded-xl border border-destructive/30 bg-destructive/5 shadow-sm">
      <div className="p-4 border-b border-destructive/20 flex items-center gap-2">
        <span className="text-destructive">{icon}</span>
        <h2 className="text-base font-semibold text-destructive">{title}</h2>
      </div>
      <div className="p-4 space-y-2 max-h-64 overflow-y-auto">
        {rows.map((r) => {
          const inner = (
            <>
              <div className="min-w-0 text-left">
                <p className="text-sm text-card-foreground truncate">{r.left}</p>
                <p className="text-xs text-muted-foreground truncate">{r.sub}</p>
              </div>
              <span className={cn("text-xs font-medium shrink-0",
                r.danger ? "text-destructive" : "text-muted-foreground")}>
                {r.right}
              </span>
            </>
          );
          return onRowClick ? (
            <button
              key={r.key}
              type="button"
              onClick={() => onRowClick(r.key)}
              className="flex w-full items-center justify-between gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/40 hover:border-destructive/40"
            >
              {inner}
            </button>
          ) : (
            <div key={r.key} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-3">
              {inner}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const EMPTY = {
  machine_id: "",
  name: "",
  description: "",
  unit: "",
  make: "",
  serial_no: "",
  model: "",
  category: "",
  customer_id: "",
  hub_id: "",
  location_name: "",
  installed_date: "",
  expiry_date: "",
  // Asset lifecycle and vendor coverage. Stock deliberately does not expose
  // either in this form; its downstream record is the customer sale.
  warranty_months: "",
  warranty_expiry: "",
  // Migration 160 — what a tax invoice needs when this unit is sold.
  hsn_code: "",
  gst_rate: "",
  unit_price: "",
  // Migration 187 — the buying half, kept apart from the selling figures above.
  buy_price: "",
  buy_gst_rate: "",
  maintenance_required: false,
  // v2 §6.3 / §6.6 / §6.10
  maintenance_frequency: "monthly",
  inventory_class: "stock",
  item_type: "",
  // Migration 146
  item_subtype: "",
  brand: "",
  on_date: "",
  mac_address: "",
  last_maintenance_date: "",
  status: "in_stock",
  notes: "",
};

type InventoryStatusOption = {
  value: Machine["status"];
  label: string;
};

/**
 * The two inventory pages deliberately use different business words for the
 * same stored `issued` state. An asset is issued to a technician; a stock unit
 * is sold to an operator or customer. Keeping the mapping in the UI avoids a
 * database-wide status rename that would also affect movements and sales.
 */
export const ASSET_STATUS_OPTIONS: readonly InventoryStatusOption[] = [
  { value: "in_stock", label: "In stock" },
  { value: "issued", label: "Issued" },
  { value: "under_repair", label: "Under repair" },
];

export const STOCK_STATUS_OPTIONS: readonly InventoryStatusOption[] = [
  { value: "in_stock", label: "In stock" },
  { value: "issued", label: "Sold" },
  { value: "under_repair", label: "Under repair" },
];

const OTHER_STATUS_OPTIONS: readonly InventoryStatusOption[] = [
  { value: "in_stock", label: "In stock" },
  { value: "issued", label: "Issued" },
  { value: "active", label: "Active (installed)" },
  { value: "under_repair", label: "Under repair" },
  { value: "scrapped", label: "Scrapped" },
];

function statusOptionsFor(inventoryClass: Machine["inventory_class"]): readonly InventoryStatusOption[] {
  if (inventoryClass === "asset") return ASSET_STATUS_OPTIONS;
  if (inventoryClass === "stock") return STOCK_STATUS_OPTIONS;
  return OTHER_STATUS_OPTIONS;
}

export function inventoryStatusLabel(
  status: Machine["status"],
  inventoryClass: Machine["inventory_class"],
): string {
  if (status === "scrapped" && (inventoryClass === "asset" || inventoryClass === "stock")) {
    return "Inactive";
  }
  return statusOptionsFor(inventoryClass).find((option) => option.value === status)?.label
    ?? humanise(status);
}

export function MachineForm({ open, onOpenChange, item, onSuccess, defaultClass = "stock", pageMode = false }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  item?: Machine | null;
  onSuccess: () => void;
  /**
   * Which class a newly created unit starts as. The Asset page opens this form
   * for assets and the Stock page for stock, so nobody has to remember to
   * change a dropdown that the page they are standing on already answered.
   */
  defaultClass?: Machine["inventory_class"];
  /**
   * Render as a page rather than a popup.
   *
   * Adding an asset can be a long operational form. It used to be a
   * dialog stretched to `h-[100dvh] max-w-none`, which is a page wearing a
   * popup's clothes: it scrolls inside the page's own scroll, it has no back
   * control of its own, and any second dialog it opens stacks on top of it.
   * Its own route gets `FormPage`, the same shell as Add Vehicle. Editing an
   * existing unit stays a popup — that keeps the list's scroll and filters.
   */
  pageMode?: boolean;
}) {
  const [form, setForm]           = useState(EMPTY);
  const [saving, setSaving]       = useState(false);
  /** The purchased stock or asset that is being booked in. */
  const [awaiting, setAwaiting]   = useState<Machine[]>([]);
  const [pickedId, setPickedId]   = useState("");
  /** The escape hatch: a unit that never went through a purchase at all. */
  const [manual, setManual]       = useState(false);
  /** Catalogue item behind a serialised stock unit. Its name and commercial
   * fields are authoritative; the machine row only identifies one physical unit. */
  const [stockProducts, setStockProducts] = useState<Product[]>([]);
  const [stockProductId, setStockProductId] = useState("");
  const [stockProductsLoading, setStockProductsLoading] = useState(false);

  const picked = awaiting.find((m) => String(m.id) === pickedId) ?? null;
  const inventoryClass = item?.inventory_class ?? defaultClass;
  const isAsset = inventoryClass === "asset";
  const isStock = inventoryClass === "stock";
  const recordLabel = isStock ? "stock unit" : "asset";
  // A stock unit becomes Sold only when a sales order is confirmed. Allowing
  // that value to be picked here would produce a sold unit with no customer,
  // sale number or ledger entry. Existing sold records remain visible but are
  // locked to the sale that owns their status.
  const statusOptions = statusOptionsFor(inventoryClass).filter(
    (option) => !isStock || option.value !== "issued" || item?.status === "issued",
  );

  // Only when creating: editing an existing machine is not an inward.
  useEffect(() => {
    if (!open || item) return;
    setPickedId("");
    setManual(false);
    machineApi.list({ awaiting: "1", inventory_class: defaultClass, per_page: "all" })
      .then((r) => setAwaiting(r.data ?? []))
      .catch(() => setAwaiting([]));
  }, [open, item, defaultClass]);

  /** Picking a unit brings everything the purchase already recorded with it. */
  const pickMachine = (id: string) => {
    setPickedId(id);
    const m = awaiting.find((x) => String(x.id) === id);
    if (!m) return;
    setForm((f) => ({
      ...f,
      machine_id: m.machine_id ?? "",
      name: m.name ?? "",
      description: "",
      unit: m.unit ?? "",
      make: m.make ?? "",
      serial_no: m.serial_no ?? "",
      model: m.model ?? "",
      category: m.category ?? "",
      item_type: m.item_type ?? "",
      item_subtype: m.item_subtype ?? "",
      brand: m.brand ?? "",
      mac_address: m.mac_address ?? "",
      warranty_months: m.warranty_months != null ? String(m.warranty_months) : "",
      warranty_expiry: m.warranty_expiry ?? "",
      hsn_code: m.hsn_code ?? "",
      gst_rate: m.gst_rate != null ? String(m.gst_rate) : "",
      unit_price: m.unit_price ? String(m.unit_price) : "",
      buy_price: m.buy_price ? String(m.buy_price) : "",
      buy_gst_rate: m.buy_gst_rate != null ? String(m.buy_gst_rate) : "",
      inventory_class: m.inventory_class ?? defaultClass,
      maintenance_frequency: m.maintenance_frequency ?? "monthly",
      // A unit that has been received is in stock; placing it against a
      // customer is what makes it active, and that is chosen below.
      status: m.status === "on_order" ? "in_stock" : (m.status ?? "in_stock"),
    }));
  };

  useEffect(() => {
    setForm(item
      ? {
          machine_id: item.machine_id ?? "",
          name: item.name ?? "",
          description: "",
          unit: item.unit ?? "",
          make: item.make ?? "",
          serial_no: item.serial_no ?? "",
          model: item.model ?? "",
          category: item.category ?? "",
          customer_id: item.customer_id ? String(item.customer_id) : "",
          hub_id: item.hub_id ? String(item.hub_id) : "",
          location_name: item.location_name ?? "",
          installed_date: item.installed_date ?? "",
          expiry_date: item.expiry_date ?? "",
          warranty_months: item.warranty_months != null ? String(item.warranty_months) : "",
          warranty_expiry: item.warranty_expiry ?? "",
          hsn_code: item.hsn_code ?? "",
          gst_rate: item.gst_rate != null ? String(item.gst_rate) : "",
          unit_price: item.unit_price ? String(item.unit_price) : "",
          buy_price: item.buy_price ? String(item.buy_price) : "",
          buy_gst_rate: item.buy_gst_rate != null ? String(item.buy_gst_rate) : "",
          maintenance_required: Boolean(item.maintenance_required),
          maintenance_frequency: item.maintenance_frequency ?? "monthly",
          inventory_class: item.inventory_class ?? defaultClass,
          item_type: item.item_type ?? "",
          item_subtype: item.item_subtype ?? "",
          brand: item.brand ?? "",
          on_date: item.on_date ?? "",
          mac_address: item.mac_address ?? "",
          last_maintenance_date: item.last_maintenance_date ?? "",
          status: item.status ?? "in_stock",
          notes: item.notes ?? "",
        }
      : { ...EMPTY, inventory_class: defaultClass });
  }, [item, open, defaultClass]);

  /** Copy the selected catalogue item into the editable view of its shared fields. */
  const selectStockProduct = (id: string, products = stockProducts) => {
    setStockProductId(id);
    const product = products.find((candidate) => String(candidate.id) === id);
    if (!product) return;
    setForm((current) => ({
      ...current,
      name: product.name ?? "",
      description: product.description ?? "",
      unit: product.unit ?? "",
      buy_price: product.buy_price ? String(product.buy_price) : "",
      buy_gst_rate: product.buy_gst_rate == null ? "" : String(product.buy_gst_rate),
      unit_price: product.unit_price ? String(product.unit_price) : "",
      gst_rate: product.gst_rate == null ? "" : String(product.gst_rate),
      hsn_code: product.hsn_code ?? "",
      item_type: product.name ?? "",
    }));
  };

  // A specific stock unit gets its shared fields from the Items catalogue.
  // item_code is the exact link; name matching repairs older received units
  // that pre-date that link and is made permanent when the form is saved.
  useEffect(() => {
    if (!open || !item || item.inventory_class !== "stock") {
      setStockProducts([]);
      setStockProductId("");
      setStockProductsLoading(false);
      return;
    }

    let cancelled = false;
    setStockProductsLoading(true);
    productApi.list({ per_page: "all" })
      .then((response) => {
        if (cancelled) return;
        const products = response.data ?? [];
        setStockProducts(products);
        const itemCode = (item.item_code ?? "").trim().toLowerCase();
        const names = [item.name, item.item_type]
          .map((value) => (value ?? "").trim().toLowerCase())
          .filter(Boolean);
        const linked = products.find((product) => itemCode !== "" && product.sku.trim().toLowerCase() === itemCode)
          ?? products.find((product) => names.includes(product.name.trim().toLowerCase()));
        if (linked) selectStockProduct(String(linked.id), products);
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : "Could not load the linked item"))
      .finally(() => { if (!cancelled) setStockProductsLoading(false); });
    return () => { cancelled = true; };
    // selectStockProduct intentionally reads only the supplied `products` here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item]);

  const set = (k: keyof typeof EMPTY, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item && !manual && !picked) {
      toast.error(`Pick the ${recordLabel} you are inwarding, or choose to enter one manually`);
      return;
    }
    // The ID is not on the form any more — the server assigns it — so there is
    // nothing to require here. Make, model and serial are an asset's physical
    // identity; stock is described by its item name/type and commercial details.
    if (isAsset && !form.make.trim())      { toast.error("Make is compulsory on asset inward entry"); return; }
    if (isAsset && !form.serial_no.trim()) { toast.error("Serial No is compulsory on asset inward entry"); return; }
    if (isAsset && !form.model.trim())     { toast.error("Model is required"); return; }
    if (isStock && !form.name.trim())      { toast.error("Stock name is required"); return; }
    if (isStock && item && !stockProductId) { toast.error("Choose the Item this stock unit belongs to"); return; }
    if (isStock && Number(form.unit_price) <= 0) { toast.error("Selling price must be greater than zero"); return; }

    const commonPayload = {
      machine_id: form.machine_id.trim(),
      status: form.status as Machine["status"],
      notes: form.notes.trim(),
    };
    const payload = isAsset
      ? {
          ...commonPayload,
          name: form.name.trim(),
          make: form.make.trim(),
          serial_no: form.serial_no.trim(),
          model: form.model.trim(),
          // The unit it is counted in and what it is worth — matched to the Item
          // form so nothing set there is invisible or lost when the asset is edited.
          unit: form.unit.trim(),
          unit_price: Number(form.unit_price) || 0,
          // Blank is null, never 0: null means "use the tenant default".
          gst_rate: form.gst_rate === "" ? null : Number(form.gst_rate),
          expiry_date: form.expiry_date || null,
          // Migration 160 — the asset now carries its own tax identity too.
          hsn_code: form.hsn_code.trim(),
          maintenance_required: form.maintenance_required,
          maintenance_frequency: form.maintenance_frequency as Machine["maintenance_frequency"],
          inventory_class: "asset" as const,
          last_maintenance_date: form.last_maintenance_date || null,
        }
      : {
          ...commonPayload,
          inventory_class: "stock" as const,
          ...(item ? {
            // One source of truth: this updates the products row and refreshes
            // the cached copies on every sibling unit in the same transaction.
            catalogue_item: {
              product_id: Number(stockProductId),
              name: form.name.trim(),
              description: form.description.trim(),
              unit: form.unit.trim(),
              unit_price: Number(form.unit_price),
              hsn_code: form.hsn_code.trim(),
              // Blank is null, never 0: null means "use the tenant default".
              gst_rate: form.gst_rate === "" ? null : Number(form.gst_rate),
              buy_price: form.buy_price === "" ? 0 : Number(form.buy_price),
              buy_gst_rate: form.buy_gst_rate === "" ? null : Number(form.buy_gst_rate),
            },
          } : {
            // Legacy inward form: there is no catalogue selection in this path.
            name: form.name.trim(),
            item_type: form.item_type.trim(),
            unit: form.unit.trim(),
            unit_price: Number(form.unit_price),
            hsn_code: form.hsn_code.trim(),
            gst_rate: form.gst_rate === "" ? null : Number(form.gst_rate),
            buy_price: form.buy_price === "" ? 0 : Number(form.buy_price),
            buy_gst_rate: form.buy_gst_rate === "" ? null : Number(form.buy_gst_rate),
          }),
        };

    // The serial is captured when a received stock unit is edited. Sent only when
    // one is actually typed: the server rejects a blank serial (assets require
    // it), and a stock unit that is not numbered yet must keep its empty serial.
    const stockSerial = isStock ? form.serial_no.trim() : "";
    if (stockSerial) (payload as { serial_no?: string }).serial_no = stockSerial;

    setSaving(true);
    try {
      if (item) {
        await machineApi.update(item.id, payload);
        toast.success(`${isStock ? "Stock" : "Asset"} updated`);
      } else if (picked) {
        // The unit already exists — it was created when it was bought. This is
        // the operational half: asset placement, or the stock fields a sale
        // needs, without creating a duplicate unit.
        await machineApi.update(picked.id, payload);
        toast.success(`${picked.machine_id} inwarded`);
      } else {
        await machineApi.create(payload);
        toast.success(`${isStock ? "Stock" : "Asset"} inwarded`);
      }
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const actions = (
    <>
      <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
        Cancel
      </Button>
      <Button type="submit" disabled={saving}>
        {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save"}
      </Button>
    </>
  );

  const body = (
    <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {!item && (
            <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3">
              <Label>{isStock ? "Stock unit" : "Asset"}</Label>
              <Select
                value={manual ? "__manual__" : pickedId}
                onValueChange={(v) => {
                  if (v === "__manual__") { setManual(true); setPickedId(""); setForm(EMPTY); return; }
                  setManual(false);
                  pickMachine(v);
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder={awaiting.length ? `Select a purchased ${recordLabel}` : "Nothing is waiting to be inwarded"} />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {awaiting.map((m) => (
                    <SelectItem key={m.id} value={String(m.id)}>
                      {isStock
                        ? `${m.machine_id} · ${m.name || m.item_type || "Stock item"}`
                        : `${m.machine_id} · ${m.make} ${m.model} · ${m.serial_no}`}
                    </SelectItem>
                  ))}
                  {/* Not everything was bought through the system: units that
                      predate it, and warranty replacements, still have to be
                      recordable. */}
                  <SelectItem value="__manual__">Not from a purchase — enter the details myself</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {picked
                  ? isStock
                    ? "Identity comes from the purchase. Confirm the sellable details below."
                    : "Identity comes from the purchase. Fill in where it goes and how it is serviced."
                  : manual
                    ? `Entering a ${recordLabel} that never went through a purchase.`
                    : `${isStock ? "Stock units" : "Assets"} bought through Purchases appear here once received.`}
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="m-id">{isStock ? "Stock ID" : "Asset ID"}</Label>
              {/* Never typed by hand — the server assigns it, and it is the one
                  thing on this record that must not change once other tables
                  point at it. Shown, so the record is identifiable, but locked. */}
              <Input id="m-id" value={form.machine_id} disabled
                     placeholder="Assigned automatically" />
              <p className="text-xs text-muted-foreground">
                {form.machine_id ? "Not editable." : "Assigned automatically when saved."}
              </p>
            </div>
            {isAsset && (
              <div className="space-y-1.5">
                <Label htmlFor="m-asset-name">Name</Label>
                <Input id="m-asset-name" value={form.name} disabled={!!picked}
                       onChange={(e) => set("name", e.target.value)} placeholder="24-port node, OLT…" />
                {picked && (
                  <p className="text-xs text-muted-foreground">Comes from the purchase — correct it there if it is wrong.</p>
                )}
              </div>
            )}
            {isStock && !item && (
              <div className="space-y-1.5">
                <Label htmlFor="m-name">Name</Label>
                <Input id="m-name" value={form.name} disabled={!!picked}
                       onChange={(e) => set("name", e.target.value)} placeholder="ONT, Set-top Box…" />
              </div>
            )}
            {/* Serial No belongs to the received unit, not the catalogue item, so
                it is asked here — when a specific stock unit is edited — and never
                on the Item form, which has no unit to number yet. */}
            {isStock && item && (
              <div className="space-y-1.5">
                <Label htmlFor="m-stock-serial">Serial No</Label>
                <Input id="m-stock-serial" value={form.serial_no}
                       onChange={(e) => set("serial_no", e.target.value)}
                       placeholder="Off the unit, once received" />
                <p className="text-xs text-muted-foreground">
                  Filled once the unit is in hand — stock has no serial until it is received.
                </p>
              </div>
            )}
          </div>

          {isStock && item && (
            <section className="space-y-4 border-t pt-4">
              <div className="space-y-1.5">
                <Label>Item</Label>
                <Select value={stockProductId} disabled={stockProductsLoading}
                        onValueChange={(value) => selectStockProduct(value)}>
                  <SelectTrigger><SelectValue placeholder={stockProductsLoading ? "Loading Items…" : "Choose the linked Item"} /></SelectTrigger>
                  <SelectContent className="max-h-72">
                    {stockProducts
                      .filter((product) => product.is_serialised || String(product.id) === stockProductId)
                      .map((product) => (
                        <SelectItem key={product.id} value={String(product.id)}>
                          {product.sku} · {product.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Name, description, unit, price and tax come from this Item and apply to all of its stock units.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-name">Name</Label>
                <Input id="m-name" value={form.name} disabled={!stockProductId}
                       onChange={(e) => set("name", e.target.value)} placeholder="ONT, Set-top Box…" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-description">Description</Label>
                <Textarea id="m-description" rows={2} value={form.description}
                          disabled={!stockProductId}
                          placeholder="Spec, model or other item details"
                          onChange={(e) => set("description", e.target.value)} />
              </div>
              <div className="space-y-1.5 sm:max-w-xs">
                <Label>Unit</Label>
                <UomCombobox value={form.unit} disabled={!stockProductId}
                             onChange={(value) => set("unit", value)} />
              </div>
            </section>
          )}

          {isAsset && <>
            {/* §6.7 — physical identity is asset-only. */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Make <span className="text-destructive">*</span></Label>
                <CreatableCombobox
                  optionsKey={DROPDOWN_KEYS.machineMake}
                  value={form.make}
                  onChange={(v) => set("make", v)}
                  disabled={!!picked}
                  placeholder="Manufacturer"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-serial">Serial No <span className="text-destructive">*</span></Label>
                <Input
                  id="m-serial"
                  value={form.serial_no}
                  disabled={!!picked}
                  autoCapitalize="off"
                  spellCheck={false}
                  onChange={(e) => set("serial_no", e.target.value)}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground -mt-2">
              {picked
                ? "Locked because it came from the purchase — correct it there if it is wrong."
                : "Enter the serial exactly as printed. The Asset ID is assigned separately by the system."}
            </p>
          </>}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {isAsset && <div className="space-y-1.5">
              <Label htmlFor="m-model">Model</Label>
              <Input id="m-model" value={form.model} disabled={!!picked} onChange={(e) => set("model", e.target.value)} />
            </div>}
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select
                value={form.status}
                disabled={isStock && item?.status === "issued"}
                onValueChange={(v) => set("status", v)}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {statusOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {isStock && (
                <p className="text-xs text-muted-foreground">
                  {item?.status === "issued"
                    ? "This unit was sold through Sales; its sale controls the status."
                    : "Sold is set automatically when a sales order is confirmed."}
                </p>
              )}
            </div>
          </div>

          {/* What the asset is worth and how it is taxed — asked here the same
              way the Item form asks it, so adding an asset and editing it show
              the same fields. Only Serial No and Status are held to the physical
              unit; everything commercial lives on both forms. */}
          {isAsset && <section className="space-y-3 border-t pt-4">
            <h3 className="text-sm font-semibold text-foreground">Price and tax</h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Unit</Label>
                <UomCombobox value={form.unit} onChange={(v) => set("unit", v)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-asset-price">Price</Label>
                <Input id="m-asset-price" type="number" min={0} step="0.01"
                       value={form.unit_price} placeholder="0.00"
                       onChange={(e) => set("unit_price", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-asset-gst">GST (%)</Label>
                <Input id="m-asset-gst" type="number" min={0} max={100} step="0.01"
                       value={form.gst_rate} placeholder="Company default"
                       onChange={(e) => set("gst_rate", e.target.value)} />
                {/* Blank is a real answer, and a different one from 0. */}
                <p className="text-xs text-muted-foreground">Leave blank to use the company default.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-hsn-asset">HSN / SAC code</Label>
                <Input id="m-hsn-asset" value={form.hsn_code}
                       inputMode="numeric" placeholder="85176290"
                       onChange={(e) => set("hsn_code", e.target.value.replace(/\D/g, "").slice(0, 8))} />
              </div>
            </div>
          </section>}

          {/* When it comes off the network, and how it is serviced. Where it sits
              (hub) is set by "Assign to hub", and who is carrying it by a
              movement — neither is edited here. */}
          {isAsset && <section className="space-y-3 border-t pt-4">
            <h3 className="text-sm font-semibold text-foreground">Lifecycle and maintenance</h3>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="m-expiry">Expiry date</Label>
                <Input id="m-expiry" type="date" value={form.expiry_date}
                       onChange={(e) => set("expiry_date", e.target.value)} />
                <p className="text-xs text-muted-foreground">
                  When the unit itself comes off the network.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <Label htmlFor="m-maint" className="cursor-pointer">Needs scheduled maintenance</Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  The next date is recomputed from the last one whenever the frequency changes
                </p>
              </div>
              <Switch id="m-maint" checked={form.maintenance_required}
                      onCheckedChange={(v) => set("maintenance_required", v)} />
            </div>

            {form.maintenance_required && (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>Frequency</Label>
                  <Select value={form.maintenance_frequency} onValueChange={(v) => set("maintenance_frequency", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="monthly">Monthly once</SelectItem>
                      <SelectItem value="quarterly">Quarterly once</SelectItem>
                      <SelectItem value="half_yearly">Every 6 months</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="m-last-maint">Last maintenance date</Label>
                  <Input id="m-last-maint" type="date" value={form.last_maintenance_date}
                         onChange={(e) => set("last_maintenance_date", e.target.value)} />
                </div>
              </div>
            )}
          </section>}

          {isStock && (
            <section className="space-y-3 border-t pt-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Buying and selling</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  What the supplier charged, and what the operator is billed. The selling price and tax are what a sales order reads; the buyer and sale number are recorded by Sales.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="m-buy-price">Buying price</Label>
                  <Input id="m-buy-price" type="number" min={0} step="0.01"
                         disabled={!!item && !stockProductId}
                         value={form.buy_price} placeholder="0.00"
                         onChange={(e) => set("buy_price", e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="m-buy-gst">Buying GST (%)</Label>
                  <Input id="m-buy-gst" type="number" min={0} max={100} step="0.01"
                         disabled={!!item && !stockProductId}
                         value={form.buy_gst_rate} placeholder="Company default"
                         onChange={(e) => set("buy_gst_rate", e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="m-unit-price">Selling price</Label>
                  <Input id="m-unit-price" type="number" min={0} step="0.01"
                         disabled={!!item && !stockProductId}
                         value={form.unit_price} placeholder="0.00"
                         onChange={(e) => set("unit_price", e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="m-gst">Selling GST (%)</Label>
                  <Input id="m-gst" type="number" min={0} max={100} step="0.01"
                         disabled={!!item && !stockProductId}
                         value={form.gst_rate} placeholder="Company default"
                         onChange={(e) => set("gst_rate", e.target.value)} />
                  {/* Blank is a real answer, and a different one from 0. */}
                  <p className="text-xs text-muted-foreground">Leave blank to use the company default.</p>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="m-hsn">HSN / SAC code</Label>
                  <Input id="m-hsn" value={form.hsn_code}
                         disabled={!!item && !stockProductId}
                         inputMode="numeric" placeholder="85176290"
                         onChange={(e) => set("hsn_code", e.target.value.replace(/\D/g, "").slice(0, 8))} />
                </div>
              </div>
            </section>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="m-notes">Notes</Label>
            <Textarea id="m-notes" rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          </div>

      {pageMode
        ? <div className="flex items-center justify-start gap-2 pt-4">{actions}</div>
        : <DialogFooter>{actions}</DialogFooter>}
    </form>
  );

  const title = item ? `Edit ${item.machine_id}` : (defaultClass === "asset" ? "Add Asset" : "Add Stock");

  if (pageMode) {
    return (
      <FormPage
        title={title}
        description={
          defaultClass === "asset"
            ? "Book an asset in — where it sits, and when it is next serviced."
            : "Record stock using only the item and sale details needed by the stock workflow."
        }
        backLabel={defaultClass === "asset" ? "Assets" : "Stock"}
        onBack={() => onOpenChange(false)}
        headerIcon={
          <span
            className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
            aria-hidden="true"
          >
            <HardDrive className="h-6 w-6" />
          </span>
        }
      >
        {body}
      </FormPage>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
