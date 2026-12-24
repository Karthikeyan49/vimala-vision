import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Boxes, Loader2, PackageCheck, PackageX, Search, Send, ShoppingCart, Trash2, Wrench } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { useClientSort } from "@/hooks/useClientSort";
import { SortableHeader } from "@/components/SortableHeader";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { StatCard } from "@/components/StatCard";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { OldStockServiceDialog } from "@/components/ServiceDialogs";
import { machineApi } from "@/lib/api/mptv/machines";
import { productApi } from "@/lib/api/mptv/products";
import { publishDataChange } from "@/lib/dataRefresh";
import { inventoryStatusLabel, MachineForm, STOCK_STATUS_OPTIONS } from "@/pages/Machines";
import { Pencil, Plus, Power, PowerOff } from "lucide-react";
import { dash, formatDate, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Machine } from "@/types/mptv/machines";
import type { Product } from "@/types/mptv/products";
import type { OldStockUnit } from "@/types/mptv/serviceCases";
import type { ExportColumn } from "@/lib/exportCsv";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";

/** The product name is the stock identity; `item_type` is a legacy copy. */
function unitItemName(unit: Machine): string {
  return (unit.name || unit.item_type || [unit.make, unit.model].filter(Boolean).join(" ")).trim();
}

function normalise(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

export default function InventoryStock() {
  const navigate = useNavigate();

  const [products, setProducts] = useState<Product[]>([]);
  /**
   * The serialised half of stock — the ONTs and set-top boxes an operator
   * receives. Loaded separately from the products table below because they are
   * a different question: a box is one numbered thing with a warranty, and
   * cable is metres. Merging them into one table would produce a "quantity"
   * column that means two different things down its own length.
   */
  const [units, setUnits]     = useState<Machine[]>([]);
  const [unitForm, setUnitForm] = useState(false);
  const [editUnit, setEditUnit] = useState<Machine | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Machine | null>(null);
  const [toggling, setToggling] = useState<number | null>(null);
  const [unitSearch, setUnitSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [exportOpen, setExportOpen] = useState(false);
  /**
   * Old stock — boxes handed back (a Box Adjustment, or a serviced box set
   * aside) and held off the sellable shelf. Read from its own endpoint because
   * it answers "where did this come from", which the unit list does not carry.
   */
  const [oldStock, setOldStock] = useState<OldStockUnit[]>([]);
  const [sendTarget, setSendTarget] = useState<OldStockUnit | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      productApi.list({ is_active: "1", per_page: "all" }),
      machineApi.list({ inventory_class: "stock", per_page: "all" }).catch(() => ({ data: [] as Machine[] })),
      machineApi.oldStock().catch(() => ({ data: [] as OldStockUnit[] })),
    ])
      .then(([p, u, o]) => {
        if (cancelled) return;
        setProducts((p.data ?? []) as Product[]);
        setUnits((u.data ?? []) as Machine[]);
        setOldStock((o.data ?? []) as OldStockUnit[]);
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Failed to load stock");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const reloadUnits = () => {
    machineApi.list({ inventory_class: "stock", per_page: "all" })
      .then((r) => setUnits((r.data ?? []) as Machine[]))
      .catch(() => undefined);
    machineApi.oldStock()
      .then((r) => setOldStock(r.data ?? []))
      .catch(() => undefined);
  };

  const visibleUnits = useMemo(() => {
    const q = unitSearch.trim().toLowerCase();
    return units.filter((u) => {
      // Returned boxes are old stock — they live in their own panel, not the
      // sellable table, so a used unit is never mistaken for shelf stock.
      if (u.status === "returned") return false;
      if (statusFilter !== "all" && u.status !== statusFilter) return false;
      if (!q) return true;
      return [u.machine_id, unitItemName(u), u.serial_no]
        .some((f) => (f ?? "").toLowerCase().includes(q));
    });
  }, [units, unitSearch, statusFilter]);

  // Units away on a Returns & Service case — neither on the shelf nor sold.
  const inServiceCount = useMemo(
    () => units.filter((unit) => unit.status === "under_repair").length,
    [units],
  );

  const productsByName = useMemo(() => {
    const map = new Map<string, Product>();
    for (const product of products) map.set(normalise(product.name), product);
    return map;
  }, [products]);

  const productsByCode = useMemo(() => {
    const map = new Map<string, Product>();
    for (const product of products) map.set(normalise(product.sku), product);
    return map;
  }, [products]);

  const productForUnit = useCallback((unit: Machine): Product | undefined =>
    productsByCode.get(normalise(unit.item_code))
      ?? productsByName.get(normalise(unit.name))
      ?? productsByName.get(normalise(unit.item_type)),
  [productsByCode, productsByName]);

  /*
   * Oldest first by default: stock is counted in the order it came in, so
   * the newest box belongs at the bottom of the list, not the top. Every
   * visible data column sorts on the same value it renders, including the
   * catalogue-price fallback used by older unit records.
   */
  const unitSort = useClientSort<Machine>(visibleUnits, {
    unit_id: (u) => u.machine_id,
    item:    unitItemName,
    serial:  (u) => u.serial_no,
    status:  (u) => u.status,
    price:   (u) => u.unit_price ?? productForUnit(u)?.unit_price ?? 0,
    created: (u) => u.created_at,
  }, "created", "asc");

  // Every tile reads the same sellable stock as the table: only `in_stock`.
  // Sold, repair, on-order and scrapped units cannot inflate the headline.
  const availableUnits = useMemo(
    () => units.filter((unit) => unit.status === "in_stock"),
    [units],
  );

  /**
   * The two counts the desk reads off the top of this page: how many units are
   * on the shelf, and how many have been sold. Split by status rather than by
   * model — a plain in-stock/sold split answers "what can I still sell" without
   * the fragile name-matching the old ONT / set-top-box tiles relied on, and
   * the two reconcile against the table below.
   */
  const soldCount = useMemo(
    () => units.filter((unit) => unit.status === "issued").length,
    [units],
  );

  const stockValue = useMemo(() => {
    // Individually tracked ONTs/boxes are valued from the actual units on the
    // shelf. Older receipts did not copy the price onto each machine, so the
    // linked product price is the authoritative fallback.
    const tracked = availableUnits.reduce((sum, unit) => {
      const product = productForUnit(unit);
      return sum + (product?.unit_price ?? unit.unit_price ?? 0);
    }, 0);

    // Quantity stock (cable/connectors) has no machine rows. Its `on_hand`
    // already deducts consumed and open issues, so it can safely join the same
    // current-stock valuation without double-counting serialised products.
    const measured = products
      .filter((product) => !product.is_serialised)
      .reduce((sum, product) => sum + (product.on_hand ?? product.stock_qty) * product.unit_price, 0);

    return tracked + measured;
  }, [availableUnits, productForUnit, products]);

  // Export the same stock units the table shows. The old export silently
  // switched to the quantity-product catalogue and brought Category and Unit
  // back even though neither belongs on this page.
  const EXPORT_COLUMNS: Array<ExportColumn<Machine>> = [
    { key: "id",       label: "ID",            value: (u) => u.machine_id },
    { key: "name",     label: "Item",          value: unitItemName },
    { key: "serial",   label: "Serial",        value: (u) => u.serial_no },
    { key: "status",   label: "Status",        value: (u) => inventoryStatusLabel(u.status, "stock") },
    { key: "price",    label: "Selling price", value: (u) => String(u.unit_price ?? 0), offByDefault: true },
    { key: "hsn",      label: "HSN / SAC",     value: (u) => u.hsn_code ?? "", offByDefault: true },
    { key: "gst",      label: "GST rate",      value: (u) => u.gst_rate == null ? "Company default" : `${u.gst_rate}%`, offByDefault: true },
    /* The fields the matching report offers and this list did not. The two
       were written separately and drifted, so the same question asked from
       the page and from Reports gave different spreadsheets. Already on
       the row; nothing extra is fetched. */
    { key: "make",     label: "Make",      value: (u) => u.make ?? "", offByDefault: true },
    { key: "model",    label: "Model",     value: (u) => u.model ?? "", offByDefault: true },
    { key: "category", label: "Category",  value: (u) => u.category ?? "", offByDefault: true },
    { key: "class",    label: "Class",     value: (u) => u.inventory_class ?? "", offByDefault: true },
    { key: "item_code", label: "Item ID",  value: (u) => u.item_code ?? "", offByDefault: true },
    { key: "hub",      label: "Hub",       value: (u) => u.hub_name ?? "", offByDefault: true },
    { key: "customer", label: "With customer", value: (u) => u.customer_name ?? "", offByDefault: true },
    // `sold_to` is the whole sale record, not a name — the buyer is what a
    // spreadsheet wants, and the sale code is how it is traced back.
    { key: "sold_to",  label: "Sold to",   value: (u) => u.sold_to?.party_name ?? "", offByDefault: true },
    { key: "sale_code", label: "Sale",     value: (u) => u.sold_to?.sale_code ?? "", offByDefault: true },
    { key: "sold_on",  label: "Sold on",   value: (u) => u.sold_to?.sold_on ?? "", offByDefault: true },
    { key: "installed", label: "Installed", value: (u) => u.installed_date ?? "", offByDefault: true },
    { key: "warranty", label: "Warranty to", value: (u) => u.warranty_expiry ?? "", offByDefault: true },
    { key: "expiry",   label: "Expires",   value: (u) => u.expiry_date ?? "", offByDefault: true },
    { key: "created_at", label: "Added",   value: (u) => u.created_at ?? "", offByDefault: true },
  ];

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
   * "inactive" means here: MP TV still has the record, the unit is simply no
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
      publishDataChange("machines", "inventory", "stock");
      reloadUnits();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change this unit");
    } finally {
      setToggling(null);
    }
  };

  /**
   * Old stock (a returned box) either gets scrapped or refurbished back onto the
   * shelf. Both are a plain status change the server already validates.
   */
  const resolveReturned = async (unit: Pick<Machine, "id" | "machine_id">, to: "scrapped" | "in_stock") => {
    setToggling(unit.id);
    try {
      await machineApi.update(unit.id, { status: to });
      toast.success(to === "scrapped"
        ? `${unit.machine_id} scrapped`
        : `${unit.machine_id} back in sellable stock`);
      publishDataChange("machines", "inventory", "stock");
      reloadUnits();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update this unit");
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
      publishDataChange("machines", "inventory", "stock");
      reloadUnits();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete this stock unit");
    } finally {
      setToggling(null);
    }
  };

  return (
    <RecordListPage>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Stock</h1>
          <p className="text-sm text-muted-foreground mt-1">
            What goes out to an operator — ONTs and set-top boxes, each with its own
            number — and the material that is measured rather than counted.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/inventory/stock/new")}>
            <Plus className="h-4 w-4" /> Add Stock
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More stock actions" />
        </div>
      </div>

      <ExportDialog
        open={exportOpen} onOpenChange={setExportOpen}
        reportKey="inventory-stock"
        title="Stock"
        filename={`mptv-stock-${new Date().toISOString().slice(0, 10)}`}
        columns={EXPORT_COLUMNS}
        rows={visibleUnits}
      />

      {/* Three counts: what is on the shelf, what has been sold, and what the
          current stock is worth. In-stock and Sold split the same units by
          status, so read together they reconcile against the table below. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <StatCard title="In stock" value={availableUnits.length.toLocaleString("en-IN")}
                  subtitle="available to sell"
                  icon={PackageCheck} subtitleColor={availableUnits.length > 0 ? "primary" : "muted"} />
        <StatCard title="Sold" value={soldCount.toLocaleString("en-IN")}
                  subtitle="issued to operators and customers"
                  icon={ShoppingCart} subtitleColor={soldCount > 0 ? "primary" : "muted"} />
        {/* Old stock and service are counted apart from the shelf: a used box
            waiting to be dealt with is not something that can be sold. */}
        <StatCard title="Old stock" value={oldStock.length.toLocaleString("en-IN")}
                  subtitle="returned boxes held aside"
                  icon={PackageX} accent="amber" subtitleColor={oldStock.length > 0 ? "primary" : "muted"} />
        <StatCard title="In service" value={inServiceCount.toLocaleString("en-IN")}
                  subtitle="on Returns & Service"
                  icon={Wrench} accent="violet" subtitleColor={inServiceCount > 0 ? "primary" : "muted"} />
        <StatCard title="Stock value" value={inr(stockValue)} subtitle="current sellable stock" icon={Boxes} />
      </div>

      {/* Adding quantity is a page now — see StockFormPage. This is the edit popup,
          which stays a popup so the list keeps its filters and scroll. */}
      <MachineForm
        open={unitForm}
        item={editUnit}
        onOpenChange={(v) => { setUnitForm(v); if (!v) setEditUnit(null); }}
        defaultClass="stock"
        onSuccess={() => { setUnitForm(false); setEditUnit(null); reloadUnits(); }}
      />

      {/* Old stock — always shown, so it is there to find before the first box
          arrives. Every box an operator hands back on a Box Adjustment lands
          here (a typed number becomes a unit of ours as it arrives), and so
          does a serviced box set aside rather than restocked. */}
      <div className="bg-card rounded-xl border border-amber-200 dark:border-amber-500/30 shadow-sm">
        <div className="p-4 border-b flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-card-foreground flex items-center gap-2">
              <PackageX className="h-4 w-4 text-amber-600" /> Old stock
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Boxes handed back — on a Box Adjustment, or set aside after service. Held off the sellable
              shelf: send one to service, refurbish a good one back into stock, or scrap it.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge className="border bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400">
              {oldStock.length} held
            </Badge>
            <Button size="sm" variant="outline" onClick={() => navigate("/inventory/service")}>
              <Wrench className="h-4 w-4" /> Returns &amp; Service
            </Button>
          </div>
        </div>
        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {["Unit", "Item", "Serial", "Returned by", "Returned on", "From"].map((h) => (
                  <th key={h} className="text-left py-3 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">{h}</th>
                ))}
                <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 2 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 7 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))}
              {!loading && oldStock.length === 0 && (
                <EmptyTableRow
                  colSpan={7}
                  message="No old stock. A box an operator hands back on a Box Adjustment lands here."
                />
              )}
              {!loading && oldStock.map((u) => (
                <tr key={u.id} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(`/machines/${u.id}`))}>
                  <td className="py-3 px-4 font-medium text-card-foreground">{u.machine_id}</td>
                  <td className="py-3 px-4 text-card-foreground">{dash(u.item_name)}</td>
                  <td className="py-3 px-4 tabular-nums text-muted-foreground">{dash(u.serial_no)}</td>
                  <td className="py-3 px-4">
                    <p className="text-card-foreground">{dash(u.returned_by)}</p>
                    {u.returned_by_code && <p className="text-xs text-muted-foreground">{u.returned_by_code}</p>}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap text-muted-foreground">{formatDate(u.returned_on)}</td>
                  <td className="py-3 px-4 text-xs text-muted-foreground">{dash(u.reference)}</td>
                  <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-2">
                      <Button size="sm" variant="outline" disabled={toggling === u.id}
                              onClick={() => setSendTarget(u)}>
                        <Send className="h-4 w-4" /> Send to service
                      </Button>
                      <Button size="sm" variant="outline" disabled={toggling === u.id}
                              onClick={() => resolveReturned(u, "in_stock")}>
                        <PackageCheck className="h-4 w-4" /> Refurbish to stock
                      </Button>
                      <Button size="sm" variant="outline"
                              className="text-destructive border-destructive/30 hover:bg-destructive/10"
                              disabled={toggling === u.id}
                              onClick={() => resolveReturned(u, "scrapped")}>
                        {toggling === u.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />} Scrap
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>
      </div>

      <OldStockServiceDialog
        open={!!sendTarget}
        unit={sendTarget}
        onOpenChange={(v) => { if (!v) setSendTarget(null); }}
        onDone={(created) => { setSendTarget(null); reloadUnits(); navigate(`/inventory/service/${created.id}`); }}
      />

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-card-foreground">
              ONTs and boxes ({visibleUnits.length.toLocaleString("en-IN")})
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Each received unit is listed by its allocated ID and serial details.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-40"><SelectValue placeholder="All statuses" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                {STOCK_STATUS_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="relative w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9" placeholder="ID, item or serial…"
                     value={unitSearch} onChange={(e) => setUnitSearch(e.target.value)} />
            </div>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {([["ID", "unit_id"], ["Item", "item"],
                   ["Serial", "serial"], ["Status", "status"]] as const).map(([label, key]) => (
                  <SortableHeader
                    key={key}
                    label={label}
                    sortKey={key}
                    activeSort={unitSort.sort}
                    dir={unitSort.dir}
                    onSort={unitSort.toggleSort}
                  />
                ))}
                <SortableHeader
                  label="Selling price"
                  sortKey="price"
                  activeSort={unitSort.sort}
                  dir={unitSort.dir}
                  onSort={unitSort.toggleSort}
                  align="right"
                />
                <SortableHeader label="Actions" align="right" />
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 6 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}

              {!loading && unitSort.sorted.length === 0 && (
                <EmptyTableRow
                  colSpan={6}
                  message={units.length === 0
                    ? "No ONTs or boxes yet — they arrive when a purchase is received"
                    : "Nothing matches that search"}
                />
              )}

              {!loading && unitSort.sorted.map((u) => (
                <tr key={u.id} className={ROW_OPEN_CLASS}
                    {...rowOpenProps(() => navigate(`/machines/${u.id}`))}>
                  <td className="py-3 px-4 font-medium text-card-foreground">{u.machine_id}</td>
                  <td className="py-3 px-4 text-card-foreground">
                    {dash(unitItemName(u))}
                  </td>
                  <td className="py-3 px-4 tabular-nums text-card-foreground">{dash(u.serial_no)}</td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border capitalize", statusClass(u.status))}>
                      {inventoryStatusLabel(u.status, "stock")}
                    </Badge>
                  </td>
                  {/* The unit's own price wins; the linked catalogue price is the
                      fallback for older receipts that did not copy it onto the box. */}
                  <td className="py-3 px-4 text-right tabular-nums text-card-foreground">
                    {inr(u.unit_price ?? productForUnit(u)?.unit_price ?? 0)}
                  </td>
                  {/* RowActionsMenu stops the click itself — these rows open
                      the unit, and reaching for the menu must not do that.
                      Right-aligned to sit under the right-aligned Actions header. */}
                  <td className="py-3 px-4 text-right">
                    <RowActionsMenu ariaLabel={`Actions for ${u.machine_id}`}>
                      <DropdownMenuItem onClick={() => { setEditUnit(u); setUnitForm(true); }}>
                        <Pencil className="h-4 w-4" /> Edit
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {/* Reversible, and it says which way it goes — the label
                          IS the action, so there is nothing to work out from a
                          state shown somewhere else on the row. */}
                      <DropdownMenuItem
                        disabled={toggling === u.id}
                        onClick={() => void setUnitActive(u, u.status === "scrapped")}
                      >
                        {u.status === "scrapped"
                          ? <><Power className="h-4 w-4" /> Make active</>
                          : <><PowerOff className="h-4 w-4" /> Make inactive</>}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        disabled={toggling === u.id}
                        onClick={() => setDeleteTarget(u)}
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
      </div>

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open && toggling === null) setDeleteTarget(null); }}
        onConfirm={() => { if (deleteTarget) void deleteUnit(deleteTarget); }}
        title={`Delete ${deleteTarget?.machine_id ?? "this stock unit"}?`}
        description="Permanent deletion is allowed only when this unit has no purchase, sale, assignment, movement, ticket or other history. If it has been used, the server will refuse deletion; use Make inactive instead."
      />
    </RecordListPage>
  );
}
