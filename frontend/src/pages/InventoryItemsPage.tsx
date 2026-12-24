import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Boxes, Car, HardDrive, Loader2, Pencil, Plus, Power, PowerOff, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { RecordListPage } from "@/components/RecordListPage";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { PageHeader } from "@/components/PageHeader";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";
import { SectionCard } from "@/components/SectionCard";
import { TableSkeleton } from "@/components/TableSkeleton";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { TabStatusBar } from "@/components/TabStatusBar";
import { RecordCount } from "@/components/RecordCount";
import { machineApi } from "@/lib/api/mptv/machines";
import { inventoryItemApi, productApi } from "@/lib/api/mptv/products";
import { vehicleApi } from "@/lib/api/mptv/vehicles";
import { publishDataChange } from "@/lib/dataRefresh";
import { cn } from "@/lib/utils";
import { accentOf, SUBJECT, type Accent } from "@/lib/accents";
import { inrFull } from "@/lib/currency";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import type { Machine } from "@/types/mptv/machines";
import type { Product } from "@/types/mptv/products";
import type { Vehicle } from "@/types/mptv/vehicles";
import { useClientSort } from "@/hooks/useClientSort";
import { SortableHeader } from "@/components/SortableHeader";

/**
 * Items — the one page that answers "what is this thing".
 *
 * Everything MP TV buys is named on a purchase line, and until now the three
 * kinds it buys were defined in three different places: stock in Sales Items
 * (filed under Sales, of all places), machines on the Assets page, vehicles on
 * the Vehicles page. So the person writing a purchase had to know which of the
 * three screens a thing lived on before they could add it.
 *
 * WHAT a thing is, plus HOW MANY of it there are. The quantity column is the
 * received count for stock and the live-unit count for assets and vehicles;
 * where each unit sits and its status stay the holdings pages' job (Stock,
 * Assets, Vehicles).
 *
 * It does not introduce a fourth table. An item is a row in one of the three
 * that already exist, and this page is the shared front door to all of them —
 * so a machine created here is the same machine the Assets page shows, not a
 * copy of it that can drift.
 */

/**
 * The three kinds, in the vocabulary the business uses.
 *
 * NOTE ON "asset": the wire value stays `machine`. That string is written into
 * purchase_request_items.item_kind on every historical purchase and is read by
 * the goods-receipt path, so changing it would need a data migration for a
 * rename nobody can see. The word "machine" is gone from the interface; only
 * the storage key remains, and it is confined to this map.
 */
type ItemKind = "asset" | "stock" | "vehicle";

/**
 * The badge classes for a kind, flattened to one string.
 *
 * `accentOf` hands back tile/icon/border separately so a caller can use only
 * the part it needs; the badge wants all three at once, and `cn()` takes
 * strings.
 */
const chipOf = (a: Accent) => {
  const c = accentOf(a);
  return `${c.tile} ${c.icon} ${c.border}`;
};

const KIND_META: Record<ItemKind, {
  label: string; plural: string; hint: string; icon: typeof Boxes; chip: string;
}> = {
  asset: {
    label: "Asset", plural: "Assets",
    hint: "One serial number per unit — set-top boxes, modems, nodes",
    icon: HardDrive,
    chip: chipOf("violet"),
  },
  stock: {
    label: "Stock", plural: "Stock",
    hint: "Counted by quantity — cable, connectors, spares",
    icon: Boxes,
    chip: chipOf(SUBJECT.stock),
  },
  vehicle: {
    label: "Vehicle", plural: "Vehicles",
    hint: "One registration per unit — bikes, vans",
    icon: Car,
    chip: chipOf("indigo"),
  },
};

const KIND_ORDER: ItemKind[] = ["asset", "stock", "vehicle"];

/**
 * The middle columns, per tab.
 *
 * There was one "Details" column here holding a different field for each kind —
 * make and model for an asset, the unit for stock, the body type for a vehicle.
 * Read down the page it was nonsense, and next to an asset whose name IS its
 * make it looked like the row simply repeated itself. Worse, two fields the Add
 * Item form asks for — a stock item's Description and everyone's HSN code —
 * appeared in no column at all.
 *
 * So the columns follow the tab. Each one shows a single field exactly as it
 * was typed, and a tab only offers columns its own kind can actually fill: no
 * Description on Assets, no Make on Stock. The All tab keeps HSN / SAC, the
 * field shared by every kind, while the serial/SKU/registration column stays
 * removed from the visible table.
 */
interface DetailColumn {
  label: string;
  /** The key its heading sorts by. Also the React key for the column. */
  key: string;
  value: (row: ItemRow) => string;
}

const DETAIL_COLUMNS: Record<ItemKind | "all", DetailColumn[]> = {
  all: [
    { label: "HSN / SAC", key: "hsn", value: (r) => r.hsn },
  ],
  asset: [
    { label: "Make",  key: "make",  value: (r) => r.make },
    { label: "Model", key: "model", value: (r) => r.model },
    { label: "Unit",  key: "unit",  value: (r) => r.unit },
    { label: "HSN / SAC", key: "hsn", value: (r) => r.hsn },
  ],
  stock: [
    { label: "Description", key: "description", value: (r) => r.description },
    { label: "Unit",        key: "unit",        value: (r) => r.unit },
    { label: "HSN / SAC",   key: "hsn",         value: (r) => r.hsn },
  ],
  vehicle: [
    { label: "Make",         key: "make",        value: (r) => r.make },
    { label: "Model",        key: "model",       value: (r) => r.model },
    { label: "Vehicle type", key: "vehicleType", value: (r) => r.vehicleType },
    { label: "HSN / SAC",    key: "hsn",         value: (r) => r.hsn },
  ],
};

/**
 * The item's ITM number — one run across all three kinds, so ITM-0007 names one
 * item and not three.
 *
 * Every item carries it: a product's SKU comes from the ITM sequence already,
 * and migration 183 put the same number on assets and vehicles, shared by every
 * unit of one item. This register is a single list, so its identifier is one
 * shape whatever the row happens to be; the per-unit AST/STK/VEH code is what
 * the Assets, Stock and Vehicles pages show, because there a row IS a unit.
 *
 * Falls back to the lowest unit code — sorted, so it is the row the item was
 * created as — on a server that has not run 183 yet. Better a code that names a
 * unit than a blank column while the migration is still to be applied.
 */
function itemCode(itemCodes: Array<string | null | undefined>, unitCodes: Array<string | null | undefined>): string {
  const item = itemCodes.map((c) => (c ?? "").trim()).filter(Boolean);
  if (item.length) return item[0];
  const units = unitCodes.map((c) => (c ?? "").trim()).filter(Boolean).sort();
  return units[0] ?? "";
}

/** One row of the unified list, whichever table it came from. */
interface ItemRow {
  kind: ItemKind;
  id: number;
  /** What the thing is called. */
  name: string;
  /** Legacy unit identity retained for search, never shown as the Item ID. */
  identity: string;
  /**
   * One item-level ITM code from the shared sequence across all three kinds.
   * Unit-level AST/STK/VEH identifiers belong on their respective unit pages.
   */
  code: string;
  /** Legacy mixed-kind summary retained for search. */
  detail: string;

  /*
   * The fields as they were typed, each on its own.
   *
   * Kept separate rather than joined, so a per-kind column shows exactly what
   * was entered into that box on the form and nothing else. Empty string means
   * the kind has no such field, or it was left blank — the table draws a dash
   * either way.
   */
  make: string;
  model: string;
  unit: string;
  description: string;
  hsn: string;
  vehicleType: string;
  /** How many of this item there are — received quantity for stock, unit count
   *  for assets and vehicles (scrapped excluded). */
  qty: number;
  /*
   * Every record this row stands for.
   *
   * A row is not always one database row: assets and vehicles are GROUPED by
   * name here, so "Switch" can be nine machines. `id` is the first of them —
   * enough to edit the definition — but removing the item means removing all
   * nine, and deleting only the first would leave eight behind under the same
   * name, which reads as the delete having failed.
   *
   * Stock is one product, so this holds exactly `[id]`.
   */
  unitIds: number[];
  active: boolean;
  /** 0 means nobody has recorded one — not "free". */
  price: number;
  /** Per cent. `null` means unset, and the tenant default answers at print time. */
  gst: number | null;
  /** The shared item detail page for this kind and grouped item. */
  href: string;
  /**
   * When this item first appeared, and the order the table opens in.
   *
   * The row id would be close enough on a single table, but a row here is
   * built from three of them — products, machines and vehicles — whose ids
   * are unrelated sequences, so ordering by id would interleave them by
   * accident. The date is the one fact all three share and a reader can
   * check. Grouped rows take the earliest of their units: the item dates
   * from the first one that arrived, not the latest.
   */
  created: string;
}

export default function InventoryItemsPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  /**
   * Serial-tracked stock units (ONTs, boxes) — one machine row per serial,
   * classed `stock`. Held ONLY to count them per product below; they are never
   * listed here as their own rows (that stays the Stock page's job). A
   * serialised stock item's Quantity is this count, because receiving writes
   * these units, not products.stock_qty.
   */
  const [stockUnits, setStockUnits] = useState<Machine[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<ItemKind | "all">("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [exportOpen, setExportOpen] = useState(false);

  const navigate = useNavigate();
  /* Adding an item is sixteen fields and a kind switch, and editing one is the
     same form again — so both are a page at their own address rather than a
     popup over this list. See InventoryItemForm. */
  const [deleteTarget, setDeleteTarget] = useState<ItemRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    // Settled, not all: one unreachable list must not blank the other two, and
    // the page is still useful showing what it could read.
    const [p, m, v, s] = await Promise.allSettled([
      productApi.list({ per_page: "all" }),
      // Only real assets. Serial-tracked stock (ONTs, boxes) is a stock item,
      // listed once through its product row above — its individual serial units
      // are held stock, shown on the Stock page, not separate catalogue items.
      machineApi.list({ inventory_class: "asset", per_page: "all" }),
      vehicleApi.list({ per_page: "all" }),
      // The serial units OF that stock, classed `stock`. Counted per product to
      // fill the Quantity of a serialised stock item — receiving creates these,
      // and never touches products.stock_qty, so this is the only place its
      // count lives. Off-hand loss here just shows 0, so it is settled too.
      machineApi.list({ inventory_class: "stock", per_page: "all" }),
    ]);
    if (p.status === "fulfilled") setProducts(p.value.data ?? []);
    if (m.status === "fulfilled") setMachines(m.value.data ?? []);
    if (v.status === "fulfilled") setVehicles(v.value.data ?? []);
    if (s.status === "fulfilled") setStockUnits(s.value.data ?? []);
    const failed = [
      p.status === "rejected" && "stock",
      m.status === "rejected" && "assets",
      v.status === "rejected" && "vehicles",
    ].filter(Boolean);
    if (failed.length) toast.error(`Could not load ${failed.join(", ")}`);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const rows: ItemRow[] = useMemo(() => {
    /** The oldest date in a group — when the item itself dates from. */
    const earliest = (dates: Array<string | null | undefined>): string =>
      dates.filter(Boolean).sort()[0] as string ?? "";

    const out: ItemRow[] = [];

    // Assets — grouped by name. The item is the type ("Switch", "EDFA"), and
    // its quantity is how many units of it exist, scrapped ones excluded. A
    // group of one opens that unit; a bigger group opens the Assets page
    // filtered to it.
    const assetGroups = new Map<string, Machine[]>();
    for (const m of machines) {
      const name = m.name?.trim() || [m.make, m.model].filter(Boolean).join(" ") || m.machine_id;
      const g = assetGroups.get(name) ?? [];
      g.push(m); assetGroups.set(name, g);
    }
    for (const [name, units] of assetGroups) {
      const first = units[0];
      // On-hand only: an ordered-but-unreceived (on_order) definition or a
      // scrapped unit is not a unit you have, so the count is 0 until it arrives.
      const live = units.filter((u) => u.status !== "scrapped" && u.status !== "on_order");
      out.push({
        kind: "asset",
        id: first.id,
        name,
        identity: units.length === 1 ? (first.serial_no || first.machine_id) : `${units.length} units`,
        code: itemCode(units.map((u) => u.item_code), units.map((u) => u.machine_id)),
        detail: [first.make, first.model].filter(Boolean).join(" "),
        make: first.make ?? "",
        model: first.model ?? "",
        unit: first.unit ?? "",
        description: "",
        hsn: first.hsn_code ?? "",
        vehicleType: "",
        qty: live.length,
        unitIds: units.map((u) => u.id),
        // Scrapping is how an asset is removed — the row survives it, because
        // the units do. So an item whose every unit is scrapped is drawn the
        // same way a deactivated stock item is: still listed, marked inactive,
        // and hidden by the status filter. Without this the row would sit at
        // Quantity 0 for ever, indistinguishable from one that never arrived.
        active: units.some((u) => u.status !== "scrapped"),
        price: first.unit_price ?? 0,
        gst: first.gst_rate ?? null,
        // The ITEM, not one of its units: a single-unit item and a ten-unit
        // one now answer the same question in the same place.
        href: `/inventory/items/asset/${encodeURIComponent(name)}`,
        created: earliest(units.map((u) => u.created_at)),
      });
    }

    // Serial-tracked stock is counted exactly like assets: one unit per serial,
    // so the Quantity is how many units exist (scrapped and not-yet-arrived
    // excluded), NOT products.stock_qty — which serialised receiving never
    // increments. Keyed by item_type, which receiving sets to the product's
    // name (AdminMptvGoodsReceiptController::displayName), so a received box
    // makes its product's Quantity go up here, the way an asset's does.
    const stockUnitCount = new Map<string, number>();
    for (const u of stockUnits) {
      // On the shelf only. A serialised stock unit that has been SOLD — issued
      // or active with an operator/customer — is no longer MP TV's, so it drops
      // out of this count the moment it is sold, exactly as the item's detail
      // page "In stock" does. (An asset issued to a technician is still owned, so
      // the asset count above keeps counting those.)
      if (u.status !== "in_stock") continue;
      const key = (u.item_type ?? "").trim().toLowerCase();
      if (!key) continue;
      stockUnitCount.set(key, (stockUnitCount.get(key) ?? 0) + 1);
    }

    /*
     * Stock — one product is one item. Quantity is the on-the-shelf unit count
     * for a serialised item (from the units above) and what is on hand
     * otherwise.
     *
     * `stock_qty` is what this read, and that is everything ever RECEIVED: it
     * only ever goes up. Sell sixty metres of the hundred and the register went
     * on saying a hundred, so the one column somebody scans for "have we got
     * any" was the one column a sale could not move. `on_hand` is the same
     * figure the sales picker and the ticket materials use — received, less
     * consumed, less what is out in a van — so all three now agree.
     */
    for (const p of products) {
      out.push({
        kind: "stock",
        id: p.id,
        name: p.name,
        identity: p.sku ?? "",
        code: p.sku ?? "",
        detail: p.unit ?? "",
        make: "",
        model: "",
        unit: p.unit ?? "",
        description: p.description ?? "",
        hsn: p.hsn_code ?? "",
        vehicleType: "",
        qty: p.is_serialised
          ? (stockUnitCount.get(p.name.trim().toLowerCase()) ?? 0)
          : (p.on_hand ?? p.stock_qty ?? 0),
        unitIds: [p.id],
        active: p.is_active,
        price: p.unit_price ?? 0,
        gst: p.gst_rate ?? null,
        href: `/inventory/items/stock/${p.id}`,
        created: p.created_at ?? "",
      });
    }

    // Vehicles — grouped by make and model.
    const vehGroups = new Map<string, Vehicle[]>();
    for (const v of vehicles) {
      const name = [v.make, v.model].filter(Boolean).join(" ") || v.registration || v.vehicle_code;
      const g = vehGroups.get(name) ?? [];
      g.push(v); vehGroups.set(name, g);
    }
    for (const [name, units] of vehGroups) {
      const first = units[0];
      const onHand = units.filter((u) => u.status !== "on_order" && u.status !== "retired");
      out.push({
        kind: "vehicle",
        id: first.id,
        name,
        identity: units.length === 1 ? (first.registration || first.vehicle_code) : `${units.length} units`,
        code: itemCode(units.map((u) => u.item_code), units.map((u) => u.vehicle_code)),
        detail: first.vehicle_type,
        make: first.make ?? "",
        model: first.model ?? "",
        unit: "",
        description: "",
        hsn: first.hsn_code ?? "",
        vehicleType: first.vehicle_type ?? "",
        qty: onHand.length,
        unitIds: units.map((u) => u.id),
        active: units.some((u) => u.status !== "retired"),
        price: first.unit_price ?? 0,
        gst: first.gst_rate ?? null,
        href: `/inventory/items/vehicle/${encodeURIComponent(name)}`,
        created: earliest(units.map((u) => u.created_at)),
      });
    }
    return out;
  }, [machines, products, vehicles, stockUnits]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter((r) => kindFilter === "all" || r.kind === kindFilter)
      .filter((r) => statusFilter === "all" || (statusFilter === "active" ? r.active : !r.active))
      .filter((r) => !q || [
        r.name, r.code, r.identity, r.detail,
        // Everything a per-kind column can show. Typing a word visible in the
        // table and getting no rows back reads as a broken search.
        r.make, r.model, r.unit, r.description, r.hsn, r.vehicleType,
      ].join(" ").toLowerCase().includes(q))
      // Kept, and it is now the TIE-BREAK rather than the only order.
      // `Array.prototype.sort` is stable, so rows the chosen column cannot
      // separate stay in kind-then-name order underneath it — which is what
      // makes sorting by, say, Quantity still read as a grouped list.
      .sort((a, b) =>
        KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name));
  }, [rows, kindFilter, statusFilter, search]);

  /*
   * Every heading sorts, and the table opens oldest first.
   *
   * This table had no sorting at all — the headings were plain `<th>`s,
   * so the only order available was the one written into `filtered`.
   *
   * Quantity, Price and GST read as numbers rather than as the text in
   * the cell, so 9 sorts below 10 and a blank GST sinks instead of
   * counting as zero — an item with no rate set is not an item at 0%.
   */
  const sorting = useClientSort<ItemRow>(filtered, {
    name:        (r) => r.name,
    code:        (r) => r.code,
    kind:        (r) => KIND_META[r.kind].label,
    make:        (r) => r.make,
    model:       (r) => r.model,
    unit:        (r) => r.unit,
    description: (r) => r.description,
    hsn:         (r) => r.hsn,
    vehicleType: (r) => r.vehicleType,
    qty:         (r) => r.qty,
    price:       (r) => r.price,
    gst:         (r) => r.gst,
    created:     (r) => r.created,
  }, "created", "asc");

  /** The middle columns this tab shows, and the table's total width with them. */
  const detailColumns = DETAIL_COLUMNS[kindFilter];
  // Item, Item ID, Type + the tab's columns + Quantity, Price, GST + actions.
  const columnCount = 7 + detailColumns.length;

  /*
   * The export carries every field, on every tab.
   *
   * Deliberately NOT the visible columns: a spreadsheet is where the whole
   * record is wanted, and one exported from the Assets tab should still say
   * what a stock row's description was if the reader widens the filter later.
   * Blank cells cost nothing in a file; a missing column costs a re-export.
   */
  const exportColumns: Array<ExportColumn<ItemRow>> = [
    { key: "name",     label: "Item",               value: (r) => r.name },
    { key: "kind",     label: "Type",               value: (r) => KIND_META[r.kind].label },
    { key: "identity", label: "Serial / SKU / Reg", value: (r) => r.identity },
    { key: "code",     label: "Item ID",             value: (r) => r.code },
    { key: "qty",      label: "Quantity",           value: (r) => String(r.qty) },
    { key: "make",         label: "Make",         value: (r) => r.make },
    { key: "model",        label: "Model",        value: (r) => r.model },
    { key: "unit",         label: "Unit",         value: (r) => r.unit },
    { key: "description",  label: "Description",  value: (r) => r.description },
    { key: "hsn",          label: "HSN / SAC",    value: (r) => r.hsn },
    { key: "vehicle_type", label: "Vehicle type", value: (r) => r.vehicleType },
    { key: "active",   label: "Status",             value: (r) => (r.active ? "Active" : "Inactive") },
  ];

  const counts = useMemo(() => ({
    all: rows.length,
    asset: rows.filter((r) => r.kind === "asset").length,
    stock: rows.filter((r) => r.kind === "stock").length,
    vehicle: rows.filter((r) => r.kind === "vehicle").length,
  }), [rows]);

  /**
   * Edit — the same page the Add button opens, pointed at one row.
   *
   * The kind travels in the path because the three kinds live in three tables
   * whose ids overlap: 41 is a real product, a real machine and a real vehicle.
   */
  const editHref = (row: ItemRow) => `/inventory/items/${row.kind}/${row.id}/edit`;

  /*
   * Permanent deletion has one meaning for every kind: erase a mistaken record
   * only when it has never been used. Inactive is the separate, reversible
   * action for anything with purchase, sale, movement, service or ticket history.
   */
  const deleteBlurb = (row: ItemRow) => {
    const n = row.unitIds.length;
    const subject = row.kind === "stock"
      ? "This stock item"
      : `${n} ${row.kind} unit${n === 1 ? "" : "s"}`;
    return `${subject} will be permanently deleted only if there are no purchases, sales, assignments, movements, tickets, maintenance records, documents or other links. `
      + "If any history exists, deletion is refused and you can use Make inactive instead.";
  };

  /** Reversible lifecycle action; all units in a grouped item change together. */
  async function handleSetActive(row: ItemRow, active: boolean) {
    setDeleting(true);
    try {
      await inventoryItemApi.setActive({ kind: row.kind, ids: row.unitIds, active });
      toast.success(`${row.name} is now ${active ? "active" : "inactive"}`);
      publishDataChange("products", "machines", "vehicles", "inventory", "stock");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the item status");
    } finally {
      setDeleting(false);
    }
  }

  async function handleDelete(row: ItemRow) {
    setDeleting(true);
    try {
      // One request and one server transaction: a grouped item cannot be left
      // half-deleted because one of its units has history.
      await inventoryItemApi.remove({ kind: row.kind, ids: row.unitIds });
      toast.success(`${row.name} permanently deleted`);
      setDeleteTarget(null);
      // The holdings pages and the purchase pickers read these lists too.
      publishDataChange("products", "machines", "vehicles", "inventory", "stock");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the item");
    } finally {
      setDeleting(false);
    }
  }


  return (
    <RecordListPage>
      <PageHeader
        title="Items"
        subtitle="What MP TV buys — assets, stock and vehicles — with how many of each there are."
        action={
          <div className="flex items-center gap-2">
            <Button onClick={() => navigate("/inventory/items/new")}><Plus className="h-4 w-4" /> Add Item</Button>
            <ExportMenu onExport={() => setExportOpen(true)} />
          </div>
        }
      />

      <SectionCard>
        <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="h-4 w-4 absolute left-2.5 top-3 text-muted-foreground" />
            <Input
              className="pl-8 w-72"
              placeholder="Search name, serial, SKU, registration…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <TabStatusBar
            active={kindFilter}
            onSelect={(v) => setKindFilter(v as ItemKind | "all")}
            tabs={[
              { value: "all", label: "All", count: counts.all },
              ...KIND_ORDER.map((k) => ({
                value: k, label: KIND_META[k].plural, count: counts[k],
              })),
            ]}
          />

          <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any status</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="inactive">Inactive</SelectItem>
            </SelectContent>
          </Select>

          <RecordCount count={filtered.length} className="ml-auto" />
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {[
                  { label: "Item",    key: "name" },
                  { label: "Item ID", key: "code" },
                  { label: "Type",    key: "kind" },
                  ...detailColumns.map((c) => ({ label: c.label, key: c.key })),
                  // Money, rates and the count right-aligned, so the digits
                  // line up and a long number cannot be mistaken for a short one.
                  { label: "Quantity", key: "qty",   align: "right" as const },
                  { label: "Price",    key: "price", align: "right" as const },
                  { label: "GST",      key: "gst",   align: "right" as const },
                  { label: "Actions",  key: "",      align: "right" as const },
                ].map((h, i) => (
                  <SortableHeader
                    key={`${h.key}-${i}`}
                    label={h.label}
                    sortKey={h.key || undefined}
                    activeSort={sorting.sort}
                    dir={sorting.dir}
                    onSort={sorting.toggleSort}
                    align={h.align ?? "left"}
                    className="whitespace-nowrap"
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && <TableSkeleton rows={5} cols={columnCount} />}
              {!loading && filtered.length === 0 && (
                <EmptyTableRow colSpan={columnCount} message="No items yet. Add one so purchase lines can pick it instead of re-typing it." />
              )}
              {!loading && sorting.sorted.map((r) => {
                const meta = KIND_META[r.kind];
                const Icon = meta.icon;
                // Every row now has one stable item-level destination, including
                // grouped assets and vehicles; unit-level actions remain inside
                // that detail page.
                return (
                  <tr
                    key={`${r.kind}-${r.id}`}
                    className={cn(ROW_OPEN_CLASS, "border-b hover:bg-muted/30 transition-colors", !r.active && "opacity-60")}
                    {...rowOpenProps(() => navigate(r.href))}
                  >
                    <td className="py-3 px-4 font-medium text-card-foreground">
                      {r.name}
                      {!r.active && <span className="ml-2 text-xs text-muted-foreground">(inactive)</span>}
                    </td>
                    <td className="py-3 px-4 text-muted-foreground whitespace-nowrap">
                      {r.code || "—"}
                    </td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border gap-1", meta.chip)}>
                        <Icon className="h-3 w-3 shrink-0" /> {meta.label}
                      </Badge>
                    </td>
                    {/* One cell per column the tab asked for, in the tab's own
                        order, each holding a single field as it was typed. */}
                    {detailColumns.map((c) => (
                      <td key={c.label} className="py-3 px-4 text-muted-foreground">
                        {c.value(r) || "—"}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right tabular-nums font-medium text-card-foreground">
                      {r.qty.toLocaleString("en-IN")}
                    </td>
                    {/* A dash, not ₹0.00. Nobody has priced it — that is not the
                        same claim as it being free. */}
                    <td className="py-3 px-4 text-right tabular-nums text-card-foreground">
                      {r.price > 0 ? inrFull(r.price) : <span className="text-muted-foreground">—</span>}
                    </td>
                    {/* Likewise: an unset rate falls back to the tenant default
                        at print time, so it is blank here rather than 0%. */}
                    <td className="py-3 px-4 text-right tabular-nums text-muted-foreground">
                      {r.gst === null ? "—" : `${r.gst}%`}
                    </td>
                    <td className="py-3 px-4">
                      <RowActionsMenu ariaLabel={`Actions for ${r.name}`}>
                        <DropdownMenuItem onClick={() => navigate(editHref(r))}>
                          <Pencil className="h-4 w-4" /> Edit
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem disabled={deleting} onClick={() => void handleSetActive(r, !r.active)}>
                          {r.active
                            ? <><PowerOff className="h-4 w-4" /> Make inactive</>
                            : <><Power className="h-4 w-4" /> Make active</>}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          disabled={deleting}
                          onClick={() => setDeleteTarget(r)}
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
      </SectionCard>

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget ? deleteBlurb(deleteTarget) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleting}
              // The dialog must stay open while the request is in flight —
              // closing on click would report the outcome onto a screen that
              // has already moved on.
              onClick={(e) => { e.preventDefault(); if (deleteTarget) void handleDelete(deleteTarget); }}
            >
              {deleting ? <><Loader2 className="h-4 w-4 animate-spin" /> Removing…</> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-inventory-items"
        title="Inventory Items"
        filename={`mptv-inventory-items-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={filtered}
        totalRows={filtered.length}
      />

    </RecordListPage>
  );
}
