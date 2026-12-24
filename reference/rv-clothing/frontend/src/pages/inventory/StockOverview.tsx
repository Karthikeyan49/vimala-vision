import { FormSummary } from "@/components/erp/FormSections";
import { useEffect, useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { confirmAction } from "@/lib/confirm";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import {
  ArrowLeftRight, Ban, Bookmark, Boxes, CalendarDays, Check, IndianRupee, Layers, MapPin, PackageCheck, PackageMinus, Printer, SlidersHorizontal, Split, Truck, UserRound, X,
} from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DetailTabs } from "@/components/DetailTabs";
import { LineEditor } from "@/components/erp/LineEditor";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { LocationSelect, SchoolSelect, StaffSelect, VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs, type ListTab } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { ReplenishPanel } from "./Replenishment";
import { fetchedList } from "./fetchedList";
import { OnHoldPanel, type OnHoldRow, type OnHoldSummary } from "./OnHoldPanel";
import { RollsPanel } from "@/pages/cutting/Rolls";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { CodeInput, DateInput, DateRangeInput, FieldGroup, MoneyInput, NumberStepper, SegmentedControl } from "@/components/forms";
import { FilterSelect } from "@/components/FilterSelect";
import { newIdempotencyKey } from "@/lib/api/client";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { EXPORTS, pickValue } from "@/lib/exportColumns";
import { formatDate, formatDateTime, inr, monthStartIso, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty, UOM_LONG } from "@/lib/units";
import { statusLabel } from "@/lib/status";
import { versionOf } from "@/lib/editVersion";

interface StockRow {
  id: string;
  variant_id: number;
  location_id: number;
  variant_sku: string;
  size: string | null;
  colour: string | null;
  item_id: number;
  item_name: string;
  item_type: string;
  uom: string;
  school_name: string | null;
  location_name: string;
  location_type: string;
  bin_code: string | null;
  on_hand: number;
  reserved: number;
  available: number;
  in_transit: number;
  quarantine: number;
  /** Received, waiting for our label — not for sale yet (brief v2 I5). */
  preparation?: number;
  owned?: number;
  lots: string | null;
  min_qty: number | null;
  low: boolean;
  last_moved_at: string | null;
}

interface StockSummary {
  totals: { uom: string; available: number; owned: number; preparation: number; quarantine: number; wip: number }[];
  counts: Record<string, number>;
}

interface MatrixCell {
  available: number;
  on_hand: number;
  reserved: number;
  in_transit: number;
  preparation: number;
  quarantine: number;
  min_qty: number | null;
}

interface MatrixRow {
  id: string;
  variant_id: number;
  variant_sku: string;
  size: string | null;
  colour: string | null;
  item_id: number;
  item_name: string;
  item_type: string;
  uom: string;
  school_name: string | null;
  total: number;
  owned: number;
  at_units: number;
  low: boolean;
  cells: Record<string, MatrixCell>;
}

interface MatrixLocation {
  id: number;
  name: string;
  type: string;
  is_active: boolean;
}

interface MatrixSummary {
  locations: MatrixLocation[];
  totals: { uom: string; by_location: Record<string, number>; total: number }[];
}

interface StockCardMovement {
  id: number;
  moved_at: string;
  location_id: number;
  location_name: string;
  lot_no: string;
  bucket: string;
  qty: number;
  movement_type: string;
  movement_label: string;
  document: string;
  source_type: string;
  source_id: number;
  source_path?: string | null;
  unit_cost: number | null;
  reason: string | null;
  created_by_name: string | null;
  balance: number | null;
}

interface StockCardData {
  variant: {
    id: number;
    sku: string;
    label: string;
    uom: string;
    item_type: string;
  };
  location_id: number | null;
  location_name: string | null;
  from: string | null;
  to: string | null;
  opening_qty: number;
  in_qty: number;
  out_qty: number;
  closing_qty: number;
  movements: StockCardMovement[];
  truncated: boolean;
  now: {
    on_hand: number;
    reserved: number;
    available: number;
    in_transit: number;
    quarantine: number;
    preparation: number;
    owned: number;
  };
  on_order: number;
  at_units: number;
  places: {
    location_id: number;
    name: string;
    type: string;
    on_hand: number;
    reserved: number;
    available: number;
    in_transit: number;
    quarantine: number;
    preparation: number;
    owned: number;
    bin_code: string | null;
  }[];
  bin_code: string | null;
  avg_cost: number | null;
  last_cost: number | null;
  stock_value: number | null;
  uncosted_qty?: number;
}

interface ReasonCode {
  id: number;
  code: string;
  label: string;
  direction: "in" | "out" | "both";
  is_active: boolean;
  sort_order: number;
}

interface Adjustment {
  id: number;
  adj_no: string;
  location_name: string;
  variant_sku: string;
  item_name: string;
  uom: string;
  lot_no: string;
  book_qty: number;
  counted_qty: number | null;
  diff_qty: number;
  reason: string;
  reason_code?: string | null;
  reason_label?: string | null;
  remarks: string | null;
  status: string;
  created_by: number;
  created_by_name: string | null;
  approved_by_name: string | null;
  created_at: string;
}

interface MaterialIssueRow {
  id: number;
  issue_no: string;
  issue_date: string;
  location_id: number;
  location_name: string;
  purpose: string;
  reason_code: string | null;
  reason_label: string | null;
  issued_to: string | null;
  total_value: number;
  status: "posted" | "cancelled";
  created_at: string;
  created_by_name: string | null;
  items: string | null;
  line_count: number;
}

interface MaterialIssueDetail {
  id: number;
  issue_no: string;
  issue_date: string;
  location_id: number;
  location_name: string;
  location_address: string | null;
  location_phone: string | null;
  purpose: string;
  reason_code: string | null;
  reason_label: string | null;
  issued_to: string | null;
  notes: string | null;
  allocation?: string | null;
  total_value: number;
  status: "posted" | "cancelled";
  cancel_reason: string | null;
  created_by: number;
  created_by_name: string | null;
  created_at: string;
  lines: {
    id: number;
    variant_id: number;
    variant_sku: string;
    size: string | null;
    item_name: string;
    uom: string;
    hsn_code: string | null;
    lot_no: string;
    qty: number;
    unit_cost: number | null;
    value: number;
  }[];
}

interface CardTarget {
  variant_id: number;
  location_id: number | null;
  label?: string;
}

function stockCardPath(variantId: number, locationId?: number | null) {
  return `/inventory/stock/${variantId}${locationId ? `?location_id=${locationId}` : ""}`;
}

const PURPOSE_LABELS: Record<string, string> = {
  consumable: "Consumables",
  packing: "Packing material",
  sample: "Sample / swatch",
  display: "Shop display",
  internal_use: "Internal use",
  wastage: "Wastage / spoilage",
  other: "Other",
};

/** IN-01 Stock Overview — one live ledger for raw fabric, finished uniforms and school cut kits by location. */
export default function StockOverview() {
  const { can, user } = useAuth();
  const { stockLocations } = useReference();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const hasStock = can("stock.view");
  const hasReplenish = can("replenish.view");
  const hasCutting = can("cutting.view");
  const emptyStockList = async () => ({
    success: true,
    data: [] as StockRow[],
    pagination: { page: 1, per_page: 25, total: 0, total_pages: 1, sort: "item", dir: "asc" as const },
  });
  const tab = params.get("tab") ?? "stock";
  const list = useServerList<StockRow, StockSummary>(hasStock ? listFetcher("/stock") : emptyStockList, {
    defaultSort: "item",
    filterKeys: ["category", "location_id", "school_id", "only"],
  });
  const replenishBadge = useFetch<{ counts?: Record<string, number> }>(
    hasReplenish ? "/replenishment" : null,
    { view: "low", location_id: params.get("location_id") || list.filters.location_id || undefined },
  );
  const held = useServerList<OnHoldRow, OnHoldSummary>(hasStock ? listFetcher("/stock/on-hold") : async () => ({ success: true, data: [] }), {
    defaultSort: "since_date",
    defaultDir: "desc",
    filterKeys: ["kind", "location_id", "variant_id"],
    defaultFilters: { kind: "all" },
    tabKeys: ["kind"],
  });

  const [cardTarget, setCardTarget] = useState<CardTarget | null>(null);
  const [binEdit, setBinEdit] = useState<{
    location_id: number;
    location_name: string;
    variant_id: number;
    label: string;
    bin_code: string;
  } | null>(null);
  const [adjust, setAdjust] = useState<{
    location_id?: number;
    variant?: { id: number; label: string; uom: string };
  } | null>(null);

  // Old stock links can carry a variant and a location separated by a colon.
  const openRaw = params.get("open");
  useEffect(() => {
    if (!openRaw || tab === "issues" || !hasStock) return;
    const [variantId, locationId] = openRaw.split(":").map(Number);
    if (!Number.isInteger(variantId) || variantId <= 0) return;
    const timer = window.setTimeout(() => navigate(stockCardPath(variantId, locationId > 0 ? locationId : null), { replace: true }), 0);
    return () => window.clearTimeout(timer);
  }, [hasStock, navigate, openRaw, tab]);

  const counts = list.summary?.counts ?? {};

  const setTab = (t: string) => {
    const p = new URLSearchParams(params);
    if (t === "hold" || tab === "hold") {
      for (const key of ["sort", "dir", "kind", "variant_id"]) p.delete(key);
    }
    if (t === "rolls") {
      p.delete("tab");
      p.set("category", "fabric");
      p.set("view", "rolls");
    } else if (t === "adjustments" || t === "location" || t === "issues" || t === "movements" || t === "prepare" || t === "replenish" || t === "hold") {
      p.set("tab", t);
      if (t !== "location") p.delete("category");
      if (t !== "replenish") p.delete("view");
    } else {
      p.delete("tab");
      if (t !== "fabric") p.delete("view");
      if (t) p.set("category", t);
      else p.delete("category");
    }
    p.delete("page");
    setParams(p, { replace: true });
  };
  const explicitTab = params.get("tab");
  const explicitCat = params.get("category");
  const tabValue =
    explicitTab === "rolls"
      ? "fabric"
      : explicitTab === "adjustments" || explicitTab === "location" || explicitTab === "issues" || explicitTab === "movements" || explicitTab === "prepare" || explicitTab === "replenish" || (explicitTab === "hold" && hasStock)
        ? explicitTab
        : !hasStock && explicitTab === null && !explicitCat
          ? (hasReplenish ? "replenish" : hasCutting ? "fabric" : "")
          : (list.filters.category ?? "");
  const fabricView: "fabric" | "rolls" =
    !hasStock || explicitTab === "rolls" || params.get("view") === "rolls" ? "rolls" : "fabric";
  const setFabricView = (v: "fabric" | "rolls") => {
    const p = new URLSearchParams(params);
    if (p.get("tab") === "rolls") p.delete("tab");
    p.set("category", "fabric");
    if (v === "rolls") p.set("view", "rolls");
    else p.delete("view");
    p.delete("page");
    setParams(p, { replace: true });
  };

  const openRowCard = (r: StockRow) => {
    setCardTarget({
      variant_id: r.variant_id,
      location_id: r.location_id,
      label: `${r.item_name}${r.size ? ` · ${r.size}` : ""}`,
    });
  };

  const columns: Column<StockRow>[] = [
    {
      key: "item",
      label: "Item",
      sortKey: "item",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.item_name}</strong>
            <small>{[r.variant_sku, r.school_name, UOM_LONG[r.uom]].filter(Boolean).join(" · ")}</small>
          </p>
        </div>
      ),
    },
    {
      key: "location",
      label: "Location",
      sortKey: "location",
      render: (r) => (
        <span>
          {r.location_name}
          {(r.location_type === "unit" || r.bin_code) && <small className="block text-muted-foreground">
            {[r.location_type === "unit" ? "In production" : "", r.bin_code ? `Bin ${r.bin_code}` : ""].filter(Boolean).join(" · ")}
          </small>}
        </span>
      ),
    },
    {
      key: "lot", minor: true,
      label: "Lot / size",
      render: (r) => (
        <span className="text-xs">
          {[r.size, r.colour].filter(Boolean).join(" · ") || ""}
          {r.lots ? <span className="block text-muted-foreground">{r.lots}</span> : null}
        </span>
      ),
    },
    { key: "on_hand", label: "On hand", sortKey: "on_hand", align: "right", render: (r) => <>
      {qty(r.on_hand, r.uom)}
      {!!r.reserved && <small className="block text-muted-foreground">{qty(r.reserved, r.uom)} reserved</small>}
    </> },
    {
      key: "available",
      label: "Available",
      sortKey: "available",
      align: "right",
      render: (r) => (
        <span
          className={r.low ? "font-semibold text-destructive" : "font-semibold"}
          title={r.min_qty !== null ? `Minimum ${r.min_qty}` : undefined}
        >
          {qty(r.available, r.uom)}
        </span>
      ),
    },
    { key: "owned", minor: true, label: "Owned stock", align: "right", render: (r) => <>
      {qty(r.owned ?? 0, r.uom)}
      {!!r.in_transit && <small className="block text-muted-foreground">{qty(r.in_transit, r.uom)} in transit</small>}
    </> },
    { key: "prep", minor: true, label: "To label", align: "right", render: (r) => r.preparation ? qty(r.preparation, r.uom) : "—" },
    { key: "q", minor: true, label: "Quarantine", align: "right", render: (r) => r.quarantine ? <Link className="text-warning underline-offset-2 hover:underline" title="View stock on hold"
        to={`/inventory/stock?tab=hold&variant_id=${r.variant_id}&location_id=${r.location_id}`} onClick={(e) => e.stopPropagation()}>{qty(r.quarantine, r.uom)}</Link> : "—" },
  ];

  const isRollsView = tabValue === "fabric" && fabricView === "rolls";
  const lowCount = replenishBadge.data?.counts?.low;
  const categories = [
          { value: "fabric", label: "Fabric (m)", count: counts.fabric, group: "Stock" },
          { value: "garment", label: "Uniform (pc)", count: counts.garment, group: "Stock" },
          { value: "cut_kit", label: "Cut kits (set)", count: counts.cut_kit, group: "Stock" },
          { value: "accessory", label: "Accessories", count: counts.accessory, group: "Stock" },
          { value: "essential", label: "Hostel essentials", count: counts.essential, group: "Stock" },
  ];
  const section = isRollsView ? "rolls" : categories.some((entry) => entry.value === tabValue) ? "" : tabValue;
  const stockTabs: ListTab[] = [
    ...(hasStock
      ? [
          { value: "", label: "All stock", count: counts.all, group: "Stock" },
          { value: "rolls", label: "Fabric rolls", group: "Stock" },
          { value: "location", label: "By location", group: "Stock" },
        ]
      : hasCutting
        ? [{ value: "rolls", label: "Fabric rolls", group: "Stock" }]
        : []),
    ...(hasReplenish
      ? [
          {
            value: "replenish",
            label: "Needs replenishing",
            count: lowCount,
            badgeTone: lowCount && lowCount > 0 ? ("danger" as const) : ("default" as const),
            group: "Stock",
          },
        ]
      : []),
    ...(hasStock
      ? [
          { value: "hold", label: "On hold", count: (held.summary?.counts.all ?? 0) > 0 ? held.summary?.counts.all : undefined, group: "Stock" },
          { value: "movements", label: "Movements", group: "Activity" },
          { value: "adjustments", label: "Adjustments & counts", group: "Activity" },
          { value: "issues", label: "Material issues", group: "Activity" },
          { value: "prepare", label: "To prepare", group: "Activity" },
        ]
      : []),
  ];

  return (
    <Screen
      code="IN-01"
      title="Stock Overview"
      description="See what you have, where it is and what is running low."
      actions={
        <>
          {hasStock && !["hold", "adjustments", "issues", "movements", "prepare", "replenish", "location"].includes(tabValue) && !isRollsView && (
            <ListExport spec={EXPORTS.stock} list={list} />
          )}
          {can("stock.adjust") && (
            <Button variant="outline" onClick={() => navigate("/inventory/stock/issue/new")}>
              <PackageMinus className="h-4 w-4" /> Material issue
            </Button>
          )}
          {can("stock.adjust") && (
            <Button variant="outline" onClick={() => setAdjust({})}>
              <SlidersHorizontal className="h-4 w-4" /> Adjust stock
            </Button>
          )}
          {can("stock.transfer") && (
            <Button onClick={() => navigate("/inventory/transfers/new")}>
              <ArrowLeftRight className="h-4 w-4" /> Transfer
            </Button>
          )}
        </>
      }
    >
      {hasStock && !["hold", "adjustments", "issues", "movements", "prepare", "replenish", "location"].includes(tabValue) && !isRollsView && (
        <FigureRow
          items={(list.summary?.totals ?? []).flatMap((t) => [
            { label: `${UOM_LONG[t.uom] ?? t.uom} available`, value: qty(t.available, t.uom) },
            { label: `${UOM_LONG[t.uom] ?? t.uom} owned`, value: qty(t.owned, t.uom) },
          ])}
        />
      )}
      <div>
        <div className={hasStock ? "[&_[data-list-tab-group=Stock]_button:last-child_[data-list-tab-count]]:bg-warning/15 [&_[data-list-tab-group=Stock]_button:last-child_[data-list-tab-count]]:text-warning" : undefined}>
          <ListTabs
            ariaLabel="Stock sections"
            value={section}
            onValueChange={setTab}
            tabs={stockTabs}
          />
        </div>
        {tabValue === "fabric" && (
          <div className="my-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-medium text-muted-foreground">Fabric view</span>
              <SegmentedControl
                fullWidth={false}
                size="sm"
                ariaLabel="Fabric view"
                value={fabricView}
                onChange={setFabricView}
                options={[
                  { value: "fabric", label: "By fabric", disabled: !hasStock },
                  { value: "rolls", label: "By roll", disabled: !can(["stock.view", "cutting.view", "labels.print"]) },
                ]}
              />
            </div>
            {fabricView === "rolls" && can(["stock.adjust", "purchase.receive", "cutting.manage"]) && (
              <Button size="sm" onClick={() => navigate("/inventory/rolls/new")}>
                <Split className="h-3.5 w-3.5" /> Measure into rolls
              </Button>
            )}
          </div>
        )}
        {tabValue === "hold" ? (
          <OnHoldPanel list={held} />
        ) : tabValue === "replenish" ? (
          <div className="mt-2">
            <ReplenishPanel embedded />
          </div>
        ) : isRollsView ? (
          <RollsPanel embedded />
        ) : tabValue === "prepare" ? (
          <PreparationPanel canReady={can(["stock.adjust", "labels.print", "purchase.receive"])} />
        ) : tabValue === "adjustments" ? (
          <Adjustments canApprove={can("stock.approve")} myId={user?.user_id ?? 0} />
        ) : tabValue === "issues" ? (
          <MaterialIssuesPanel
            nonce={0}
            onOpenIssue={(id) => navigate(`/inventory/stock/issues/${id}`)}
            onNewIssue={() => navigate("/inventory/stock/issue/new", { state: { fromTab: "issues" } })}
            canIssue={can("stock.adjust")}
          />
        ) : tabValue === "movements" ? (
          <MovementsPanel onOpenCard={(variantId, locationId, label) => setCardTarget({ variant_id: variantId, location_id: locationId, label })} />
        ) : tabValue === "location" ? (
          <ByLocationMatrix onOpenLedger={(r) => openRowCard(r)} />
        ) : (
          <ListShell
            list={list}
            columns={columns}
            searchPlaceholder="Search SKU, item, barcode, bin, lot or size…"
            rowHref={(r) => stockCardPath(r.variant_id, r.location_id)}
            rowLabel={(r) => r.item_name}
            itemLabel="stock rows"
            rowClassName={(r) => (r.low ? "bg-destructive/10" : undefined)}
            mainFilter={
                <FilterSelect
                  icon={MapPin}
                  value={list.filters.location_id}
                  onChange={(v) => list.setFilter("location_id", v)}
                  allLabel="All locations"
                  options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))}
                />
            }
            moreFilters={
              <>
                <NativeSelect aria-label="Item type" value={tabValue} onChange={setTab} placeholder="All item types" options={categories} />
                <div className="w-fit max-w-full">
                  <SchoolSelect
                    value={list.filters.school_id ? Number(list.filters.school_id) : null}
                    onChange={(v) => list.setFilter("school_id", v ? String(v) : "")}
                    placeholder="All schools"
                    create={false}
                  />
                </div>
                <div className="w-fit max-w-full">
                  <NativeSelect
                    value={list.filters.only}
                    onChange={(v) => list.setFilter("only", v)}
                    placeholder="With stock"
                    options={[
                      { value: "low", label: "Low stock only" },
                      { value: "preparation", label: "To label only" },
                      { value: "quarantine", label: "Quarantine only" },
                      { value: "all", label: "Include zero" },
                    ]}
                  />
                </div>
              </>
            }
            rowActions={(r) => (
              <>
                <DropdownMenuItem onSelect={() => navigate(stockCardPath(r.variant_id, r.location_id))}>Open stock card</DropdownMenuItem>
                {can("stock.adjust") && (
                  <DropdownMenuItem
                    onSelect={() =>
                      setBinEdit({
                        location_id: r.location_id,
                        location_name: r.location_name,
                        variant_id: r.variant_id,
                        label: `${r.item_name}${r.size ? ` · ${r.size}` : ""} (${r.variant_sku})`,
                        bin_code: r.bin_code ?? "",
                      })
                    }
                  >
                    Set bin / rack code
                  </DropdownMenuItem>
                )}
                {can("stock.adjust") && (
                  <DropdownMenuItem
                    onSelect={() =>
                      setAdjust({
                        location_id: r.location_id,
                        variant: {
                          id: r.variant_id,
                          label: `${r.item_name}${r.size ? ` · ${r.size}` : ""}`,
                          uom: r.uom,
                        },
                      })
                    }
                  >
                    Adjust stock
                  </DropdownMenuItem>
                )}
                {can("stock.transfer") && (
                  <DropdownMenuItem
                    onSelect={() =>
                      navigate("/inventory/transfers/new", {
                        state: {
                          from: r.location_id,
                          variant: {
                            id: r.variant_id,
                            label: r.item_name + (r.size ? ` · ${r.size}` : ""),
                            uom: r.uom,
                          },
                        },
                      })
                    }
                  >
                    Transfer
                  </DropdownMenuItem>
                )}
              </>
            )}
          />
        )}
      </div>
      {tabValue !== "replenish" && (
        <Checks
          items={
            isRollsView
              ? [
                  "A roll is one physical piece with its own barcode. A mill lot is the mill's batch — many rolls can share it.",
                  "A roll's metres left stay correct wherever the roll moves.",
                  "Print roll labels from Inventory → Barcode Labels.",
                ]
              : [
                  "Available = on hand − reserved. Stock on the way is not available yet.",
                  "Stock changes only through a recorded movement, so you can always see who changed what.",
                  "Metres and pieces cannot be added together.",
                  ...(tabValue === "fabric"
                    ? ["A roll is one physical piece with its own barcode. A mill lot is the mill's batch — many rolls can share it."]
                    : []),
                ]
          }
        />
      )}
      {cardTarget && (
        <StockCardDrawer
          target={cardTarget}
          onClose={() => setCardTarget(null)}
          onChanged={list.reload}
          onSwitchLocation={(locId) => setCardTarget({ ...cardTarget, location_id: locId })}
        />
      )}
      {binEdit && (
        <BinDialog
          init={binEdit}
          onClose={() => setBinEdit(null)}
          onDone={() => {
            setBinEdit(null);
            list.reload();
          }}
        />
      )}
      {adjust && <AdjustDialog init={adjust} onClose={() => setAdjust(null)} onDone={list.reload} />}

    </Screen>
  );
}

export function StockCardDetailPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const variantId = Number(id);
  const locationId = Number(params.get("location_id")) || null;
  const back = locationId ? `/inventory/stock?location_id=${locationId}` : "/inventory/stock";
  if (!Number.isInteger(variantId) || variantId <= 0) return <Link className="text-primary underline" to={back}>Back to Stock Overview</Link>;
  return (
    <RecordRoute backTo={back} backLabel="Stock Overview" code="IN-01">
      <StockCardDrawer key={variantId} target={{ variant_id: variantId, location_id: locationId }}
        fullPage onClose={() => navigate(back)} onChanged={() => undefined}
        onSwitchLocation={(next) => navigate(stockCardPath(variantId, next))} />
    </RecordRoute>
  );
}

function StockCardDrawer({
  target,
  onClose,
  onChanged,
  onSwitchLocation,
  fullPage = false,
}: {
  target: CardTarget;
  onClose: () => void;
  onChanged: () => void;
  onSwitchLocation: (locationId: number | null) => void;
  fullPage?: boolean;
}) {
  const { can } = useAuth();
  const [fromDate, setFromDate] = useState<string>(() => monthStartIso());
  const [toDate, setToDate] = useState<string>(() => todayIso());
  const [nonce, setNonce] = useState(0);
  const [editingBin, setEditingBin] = useState(false);
  const [binDraft, setBinDraft] = useState("");
  const [savingBin, setSavingBin] = useState(false);
  const [section, setSection] = useState("summary");

  const { data: card, loading, error } = useFetch<StockCardData>("/stock/card", {
    variant_id: target.variant_id,
    location_id: target.location_id ?? undefined,
    from: fromDate || undefined,
    to: toDate || undefined,
    n: nonce,
  });
  const binDirty = editingBin && binDraft !== (card?.bin_code ?? "");
  const { markClean: cleanBin } = useUnsavedChanges(binDirty, `stock-bin-${target.variant_id}-${target.location_id ?? "all"}`);
  const requestBinExit = async (proceed: () => void) => {
    if (savingBin) return;
    if (binDirty && !(await confirmAction({ title: "Discard what you entered?", body: "You have changes in this form that are not saved.", confirmLabel: "Discard changes", cancelLabel: "Keep editing", destructive: true, safePrimary: true }))) return;
    cleanBin(); proceed();
  };

  useEffect(() => {
    setBinDraft(card?.bin_code ?? "");
    setEditingBin(false);
  }, [card?.bin_code, target.location_id]);

  const saveBin = async () => {
    if (!target.location_id) return;
    setSavingBin(true);
    try {
      await api.put("/stock/bins", {
        location_id: target.location_id,
        variant_id: target.variant_id,
        bin_code: binDraft.trim(),
        version: (card as { bin_version?: number | null } | null)?.bin_version ?? undefined,
      });
      toast.success(binDraft.trim() ? `Bin set to ${binDraft.trim().toUpperCase()}` : "Bin cleared");
      cleanBin();
      setEditingBin(false);
      setNonce((n) => n + 1);
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSavingBin(false);
    }
  };

  const uom = card?.variant.uom ?? "pc";

  return (
    <RecordDrawer
      open
      onOpenChange={(o) => { if (!o) void requestBinExit(onClose); }}
      wide
      loading={loading}
      error={error}
      title={card?.variant.label ?? target.label ?? "Stock Card"}
      subtitle={
        card
          ? card.variant.sku
          : undefined
      }
      icon={Boxes}
      eyebrow={card && "Stock card"}
      facts={card ? [
        { icon: MapPin, label: "Location", value: card.location_name ?? "All locations" },
        ...(card.bin_code ? [{ icon: Bookmark, label: "Bin", value: card.bin_code }] : []),
        ...(card.on_order ? [{ icon: Truck, label: "On order", value: qty(card.on_order, uom) }] : []),
      ] : undefined}
      figures={card ? [
        { label: "On hand", value: qty(card.now.on_hand, uom), sub: `${qty(card.now.reserved, uom)} reserved`, icon: Boxes },
        { label: "Available", value: qty(card.now.available, uom), sub: "free to sell or use", icon: PackageCheck },
        { label: "Owned stock", value: qty(card.now.owned, uom), sub: `${qty(card.now.in_transit, uom)} in transit`, icon: Layers },
        card.stock_value !== null && can("stock.valuation")
          ? { label: "Stock value", value: inr(card.stock_value), sub: card.avg_cost !== null ? `${inr(card.avg_cost)} average cost` : "no cost yet", icon: IndianRupee }
          : { label: "At job-work units", value: qty(card.at_units, uom), sub: "with stitching units", icon: Truck },
      ] : undefined}
    >
      {card && (
        <>
          {fullPage && <>
            <DetailTabs value={section} onValueChange={setSection} tabs={[
              { value: "summary", label: "Summary" }, { value: "locations", label: "By location", count: card.places.length },
              { value: "ledger", label: "Movements", count: card.movements.length },
            ]} />
          </>}
          {(!fullPage || section !== "locations") &&
          <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <DateRangeInput
                from={fromDate}
                to={toDate}
                onChange={(f, t) => {
                  setFromDate(f);
                  setToDate(t);
                }}
              />
              {(fromDate || toDate) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setFromDate("");
                    setToDate("");
                  }}
                >
                  All time
                </Button>
              )}
            </div>

            {target.location_id && can("stock.adjust") && (
              <div className="flex items-center gap-1.5">
                {editingBin ? (
                  <>
                    <CodeInput
                      value={binDraft}
                      onChange={setBinDraft}
                      extra="-/."
                      length={32}
                      placeholder="e.g. A-02-B"
                      className="w-32"
                    />
                    <Button size="sm" onClick={saveBin} disabled={savingBin}>
                      Save bin
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => void requestBinExit(() => setEditingBin(false))}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setEditingBin(true)}>
                    <Bookmark className="h-3.5 w-3.5" />
                    {card.bin_code ? `Bin: ${card.bin_code}` : "Set bin"}
                  </Button>
                )}
              </div>
            )}
          </div>}

          {(!fullPage || section === "summary") && <>
          <DrawerSection title="Movement in this period (on hand)">
            <Facts
              cols={4}
              items={[
                ["Opening balance", qty(card.opening_qty, uom)],
                ["Inward (+)", <span key="in" className="text-success">+{qty(card.in_qty, uom)}</span>],
                ["Outward (−)", <span key="out" className="text-destructive">−{qty(card.out_qty, uom)}</span>],
                ["Closing balance", <strong key="close">{qty(card.closing_qty, uom)}</strong>],
              ]}
            />
          </DrawerSection>

          <DrawerSection title="More about this stock">
            <Facts
              cols={4}
              items={[
                ["Quarantine", qty(card.now.quarantine, uom)],
                ["To label", qty(card.now.preparation, uom)],
                ...(can("stock.valuation") && card.stock_value !== null ? [["At job-work units", qty(card.at_units, uom)] as [string, string]] : []),
                ...(can("stock.valuation") ? [] : [
                  ["Average cost", card.avg_cost !== null ? `${inr(card.avg_cost)} / ${uom}` : "—"] as [string, string],
                  ...(card.stock_value !== null ? [["Stock value", inr(card.stock_value)] as [string, string]] : []),
                ]),
                ["Last receipt cost", card.last_cost !== null ? `${inr(card.last_cost)} / ${uom}` : "—"],
                ...(card.uncosted_qty ? [["Quantity without a cost", qty(card.uncosted_qty, uom)] as [string, string]] : []),
              ]}
            />
          </DrawerSection>
          </>}

          {(!fullPage || section === "locations") && (
            <DrawerSection
              title="Stock by location"
              action={
                target.location_id ? (
                  <Button size="sm" variant="outline" onClick={() => void requestBinExit(() => onSwitchLocation(null))}>
                    Show all locations
                  </Button>
                ) : undefined
              }
            >
              <MiniTable
                rows={card.places}
                empty="No stock at the selected locations"
                columns={[
                  {
                    label: "Location",
                    render: (p) => (
                      <button
                        type="button"
                        className={`cursor-pointer text-left text-primary hover:underline ${
                          p.location_id === target.location_id ? "font-semibold" : ""
                        }`}
                        onClick={() => void requestBinExit(() => onSwitchLocation(p.location_id))}
                      >
                        {p.name}
                      </button>
                    ),
                  },
                  {
                    label: "Bin",
                    render: (p) =>
                      p.bin_code ? <span className="font-mono text-xs">{p.bin_code}</span> : "—",
                  },
                  { label: "On hand", align: "right", render: (p) => qty(p.on_hand, uom) },
                  { label: "Reserved", align: "right", render: (p) => (p.reserved ? qty(p.reserved, uom) : "—") },
                  {
                    label: "Available",
                    align: "right",
                    render: (p) => <strong>{qty(p.available, uom)}</strong>,
                  },
                  {
                    label: "In transit",
                    align: "right",
                    render: (p) => (p.in_transit ? qty(p.in_transit, uom) : "—"),
                  },
                  { label: "To label", align: "right", render: (p) => qty(p.preparation, uom) },
                  { label: "Quarantine", align: "right", render: (p) => qty(p.quarantine, uom) },
                  { label: "Owned stock", align: "right", render: (p) => qty(p.owned, uom) },
                ]}
              />
            </DrawerSection>
          )}

          {(!fullPage || section === "ledger") && <DrawerSection
            title={`Movements (${card.movements.length}${card.truncated ? "+" : ""})`}
          >
            <MiniTable
              rows={card.movements}
              empty="No movements in the selected period"
              columns={[
                { label: "When", render: (m) => formatDateTime(m.moved_at) },
                {
                  label: "Movement / Document",
                  render: (m) => (
                    <span>
                      {m.movement_label}
                      <span className="block font-mono text-xs text-muted-foreground">
                        {m.document && m.source_path ? <Link to={m.source_path} className="text-primary hover:underline">{m.document}</Link> : m.document}
                        {!target.location_id ? ` · ${m.location_name}` : ""}
                      </span>
                    </span>
                  ),
                },
                { label: "Lot", render: (m) => m.lot_no || "—" },
                {
                  label: "Stock state",
                  render: (m) => (m.bucket === "on_hand" ? "on hand" : <StatusBadge value={m.bucket} />),
                },
                {
                  label: "Qty",
                  align: "right",
                  render: (m) => (
                    <span className={m.qty < 0 ? "text-destructive" : "text-success"}>
                      {m.qty > 0 ? "+" : ""}
                      {qty(m.qty, uom)}
                    </span>
                  ),
                },
                {
                  label: "Balance",
                  align: "right",
                  render: (m) =>
                    m.balance !== null ? (
                      <span className="font-mono font-medium">{qty(m.balance, uom)}</span>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    ),
                },
                {
                  label: "By / Reason",
                  render: (m) => (
                    <span className="text-xs">
                      {m.created_by_name ?? "—"}
                      {m.reason ? <span className="block text-muted-foreground">{m.reason}</span> : null}
                    </span>
                  ),
                },
              ]}
            />
          </DrawerSection>}
        </>
      )}
    </RecordDrawer>
  );
}

function BinDialog({
  init,
  onClose,
  onDone,
}: {
  init: {
    location_id: number;
    location_name: string;
    variant_id: number;
    label: string;
    bin_code: string;
  };
  onClose: () => void;
  onDone: () => void;
}) {
  const [binCode, setBinCode] = useState(init.bin_code);
  return (
    <FormDialog size="sm"
      open
      onOpenChange={(o) => !o && onClose()}
      title="Set Bin / Rack Code"
      description={`${init.label} at ${init.location_name}. Leave blank to clear.`}
      submitLabel="Save bin"
      onSubmit={async () => {
        const r = await api.put("/stock/bins", {
          location_id: init.location_id,
          variant_id: init.variant_id,
          bin_code: binCode.trim(),
          version: versionOf(init),
        });
        onDone();
        return r;
      }}
    >
      <Field label="Bin / rack / shelf code" hint="Letters, digits, hyphens, slashes or dots (up to 32 chars)">
        <CodeInput
          value={binCode}
          onChange={setBinCode}
          extra="-/."
          length={32}
          placeholder="e.g. RACK-A-04"
        />
      </Field>
    </FormDialog>
  );
}

export function AdjustDialog({
  init,
  onClose,
  onDone,
}: {
  init: { location_id?: number; variant?: { id: number; label: string; uom: string } };
  onClose: () => void;
  onDone: () => void;
}) {
  const [loc, setLoc] = useState<number | null>(init.location_id ?? null);
  const [variant, setVariant] = useState<{ id: number; label: string; uom: string } | null>(
    init.variant ?? null,
  );
  const [f, setF] = useState({
    lot_no: "",
    mode: "count",
    qty: "",
    counted_qty: "",
    reason_code: "",
    unit_cost: "",
    reference: "",
    remarks: "",
  });

  const { data: reasonCodes } = useFetch<ReasonCode[]>("/stock/reason-codes");

  const bal = useFetch<{
    totals: { on_hand: number; reserved: number; available: number };
    lots: { lot_no: string; on_hand: number }[];
  }>(loc && variant ? "/stock/balance" : null, {
    variant_id: variant?.id,
    location_id: loc ?? undefined,
  });

  const book = bal.data?.lots.find((l) => l.lot_no === f.lot_no)?.on_hand ?? 0;
  const diff =
    f.mode === "count" && f.counted_qty !== ""
      ? Number(f.counted_qty) - book
      : Number(f.qty || 0);

  const filteredReasons = (reasonCodes ?? []).filter((rc) => {
    if (!rc.is_active) return false;
    if (diff > 0 && rc.direction === "out") return false;
    if (diff < 0 && rc.direction === "in") return false;
    return true;
  });
  const reason = filteredReasons.find((rc) => rc.code === f.reason_code)
    ?? filteredReasons.find((rc) => rc.code === "count_correction")
    ?? filteredReasons[0];

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Adjust stock" confirmSubmit={{ title: ("Adjust stock") + "?", body: "This changes the stock at the chosen location, or sends the change for approval.", confirmLabel: "Post adjustment" }}
      size="lg"
      submitLabel="Post adjustment"
      description="Every change is recorded with a reason. A large difference needs another person's approval."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          "/stock/adjustments",
          {
            location_id: loc,
            variant_id: variant?.id,
            lot_no: f.lot_no,
            mode: f.mode,
            qty: f.mode === "delta" ? f.qty : undefined,
            counted_qty: f.mode === "count" ? f.counted_qty : undefined,
            reason_code: reason?.code,
            unit_cost: diff > 0 ? f.unit_cost || null : null,
            reference: f.reference,
            remarks: f.remarks,
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Location" required>
          <LocationSelect
            value={loc}
            onChange={(v) => {
              setLoc(v);
              setF((prev) => ({ ...prev, lot_no: "" }));
            }}
            mine
            types={["warehouse", "shop", "stall", "unit", "school", "samples"]}
          />
        </Field>
        <Field label="Item / SKU" required>
          <VariantPicker
            value={variant?.id}
            selectedLabel={variant?.label}
            locationId={loc}
            onChange={(v: VariantHit | null) => {
              setVariant(v ? { id: v.id, label: v.label, uom: v.uom } : null);
              setF((prev) => ({ ...prev, lot_no: "" }));
            }}
          />
        </Field>
        <Field label="Lot / size">
          <NativeSelect
            value={f.lot_no}
            disabled={!loc || !variant}
            onChange={(v) => setF({ ...f, lot_no: v })}
            placeholder={loc && variant ? "No lot" : "Choose location and item first"}
            options={(bal.data?.lots ?? [])
              .filter((l) => l.lot_no)
              .map((l) => ({ value: l.lot_no, label: `${l.lot_no} (${l.on_hand})` }))}
          />
        </Field>
        <Field label="How">
          <SegmentedControl
            value={f.mode}
            onChange={(v) => setF({ ...f, mode: v })}
            ariaLabel="Adjustment mode"
            options={[
              { value: "count", label: "Counted" },
              { value: "delta", label: "Add or take off" },
            ]}
          />
        </Field>
        {f.mode === "count" ? (
          <Field label="Counted quantity" required hint={`Book quantity ${qty(book, variant?.uom)}`}>
            <NumberStepper
              uom={variant?.uom}
              min={0}
              value={f.counted_qty}
              onChange={(v) => setF({ ...f, counted_qty: v })}
            />
          </Field>
        ) : (
          <Field label="Add or take off" required hint="Use a minus sign to take off">
            <NumberStepper
              uom={variant?.uom}
              allowNegative
              placeholder="-5 or 12"
              value={f.qty}
              onChange={(v) => setF({ ...f, qty: v })}
            />
          </Field>
        )}
        <Field label="Reason" required>
          <NativeSelect
            value={reason?.code ?? ""}
            onChange={(v) => setF({ ...f, reason_code: v })}
            placeholder={reasonCodes ? "No active reasons" : "Loading reasons…"}
            options={filteredReasons.map((rc) => ({ value: rc.code, label: rc.label }))}
          />
        </Field>
        <Field label="Reference">
          <Input
            className="max-w-xs"
            value={f.reference}
            onChange={(e) => setF({ ...f, reference: e.target.value })}
            placeholder="Count sheet no"
          />
        </Field>
        <Field label="Difference">
          <p className={`pt-2 text-sm font-semibold ${diff < 0 ? "text-destructive" : "text-success"}`}>
            {variant ? `${diff > 0 ? "+" : ""}${qty(+diff.toFixed(3), variant.uom)}` : "—"}
          </p>
        </Field>
        {diff > 0 && <Field label="Unit cost" hint="Left empty, the present average cost is used when known.">
          <MoneyInput value={f.unit_cost} onChange={(unit_cost) => setF({ ...f, unit_cost })} />
        </Field>}
        <Field label="Remarks" className="sm:col-span-2">
          <Textarea rows={2} value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} />
        </Field>
      </div>
    </FormDialog>
  );
}

interface MovementRow {
  id: number; moved_at: string; movement_type: string; movement_label: string; bucket: string; qty: number; unit_cost: number | null; lot_no: string | null;
  variant_id: number; variant_sku: string; size: string | null; item_name: string; uom: string; location_id: number; location_name: string;
  source_type: string | null; source_no: string | null; source_path?: string | null; created_by_name: string | null;
}

const BUCKET_LABEL: Record<string, string> = { on_hand: "On hand", in_transit: "In transit", preparation: "To label", quarantine: "Quarantine" };

const movementExport = {
  key: "stock-movements",
  title: "Stock movements",
  columns: Object.entries({ moved_at: "When", variant_sku: "SKU", item_name: "Item", location_name: "Location",
    movement_label: "Movement", bucket: "Stock state", source_no: "Document", qty: "Qty", uom: "Unit", lot_no: "Lot", created_by_name: "By" })
    .map(([key, label]) => ({ key, label, value: (row: unknown) => {
      const value = pickValue(row, key);
      return typeof value === "number" || typeof value === "string" ? value : null;
    } })),
};

/**
 * Movement history (SRS 6.2 "Movement history", FR-026): every posted stock movement, newest first, by location, type
 * and date, each with the document that made it. A row opens that SKU's stock card at that location.
 */
function MovementsPanel({ onOpenCard }: { onOpenCard: (variantId: number, locationId: number, label: string) => void }) {
  const { stockLocations } = useReference();
  const list = useServerList<MovementRow, { movement_types: Record<string, string> }>(listFetcher("/stock/movements"), {
    defaultSort: "date", defaultDir: "desc", filterKeys: ["location_id", "from", "to", "type", "bucket"], scope: ["location_id"],
  });
  const { filters, setFilter } = list;
  const columns: Column<MovementRow>[] = [
    { key: "when", label: "When", sortKey: "date", render: (r) => <>{formatDateTime(r.moved_at)}{r.created_by_name && <small className="block text-xs text-muted-foreground">{r.created_by_name}</small>}</> },
    { key: "item", label: "Item", render: (r) => <div data-list-cell=""><p><strong>{r.item_name}{r.size ? ` · ${r.size}` : ""}</strong><small>{r.variant_sku}{r.lot_no ? ` · lot ${r.lot_no}` : ""}</small></p></div> },
    { key: "location", label: "Location", render: (r) => r.location_name },
    { key: "movement", label: "Movement", render: (r) => <>{r.movement_label}{r.bucket !== "on_hand" && <small className="block text-xs text-muted-foreground">{BUCKET_LABEL[r.bucket] ?? r.bucket.replace(/_/g, " ")}</small>}</> },
    { key: "document", label: "Document", render: (r) => r.source_path && r.source_no ? <Link to={r.source_path} onClick={(e) => e.stopPropagation()} className="text-primary hover:underline">{r.source_no}</Link> : r.source_no ?? r.source_type?.replace(/_/g, " ") ?? "—" },
    { key: "qty", label: "Quantity", sortKey: "qty", align: "right", render: (r) => <span className={r.qty < 0 ? "text-destructive" : "text-success"}>{r.qty > 0 ? "+" : ""}{qty(r.qty, r.uom)}</span> },
  ];
  return (
    <ListShell list={list} columns={columns} itemLabel="movements" empty="No movements for these filters" rowLabel={(r) => r.item_name}
      searchPlaceholder="Search movements by item, bill, invoice, GRN, PO, WO or transfer…"
      onRowClick={(r) => onOpenCard(r.variant_id, r.location_id, `${r.item_name}${r.size ? ` · ${r.size}` : ""}`)}
      mainFilter={<FilterSelect icon={MapPin} value={filters.location_id} onChange={(v) => setFilter("location_id", v)}
        allLabel="All locations" options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))} />}
      moreFilters={<>
        <DateRangeInput from={filters.from ?? ""} to={filters.to ?? ""} presets={[]} onChange={(from, to) => list.setFilters({ from, to })} />
        <NativeSelect aria-label="Movement type" value={filters.type} onChange={(v) => setFilter("type", v)} placeholder="All movement types"
          options={Object.entries(list.summary?.movement_types ?? {}).map(([value, label]) => ({ value, label }))} />
        <NativeSelect aria-label="Stock state" value={filters.bucket} onChange={(v) => setFilter("bucket", v)} placeholder="All stock states"
          options={Object.entries(BUCKET_LABEL).map(([value, label]) => ({ value, label }))} />
      </>}
      toolbar={<ListExport spec={movementExport} list={list} />} />
  );
}

function Adjustments({ canApprove, myId }: { canApprove: boolean; myId: number }) {
  const { role, user } = useAuth();
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const list = useServerList<Adjustment>(listFetcher("/stock/adjustments"), {
    defaultSort: "date", defaultDir: "desc", filterKeys: ["status"], tabKeys: ["status"], defaultFilters: { status: "pending" },
  });
  const decide = async (id: number, ok: boolean) => {
    try {
      const r = await api.post(`/stock/adjustments/${id}/${ok ? "approve" : "reject"}`, {});
      toast.success(r.message ?? "Done");
      list.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const small = "block text-xs text-muted-foreground";
  const columns: Column<Adjustment>[] = [
    { key: "no", label: "Adjustment", sortKey: "date", render: (a) => <><strong>{a.adj_no}</strong><small className={small}>{[formatDate(a.created_at), a.created_by_name].filter(Boolean).join(" · ")}</small></> },
    { key: "item", label: "Item", render: (a) => <>{a.item_name}<small className={small}>{[a.variant_sku, a.lot_no && `lot ${a.lot_no}`].filter(Boolean).join(" · ")}</small></> },
    { key: "location", label: "Location", render: (a) => a.location_name },
    { key: "counted", label: "Counted", align: "right", render: (a) => <>{a.counted_qty !== null ? qty(a.counted_qty, a.uom) : "Not counted"}<small className={small}>{qty(a.book_qty, a.uom)} in the books</small></> },
    { key: "diff", label: "Difference", align: "right", render: (a) => <strong className={a.diff_qty < 0 ? "text-destructive" : "text-success"}>{qty(a.diff_qty, a.uom)}</strong> },
    { key: "reason", label: "Reason", render: (a) => <>{a.reason_label ?? statusLabel(a.reason_code ?? a.reason)}{a.remarks && <small className={small}>{a.remarks}</small>}</> },
    { key: "status", label: "Status", render: (a) => <><StatusBadge value={a.status} />{a.approved_by_name && <small className={small}>by {a.approved_by_name}</small>}</> },
    ...(canApprove ? [{ key: "decide", label: "", render: (a: Adjustment) => a.status === "pending" && (a.created_by !== myId || isOwner) ? (
      <span className="flex gap-1">
        <Button size="sm" aria-label={`Approve ${a.adj_no}`} title="Approve" onClick={() => decide(a.id, true)}><Check className="h-4 w-4" /></Button>
        <Button size="sm" variant="outline" aria-label={`Reject ${a.adj_no}`} title="Reject" onClick={() => decide(a.id, false)}><X className="h-4 w-4" /></Button>
      </span>
    ) : null }] : []),
  ];
  return (
    <div>
      <ListTabs ariaLabel="Adjustment status" value={list.filters.status || "pending"} onValueChange={(v) => list.setFilter("status", v)}
        tabs={[{ value: "pending", label: "Waiting for approval" }, { value: "posted", label: "Posted" }, { value: "rejected", label: "Rejected" }, { value: "all", label: "All" }]} />
      <ListShell list={list} columns={columns} itemLabel="adjustments" empty="No adjustments here" rowLabel={(a) => a.adj_no} />
    </div>
  );
}

function MaterialIssuesPanel({
  nonce,
  onOpenIssue,
  onNewIssue,
  canIssue,
}: {
  nonce: number;
  onOpenIssue: (id: number) => void;
  onNewIssue: () => void;
  canIssue: boolean;
}) {
  const { stockLocations } = useReference();
  useOpenRedirect((id) => `/inventory/stock/issues/${id}`);
  const list = useServerList<MaterialIssueRow>(listFetcher("/stock/material-issues"), {
    defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "location_id"], tabKeys: ["status"], scope: ["location_id"],
  });
  const { reload } = list;
  useEffect(() => { if (nonce) reload(); }, [nonce, reload]);
  const columns: Column<MaterialIssueRow>[] = [
    { key: "issue", label: "Issue", sortKey: "date", render: (r) => <div data-list-cell=""><p><strong>{r.issue_no}</strong><small>{formatDate(r.issue_date)}</small></p></div> },
    { key: "location", label: "Location", render: (r) => r.location_name },
    { key: "purpose", label: "Purpose", render: (r) => PURPOSE_LABELS[r.purpose] ?? r.purpose },
    { key: "recipient", label: "Reason / recipient", render: (r) => <>{r.reason_label ?? r.reason_code ?? "—"}{r.issued_to && <small className="block text-muted-foreground">{r.issued_to}</small>}</> },
    { key: "items", label: "Items", render: (r) => <span className="line-clamp-2" title={r.items ?? undefined}>{r.items || `${r.line_count} items`}</span> },
    { key: "value", label: "Value", align: "right", render: (r) => inr(r.total_value) },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  return (
    <div>
      <ListTabs ariaLabel="Material issue status" value={list.filters.status ?? ""} onValueChange={(value) => list.setFilter("status", value)}
        tabs={[{ value: "", label: "All issues" }, { value: "posted", label: "Posted" }, { value: "cancelled", label: "Cancelled" }]}
        action={canIssue && <Button size="sm" onClick={onNewIssue}><PackageMinus className="h-4 w-4" /> New material issue</Button>} />
      <ListShell list={list} columns={columns} searchPlaceholder="Issue number, item or recipient…" itemLabel="material issues"
        rowHref={(row) => `/inventory/stock/issues/${row.id}`} rowLabel={(row) => row.issue_no}
        rowActions={(row) => <DropdownMenuItem onSelect={() => onOpenIssue(row.id)}>Open</DropdownMenuItem>}
        mainFilter={<FilterSelect icon={MapPin} value={list.filters.location_id} onChange={(value) => list.setFilter("location_id", value)}
          allLabel="All locations" options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))} />} />
    </div>
  );
}

interface NewIssueLine {
  variant_id: number | null;
  label?: string;
  uom?: string;
  available?: number;
  lot_no: string;
  qty: string;
}

export interface MaterialIssueFormState {
  location_id: number | null;
  issue_date: string;
  purpose: string;
  reason_code: string;
  issued_to: string;
  notes: string;
  allocation?: string;
  lines: NewIssueLine[];
}

// eslint-disable-next-line react-refresh/only-export-components
export const newMaterialIssueForm = (defaultLoc: number | null): MaterialIssueFormState => ({
  location_id: defaultLoc,
  issue_date: todayIso(),
  purpose: "consumable",
  reason_code: "",
  issued_to: "",
  notes: "",
  allocation: "",
  lines: [{ variant_id: null, lot_no: "", qty: "" }],
});

export function MaterialIssueForm({
  form,
  setForm,
  onDone,
}: {
  form: MaterialIssueFormState;
  setForm: (f: MaterialIssueFormState | null) => void;
  onDone: (id: number) => void;
}) {
  const set = <K extends keyof MaterialIssueFormState>(k: K, v: MaterialIssueFormState[K]) =>
    setForm({ ...form, [k]: v });

  const { data: reasonCodes } = useFetch<ReasonCode[]>("/stock/reason-codes", { direction: "out" });
  const issueReasons = (reasonCodes ?? []).filter((rc) => rc.is_active && rc.direction !== "in");
  const preferredReason = { sample: "sample_given", display: "sample_given", wastage: "damage" }[form.purpose as "sample" | "display" | "wastage"] ?? "internal_use";
  const issueReason = issueReasons.find((rc) => rc.code === form.reason_code)
    ?? (form.reason_code !== "none" ? issueReasons.find((rc) => rc.code === preferredReason) : undefined);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title="New material issue" confirmSubmit={{ title: ("Post material issue") + "?", body: `${form.lines.filter((line) => line.variant_id).length} material lines will leave inventory${form.issued_to ? ` for ${form.issued_to}` : ""} at weighted-average cost.`, confirmLabel: "Post material issue" }}
      description="Issue consumables, packing material, samples or internal-use stock out of inventory at weighted-average cost."
      size="xl"
      summary={<FormSummary rows={[
        { label: "Purpose", value: PURPOSE_LABELS[form.purpose] ?? form.purpose },
        { label: "Issue date", value: formatDate(form.issue_date) },
        { label: "Items", value: form.lines.filter((line) => line.variant_id).length },
      ]} />}
      submitLabel="Post material issue"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id: number }>(
    "/stock/material-issues",
          {
            location_id: form.location_id,
            issue_date: form.issue_date,
            purpose: form.purpose,
            reason_code: issueReason?.code ?? null,
            issued_to: form.issued_to.trim() || null,
            notes: form.notes.trim() || null,
            allocation: form.allocation?.trim() || null,
            lines: form.lines
              .filter((l) => l.variant_id)
              .map((l) => ({
                variant_id: l.variant_id,
                lot_no: l.lot_no.trim(),
                qty: Number(l.qty || 0),
              })),
          },
          { idempotencyKey },
        );
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title="Issue details" cols={2}>
        <Field label="Location" required>
          <LocationSelect value={form.location_id} onChange={(v) => set("location_id", v)} mine types={["warehouse", "shop", "stall", "unit", "school", "samples"]} />
        </Field>
        <Field label="Issue date" required>
          <DateInput value={form.issue_date} onChange={(v) => set("issue_date", v)} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Purpose" required>
          <NativeSelect
            value={form.purpose}
            onChange={(v) => setForm({ ...form, purpose: v, reason_code: "" })}
            options={Object.entries(PURPOSE_LABELS).map(([value, label]) => ({ value, label }))}
          />
        </Field>
        <Field label="Reason">
          <NativeSelect
            value={issueReason?.code ?? "none"}
            onChange={(v) => set("reason_code", v)}
            options={[{ value: "none", label: "No reason" }, ...issueReasons.map((rc) => ({ value: rc.code, label: rc.label }))]}
          />
        </Field>
        <Field label="Issued to (person / department)" className="sm:col-span-2">
          <Input
            value={form.issued_to}
            onChange={(e) => set("issued_to", e.target.value)}
            placeholder="e.g. Packing counter / Finishing section"
          />
        </Field>
      </FieldGroup>

      <LineEditor<NewIssueLine>
        lines={form.lines}
        onChange={(l) => set("lines", l)}
        blank={() => ({ variant_id: null, lot_no: "", qty: "" })}
        addLabel="Add item"
        columns={[
          {
            label: "Item / SKU",
            // A long name takes two lines, so the size shows and the quantity stays inside the card.
            width: "min-w-[14rem]",
            render: (l, u) => (
              <VariantPicker
                value={l.variant_id}
                selectedLabel={l.label}
                locationId={form.location_id}
                onChange={(v) =>
                  u({
                    variant_id: v?.id ?? null,
                    label: v?.label,
                    uom: v?.uom,
                    available: v?.stock?.available,
                  })
                }
              />
            ),
          },
          {
            label: "Available",
            width: "w-28",
            align: "right",
            render: (l) => (l.available !== undefined ? qty(l.available, l.uom) : "—"),
          },
          {
            label: "Lot / roll",
            width: "w-32",
            render: (l, u) => (
              <Input
                className="h-9 font-mono text-xs"
                value={l.lot_no}
                onChange={(e) => u({ lot_no: e.target.value })}
                placeholder="Optional"
              />
            ),
          },
          {
            label: "Qty",
            width: "w-36",
            align: "right",
            render: (l, u) => (
              <NumberStepper
                uom={l.uom}
                min={0}
                value={l.qty}
                onChange={(v) => u({ qty: v })}
              />
            ),
          },
        ]}
      />

      <FieldGroup title="More details" cols={2} collapsible summary="Allocation and notes">
        <Field label="Allocation"><Input value={form.allocation ?? ""} onChange={(e) => set("allocation", e.target.value)} /></Field>
      <Field label="Notes" className="sm:col-span-2">
        <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
      </Field>
      </FieldGroup>
    </FormDialog>
  );
}

/** "12 m + 4 pcs": metres and pieces are never added together. */
function issueQty(lines: { qty: number; uom: string }[]): string {
  const sums = new Map<string, number>();
  for (const line of lines) sums.set(line.uom, (sums.get(line.uom) ?? 0) + Number(line.qty));
  return [...sums].map(([uom, amount]) => qty(amount, uom)).join(" + ") || "—";
}

export function MaterialIssueDrawer({
  id,
  onClose,
  onChanged,
}: {
  id: number | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { can } = useAuth();
  const { data: issue, loading, error, reload } = useRecord<MaterialIssueDetail>(
    "/stock/material-issues",
    id,
  );
  const [cancelling, setCancelling] = useState(false);

  return (
    <RecordDrawer
      open
      onOpenChange={(o) => !o && onClose()}
      wide
      loading={loading}
      error={error}
      title={issue?.issue_no ?? "Material issue"}
      icon={PackageMinus}
      figures={issue ? [
        { label: "Total value", value: inr(issue.total_value), sub: "at average cost", icon: IndianRupee },
        { label: "Items issued", value: qty(issue.lines.length), sub: "on this slip", icon: PackageMinus },
        { label: "Quantity", value: issueQty(issue.lines), sub: "taken from stock", icon: Boxes },
        { label: "Lots used", value: qty(new Set(issue.lines.map((line) => line.lot_no).filter(Boolean)).size), sub: "fabric rolls and lots", icon: Layers },
      ] : undefined}
      eyebrow={issue && "Material issue"}
      subtitle={issue ? PURPOSE_LABELS[issue.purpose] ?? issue.purpose : undefined}
      facts={issue ? [
        { icon: MapPin, label: "From", value: issue.location_name },
        { icon: CalendarDays, label: "Date", value: formatDate(issue.issue_date) },
        ...(issue.issued_to ? [{ icon: UserRound, label: "Issued to", value: issue.issued_to }] : []),
      ] : undefined}
      side={issue && <>
        <Facts cols={2} items={[["Reason", issue.reason_label ?? issue.reason_code], ["For", issue.allocation]]} />
        {(issue.notes || issue.cancel_reason) && <Facts title="Notes" cols={2} items={([["Note", issue.notes], ["Why cancelled", issue.cancel_reason]] as [string, string | null][]).filter(([, v]) => v)} />}
        <Facts title="History" cols={2} items={[["Made by", issue.created_by_name], ["Made on", formatDateTime(issue.created_at)]]} />
      </>}
      badge={issue && <StatusBadge value={issue.status} />}
      actions={
        issue && (
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => openPrintPreview(`/print/material-issues/${issue.id}`, issue.issue_no)}
            >
              <Printer className="h-4 w-4" /> Print slip
            </Button>
            {issue.status === "posted" && can("stock.adjust") && (
              <Button size="sm" variant="destructiveOutline" onClick={() => setCancelling(true)}>
                <Ban className="h-4 w-4" /> Cancel issue
              </Button>
            )}
          </>
        )
      }
    >
      {issue && (
        <>
          <DrawerSection title={`Items issued (${issue.lines.length})`}>
            <MiniTable
              rows={issue.lines}
              columns={[
                {
                  label: "Item",
                  render: (l) => (
                    <span>
                      {l.item_name}
                      {l.size ? ` · ${l.size}` : ""}
                      <span className="block font-mono text-xs text-muted-foreground">
                        {l.variant_sku}
                        {l.lot_no ? ` · Lot ${l.lot_no}` : ""}
                      </span>
                    </span>
                  ),
                },
                { label: "Qty", align: "right", render: (l) => qty(l.qty, l.uom) },
                {
                  label: "Avg cost",
                  align: "right",
                  render: (l) => (l.unit_cost !== null ? inr(l.unit_cost) : "—"),
                },
                { label: "Value", align: "right", render: (l) => l.unit_cost === null ? "Unknown cost" : <strong>{inr(l.value)}</strong> },
              ]}
            />
          </DrawerSection>
        </>
      )}

      {issue && cancelling && (
        <ReasonDialog
          title={`Cancel ${issue.issue_no}`}
          submit="Cancel & restore stock"
          onClose={() => setCancelling(false)}
          onSubmit={async (reason, idempotencyKey) => {
            const r = await api.post(
              `/stock/material-issues/${issue.id}/cancel`,
              { reason },
              { idempotencyKey },
            );
            setCancelling(false);
            void reload();
            onChanged();
            return r;
          }}
        />
      )}
    </RecordDrawer>
  );
}

function ByLocationMatrix({ onOpenLedger }: { onOpenLedger: (row: StockRow) => void }) {
  const matrix = useServerList<MatrixRow, MatrixSummary>(listFetcher("/stock/matrix"), {
    defaultSort: "item",
    filterKeys: ["category", "school_id", "only"],
  });
  const locations = matrix.summary?.locations ?? [];
  const totals = matrix.summary?.totals ?? [];
  const category = <NativeSelect aria-label="Item type" value={matrix.filters.category}
    onChange={(value) => matrix.setFilter("category", value)} placeholder="All item types"
    options={[
      { value: "fabric", label: "Fabric (m)" }, { value: "garment", label: "Uniform (pc)" },
      { value: "cut_kit", label: "Cut kits (set)" }, { value: "essential", label: "Hostel essential" },
      { value: "accessory", label: "Accessory" },
    ]} />;

  const openCell = (row: MatrixRow, location: MatrixLocation, cell: MatrixCell) => onOpenLedger({
    id: `${row.variant_id}:${location.id}`, variant_id: row.variant_id, location_id: location.id,
    variant_sku: row.variant_sku, size: row.size, colour: row.colour, item_id: row.item_id, item_name: row.item_name,
    item_type: row.item_type, uom: row.uom, school_name: row.school_name, location_name: location.name, location_type: location.type,
    bin_code: null, on_hand: cell.on_hand, reserved: cell.reserved, available: cell.available, in_transit: cell.in_transit,
    quarantine: cell.quarantine, preparation: cell.preparation, lots: null, min_qty: cell.min_qty ?? null, low: row.low, last_moved_at: null,
  });
  const columns: Column<MatrixRow>[] = [
    { key: "item", label: "Item", sortKey: "item", render: (row) => <>
      <span className="flex flex-wrap items-center gap-1.5"><strong>{row.item_name}{row.size ? ` · ${row.size}` : ""}</strong>{row.low && <StatusBadge value="low" label="Low" />}</span>
      <small className="block text-xs text-muted-foreground">{[row.variant_sku, UOM_LONG[row.uom] ?? row.uom].filter(Boolean).join(" · ")}</small>
    </> },
    { key: "school", label: "School", render: (row) => row.school_name ?? "—" },
    { key: "total", label: "Available", sortKey: "total", align: "right", render: (row) => <strong>{qty(row.total, row.uom)}</strong> },
    { key: "owned", label: "Owned", align: "right", render: (row) => <>{qty(row.owned, row.uom)}{row.at_units > 0 && <small className="block text-xs text-muted-foreground">{qty(row.at_units, row.uom)} at units</small>}</> },
    { key: "where", label: "Available in each location", className: "whitespace-normal", render: (row) => (
      <div className="flex min-w-[16rem] flex-wrap gap-1.5">
        {locations.flatMap((location) => {
          const cell = row.cells[String(location.id)];
          if (!cell || ![cell.available, cell.on_hand, cell.in_transit, cell.preparation, cell.quarantine].some(Boolean)) return [];
          const extra = [
            cell.in_transit > 0 && `${qty(cell.in_transit, row.uom)} in transit`, cell.preparation > 0 && `${qty(cell.preparation, row.uom)} to label`,
          ].filter(Boolean).join(" · ");
          return <button key={location.id} type="button" title={location.type === "unit" ? "In production" : statusLabel(location.type)}
            className="cursor-pointer rounded-md border px-2 py-1 text-left text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => openCell(row, location, cell)}>
            {location.name}{location.type === "unit" && " (in production)"} <strong className="tabular-nums text-primary">{qty(cell.available, row.uom)}</strong>
            {extra && <span className="block text-muted-foreground">{extra}</span>}
            {cell.quarantine > 0 && <span className="block text-warning">{qty(cell.quarantine, row.uom)} in quarantine</span>}
          </button>;
        })}
      </div>
    ) },
  ];

  return (
    <div className="space-y-3">
      <ListShell list={matrix} columns={columns} searchPlaceholder="Item, SKU, school or size…" itemLabel="variants" empty="No stock found for the selected filters."
        mainFilter={category}
        moreFilters={<>
          <SchoolSelect value={Number(matrix.filters.school_id) || null} create={false}
            onChange={(id) => matrix.setFilter("school_id", id ? String(id) : "")} placeholder="All schools" />
          <NativeSelect aria-label="Stock filter" value={matrix.filters.only} onChange={(value) => matrix.setFilter("only", value)}
            placeholder="With stock" options={[{ value: "low", label: "Low stock only" }]} />
        </>} />
      {totals.length > 0 && <Panel title="Totals by location">
        <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-md border bg-muted/30 p-2"><dt className="text-sm">All locations</dt><dd className="text-sm font-medium tabular-nums">{totals.map((total) => qty(total.total, total.uom)).join(" · ")}</dd></div>
          {locations.map((location) => <div key={location.id} className="rounded-md border p-2">
            <dt className="break-words text-sm">{location.name}</dt>
            <dd className="text-xs tabular-nums text-muted-foreground">{totals.map((total) => qty(total.by_location[String(location.id)] ?? 0, total.uom)).join(" · ")}</dd>
          </div>)}
        </dl>
      </Panel>}
    </div>
  );
}

interface PrepRow {
  variant_id: number; location_id: number; lot_no: string; qty: number; location_name: string; item_name: string;
  brand: string | null; uom: string; label: string; barcode: string | null; waiting_since: string | null;
  supplier_name: string | null; source_label?: string | null;
  source_type?: string | null; source_id?: number | null; source_ref?: string | null;
  label_job?: { id: number; job_no: string; status: string; labels: number; ready_qty?: number } | null;
}
type WaitingRow = PrepRow & { id: string };
interface PrepDone { id: number; prep_no: string; qty: number; uom?: string; prepared_on: string; location_name: string; staff_name: string | null; created_by_name: string | null; label: string; note: string | null }
interface LogoRow { variant_id: number; location_id: number; qty: number; location_name: string; uom: string; label: string }
interface PrepResponse { waiting: PrepRow[]; logo?: LogoRow[]; recent: PrepDone[]; total: number; totals_by_uom?: { uom: string; qty: number }[] }

/** Goods received for our label (white-label): they wait here until labelled; Mark ready puts them on the shelf (brief v2 I5). */
function PreparationPanel({ canReady }: { canReady: boolean }) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const navigate = useNavigate();
  const [loc, setLoc] = useScopedFilter("location_id");
  const [search, setSearch] = useState("");
  const d = useFetch<PrepResponse>("/stock/preparation", { location_id: loc || undefined, search: search.trim() || undefined });
  const [ready, setReady] = useState<PrepRow | null>(null);
  const [writeOff, setWriteOff] = useState<PrepRow | null>(null);
  const canWriteOff = can(["stock.adjust", "stock.approve"]);
  const canLogo = can(["stock.adjust", "production.receive", "production.manage"]);
  const [logo, setLogo] = useState<LogoRow | null>(null);
  const [logoQty, setLogoQty] = useState("");
  const canQueue = can(["labels.print", "purchase.receive", "stock.transfer", "production.manage"]);
  const totalsLabel = d.data?.totals_by_uom?.length
    ? d.data.totals_by_uom.map((t) => qty(t.qty, t.uom)).join(" + ")
    : d.data ? String(d.data.total) : "—";

  const queueLabels = async (r: PrepRow) => {
    try {
      if (r.source_type === "goods_receipt" && r.source_id) {
        const res = await api.post<{ id: number; job_no: string }>(`/label-jobs/from-receipt/${r.source_id}`, {}, { idempotencyKey: newIdempotencyKey() });
        toast.success(`Label job ${res.data.job_no} queued`);
        void d.reload();
        navigate(`/inventory/labels/jobs/${res.data.id}`);
        return;
      }
      const waiting = d.data?.waiting ?? [];
      const siblings = r.source_type && r.source_id
        ? waiting.filter((x) => !x.label_job && x.location_id === r.location_id && x.source_type === r.source_type && x.source_id === r.source_id)
        : [r];
      const jobLines = (siblings.length ? siblings : [r]).map((x) => ({ variant_id: x.variant_id, qty: Math.max(1, Math.ceil(x.qty)) }));
      const body: Record<string, unknown> = {
        print_location_id: r.location_id,
        goods_location_id: r.location_id,
        lines: jobLines,
        note: r.source_ref ? `Labels for ${r.source_ref}` : `Preparation stock at ${r.location_name}`,
      };
      if ((r.source_type === "work_order" || r.source_type === "wo_receipt") && r.source_id) {
        body.work_order_id = r.source_id;
        body.source_type = "job_card";
        body.source_id = r.source_id;
      }
      const res = await api.post<{ id: number; job_no: string }>("/label-jobs", body, { idempotencyKey: newIdempotencyKey() });
      toast.success(`Label job ${res.data.job_no} queued`);
      void d.reload();
      navigate(`/inventory/labels/jobs/${res.data.id}`);
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const renderOrigin = (r: PrepRow) => {
    if (r.source_type === "goods_receipt" && r.source_id && r.source_ref) {
      return <>from <Link className="text-primary hover:underline" to={`/purchase/receipts/${r.source_id}`}>{r.source_ref}</Link>{r.supplier_name ? ` (${r.supplier_name})` : ""}</>;
    }
    if ((r.source_type === "work_order" || r.source_type === "wo_receipt") && r.source_id && r.source_ref) {
      return <>from work card <Link className="text-primary hover:underline" to={`/production/work-orders/${r.source_id}`}>{r.source_ref}</Link></>;
    }
    if (r.supplier_name) return `from ${r.supplier_name}`;
    if (r.source_label) return `from ${r.source_label}`;
    return null;
  };

  const canWork = can(["labels.print", "stock.adjust", "stock.receive"]);
  const openJob = (r: PrepRow) => navigate(`/inventory/labels/jobs/${r.label_job!.id}`);
  const waitingRows: WaitingRow[] = (d.data?.waiting ?? []).map((r) => ({ ...r, id: `${r.variant_id}-${r.location_id}-${r.lot_no}-${r.source_type ?? ""}-${r.source_id ?? ""}` }));
  const small = "block text-xs text-muted-foreground";
  const columns: Column<WaitingRow>[] = [
    { key: "item", label: "Item", render: (r) => { const origin = renderOrigin(r); return <><strong>{r.label}</strong>
      {(r.brand || origin) && <small className={small}>{r.brand ? `sold as ${r.brand}` : null}{r.brand && origin ? " · " : null}{origin}</small>}</>; } },
    { key: "where", label: "Location", render: (r) => r.location_name },
    { key: "since", label: "Waiting since", render: (r) => (r.waiting_since ? formatDate(r.waiting_since) : "—") },
    { key: "qty", label: "To label", align: "right", render: (r) => <strong>{qty(r.qty, r.uom)}</strong> },
    { key: "job", label: "Label job", render: (r) => r.label_job
      ? <><Link className="text-primary hover:underline" to={`/inventory/labels/jobs/${r.label_job.id}`}>{r.label_job.job_no}</Link><small className={small}>{statusLabel(r.label_job.status)}{r.label_job.status !== "checked" ? " · check it before Mark ready" : ""}</small></>
      : <span className="text-muted-foreground">Not queued yet</span> },
    // The one button this row waits for; the others are in the menu.
    { key: "next", label: "", align: "right", render: (r) => !r.label_job
      ? canQueue && <Button size="sm" variant="outline" onClick={() => void queueLabels(r)}>Queue labels</Button>
      : r.label_job.status === "checked" && canReady ? <Button size="sm" onClick={() => setReady(r)}>Mark ready</Button>
        : canWork && <Button size="sm" variant="outline" onClick={() => openJob(r)}>{r.label_job.status === "checked" ? "Open checked job" : "Open job"}</Button> },
  ];

  return (
    <div className="min-w-0 space-y-4">
      {!!d.data?.logo?.length && (
        <Panel title="Waiting for their logo" subtitle="Sent to another unit for the logo? Make a work card for bought garments; the pieces are ready when they come back." flush>
          <MiniTable rows={d.data.logo} empty="" columns={[
            { label: "Item", render: (r) => <strong>{r.label}</strong> },
            { label: "Location", render: (r) => r.location_name },
            { label: "Pieces", align: "right", render: (r) => qty(r.qty, r.uom) },
            { label: "", align: "right", render: (r) => canLogo && <Button size="sm" variant="outline" onClick={() => { setLogo(r); setLogoQty(String(r.qty)); }}>Logo done</Button> },
          ]} />
        </Panel>
      )}
      {logo && (
        <FormDialog open onOpenChange={(o) => !o && setLogo(null)} title={`Logo done · ${logo.label}`} size="sm" submitLabel="Logo done" disabled={!(Number(logoQty) > 0) || Number(logoQty) > logo.qty}
          onSubmit={async ({ idempotencyKey }) => { const r = await api.post("/stock/logo-done", { variant_id: logo.variant_id, location_id: logo.location_id, qty: Number(logoQty) }, { idempotencyKey }); void d.reload(); return r; }}>
          <Field label="Pieces" hint={`${qty(logo.qty, logo.uom)} wait at ${logo.location_name}`}><NumberStepper min={1} max={logo.qty} uom={logo.uom} value={logoQty} onChange={setLogoQty} /></Field>
        </FormDialog>
      )}
      <ListShell list={fetchedList({ rows: waitingRows, loading: d.loading, search, setSearch, reload: () => void d.reload() })} columns={columns}
        searchPlaceholder="Search item, SKU or brand…" empty="Nothing waits to be labelled." rowLabel={(r) => r.label}
        mainFilter={<FilterSelect icon={MapPin} value={loc} onChange={setLoc} allLabel="All locations" options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))} />}
        rowActions={canWriteOff || canWork ? (r) => canWriteOff || (r.label_job && canWork) ? <>
          {r.label_job && canWork && <DropdownMenuItem onSelect={() => openJob(r)}>Open label job</DropdownMenuItem>}
          {canWriteOff && <DropdownMenuItem onSelect={() => setWriteOff(r)}>Write off</DropdownMenuItem>}
        </> : null : undefined}
        toolbar={<span className="text-sm text-muted-foreground">Waiting: <strong className="text-foreground">{totalsLabel}</strong> · not for sale until marked ready</span>} />
      <Panel title="Recently marked ready" flush>
        <MiniTable rows={d.data?.recent ?? []} defaultSort="prepared_on" defaultDir="desc" empty="None yet" columns={[
          { label: "Date", sortKey: "prepared_on", render: (r) => <>{formatDate(r.prepared_on)}<small className={small}>{r.prep_no}</small></> },
          { label: "Item", render: (r) => <>{r.label}{r.note && <small className={small}>{r.note}</small>}</> },
          { label: "Location", render: (r) => r.location_name }, { label: "Quantity", align: "right", render: (r) => qty(r.qty, r.uom ?? "pc") },
          { label: "By", render: (r) => r.staff_name ?? r.created_by_name ?? "—" },
        ]} />
      </Panel>
      {ready && <ReadyDialog row={ready} onClose={() => setReady(null)} onDone={() => { setReady(null); void d.reload(); }} />}
      {writeOff && <PrepWriteOffDialog row={writeOff} onClose={() => setWriteOff(null)} onDone={() => { setWriteOff(null); void d.reload(); }} />}
    </div>
  );
}

function PrepWriteOffDialog({ row, onClose, onDone }: { row: PrepRow; onClose: () => void; onDone: () => void }) {
  const [n, setN] = useState(String(row.qty));
  const [reason, setReason] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Write off preparation stock — ${row.label}`} size="sm" submitLabel="Write off"
      disabled={!(Number(n) > 0) || Number(n) > row.qty || !reason.trim()}
      description={`${qty(row.qty, row.uom)} waits at ${row.location_name}. Writing off removes damaged/missing goods from preparation stock before labelling.`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post("/stock/preparation/write-off", {
          location_id: row.location_id, variant_id: row.variant_id, lot_no: row.lot_no, qty: Number(n), reason: reason.trim(),
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <Field label="Qty to write off" required hint={`At most ${qty(row.qty, row.uom)}`}><NumberStepper value={n} onChange={setN} uom={row.uom} max={row.qty} /></Field>
      <Field label="Reason" required><Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Damaged before labelling / supplier shortage" /></Field>
    </FormDialog>
  );
}

function ReadyDialog({ row, onClose, onDone }: { row: PrepRow; onClose: () => void; onDone: () => void }) {
  const readyQty = row.label_job?.ready_qty ?? row.qty;
  const [n, setN] = useState(String(readyQty));
  const [staff, setStaff] = useState<number | null>(null);
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Mark ready — ${row.label}`} confirmSubmit={{ title: (`Mark ready — ${row.label}`) + "?", body: `${qty(Number(n), row.uom)} of ${row.label} will move to the sellable shelf.`, confirmLabel: "Mark ready" }} size="md" submitLabel="Mark ready" disabled={!(Number(n) > 0) || Number(n) > readyQty}
      description={`${qty(readyQty, row.uom)} checked in ${row.label_job?.job_no ?? "the label job"} at ${row.location_name}.`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post("/stock/preparation", { location_id: row.location_id, variant_id: row.variant_id, lot_no: row.lot_no, label_job_id: row.label_job?.id, qty: Number(n), staff_id: staff, prepared_on: date, note: note || null }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Labelled now" required hint={`At most ${qty(readyQty, row.uom)}`}><NumberStepper value={n} onChange={setN} uom={row.uom} max={readyQty} autoFocus /></Field>
        <Field label="Labelled by"><StaffSelect value={staff} onChange={setStaff} /></Field>
        <Field label="Date"><DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} /></Field>
      </div>
      <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Tags and swing tickets on" /></Field>
    </FormDialog>
  );
}
