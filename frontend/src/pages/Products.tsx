import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { RecordListPage } from "@/components/RecordListPage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { cn } from "@/lib/utils";
import { productsApi } from "@/lib/api/products";
import type { Product } from "@/types/product";
import { inr, statusClass } from "@/lib/mptv";
import { Package, Plus, Pencil, Search, Trash2 } from "lucide-react";
import { useServerList } from "@/hooks/useServerList";
import { SortableHeader } from "@/components/SortableHeader";
import { PaginationBar } from "@/components/PaginationBar";
import { toast } from "sonner";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

export default function Products() {
  const navigate = useNavigate();

  /**
   * Server-side. The old page fetched every item and then re-filtered the same
   * three fields in the browser, which meant the search ran twice and the
   * Active/Inactive select ran only client-side — it sent `is_active` while the
   * controller read `active`, so the server half silently did nothing. Both
   * spellings are accepted now, and the filter is applied once, on the server.
   */
  const list = useServerList<Product>(productsApi.list, {
    defaultSort: "id",
    defaultDir: "desc",
    filterKeys: ["category", "is_active"],
  });

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<Product>> = [
    { key: "name", label: "Name", value: (r) => r.name },
    { key: "sku", label: "SKU", value: (r) => r.sku },
    { key: "type", label: "Item Type", value: (r) => r.category },
    { key: "unit", label: "Unit", value: (r) => r.unit },
    { key: "price", label: "Price", value: (r) => Number(r.unit_price ?? 0) },
    { key: "stock", label: "Stock Qty", value: (r) => Number(r.stock_qty ?? 0) },
    { key: "tracking", label: "Tracking", value: (r) => r.is_serialised ? "Serialised" : "Bulk" },
    { key: "active", label: "Active", value: (r) => r.is_active ? "Active" : "Inactive" },
    /* The fields the matching report offers and this list did not. The two
       were written separately and drifted, so the same question asked from
       the page and from Reports gave different spreadsheets. Already on
       the row; nothing extra is fetched. */
    { key: "category", label: "Category",    value: (r) => r.category ?? "", offByDefault: true },
    { key: "description", label: "Description", value: (r) => r.description ?? "", offByDefault: true },
    { key: "on_hand", label: "On hand",      value: (r) => String(r.on_hand ?? r.stock_qty ?? 0), offByDefault: true },
    // What the shelf is worth, not what one costs — the report has it and
    // it is the number a stock take is checked against.
    { key: "stock_value", label: "Stock value",
      value: (r) => String(Number(r.unit_price ?? 0) * Number(r.on_hand ?? r.stock_qty ?? 0)), offByDefault: true },
    { key: "hsn",     label: "HSN / SAC",    value: (r) => r.hsn_code ?? "", offByDefault: true },
    { key: "gst",     label: "GST rate",     value: (r) => (r.gst_rate == null ? "" : String(r.gst_rate)), offByDefault: true },
    { key: "created_at", label: "Added",     value: (r) => r.created_at ?? "", offByDefault: true },
  ];

  /**
   * Category is a free-text box, so it needs the same debounce the search box
   * gets — writing every keystroke straight to the URL would fire a request per
   * character. Local state keeps typing instant; the URL catches up on a pause.
   */
  const [categoryText, setCategoryText] = useState(list.filters.category);
  useEffect(() => {
    if (categoryText === list.filters.category) return;
    const t = setTimeout(() => list.setFilter("category", categoryText), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryText, list.filters.category]);


  const openCreate = () => navigate("/products/new");
  const openEdit   = (p: Product) => navigate(`/products/${p.id}/edit`);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);

  /* The server owns the rule — an item already sold or issued is refused there,
     and that refusal is what gets shown. */
  const handleDelete = async (item: Product) => {
    try {
      await productsApi.remove(item.id);
      toast.success(`${item.name} deleted`);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete this item");
    } finally {
      setDeleteTarget(null);
    }
  };


  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Sales Items</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Set-top boxes, modems and cable — what MP TV sells to customers and operators.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={openCreate}><Plus className="h-4 w-4" />Add Sales Item</Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More sales item actions" />
        </div>
      </div>

      <div data-list-filters="" className="flex flex-wrap gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search name, SKU, item type..."
            className="pl-9"
            value={list.search}
            onChange={e => list.setSearch(e.target.value)}
          />
        </div>
        <Input
          placeholder="Filter by category..."
          className="w-[180px]"
          value={categoryText}
          onChange={e => setCategoryText(e.target.value)}
        />
        <Select
          value={list.filters.is_active === "1" ? "active" : list.filters.is_active === "0" ? "inactive" : "all"}
          onValueChange={v => list.setFilter("is_active", v === "active" ? "1" : v === "inactive" ? "0" : "all")}
        >
          <SelectTrigger className="w-[150px]"><SelectValue placeholder="All" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div className="p-4 border-b flex items-center gap-2">
          <Package className="h-4 w-4 text-primary" />
          <h2 className="text-base font-semibold text-card-foreground">
            Sales Items ({(list.pagination?.total ?? list.rows.length).toLocaleString("en-IN")})
          </h2>
        </div>
        <div className="p-4">
          <ScrollableX>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  <SortableHeader label="Name"      sortKey="name"     activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="SKU"       sortKey="sku"      activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Item Type" sortKey="category" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Unit"      sortKey="unit"     activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Price"     sortKey="price"    activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Stock Qty" sortKey="stock"    activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Tracking" />
                  <SortableHeader label="Active"    sortKey="active"   activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                  <SortableHeader label="Actions" />
                </tr>
              </thead>
              <tbody>
                {list.loading && Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b">
                    {Array.from({ length: 8 }).map((_, j) => (
                      <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                    ))}
                  </tr>
                ))}
                {!list.loading && list.rows.length === 0 && (
                  <EmptyTableRow colSpan={8} message="No sales items found" />
                )}
                {!list.loading && list.rows.map(p => (
                  <tr key={p.id} className={ROW_OPEN_CLASS}
                      {...rowOpenProps(() => navigate(`/products/${p.id}`))}>
                    <td className="py-3 px-4 font-medium text-card-foreground">{p.name}</td>
                    <td className="py-3 px-4 text-card-foreground font-mono text-xs">{p.sku}</td>
                    <td className="py-3 px-4 text-card-foreground">{p.category ?? "—"}</td>
                    <td className="py-3 px-4 text-card-foreground">{p.unit}</td>
                    <td className="py-3 px-4 text-card-foreground">{inr(p.unit_price)}</td>
                    <td className="py-3 px-4 text-card-foreground">{p.stock_qty}</td>
                    <td className="py-3 px-4">
                      <span className="text-xs text-muted-foreground">
                        {p.is_serialised ? "By serial no" : "By quantity"}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border capitalize", statusClass(p.is_active ? "active" : "inactive"))}>
                        {p.is_active ? "Active" : "Inactive"}
                      </Badge>
                    </td>
                    {/* One ⋮ rather than a bare pencil: delete had no home on
                        this page at all, and a second naked icon beside the
                        first is the mis-click RowActionsMenu exists to stop. */}
                    <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                      <RowActionsMenu ariaLabel={`Actions for ${p.name}`}>
                        <DropdownMenuItem onSelect={() => openEdit(p)}>
                          <Pencil className="h-4 w-4" /> Edit item
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onSelect={() => setDeleteTarget(p)}
                        >
                          <Trash2 className="h-4 w-4" /> Delete item
                        </DropdownMenuItem>
                      </RowActionsMenu>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>

          {list.pagination && list.pagination.total_pages > 0 && (
            <PaginationBar
              page={list.pagination.page}
              totalPages={list.pagination.total_pages}
              total={list.pagination.total}
              onPage={list.setPage}
              perPage={list.perPage}
              onPerPage={list.setPerPage}
              loading={list.loading}
              itemLabel="items"
            />
          )}
        </div>
      </div>


      <ConfirmDeleteDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        onConfirm={() => { if (deleteTarget) void handleDelete(deleteTarget); }}
        title={`Delete ${deleteTarget?.name ?? "this item"}?`}
        description="This removes the item for good. Sales and stock already recorded against it are kept, and the server will refuse the deletion if any still point here."
      />

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-products"
        title="Sales items"
        filename={`mptv-sales-items-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
      />
    </RecordListPage>
  );
}
