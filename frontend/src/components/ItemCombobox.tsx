import { useMemo, useRef, useState } from "react";
import { Boxes, Car, Check, ChevronsUpDown, HardDrive, PackagePlus } from "lucide-react";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { NewItemDraft } from "@/components/AddInventoryItemDialog";
import type { Machine } from "@/types/mptv/machines";
import type { Product } from "@/types/mptv/products";
import type { Vehicle } from "@/types/mptv/vehicles";

/**
 * The one dropdown on a purchase line — every ITEM, whatever kind it is.
 *
 * ## Items, not units
 *
 * A purchase names WHAT is being bought, not which physical unit — you cannot
 * buy AST-0008, it already exists. So this lists item TYPES: the stock
 * catalogue, and the asset and vehicle types grouped the same way the Items
 * page groups them (one "UPS", one "Bajaj Maxima", not a row per serial). The
 * individual serial-numbered units are the receiving side's job — a line for
 * "3 UPS" becomes three serialised assets when the goods arrive, each on the
 * Assets page then, not before.
 *
 * This is what removes the duplicates: picking an asset used to offer every UPS
 * unit ever received (AST-0008, AST-0009, …); now it offers the type once.
 *
 * ## What a pick carries
 *
 * Choosing a type hands the caller the type's details — make, model, price,
 * tax, unit — as a draft, and NO unit id, because the line creates a fresh
 * placeholder off that draft rather than pointing at an existing record. The
 * kind is a CONSEQUENCE of the pick: choose stock and the line is stock, choose
 * an asset type and it is an asset.
 *
 * ## Typing still creates
 *
 * A bill regularly carries something nobody has bought before. Whatever is left
 * in the box when nothing matches becomes a new STOCK item's name — stock being
 * the only kind a name alone is enough to create. Nothing is created here: the
 * name travels with the line and the server creates it inside the transaction
 * that saves the request. An asset or a vehicle type nobody has yet needs more
 * than a name (make, model, price…), so those go through `onAddNew`.
 *
 * Note the `value` given to each CommandItem: cmdk filters on that string and
 * not on what is rendered, so every searchable term has to be in it.
 */
export type ItemChoice =
  | { kind: "stock";   productId: string; name: string }
  | { kind: "machine"; unitId: string; name: string; machine?: NewItemDraft["machine"]; rate?: number; gst?: number | null; uom?: string }
  | { kind: "vehicle"; unitId: string; name: string; vehicle?: NewItemDraft["vehicle"]; rate?: number; gst?: number | null; uom?: string };

/** An asset type — one row per name, with the details a placeholder is built from. */
interface AssetType {
  key: string;
  title: string;
  sub: string;
  search: string;
  draft: NonNullable<NewItemDraft["machine"]>;
  rate: number;
  gst: number | null;
  uom: string;
}

/** A vehicle type — one row per make+model. */
interface VehType {
  key: string;
  title: string;
  sub: string;
  search: string;
  draft: NonNullable<NewItemDraft["vehicle"]>;
  rate: number;
  gst: number | null;
}

export function ItemCombobox({
  kind, productId, name, products, machines, vehicles,
  onChange, onAddNew, disabled = false, id,
}: {
  /** "" until the line names something. */
  kind: "" | "stock" | "machine" | "vehicle";
  productId: string;
  /** Kept in the props for the caller's convenience; the type picker does not
   *  point at a unit, so it is not read here. */
  unitId: string;
  /** The chosen item's name, or one being typed for the first time. */
  name: string;
  products: Product[];
  machines: Machine[];
  vehicles: Vehicle[];
  onChange: (next: ItemChoice) => void;
  /** The fuller form, for a type that needs more than a name. */
  onAddNew?: () => void;
  disabled?: boolean;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  // Assets grouped by name — the same grouping the Items page uses, so the two
  // agree on what an "item" is. The first unit of a group carries the details a
  // new placeholder of that type is built from.
  const assetTypes = useMemo<AssetType[]>(() => {
    const groups = new Map<string, Machine[]>();
    for (const m of machines) {
      const key = m.name?.trim() || [m.make, m.model].filter(Boolean).join(" ") || m.machine_id;
      const g = groups.get(key);
      if (g) g.push(m); else groups.set(key, [m]);
    }
    return Array.from(groups.entries())
      .map(([title, units]) => {
        const f = units[0];
        return {
          key: title,
          title,
          sub: [f.make, f.model].filter(Boolean).join(" "),
          search: [title, f.make, f.model, f.category, f.item_type].filter(Boolean).join(" "),
          draft: {
            make: f.make ?? "",
            model: f.model ?? "",
            category: f.category ?? "",
            name: f.name ?? "",
            unit: f.unit ?? "",
            unit_price: f.unit_price ?? 0,
            gst_rate: f.gst_rate ?? null,
            hsn_code: f.hsn_code ?? "",
            inventory_class: "asset" as const,
          },
          rate: f.unit_price ?? 0,
          gst: f.gst_rate ?? null,
          uom: f.unit ?? "",
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [machines]);

  // Vehicles grouped by make+model — again the Items-page grouping.
  const vehicleTypes = useMemo<VehType[]>(() => {
    const groups = new Map<string, Vehicle[]>();
    for (const v of vehicles) {
      const key = [v.make, v.model].filter(Boolean).join(" ") || v.vehicle_type;
      const g = groups.get(key);
      if (g) g.push(v); else groups.set(key, [v]);
    }
    return Array.from(groups.entries())
      .map(([title, units]) => {
        const f = units[0];
        return {
          key: title,
          title,
          sub: f.vehicle_type,
          search: [title, f.make, f.model, f.vehicle_type].filter(Boolean).join(" "),
          draft: {
            registration: "",
            make: f.make ?? "",
            model: f.model ?? "",
            vehicle_type: f.vehicle_type,
            unit_price: f.unit_price ?? 0,
            gst_rate: f.gst_rate ?? null,
          },
          rate: f.unit_price ?? 0,
          gst: f.gst_rate ?? null,
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [vehicles]);

  const selectedProduct = useMemo(
    () => (kind === "stock" ? products.find((p) => String(p.id) === productId) : undefined),
    [kind, products, productId],
  );

  const typed = term.trim();
  // Only offer to create when the typed text is not already a stock item, matched
  // on the name the server matches on, so the offer never contradicts saving.
  const exists = products.some((p) => p.name.toLowerCase() === typed.toLowerCase());
  const offerNew = typed.length > 0 && !exists;

  const close = () => { setTerm(""); setOpen(false); };
  const chooseProduct = (p: Product) => { onChange({ kind: "stock", productId: String(p.id), name: p.name }); close(); };
  const chooseAssetType = (t: AssetType) => {
    onChange({ kind: "machine", unitId: "", name: t.title, machine: t.draft, rate: t.rate, gst: t.gst, uom: t.uom });
    close();
  };
  const chooseVehicleType = (t: VehType) => {
    onChange({ kind: "vehicle", unitId: "", name: t.title, vehicle: t.draft, rate: t.rate, gst: t.gst });
    close();
  };
  const chooseNew = () => {
    if (!typed) return;
    onChange({ kind: "stock", productId: "", name: typed });
    close();
  };

  // Stock shows the catalogue name (and its SKU); an asset or vehicle line shows
  // the type name it carries — there is no unit to look up.
  const label = kind === "stock" ? (selectedProduct?.name ?? name ?? "") : (name ?? "");
  const sub = kind === "stock" ? (selectedProduct?.sku ?? "") : "";

  return (
    // modal: inside a dialog the popover is portaled out of react-remove-scroll's
    // subtree and the wheel does nothing over the list without it.
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            "flex h-10 w-full items-center justify-between rounded-md border border-input bg-field px-3 py-2 text-sm",
            "ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
            "disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          <span className={cn("truncate text-left", !label && "text-muted-foreground")}>
            {label || "Select or type an item"}
            {sub && <span className="text-muted-foreground"> · {sub}</span>}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        className="w-[--radix-popover-trigger-width] min-w-[22rem] p-0"
        align="start"
        onOpenAutoFocus={(event) => {
          // Cancels Radix's own "focus the first tabbable node", which let a
          // click on an option reach the surrounding dialog. Focus the search
          // box outright: click once, then type.
          event.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <Command>
          <CommandInput
            ref={searchRef}
            placeholder="Search stock, assets, vehicles…"
            className="h-10"
            value={term}
            onValueChange={setTerm}
            onKeyDown={(e) => {
              // Enter on a description nobody stocks yet takes it, rather than
              // leaving the typist to hunt for the row at the bottom.
              if (e.key === "Enter" && offerNew) {
                e.preventDefault();
                chooseNew();
              }
            }}
          />
          <CommandList className="max-h-72 overflow-y-auto">
            {!offerNew && (
              <CommandEmpty className="py-6 text-center text-sm text-muted-foreground">
                Type a description to add it as a new stock item
              </CommandEmpty>
            )}

            <CommandGroup heading="Stock">
              {products.map((p) => (
                <CommandItem key={`p-${p.id}`} value={`${p.name} ${p.sku ?? ""}`}
                             onSelect={() => chooseProduct(p)} className="gap-2">
                  <Check className={cn("h-4 w-4 shrink-0",
                    kind === "stock" && String(p.id) === productId ? "opacity-100" : "opacity-0")} />
                  <Boxes className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.name}</span>
                    {p.sku && <span className="block truncate text-xs text-muted-foreground">{p.sku}</span>}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>

            {assetTypes.length > 0 && (
              <CommandGroup heading="Assets">
                {assetTypes.map((t) => (
                  <CommandItem key={`a-${t.key}`} value={t.search} onSelect={() => chooseAssetType(t)} className="gap-2">
                    <Check className={cn("h-4 w-4 shrink-0",
                      kind === "machine" && name === t.title ? "opacity-100" : "opacity-0")} />
                    <HardDrive className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{t.title}</span>
                      {t.sub && <span className="block truncate text-xs text-muted-foreground">{t.sub}</span>}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {vehicleTypes.length > 0 && (
              <CommandGroup heading="Vehicles">
                {vehicleTypes.map((t) => (
                  <CommandItem key={`v-${t.key}`} value={t.search} onSelect={() => chooseVehicleType(t)} className="gap-2">
                    <Check className={cn("h-4 w-4 shrink-0",
                      kind === "vehicle" && name === t.title ? "opacity-100" : "opacity-0")} />
                    <Car className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{t.title}</span>
                      {t.sub && <span className="block truncate text-xs text-muted-foreground">{t.sub}</span>}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {(offerNew || onAddNew) && <CommandSeparator />}

            {offerNew && (
              <CommandGroup>
                <CommandItem value={`__new_${typed}`} onSelect={chooseNew} className="gap-2 text-primary">
                  <PackagePlus className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">Add “{typed}” as a new stock item</span>
                </CommandItem>
              </CommandGroup>
            )}

            {onAddNew && (
              <CommandGroup>
                <CommandItem value="__add_full__" onSelect={() => { setOpen(false); onAddNew(); }}
                             className="gap-2 text-primary">
                  <PackagePlus className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">Add a new item with full details…</span>
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
