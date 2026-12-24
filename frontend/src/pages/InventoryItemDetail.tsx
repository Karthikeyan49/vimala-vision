import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Boxes, Building2, Car, HardDrive, PackageCheck, ShoppingCart,
  Wrench, AlertTriangle, Warehouse,
} from "lucide-react";
import { toast } from "sonner";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { StatCard } from "@/components/StatCard";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { PaginationBar } from "@/components/PaginationBar";
import { Badge } from "@/components/ui/badge";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { machineApi, machineMovementApi } from "@/lib/api/mptv/machines";
import { productApi } from "@/lib/api/mptv/products";
import { vehicleApi } from "@/lib/api/mptv/vehicles";
import { inventoryStatusLabel } from "@/pages/Machines";
import { dash, formatDate, humanise, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { Machine, MachineMovement } from "@/types/mptv/machines";
import type { Product } from "@/types/mptv/products";
import type { Vehicle } from "@/types/mptv/vehicles";

/**
 * One ITEM, and where every unit of it currently is.
 *
 * The Items list answers "what do we buy, and how many are there". Clicking a
 * row used to leave that question behind: a one-unit item opened that unit and
 * a many-unit item opened a filtered list, so the item itself — the thing with
 * a name, a price and a count — had no page of its own. This is that page.
 *
 * ## The question is not the same for every kind
 *
 * An asset and a set-top box are both rows in `machines`, and counting them the
 * same way would produce a number nobody asked for. An asset is OWNED and its
 * whereabouts is the question — in a hub, in a technician's bag, on the shelf,
 * overdue a service. Stock is SOLD, and the question is how much is left and
 * how much has gone. So the tiles differ by kind rather than a single set being
 * bent to cover both.
 *
 * ## And neither is the breakdown
 *
 * The tiles say HOW MANY are with technicians or in hubs; the cards below say
 * WHICH technicians and WHICH hubs, because "four are out" is the start of the
 * question and "two with Ravi, two at Nagercoil" is the end of it. Assets break
 * down by holder — hubs and technicians — and stock by BUYER, split into
 * operators and direct customers, because those are two different books
 * (mptv_sales names one or the other, never both) and totalling them would
 * hide which.
 *
 * ## Grouping mirrors the list exactly
 *
 * An "item" is not a table row: assets group by name and vehicles by make and
 * model, exactly as InventoryItemsPage groups them. The rule is repeated here
 * rather than shared because the two pages must agree, and a helper that lived
 * in one of them would be the first thing a future edit to the other forgot.
 * If the list's grouping changes, this must change with it — the counts on this
 * page are only trustworthy while they add up to the row that led here.
 */

type ItemKind = "asset" | "stock" | "vehicle";

const KIND_META: Record<ItemKind, { label: string; icon: typeof HardDrive; chip: string }> = {
  asset:   { label: "Asset",   icon: HardDrive, chip: "bg-violet-50 text-violet-700 border-violet-200" },
  stock:   { label: "Stock",   icon: Boxes,     chip: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  vehicle: { label: "Vehicle", icon: Car,       chip: "bg-sky-50 text-sky-700 border-sky-200" },
};

/** The list's own naming rule for an asset group. */
const assetName = (m: Machine): string =>
  m.name?.trim() || [m.make, m.model].filter(Boolean).join(" ") || m.machine_id;

/** The list's own naming rule for a vehicle group. */
const vehicleName = (v: Vehicle): string =>
  [v.make, v.model].filter(Boolean).join(" ") || v.registration || v.vehicle_code;

/**
 * The item's ITM number, falling back to the lowest unit code before migration
 * 183 has run. Mirrors the Items list so both name the same item the same way.
 */
function itemCodes(itemCodes: Array<string | null | undefined>, unitCodes: Array<string | null | undefined>): string {
  const item = itemCodes.map((c) => (c ?? "").trim()).filter(Boolean);
  if (item.length) return item[0];
  const units = unitCodes.map((c) => (c ?? "").trim()).filter(Boolean).sort();
  return units[0] ?? "";
}

/** A date already gone by. Null is not overdue — it is unscheduled. */
const isPastDue = (d: string | null | undefined): boolean => {
  if (!d) return false;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return new Date(d) < today;
};

/** One line of a breakdown card: somebody, and how many of this item they have. */
type Holding = {
  key: string;
  /** Where clicking the row goes. Empty for a row nobody owns — "no hub". */
  href: string;
  name: string;
  detail: string;
  count: number;
};

/** Heaviest first, then alphabetical, so the busy names lead page one. */
const byCount = (a: Holding, b: Holding) => b.count - a.count || a.name.localeCompare(b.name);

export default function InventoryItemDetail() {
  const { kind, ref } = useParams<{ kind: string; ref: string }>();
  const navigate = useNavigate();

  const itemKind = (["asset", "stock", "vehicle"].includes(kind ?? "") ? kind : "asset") as ItemKind;
  const itemRef  = decodeURIComponent(ref ?? "");

  const [loading, setLoading]   = useState(true);
  const [units, setUnits]       = useState<Machine[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [product, setProduct]   = useState<Product | null>(null);
  const [out, setOut]           = useState<MachineMovement[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (itemKind === "stock") {
        const p = await productApi.get(itemRef);
        setProduct(p.data ?? null);
        // A serialised product's units live in `machines`, keyed by item_type
        // against the product's name — the same join the Items list counts on.
        // `with_sale` brings the buyer of each unit down with it, so the two
        // cards below need no further read; without it they would have to open
        // every unit one at a time to find out who bought it.
        const u = await machineApi
          .list({ inventory_class: "stock", per_page: "all", with_sale: "1" })
          .catch(() => ({ data: [] as Machine[] }));
        const name = (p.data?.name ?? "").trim().toLowerCase();
        setUnits((u.data ?? []).filter((m) => (m.item_type ?? "").trim().toLowerCase() === name));
      } else if (itemKind === "vehicle") {
        const v = await vehicleApi.list({ per_page: "all" });
        setVehicles((v.data ?? []).filter((row) => vehicleName(row) === itemRef));
      } else {
        const [u, o] = await Promise.all([
          machineApi.list({ inventory_class: "asset", per_page: "all" }),
          machineMovementApi.outstanding().catch(() => ({ data: [] as MachineMovement[] })),
        ]);
        setUnits((u.data ?? []).filter((m) => assetName(m) === itemRef));
        setOut(o.data ?? []);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load this item");
    } finally {
      setLoading(false);
    }
  }, [itemKind, itemRef]);

  useEffect(() => { void load(); }, [load]);

  /** machines.id → the outstanding movement holding it. */
  const holder = useMemo(() => {
    const m = new Map<number, MachineMovement>();
    for (const mv of out) if (mv.machine_id) m.set(mv.machine_id, mv);
    return m;
  }, [out]);

  /*
   * ── The counts ──────────────────────────────────────────────────────────
   *
   * On-hand excludes scrapped and on-order for the same reason the list does:
   * a unit that has been written off is not one you have, and one that has been
   * ordered has not arrived. Counting either would put stock on the page that
   * nobody can go and fetch.
   */
  const live = useMemo(
    () => units.filter((u) => u.status !== "scrapped" && u.status !== "on_order"),
    [units],
  );

  /** Assets in hubs, by hub. A unit in somebody's bag is not at its hub. */
  const hubRows = useMemo(() => {
    const by = new Map<string, Holding>();
    for (const u of live) {
      if (holder.has(u.id)) continue;
      const key  = u.hub_id > 0 ? `h${u.hub_id}` : "none";
      const row  = by.get(key) ?? {
        key,
        href:   u.hub_id > 0 ? `/areas/${u.hub_id}` : "",
        name:   u.hub_id > 0 ? (u.hub_name ?? `Hub ${u.hub_id}`) : "Not at a hub",
        detail: u.hub_id > 0 ? "" : "on the shelf or unplaced",
        count:  0,
      };
      row.count += 1;
      by.set(key, row);
    }
    // The unplaced row last whatever its size: it is the leftovers, not a hub.
    return [...by.values()].filter((r) => r.href).sort(byCount)
      .concat([...by.values()].filter((r) => !r.href));
  }, [live, holder]);

  /** Assets out with technicians, by technician. */
  const techRows = useMemo(() => {
    const by = new Map<string, Holding & { since: string }>();
    for (const u of live) {
      const mv = holder.get(u.id);
      if (!mv) continue;
      const key = `e${mv.employee_id}`;
      const row = by.get(key) ?? {
        key,
        href:   mv.employee_id > 0 ? `/employees/${mv.employee_id}` : "",
        name:   mv.employee_name ?? "A technician",
        detail: "",
        count:  0,
        since:  mv.moved_at,
      };
      row.count += 1;
      // The oldest trip still open: "out since" is a question about the unit
      // that has been gone longest, not about the last one they picked up.
      if (mv.moved_at < row.since) row.since = mv.moved_at;
      by.set(key, row);
    }
    return [...by.values()]
      .map((r) => ({ ...r, detail: `out since ${formatDate(r.since)}` }))
      .sort(byCount);
  }, [live, holder]);

  /**
   * Stock that has been sold, split by the kind of buyer.
   *
   * A sale names an operator OR a customer, never both (migration 174), so the
   * two lists are disjoint and adding them up gives the number sold.
   */
  const buyerRows = useMemo(() => {
    const build = (party: "operator" | "customer"): Holding[] => {
      const by = new Map<string, Holding & { last: string }>();
      for (const u of units) {
        const sale = u.sold_to;
        if (!sale || sale.party_type !== party) continue;
        // Gone, by the same definition the "Sold" tile above uses: issued or
        // active with the buyer. A unit that came back and is on the shelf
        // again still HAS a sale on file, and counting it here would make the
        // two cards add up to more than the tile they sit under.
        if (u.status !== "issued" && u.status !== "active") continue;
        const key = `${party}${sale.party_id}`;
        const row = by.get(key) ?? {
          key,
          href:   sale.party_id > 0 ? `/${party === "operator" ? "operators" : "customers"}/${sale.party_id}` : "",
          name:   sale.party_name || (party === "operator" ? "An operator" : "A customer"),
          detail: "",
          count:  0,
          last:   sale.sold_on ?? "",
        };
        row.count += 1;
        if ((sale.sold_on ?? "") > row.last) row.last = sale.sold_on ?? "";
        by.set(key, row);
      }
      return [...by.values()]
        .map((r) => ({ ...r, detail: r.last ? `last on ${formatDate(r.last)}` : "" }))
        .sort(byCount);
    };
    return { operators: build("operator"), customers: build("customer") };
  }, [units]);

  // Every card pages independently — moving through the units must not send
  // the hub breakdown back to its first page. All are already in hand; this
  // only slices what is drawn.
  const unitPaging     = useCardPagedRows(units);
  const vehiclePaging  = useCardPagedRows(vehicles);
  const hubPaging      = useCardPagedRows(hubRows);
  const techPaging     = useCardPagedRows(techRows);
  const operatorPaging = useCardPagedRows(buyerRows.operators);
  const customerPaging = useCardPagedRows(buyerRows.customers);

  const title = itemKind === "stock" ? (product?.name ?? itemRef) : itemRef;
  const meta  = KIND_META[itemKind];

  if (loading) return <PageLoadingSkeleton />;

  if (itemKind === "stock" && !product) {
    return (
      <RecordDetailPage>
        <SectionCard title="Not found">
          <p className="text-sm text-muted-foreground">This item is no longer in the catalogue.</p>
        </SectionCard>
      </RecordDetailPage>
    );
  }

  const withTechs = live.filter((u) => holder.has(u.id)).length;
  const inStock   = live.filter((u) => u.status === "in_stock").length;
  const inHubs    = live.filter((u) => !holder.has(u.id) && u.hub_id > 0).length;
  const overdue   = live.filter((u) => u.maintenance_required && isPastDue(u.next_maintenance_date)).length;

  const liveVehicles = vehicles.filter((v) => v.status !== "retired" && v.status !== "on_order");
  const vehOverdue   = liveVehicles.filter((v) => isPastDue(v.next_maintenance_date)).length;

  const ser        = !!product?.is_serialised;
  const stockLeft  = ser ? (product?.serialised_in_stock ?? 0) : (product?.on_hand ?? product?.stock_qty ?? 0);
  const stockSold  = ser ? (product?.serialised_sold ?? 0) : 0;

  /** One breakdown card. Empty ones still render — "nobody" is an answer. */
  const holdingCard = (
    opts: {
      title: string; subtitle: string; who: string; empty: string;
      paging: ReturnType<typeof useCardPagedRows<Holding>>;
    },
  ) => (
    <SectionCard title={opts.title} subtitle={opts.subtitle} bodyPadding="">
      <ScrollableX>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              {[opts.who, "Units"].map((h, i) => (
                <th key={h} className={cn(
                  "py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap",
                  i === 1 ? "text-right" : "text-left",
                )}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {opts.paging.total === 0 && <EmptyTableRow colSpan={2} message={opts.empty} />}
            {opts.paging.rows.map((r) => (
              <tr
                key={r.key}
                className={cn("border-b transition-colors", r.href && ROW_OPEN_CLASS)}
                {...(r.href ? rowOpenProps(() => navigate(r.href)) : {})}
              >
                <td className="py-3 px-4 text-card-foreground">
                  {r.name}
                  {r.detail && <span className="block text-xs text-muted-foreground">{r.detail}</span>}
                </td>
                <td className="py-3 px-4 text-right tabular-nums text-card-foreground">{r.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableX>
      {opts.paging.total > 0 && (
        <PaginationBar
          page={opts.paging.page}
          totalPages={opts.paging.totalPages}
          total={opts.paging.total}
          onPage={opts.paging.setPage}
          perPage={opts.paging.size}
          onPerPage={opts.paging.setSize}
          sizes={CARD_PAGE_SIZES}
          itemLabel={opts.who.toLowerCase()}
        />
      )}
    </SectionCard>
  );

  return (
    <RecordDetailPage>
      <RecordProfileHeader
        backTo="/inventory/items"
        backLabel="Items"
        crumb={title}
        icon={meta.icon}
        status={<Badge className={cn("border", meta.chip)}>{meta.label}</Badge>}
        title={title}
        subtitle={
          <span>
            {itemKind === "stock"
              ? (ser ? "Serialised — every unit is tracked by serial" : "Counted stock")
              : `${units.length || vehicles.length} unit${(units.length || vehicles.length) === 1 ? "" : "s"} on record`}
          </span>
        }
        facts={
          itemKind === "stock"
            ? [
                { icon: Boxes, label: "Item ID", value: product?.sku ?? "" },
              ]
            : [{
                icon: Building2,
                label: "Item ID",
                // The same code the Items list shows, so the row you clicked
                // and the page you landed on name the item identically.
                value: itemKind === "vehicle"
                  ? itemCodes(vehicles.map((v) => v.item_code), vehicles.map((v) => v.vehicle_code))
                  : itemCodes(units.map((u) => u.item_code), units.map((u) => u.machine_id)),
              }]
        }
      />

      {/* ── Asset: where every unit is ─────────────────────────────────── */}
      {itemKind === "asset" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard title="On hand" value={String(live.length)}
                    subtitle="owned, not scrapped" icon={HardDrive} />
          <StatCard title="With technicians" value={String(withTechs)}
                    subtitle={withTechs ? "issued and not back" : "all returned"}
                    icon={Wrench} subtitleColor={withTechs ? "primary" : "muted"} />
          <StatCard title="In hubs" value={String(inHubs)}
                    subtitle="based at a hub" icon={Warehouse} />
          <StatCard title="On the shelf" value={String(inStock)}
                    subtitle="in store, unissued" icon={Boxes} />
        </div>
      )}
      {itemKind === "asset" && overdue > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard title="Service overdue" value={String(overdue)}
                    subtitle="past the due date" icon={AlertTriangle} subtitleColor="primary" />
        </div>
      )}

      {/* ── Stock: what is left and what has gone ──────────────────────── */}
      {itemKind === "stock" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard title="In stock" value={String(stockLeft)}
                    subtitle={ser ? "units on the shelf" : "on hand"} icon={Boxes} />
          <StatCard title="Sold" value={String(stockSold)}
                    subtitle={ser ? "gone to a buyer" : "counted stock is not unit-tracked"}
                    icon={ShoppingCart} subtitleColor={stockSold ? "primary" : "muted"} />
          <StatCard title="Ever received" value={String(product?.stock_qty ?? 0)}
                    subtitle="all time" icon={PackageCheck} />
        </div>
      )}

      {/* ── Vehicle ────────────────────────────────────────────────────── */}
      {itemKind === "vehicle" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard title="On the road" value={String(liveVehicles.length)}
                    subtitle="active or in service" icon={Car} />
          <StatCard title="Service overdue" value={String(vehOverdue)}
                    subtitle={vehOverdue ? "past the due date" : "all up to date"}
                    icon={AlertTriangle} subtitleColor={vehOverdue ? "primary" : "muted"} />
          <StatCard title="Retired" value={String(vehicles.filter((v) => v.status === "retired").length)}
                    subtitle="off the fleet" icon={Warehouse} />
        </div>
      )}

      {/*
        * Who has them.
        *
        * Assets are held; stock is bought. Vehicles have neither breakdown —
        * a van is not issued to a technician and is never sold on, so it stays
        * one card and one place.
        */}
      {itemKind === "asset" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {holdingCard({
            title: "In hubs",
            subtitle: "Where the units that are not out with anybody are based",
            who: "Hub",
            empty: "No unit of this item is based at a hub",
            paging: hubPaging,
          })}
          {holdingCard({
            title: "With technicians",
            subtitle: "Issued and not yet returned",
            who: "Technician",
            empty: "Every unit of this item is back",
            paging: techPaging,
          })}
        </div>
      )}

      {itemKind === "stock" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {holdingCard({
            title: "With operators",
            subtitle: "Sold to an operator, by operator",
            who: "Operator",
            empty: "No unit of this item has gone to an operator",
            paging: operatorPaging,
          })}
          {holdingCard({
            title: "Direct customers",
            subtitle: "Sold straight to a customer, by customer",
            who: "Customer",
            empty: "No unit of this item has gone straight to a customer",
            paging: customerPaging,
          })}
        </div>
      )}

      {/* ── Every unit, and where it is ────────────────────────────────── */}
      {itemKind !== "vehicle" && (
        <SectionCard
          title="Units"
          subtitle={
            itemKind === "stock" && !ser
              ? "Counted stock is not tracked unit by unit — the figures above are the whole answer"
              : "Every unit of this item, and where it is now"
          }
          bodyPadding=""
        >
          <ScrollableX>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  {(itemKind === "stock"
                    ? ["Stock ID", "Serial", "Status"]
                    : ["Asset ID", "Serial", "Status", "Where it is", "Service due"]
                  ).map((h) => (
                    <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {units.length === 0 && (
                  <EmptyTableRow
                    colSpan={itemKind === "stock" ? 3 : 5}
                    message={
                      itemKind === "stock" && !ser
                        ? "This item is counted, not serialised, so it has no individual units."
                        : "No units of this item have been received yet."
                    }
                  />
                )}
                {unitPaging.rows.map((u) => (
                  <tr key={u.id} className={cn(ROW_OPEN_CLASS, "border-b hover:bg-muted/30 transition-colors")}
                      {...rowOpenProps(() => navigate(`/machines/${u.id}`))}>
                    <td className="py-3 px-4 font-medium text-card-foreground">{u.machine_id}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(u.serial_no)}</td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border capitalize", statusClass(u.status))}>
                        {inventoryStatusLabel(u.status, u.inventory_class)}
                      </Badge>
                    </td>
                    {itemKind === "asset" && (
                      <>
                        <td className="py-3 px-4 text-card-foreground">
                          {holder.has(u.id)
                            ? <span className="inline-flex items-center gap-1.5">
                                <Wrench className="h-3.5 w-3.5 text-primary" />
                                {holder.get(u.id)?.employee_name ?? "a technician"}
                              </span>
                            : dash(u.hub_name)}
                        </td>
                        <td className={cn("py-3 px-4", isPastDue(u.next_maintenance_date) ? "text-destructive" : "text-muted-foreground")}>
                          {u.next_maintenance_date ? formatDate(u.next_maintenance_date) : "—"}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
          {unitPaging.total > 0 && (
            <PaginationBar
              page={unitPaging.page}
              totalPages={unitPaging.totalPages}
              total={unitPaging.total}
              onPage={unitPaging.setPage}
              perPage={unitPaging.size}
              onPerPage={unitPaging.setSize}
              sizes={CARD_PAGE_SIZES}
              itemLabel="units"
            />
          )}
        </SectionCard>
      )}

      {itemKind === "vehicle" && (
        <SectionCard title="Vehicles" subtitle="Every vehicle of this make and model" bodyPadding="">
          <ScrollableX>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  {["Vehicle", "Registration", "Status", "Hub", "Service due"].map((h) => (
                    <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {vehicles.length === 0 && (
                  <EmptyTableRow colSpan={5} message="No vehicles of this item have been received yet." />
                )}
                {vehiclePaging.rows.map((v) => (
                  <tr key={v.id} className={cn(ROW_OPEN_CLASS, "border-b hover:bg-muted/30 transition-colors")}
                      {...rowOpenProps(() => navigate(`/vehicles/${v.id}`))}>
                    <td className="py-3 px-4 font-medium text-card-foreground">{v.vehicle_code}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(v.registration)}</td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border capitalize", statusClass(v.status))}>{humanise(v.status)}</Badge>
                    </td>
                    <td className="py-3 px-4 text-card-foreground">{dash(v.hub_name)}</td>
                    <td className={cn("py-3 px-4", isPastDue(v.next_maintenance_date) ? "text-destructive" : "text-muted-foreground")}>
                      {v.next_maintenance_date ? formatDate(v.next_maintenance_date) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
          {vehiclePaging.total > CARD_PAGE_SIZES[0] && (
            <PaginationBar
              page={vehiclePaging.page}
              totalPages={vehiclePaging.totalPages}
              total={vehiclePaging.total}
              onPage={vehiclePaging.setPage}
              perPage={vehiclePaging.size}
              onPerPage={vehiclePaging.setSize}
              sizes={CARD_PAGE_SIZES}
              itemLabel="vehicles"
            />
          )}
        </SectionCard>
      )}
    </RecordDetailPage>
  );
}
