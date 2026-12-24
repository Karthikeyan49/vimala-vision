import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { DetailTabs } from "@/components/DetailTabs";
import { AlertTriangle, Calendar, Calculator, IndianRupee, Layers, MapPin, Tag } from "lucide-react";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { DateInput } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { MiniTable } from "@/components/erp/MiniTable";
import { ListExport } from "@/components/raymond/ListExport";
import { NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { listFetcher } from "@/lib/api/admin";
import { pickValue, type ExportSpec } from "@/lib/exportColumns";
import { formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";

type GroupBy = "variant" | "item" | "item_type" | "location";

interface ValuationRow {
  id: number | string;
  name: string;
  sub: string | null;
  uom: string;
  variant_id: number | null;
  qty: number | null;
  qty_by_uom: Record<string, number>;
  on_hand_by_uom: Record<string, number>;
  in_transit_by_uom: Record<string, number>;
  preparation_by_uom: Record<string, number>;
  quarantine_by_uom: Record<string, number>;
  uncosted_qty_by_uom: Record<string, number>;
  cost: number | null;
  value: number;
  skus: number;
  no_cost: boolean;
}

interface LocationSummary {
  location_id: number;
  name: string;
  type: string;
  value: number;
  skus: number;
  no_cost_skus: number;
  qty_by_uom: Record<string, number>;
}

interface ItemTypeSummary {
  key: string;
  name: string;
  value: number;
  skus: number;
  qty_by_uom: Record<string, number>;
}

interface ValuationSummary {
  as_of: string;
  group_by: GroupBy;
  total_value: number;
  by_location: LocationSummary[];
  by_item_type: ItemTypeSummary[];
  no_cost_skus: number;
  skus: number;
}

interface VariantValuationDetail {
  variant: {
    id: number;
    sku: string;
    label: string;
    uom: string;
    item_type: string;
  };
  as_of: string;
  standard_cost: number | null;
  lines: {
    moved_at: string;
    kind: "receipt" | "opening" | "made" | "return" | "other";
    movement_type: string;
    label: string;
    document: string | null;
    location_name: string;
    lot_no: string;
    qty: number;
    cost: number | null;
    value: number | null;
    costed: boolean;
    basis: string | null;
    source_type: string;
    source_id: number;
    source_path?: string | null;
  }[];
  cost_adjustments: {
    id: number;
    adj_date: string;
    source_type: string;
    source_id: number;
    qty_basis: number;
    amount: number;
    wo_no?: string | null;
    location_name: string | null;
  }[];
  in_qty: number;
  in_value: number;
  returned_qty: number;
  returned_value: number;
  landed_cost: number;
  avg_cost: number | null;
  uncosted_in_qty: number;
  locations: {
    location_id: number;
    name: string;
    type: string;
    on_hand: number;
    in_transit: number;
    preparation: number;
    quarantine: number;
    uncosted_qty: number;
    value: number;
  }[];
  qty: number;
  uncosted_qty: number;
  value: number;
}

function fmtUomMap(map: Record<string, number> | undefined, fallbackQty?: number | null, fallbackUom?: string): string {
  const entries = Object.entries(map ?? {}).filter(([, q]) => Math.abs(q) > 0.0001);
  if (entries.length === 0) {
    if (fallbackQty !== undefined && fallbackQty !== null) {
      return qty(fallbackQty, fallbackUom);
    }
    return "—";
  }
  return entries.map(([uom, q]) => qty(q, uom)).join(" · ");
}

const VALUATION_EXPORT_SPEC: ExportSpec = {
  key: "stock-valuation",
  title: "Stock Valuation",
  columns: [
    { key: "name", label: "Group / Item", value: (r) => String(pickValue(r, "name") ?? "") },
    { key: "sub", label: "Code / Type", value: (r) => String(pickValue(r, "sub") ?? "") },
    { key: "skus", label: "SKUs", value: (r) => Number(pickValue(r, "skus") ?? 0) },
    ...Object.entries({ on_hand: "On hand", in_transit: "In transit", preparation: "To label", quarantine: "Quarantine / QC", qty: "Total qty", uncosted_qty: "Uncosted qty" })
      .map(([key, label]) => ({ key, label, value: (r: unknown) => {
        const total = pickValue(r, key);
        return typeof total === "number" ? total : fmtUomMap(pickValue(r, `${key}_by_uom`) as Record<string, number> | undefined);
      } })),
    { key: "uom", label: "Unit", value: (r) => String(pickValue(r, "uom") ?? "") },
    {
      key: "cost",
      label: "Avg cost",
      value: (r) => {
        const c = pickValue(r, "cost");
        return c === null || c === undefined ? "" : Number(c);
      },
    },
    { key: "value", label: "Stock value", value: (r) => Number(pickValue(r, "value") ?? 0) },
  ],
};

/** IN-07 Stock Valuation — weighted-average inventory value as of any date, grouped by location, item type, item or SKU. */
export default function StockValuation() {
  const { stockLocations } = useReference();
  const today = todayIso();

  const list = useServerList<ValuationRow, ValuationSummary>(listFetcher("/stock/valuation"), {
    defaultSort: "value",
    defaultDir: "desc",
    filterKeys: ["as_of", "location_id", "item_type", "group_by"],
    defaultFilters: { group_by: "variant", as_of: today },
    tabKeys: ["group_by"],
  });

  const navigate = useNavigate();
  useOpenRedirect((id) => `/inventory/valuation/${id}?as_of=${list.filters.as_of || today}`);

  const groupBy = (list.filters.group_by || "variant") as GroupBy;
  const asOf = list.filters.as_of || today;
  const summary = list.summary;

  const columns: Column<ValuationRow>[] = [
    {
      key: "name",
      label:
        groupBy === "variant"
          ? "SKU / Item"
          : groupBy === "item"
            ? "Item"
            : groupBy === "item_type"
              ? "Item type"
              : "Location",
      sortKey: "name",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.name}</strong>
            {r.sub ? <small className="font-mono">{r.sub}</small> : null}
          </p>
        </div>
      ),
    },
    ...(groupBy !== "variant"
      ? [
          {
            key: "skus",
            label: "SKUs",
            align: "right" as const,
            render: (r: ValuationRow) => r.skus.toLocaleString("en-IN"),
          },
        ]
      : []),
    {
      key: "on_hand",
      label: "On hand",
      align: "right",
      render: (r) => <>
        {fmtUomMap(r.on_hand_by_uom)}
        {Object.values(r.in_transit_by_uom ?? {}).some(Boolean) && <small className="block text-muted-foreground">{fmtUomMap(r.in_transit_by_uom)} in transit</small>}
      </>,
    },
    { key: "preparation", minor: true, label: "To label", align: "right", render: (r) => fmtUomMap(r.preparation_by_uom) },
    { key: "quarantine", minor: true, label: "Quarantine / QC", align: "right", render: (r) => fmtUomMap(r.quarantine_by_uom) },
    {
      key: "qty",
      label: "Total qty",
      sortKey: "qty",
      align: "right",
      render: (r) => fmtUomMap(r.qty_by_uom, r.qty, r.uom),
    },
    {
      key: "cost",
      label: "Avg cost",
      sortKey: "cost",
      align: "right",
      render: (r) =>
        r.cost !== null ? (
          inr(r.cost)
        ) : r.no_cost ? (
          <StatusBadge value="warning" label="No cost" />
        ) : (
          "—"
        ),
    },
    {
      key: "value",
      label: "Stock value",
      sortKey: "value",
      align: "right",
      render: (r) => (
        <span className="inline-flex items-center gap-1.5 font-semibold">
          {r.no_cost && (groupBy !== "variant" || r.cost !== null) &&
            <StatusBadge value="warning" label={`${fmtUomMap(r.uncosted_qty_by_uom)} uncosted`} />}
          {inr(r.value)}
        </span>
      ),
    },
  ];

  return (
    <Screen
      code="IN-07"
      title="Stock Valuation"
      description="What your stock is worth on any date, by location and item."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <ListExport spec={VALUATION_EXPORT_SPEC} list={list} />
        </div>
      }
    >
      <FigureRow
        items={[
          {
            label: `Total stock value (as of ${formatDate(summary?.as_of ?? asOf)})`,
            value: inr(summary?.total_value ?? 0),
          },
          {
            label: "Items and sizes in stock",
            value: (summary?.skus ?? 0).toLocaleString("en-IN"),
          },
          {
            label: "Without a cost",
            value: (summary?.no_cost_skus ?? 0).toLocaleString("en-IN"),
            tone: (summary?.no_cost_skus ?? 0) > 0 ? "warn" : "default",
          },
          {
            label: "Locations with stock",
            value: (summary?.by_location.length ?? 0).toLocaleString("en-IN"),
          },
        ]}
      />

      {summary && summary.by_location.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {summary.by_location.map((loc) => {
            const active = list.filters.location_id === String(loc.location_id);
            return (
              <button
                key={loc.location_id}
                type="button"
                aria-pressed={active}
                onClick={() => list.setFilter("location_id", active ? "" : String(loc.location_id))}
                className={`cursor-pointer rounded-xl border bg-card p-3.5 text-left shadow-sm transition ${
                  active ? "border-primary bg-primary/[0.06] ring-2 ring-primary/20" : "border-input hover:border-primary/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-muted-foreground" title={loc.name}>{loc.name}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                    {loc.skus} {Number(loc.skus) === 1 ? "SKU" : "SKUs"}
                  </span>
                </div>
                <p className="mt-1 text-base font-semibold tabular-nums">{inr(loc.value)}</p>
                <div className="mt-0.5 flex items-center justify-between text-xs text-muted-foreground">
                  <span className="truncate" title={fmtUomMap(loc.qty_by_uom)}>{fmtUomMap(loc.qty_by_uom)}</span>
                  {loc.no_cost_skus > 0 && (
                    <span className="shrink-0 pl-2 font-medium text-warning">{loc.no_cost_skus} no cost</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <ListShell
        list={list}
        columns={columns}
        itemLabel="valuation rows"
        searchPlaceholder="Search SKU, item name or code…"
        rowLabel={(r) => r.name}
        rowHref={(r) => r.variant_id ? `/inventory/valuation/${r.variant_id}?as_of=${asOf}${list.filters.location_id ? `&location_id=${list.filters.location_id}` : ""}` : null}
        onRowClick={(r) => {
          if (groupBy === "location") {
            list.setFilters({ location_id: String(r.id), group_by: "variant" });
          } else if (groupBy === "item_type") {
            list.setFilters({ item_type: String(r.id), group_by: "variant" });
          } else if (groupBy === "item") {
            list.setSearch(r.sub || r.name);
            list.setFilter("group_by", "variant");
          }
        }}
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
            <div className="flex items-center gap-1.5">
              <Calendar className="h-4 w-4 text-muted-foreground" />
              <span className="text-xs text-muted-foreground">As of</span>
              <DateInput
                className="w-40"
                value={asOf}
                max={today}
                onChange={(v) => list.setFilter("as_of", v || today)}
              />
            </div>
            <div className="w-44">
              <NativeSelect
                value={list.filters.item_type}
                onChange={(v) => list.setFilter("item_type", v)}
                placeholder="All item types"
                options={[
                  { value: "fabric", label: "Fabric (m)" },
                  { value: "garment", label: "Uniform (pc)" },
                  { value: "cut_kit", label: "Cut kits (set)" },
                  { value: "essential", label: "Hostel essential" },
                  { value: "accessory", label: "Accessory" },
                ]}
              />
            </div>
            <NativeSelect aria-label="Group by" value={groupBy} onChange={(v) => list.setFilter("group_by", v)}
              options={[
              { value: "variant", label: "By SKU" },
              { value: "item", label: "By item" },
              { value: "item_type", label: "By item type" },
              { value: "location", label: "By location" },
            ]} />
          </>
        }
      />

      <Checks
        items={[
          "Stock is valued at its average cost: goods receipts, opening stock, finished goods, extra purchase costs and returns up to the date you choose.",
          "The total includes stock on hand, on the way and waiting for labels. Stock on hold and stock without a cost are shown separately.",
        ]}
      />


    </Screen>
  );
}

export function VariantValuationDrawer({
  variantId,
  asOf,
  locationId,
  onClose,
}: {
  variantId: number | null;
  asOf: string;
  locationId?: number;
  onClose: () => void;
}) {
  const [tab, setTab] = useState("summary");
  const { data: detail, loading, error } = useFetch<VariantValuationDetail>(
    variantId ? `/stock/valuation/${variantId}` : null,
    { as_of: asOf || undefined, location_id: locationId },
  );

  return (
    <RecordDrawer
      open={variantId !== null}
      onOpenChange={(o) => !o && onClose()}
      wide
      loading={loading}
      error={error}
      title={detail?.variant.label ?? "Stock value"}
      subtitle={detail?.variant.sku}
      icon={IndianRupee}
      eyebrow={detail && "Stock value"}
      badge={detail && detail.avg_cost === null ? <StatusBadge value="warning" label="No cost" /> : undefined}
      facts={detail ? [
        { icon: Calendar, label: "As of", value: formatDate(detail.as_of) },
        ...(detail.standard_cost != null ? [{ icon: Tag, label: "Standard cost", value: inr(detail.standard_cost) }] : []),
        ...(locationId && detail.locations.length === 1 ? [{ icon: MapPin, label: "Location", value: detail.locations[0].name }] : []),
      ] : undefined}
      figures={detail ? [
        { label: "Quantity", value: qty(detail.qty, detail.variant.uom), sub: `in ${detail.locations.length} location${detail.locations.length === 1 ? "" : "s"}`, icon: Layers },
        { label: "Average cost", value: detail.avg_cost !== null ? inr(detail.avg_cost) : "No cost", sub: `per ${detail.variant.uom}`, icon: Calculator },
        { label: "Stock value", value: inr(detail.value), sub: "at average cost", icon: IndianRupee },
        { label: "Without a cost", value: qty(detail.uncosted_qty ?? 0, detail.variant.uom), sub: "left out of the value", tone: detail.uncosted_qty > 0 ? "warn" : "default", icon: AlertTriangle },
      ] : undefined}
    >
      {detail && (
        <>
          <DetailTabs value={tab} onValueChange={setTab} tabs={[{ value: "summary", label: "Summary" }, { value: "locations", label: "Stock by location", count: detail.locations.length }, { value: "costs", label: "Extra costs and changes", count: detail.cost_adjustments.length }, { value: "ledger", label: "Movements", count: detail.lines.length }]} />
          {tab === "summary" && <Facts title="How the cost is made"
            cols={4}
            items={[
              ["Received with a cost", `${qty(detail.in_qty, detail.variant.uom)} (${inr(detail.in_value)})`],
              [
                "Purchase returns",
                detail.returned_qty > 0
                  ? `${qty(detail.returned_qty, detail.variant.uom)} (${inr(detail.returned_value)})`
                  : "—",
              ],
              ["Extra costs and changes", detail.landed_cost ? inr(detail.landed_cost) : "—"],
              [
                "Received without a cost",
                detail.uncosted_in_qty > 0 ? qty(detail.uncosted_in_qty, detail.variant.uom) : "—",
              ],
            ]}
          />

          }
          {tab === "locations" && <DrawerSection title={`Stock by location (${detail.locations.length})`}>
            <MiniTable
              rows={detail.locations}
              empty="No stock as of this date"
              columns={[
                { label: "Location", render: (l) => <Link className="text-primary hover:underline" to={`/inventory/locations/${l.location_id}`}>{l.name}</Link> },
                { label: "On hand", align: "right", render: (l) => qty(l.on_hand, detail.variant.uom) },
                {
                  label: "In transit",
                  align: "right",
                  render: (l) => (l.in_transit ? qty(l.in_transit, detail.variant.uom) : "—"),
                },
                { label: "To label", align: "right", render: (l) => qty(l.preparation, detail.variant.uom) },
                { label: "Quarantine / QC", align: "right", render: (l) => qty(l.quarantine, detail.variant.uom) },
                { label: "Uncosted qty", align: "right", render: (l) => l.uncosted_qty ? qty(l.uncosted_qty, detail.variant.uom) : "—" },
                { label: "Value", align: "right", render: (l) => <strong>{inr(l.value)}</strong> },
              ]}
            />
          </DrawerSection>

          }
          {tab === "costs" && (
            <DrawerSection title={`Extra costs and changes (${detail.cost_adjustments.length})`}>
              <MiniTable
                rows={detail.cost_adjustments}
                defaultSort="adj_date"
                defaultDir="desc"
                columns={[
                  { label: "Date", sortKey: "adj_date", render: (ca) => formatDate(ca.adj_date) },
                  { label: "Source", render: (ca) => ca.source_type === "wo_final_cost" ? `Final work card cost${ca.wo_no ? ` · ${ca.wo_no}` : ""}` : `${ca.source_type} #${ca.source_id}` },
                  { label: "Location", render: (ca) => ca.location_name ?? "All" },
                  { label: "Basis qty", align: "right", render: (ca) => qty(ca.qty_basis, detail.variant.uom) },
                  { label: "Amount", align: "right", render: (ca) => inr(ca.amount) },
                ]}
              />
            </DrawerSection>
          )}

          {tab === "ledger" && <DrawerSection title={`Movements (${detail.lines.length})`}>
            <MiniTable
              rows={detail.lines}
              defaultSort={null}
              defaultDir="desc"
              empty="No inward cost movements up to this date"
              columns={[
                { label: "When", sortKey: "moved_at", render: (ln) => formatDateTime(ln.moved_at) },
                {
                  label: "Movement",
                  render: (ln) => (
                    <span>
                      {ln.label}
                      <span className="block font-mono text-xs text-muted-foreground">
                        {ln.document && ln.source_path ? <Link className="text-primary hover:underline" to={ln.source_path}>{ln.document}</Link> : ln.document ?? ln.movement_type}
                        {ln.basis ? ` · ${ln.basis}` : ""}
                      </span>
                    </span>
                  ),
                },
                {
                  label: "Location / Lot",
                  render: (ln) => (
                    <span>
                      {ln.location_name}
                      {ln.lot_no ? (
                        <span className="block font-mono text-xs text-muted-foreground">Lot {ln.lot_no}</span>
                      ) : null}
                    </span>
                  ),
                },
                {
                  label: "Qty",
                  align: "right",
                  render: (ln) => (
                    <span className={ln.qty < 0 ? "text-destructive" : ""}>
                      {ln.qty > 0 ? "+" : ""}
                      {qty(ln.qty, detail.variant.uom)}
                    </span>
                  ),
                },
                {
                  label: "Rate",
                  align: "right",
                  render: (ln) =>
                    ln.costed ? inr(ln.cost) : <span className="text-xs text-warning">No cost</span>,
                },
                {
                  label: "Value",
                  align: "right",
                  render: (ln) => (ln.costed ? inr(ln.value) : "—"),
                },
              ]}
            />
          </DrawerSection>}
        </>
      )}
    </RecordDrawer>
  );
}
