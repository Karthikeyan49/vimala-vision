import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Ban, Boxes, CheckCheck, FileText, Loader2, Plus, Printer, X } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { LocationSelect, SchoolSelect, pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { ChoiceChips, MoneyInput, NumberStepper } from "@/components/forms";
import { RecordCombobox } from "@/components/RecordCombobox";
import { StatusBadge } from "@/components/StatusBadge";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FilterSelect } from "@/components/FilterSelect";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useFetch } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { isApiError } from "@/lib/api/errors";
import type { BasketEntry } from "@/lib/barcode/labels";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { qty } from "@/lib/units";

/*
 * The three pick-lists of IN-05: garments & items (the shop's own variants), fabric rolls, and sets &
 * packages. Each one adds rows to one shared basket (the page prints it), so a run can mix a school's
 * shirts with the rolls that came in today.
 */

export type Basket = Record<string, BasketEntry>;
export interface TabProps {
  basket: Basket;
  setBasket: Dispatch<SetStateAction<Basket>>;
  onPieceMeta?: (rows: { code: string; printed: boolean }[]) => void;
}

const cap = (s: string | null | undefined) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

/** Add / remove / re-count rows of the basket without each tab repeating the bookkeeping. */
function useBasket({ basket, setBasket }: TabProps) {
  return {
    has: (key: string) => !!basket[key],
    copies: (key: string) => basket[key]?.copies ?? 0,
    toggle: (key: string, make: () => BasketEntry) => setBasket((b) => {
      const next = { ...b };
      if (next[key]) delete next[key]; else next[key] = make();
      return next;
    }),
    addMany: (entries: BasketEntry[]) => setBasket((b) => {
      const next = { ...b };
      for (const e of entries) if (!next[e.key]) next[e.key] = e;
      return next;
    }),
    setCopies: (key: string, copies: number) => setBasket((b) => (b[key] ? { ...b, [key]: { ...b[key], copies } } : b)),
    removeWhere: (test: (e: BasketEntry) => boolean) => setBasket((b) => Object.fromEntries(Object.entries(b).filter(([, e]) => !test(e)))),
  };
}

/** The tick and the copies of one row. Clicks here must not also toggle the row. */
function PickCell({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }) {
  return <span onClick={(e) => e.stopPropagation()} className="inline-flex"><Checkbox checked={on} onCheckedChange={onToggle} aria-label={label} /></span>;
}
function CopiesCell({ on, value, onChange, disabled }: { on: boolean; value: number; onChange: (n: number) => void; disabled?: boolean }) {
  if (!on) return <span className="text-muted-foreground">—</span>;
  return (
    <span onClick={(e) => e.stopPropagation()} className="inline-block w-32">
      <NumberStepper aria-label="Copies" value={String(value)} onChange={(v) => onChange(Number(v) || 0)} uom="pc" min={0} max={100000} disabled={disabled} />
    </span>
  );
}

// ── Garments & items ────────────────────────────────────────────────────────

export interface LabelRow {
  /** Not sent: ListShell's row key falls back to the position. */
  id?: number;
  variant_id: number; variant_sku: string; size: string | null; colour: string | null; tier: string | null; barcode: string | null;
  item_id: number; item_sku: string; item_name: string; print_name?: string | null; short_name?: string | null; brand?: string | null;
  barcode_per_piece?: boolean;
  item_type: string; uom: string; school_id: number | null; school_name: string | null;
  label: string; on_hand: number; preparation?: number; stock_to_label?: number; price: number | null; cost_code?: string | null;
}
export interface LabelMetaRow {
  print_name: string | null;
  short_name: string | null;
  brand: string | null;
  cost_code?: string | null;
  last_cost?: number | null;
  design_no: string | null;
  supplier_code: string | null;
}
export interface LabelMetaResult {
  cost_code_enabled?: boolean;
  cost_code_letters?: string;
  variants: Record<string, LabelMetaRow>;
}
// eslint-disable-next-line react-refresh/only-export-components
export async function fetchLabelMeta(variantIds: number[], grnId?: number | null): Promise<LabelMetaResult> {
  const unique = [...new Set(variantIds.filter((v) => v > 0))];
  const params: Record<string, string | number> = {};
  if (unique.length) params.variant_ids = unique.join(",");
  if (grnId && grnId > 0) params.grn_id = grnId;
  const r = await api.get<LabelMetaResult>("/piece-barcodes/label-meta", params);
  return r.data ?? { cost_code_enabled: false, variants: {} };
}
interface LabelSummary { counts?: { all: number; missing: number; to_label?: number }; waiting_preparation_qty?: number; cost_code_enabled?: boolean }

const TYPE_CHIPS = [
  { value: "all", label: "All" }, { value: "garment", label: "Uniforms" }, { value: "cut_kit", label: "Cut kits" },
  { value: "accessory", label: "Accessories" }, { value: "essential", label: "Hostel essentials" },
];

function labelOfRow(r: LabelRow, meta?: LabelMetaRow): BasketEntry["label"] {
  const displayName = meta?.print_name || r.print_name || r.item_name;
  return {
    title: displayName,
    detail: [r.size ? `Size ${r.size}` : null, r.tier ? cap(r.tier) : null, r.colour].filter(Boolean).join(" · ") || r.variant_sku,
    school: r.school_name,
    price: r.price,
    barcode: r.barcode ?? "",
    costCode: r.cost_code ?? meta?.cost_code ?? null,
  };
}

export function GarmentTab(props: TabProps) {
  const b = useBasket(props);
  const list = useServerList<LabelRow, LabelSummary>(listFetcher("/labels/variants"), {
    defaultSort: "name", filterKeys: ["school_id", "item_type", "location_id", "missing", "to_label", "item_id"], defaultPerPage: 50,
  });
  // "Copies = stock at the location": a label for every piece on the shelf + waiting in preparation.
  const [byStock, setByStock] = useState(false);
  const locationId = Number(list.filters.location_id) || null;
  const keyOf = (r: LabelRow) => `v${r.variant_id}`;
  const labelStockOf = (r: LabelRow) => Number(r.stock_to_label ?? (Number(r.on_hand) + Number(r.preparation ?? 0)));
  const entry = (r: LabelRow): BasketEntry => ({
    key: keyOf(r),
    variantId: r.variant_id,
    label: labelOfRow(r),
    copies: byStock ? Math.max(0, Math.round(labelStockOf(r))) : 1,
    stock: labelStockOf(r),
  });

  const switchStock = (on: boolean) => {
    setByStock(on);
    props.setBasket((bk) => Object.fromEntries(Object.entries(bk).map(([k, e]) => [k, on && e.variantId && e.stock != null ? { ...e, copies: Math.max(0, Math.round(e.stock)) } : e])));
  };

  const columns: Column<LabelRow>[] = [
    { key: "pick", label: "", render: (r) => r.barcode_per_piece ? <span className="text-xs text-muted-foreground" title="Printed per piece — use Piece codes">—</span> : <PickCell on={b.has(keyOf(r))} onToggle={() => b.toggle(keyOf(r), () => entry(r))} label={`Label ${r.label}`} /> },
    { key: "item", label: "Item", sortKey: "name", render: (r) => {
      const printName = r.print_name;
      const shortName = r.short_name;
      return (
        <div data-list-cell="">
          <p>
            <strong>{r.item_name}</strong>
            {r.barcode_per_piece && <span className="ml-1.5 inline-flex items-center rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary ">Per-piece</span>}
            <small>{[printName && printName !== r.item_name ? `Sticker: ${printName}` : null, shortName, labelOfRow(r).detail].filter(Boolean).join(" · ")}</small>
          </p>
        </div>
      );
    } },
    { key: "school", label: "School", sortKey: "school", render: (r) => r.school_name ?? "—" },
    { key: "barcode", label: "Barcode", sortKey: "barcode", render: (r) => r.barcode_per_piece
      ? <Link to={`/inventory/labels?tab=print&mode=pieces&q=${encodeURIComponent(r.variant_sku)}`} onClick={(e) => e.stopPropagation()} className="text-xs font-medium text-primary hover:underline">Piece codes →</Link>
      : (r.barcode ? <span className="font-mono text-xs">{r.barcode}</span> : <span className="text-xs text-warning">Not yet — given when printed</span>) },
    { key: "price", label: "Price", align: "right", render: (r) => r.price != null ? inr(r.price) : <span className="text-muted-foreground">No price</span> },
    { key: "stock", label: locationId ? "In stock here" : "In stock", sortKey: "stock", align: "right", render: (r) => (
      <span>
        {qty(r.on_hand, r.uom)}
        {(r.preparation ?? 0) > 0 && <span className="block text-xs text-warning">+{qty(r.preparation!, r.uom)} to label</span>}
      </span>
    ) },
    { key: "copies", label: "Copies", render: (r) => r.barcode_per_piece ? <span className="text-xs text-muted-foreground">Per piece</span> : <CopiesCell on={b.has(keyOf(r))} value={b.copies(keyOf(r))} onChange={(n) => b.setCopies(keyOf(r), n)} disabled={byStock} /> },
  ];

  return (
    <ListShell list={list} columns={columns} itemLabel={list.pagination?.total === 1 ? "item to label" : "items to label"} onRowClick={(r) => { if (!r.barcode_per_piece) b.toggle(keyOf(r), () => entry(r)); }}
      searchPlaceholder="Search item, SKU, size or barcode…" empty="Nothing matches — try another school or type"
      mainFilter={<div className="w-fit min-w-[13rem] max-w-full"><LocationSelect value={locationId} onChange={(v) => list.setFilter("location_id", v ? String(v) : "")} types={["warehouse", "shop", "stall", "unit"]} mine placeholder="All locations" create={false} /></div>}
      moreFilters={<>
        <ChoiceChips value={list.filters.item_type || "all"} onChange={(v) => list.setFilter("item_type", v === "all" ? "" : String(v))} options={TYPE_CHIPS} />
        <div className="w-fit min-w-[12rem] max-w-full"><SchoolSelect value={Number(list.filters.school_id) || null} onChange={(v) => list.setFilter("school_id", v ? String(v) : "")} placeholder="All schools" create={false} /></div>
        <label className="flex items-center gap-2 text-sm"><Switch checked={list.filters.missing === "1"} onCheckedChange={(v) => list.setFilter("missing", v ? "1" : "")} /> Without a barcode{list.summary?.counts ? <span className="text-xs text-muted-foreground">({list.summary.counts.missing})</span> : null}</label>
        <label className="flex items-center gap-2 text-sm"><Switch checked={list.filters.to_label === "1"} onCheckedChange={(v) => list.setFilter("to_label", v ? "1" : "")} /> Waiting in preparation{list.summary?.counts?.to_label != null ? <span className="text-xs text-muted-foreground">({list.summary.counts.to_label})</span> : null}</label>
      </>}
      toolbar={<>
        {list.filters.item_id && (
          <Button size="sm" variant="secondary" onClick={() => list.setFilter("item_id", "")}>
            {list.rows[0]?.item_name ? `Item: ${list.rows[0].item_name}` : `Item #${list.filters.item_id}`} <X className="ml-1 h-3.5 w-3.5" />
          </Button>
        )}
        <label className="flex items-center gap-2 text-sm" title={locationId ? "One label for every piece in stock or waiting in preparation here" : "One label for every piece in stock or preparation"}>
          <Switch checked={byStock} onCheckedChange={switchStock} /> Copies = stock
        </label>
        <Button size="sm" variant="outline" onClick={() => b.addMany(list.rows.filter((r) => !r.barcode_per_piece && (!byStock || labelStockOf(r) > 0)).map(entry))}><CheckCheck className="h-4 w-4" /> Pick shown{byStock ? " in stock" : ""}</Button>
      </>} />
  );
}

// ── Fabric rolls ────────────────────────────────────────────────────────────

interface RollRow {
  id: number; roll_no: string; barcode: string; variant_id: number; fabric_name: string; variant_sku: string; lot_no: string; supplier_lot?: string | null;
  grn_no?: string | null; ledger_state?: string | null;
  metres_received: number; metres_left: number; metres_held?: number; width_in: number | null; shade: string | null; location_name: string | null;
}
interface RollListSummary { grn_no?: string | null }

/** The Core module's endpoints may not be on this server yet: ask once, and say so plainly if not. */
function Available({ path, what, children }: { path: string; what: string; children: ReactNode }) {
  const [state, setState] = useState<"checking" | "yes" | "missing" | "denied">("checking");
  useEffect(() => {
    let live = true;
    api.get(path, { per_page: 1 }).then(() => live && setState("yes")).catch((e) => live && setState(isApiError(e) && e.status === 403 ? "denied" : "missing"));
    return () => { live = false; };
  }, [path]);
  if (state === "checking") return <div className="flex items-center justify-center gap-2 rounded-xl border bg-card py-16 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>;
  if (state !== "yes") return <div className="flex flex-col items-center gap-1 rounded-xl border bg-card py-16 text-center text-sm text-muted-foreground"><Boxes className="h-6 w-6" /><p>{state === "denied" ? `Your login cannot see ${what.toLowerCase()}.` : `${what} are not available on this server yet.`}</p></div>;
  return <>{children}</>;
}

export function RollTab(props: TabProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const grnId = searchParams.get("grn_id")?.trim() ?? "";
  return (
    <Available path="/rolls" what="Fabric rolls">
      <Rolls
        key={grnId || "all"}
        {...props}
        grnId={grnId}
        onClearGrn={() => {
          const next = new URLSearchParams(searchParams);
          next.delete("grn_id");
          setSearchParams(next, { replace: true });
        }}
      />
    </Available>
  );
}

function Rolls({ grnId, onClearGrn, ...props }: TabProps & { grnId: string; onClearGrn: () => void }) {
  const b = useBasket(props);
  const list = useServerList<RollRow, RollListSummary>(
    listFetcher("/rolls", grnId ? { status: "in_stock,held", grn_id: grnId } : { status: "in_stock,held" }),
    { defaultSort: "roll_no", filterKeys: ["location_id"], defaultPerPage: 50 },
  );
  const grnChipLabel = list.summary?.grn_no || list.rows[0]?.grn_no || `Receipt #${grnId}`;
  const keyOf = (r: RollRow) => `r${r.id}`;
  const rollLot = (r: RollRow) => r.supplier_lot?.trim() || (r.lot_no && r.lot_no !== r.roll_no ? r.lot_no : null);
  const displayMetres = (r: RollRow) => (r.metres_left > 0 ? r.metres_left : (r.metres_held ?? r.metres_received));
  const entry = (r: RollRow): BasketEntry => ({
    key: keyOf(r), copies: 1,
    label: {
      title: r.fabric_name,
      detail: `Roll ${r.roll_no} · ${qty(displayMetres(r), "m")}`,
      lot: rollLot(r),
      shade: r.shade?.trim() || null,
      width: r.width_in != null && Number(r.width_in) > 0 ? `${r.width_in} in` : null,
      barcode: r.barcode,
    },
  });
  const columns: Column<RollRow>[] = [
    { key: "pick", label: "", render: (r) => <PickCell on={b.has(keyOf(r))} onToggle={() => b.toggle(keyOf(r), () => entry(r))} label={`Label roll ${r.roll_no}`} /> },
    { key: "roll", label: "Roll", render: (r) => (
      <div data-list-cell="">
        <p>
          <Link to={`/inventory/rolls/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-mono font-semibold text-primary hover:underline">{r.roll_no}</Link>
          {r.ledger_state === "held" && <span className="ml-1.5 inline-flex items-center rounded bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning ">QC hold</span>}
          <small>{r.fabric_name}</small>
        </p>
      </div>
    ) },
    { key: "lot", label: "Lot", render: (r) => r.supplier_lot?.trim() ? <span>{r.supplier_lot}{r.lot_no !== r.roll_no ? <span className="block text-xs text-muted-foreground">{r.lot_no}</span> : null}</span> : r.lot_no },
    { key: "left", label: "Metres left", align: "right", render: (r) => <>{qty(displayMetres(r), "m")}<small className="block text-xs text-muted-foreground">of {qty(r.metres_received, "m")}</small></> },
    { key: "width", label: "Width / shade", minor: true, render: (r) => [r.width_in ? `${r.width_in} in` : null, r.shade].filter(Boolean).join(" · ") || "—" },
    { key: "where", label: "Location", render: (r) => r.location_name ?? "—" },
    { key: "barcode", label: "Barcode", render: (r) => <span className="font-mono text-xs">{r.barcode}</span> },
    { key: "copies", label: "Copies", render: (r) => <CopiesCell on={b.has(keyOf(r))} value={b.copies(keyOf(r))} onChange={(n) => b.setCopies(keyOf(r), n)} /> },
  ];
  return (
    <ListShell list={list} columns={columns} itemLabel={list.pagination?.total === 1 ? "roll" : "rolls"} onRowClick={(r) => b.toggle(keyOf(r), () => entry(r))}
      searchPlaceholder="Search roll, fabric, lot or barcode…" empty="No rolls in stock or QC hold"
      mainFilter={<div className="w-fit min-w-[13rem] max-w-full"><LocationSelect value={Number(list.filters.location_id) || null} onChange={(v) => list.setFilter("location_id", v ? String(v) : "")} types={["warehouse", "shop", "stall", "unit"]} mine placeholder="All locations" create={false} /></div>}
      toolbar={<>
        {grnId && (
          <Button size="sm" variant="secondary" onClick={onClearGrn}>
            {grnChipLabel} rolls <X className="ml-1 h-3.5 w-3.5" />
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => b.addMany(list.rows.map(entry))}><CheckCheck className="h-4 w-4" /> Pick shown</Button>
      </>} />
  );
}

// ── Sets & packages ─────────────────────────────────────────────────────────

export interface BundleRow { id: number; code: string; name: string; kind: "set" | "package"; tier: string | null; size: string | null; school_name: string | null; barcode: string | null; price: number }

function bundleLabel(r: BundleRow): BasketEntry["label"] {
  return {
    title: r.name,
    detail: [r.kind === "set" ? "Set" : "Package", r.tier ? cap(r.tier) : null, r.size ? `Size ${r.size}` : null].filter(Boolean).join(" · "),
    school: r.school_name,
    price: r.price,
    barcode: r.barcode ?? "",
  };
}

export function SetTab(props: TabProps) {
  return <Available path="/bundles" what="Sets and packages"><Sets {...props} /></Available>;
}

function Sets(props: TabProps) {
  const b = useBasket(props);
  const list = useServerList<BundleRow>(listFetcher("/bundles", { active: 1 }), { defaultSort: "name", filterKeys: ["kind", "school_id"], defaultPerPage: 50 });
  const keyOf = (r: BundleRow) => `b${r.id}`;
  const entry = (r: BundleRow): BasketEntry => ({ key: keyOf(r), bundleId: r.id, label: bundleLabel(r), copies: 1 });
  const columns: Column<BundleRow>[] = [
    { key: "pick", label: "", render: (r) => <PickCell on={b.has(keyOf(r))} onToggle={() => b.toggle(keyOf(r), () => entry(r))} label={`Label ${r.name}`} /> },
    { key: "name", label: "Set / package", render: (r) => (
      <div data-list-cell="">
        <p>
          <strong>
            <Link to={`/sales/sets/${r.id}`} onClick={(e) => e.stopPropagation()} className="text-primary hover:underline">
              {r.name}
            </Link>
          </strong>
          <small>{r.code} · {r.kind === "set" ? "Set" : "Package"}</small>
        </p>
      </div>
    ) },
    { key: "tier", label: "Tier / size", render: (r) => [r.tier ? cap(r.tier) : null, r.size ? `Size ${r.size}` : null].filter(Boolean).join(" · ") || "—" },
    { key: "school", label: "School", render: (r) => r.school_name ?? "—" },
    { key: "price", label: "Set price", align: "right", render: (r) => inr(r.price) },
    { key: "barcode", label: "Barcode", render: (r) => r.barcode ? <span className="font-mono text-xs">{r.barcode}</span> : <span className="text-xs text-warning">Not yet — given when printed</span> },
    { key: "copies", label: "Copies", render: (r) => <CopiesCell on={b.has(keyOf(r))} value={b.copies(keyOf(r))} onChange={(n) => b.setCopies(keyOf(r), n)} /> },
  ];
  return (
    <ListShell list={list} columns={columns} itemLabel={list.pagination?.total === 1 ? "set or package" : "sets and packages"} onRowClick={(r) => b.toggle(keyOf(r), () => entry(r))}
      searchPlaceholder="Search set, package or code…" empty="No sets or packages yet — make them in Sets & Packages"
      mainFilter={<FilterSelect icon={Boxes} value={list.filters.kind} onChange={(v) => list.setFilter("kind", v)} allLabel="Sets and packages" options={[{ value: "set", label: "Sets" }, { value: "package", label: "Packages" }]} />}
      moreFilters={<SchoolSelect value={Number(list.filters.school_id) || null} onChange={(v) => list.setFilter("school_id", v ? String(v) : "")} placeholder="All schools" create={false} />}
      toolbar={<>
        <Button size="sm" variant="outline" onClick={() => b.addMany(list.rows.map(entry))}><CheckCheck className="h-4 w-4" /> Pick shown</Button>
      </>} />
  );
}

// ── Per-piece barcodes (Meeting 3 · Item 3) ──────────────────────────────────

export type PieceStatus = "in_stock" | "preparation" | "in_transit" | "reserved" | "sold" | "quarantine" | "returned_to_supplier" | "lost" | "void";

export interface PieceBarcodeRow {
  id: number; code: string; variant_id: number; item_id: number; grn_id: number | null; wo_id?: number | null; location_id: number; origin_location_id?: number | null;
  sale_rate: number | null; cost_code?: string | null; cost?: number | null; effective_cost?: number | null;
  status: PieceStatus; created_at: string; printed_at: string | null; printed_count?: number;
  variant_sku: string; size: string | null; tier: string | null; colour: string | null;
  item_name: string; print_name?: string | null; short_name?: string | null;
  uom: string; brand: string | null; location_name: string; origin_location_name?: string | null;
  grn_no: string | null; wo_no?: string | null; bill_no: string | null; transfer_no?: string | null; origin?: string; void_reason?: string | null;
  design_no?: string | null; supplier_code?: string | null; supplier_name?: string | null;
}
interface PieceGenerateResult { grn_id: number | null; grn_no?: string; wo_no?: string; created: number; existing: number; total: number; codes: PieceBarcodeRow[] }
interface PieceVariantOpt { id: number; variant_sku: string; label: string }
interface GrnPickRow { id: number; grn_no: string; receipt_date: string; status: string; supplier_name: string; location_name: string; accepted: number }
interface WoPickRow { id: number; wo_no: string; style_name: string; status: string; good_pcs: number; planned_pcs: number; unit_name: string }

const PIECE_STATUS_META: Record<PieceStatus, { label: string; badge: string }> = {
  in_stock: { label: "In stock", badge: "active" },
  preparation: { label: "To label", badge: "pending" },
  in_transit: { label: "In transit", badge: "pending" },
  reserved: { label: "Reserved", badge: "pending" },
  sold: { label: "Sold", badge: "completed" },
  quarantine: { label: "Quarantine", badge: "warning" },
  returned_to_supplier: { label: "Returned to supplier", badge: "void" },
  lost: { label: "Lost", badge: "rejected" },
  void: { label: "Void", badge: "void" },
};

function pieceEntry(r: PieceBarcodeRow): BasketEntry {
  const displayName = r.print_name || r.item_name;
  return {
    key: `pc${r.code}`,
    copies: 1,
    pieceCode: r.code,
    label: {
      title: r.brand ? `${r.brand} · ${displayName}` : displayName,
      detail: [r.size ? `Size ${r.size}` : null, r.tier ? cap(r.tier) : null, r.colour].filter(Boolean).join(" · ") || r.variant_sku,
      price: r.sale_rate,
      barcode: r.code,
      costCode: r.cost_code ?? null,
      designNo: r.design_no ?? null,
      supplierCode: r.supplier_code ?? null,
    },
  };
}

/**
 * Unique barcode stickers per physical piece (`items.barcode_per_piece = 1`): generate from a goods
 * receipt, work card, or opening stock, filter by all 8 statuses / unprinted / origin, or pick a range to reprint.
 */
export function PieceTab(props: TabProps) {
  const b = useBasket(props);
  const { onPieceMeta } = props;
  const [params, setParams] = useSearchParams();
  const sourceFilters = ["grn_id", "wo_id", "wo_receipt_id"].filter((key) => params.has(key));
  const list = useServerList<PieceBarcodeRow>(listFetcher("/piece-barcodes"), {
    defaultSort: "created_at", defaultDir: "desc", filterKeys: ["status", "location_id", "unprinted", "origin", "grn_id", "wo_id", "wo_receipt_id"],
    defaultFilters: { status: sourceFilters.length ? "any" : "in_stock" }, defaultPerPage: 50,
  });
  const [grnDialog, setGrnDialog] = useState(false);
  const [woDialog, setWoDialog] = useState(false);
  const [manualDialog, setManualDialog] = useState(false);
  const [rangeDialog, setRangeDialog] = useState(false);
  const [voidTarget, setVoidTarget] = useState<PieceBarcodeRow | null>(null);
  const [voidReason, setVoidReason] = useState("");

  useEffect(() => {
    if (onPieceMeta && list.rows.length) {
      onPieceMeta(list.rows.map((r) => ({ code: r.code, printed: r.printed_at !== null })));
    }
  }, [list.rows, onPieceMeta]);

  const isPrintablePiece = (r: PieceBarcodeRow) => r.status !== "void" && r.status !== "sold";

  const loadIntoBasket = (codes: PieceBarcodeRow[]) => {
    const printableCodes = codes.filter(isPrintablePiece);
    onPieceMeta?.(printableCodes.map((r) => ({ code: r.code, printed: r.printed_at !== null })));
    const entries = printableCodes.map(pieceEntry);
    if (!entries.length) { toast.info("No printable piece codes to add to the basket."); return; }
    props.setBasket((bk) => ({ ...bk, ...Object.fromEntries(entries.map((e) => [e.key, e])) }));
  };

  const togglePieceRow = (r: PieceBarcodeRow) => {
    if (!isPrintablePiece(r)) return;
    onPieceMeta?.([{ code: r.code, printed: r.printed_at !== null }]);
    b.toggle(`pc${r.code}`, () => pieceEntry(r));
  };

  const submitVoid = async () => {
    if (!voidTarget) return;
    await api.post(`/piece-barcodes/${voidTarget.id}/void`, { reason: voidReason.trim() || "Spoiled / unused sticker" }, { idempotencyKey: newIdempotencyKey() });
    b.removeWhere((e) => e.pieceCode === voidTarget.code);
    toast.success(`${voidTarget.code} voided`);
    setVoidTarget(null);
    setVoidReason("");
    list.reload();
  };

  const keyOf = (r: PieceBarcodeRow) => `pc${r.code}`;
  const columns: Column<PieceBarcodeRow>[] = [
    { key: "pick", label: "", render: (r) => isPrintablePiece(r) ? <PickCell on={b.has(keyOf(r))} onToggle={() => togglePieceRow(r)} label={`Label ${r.code}`} /> : <span className="text-xs text-muted-foreground" title={`Cannot print ${r.status} piece`}>—</span> },
    { key: "code", label: "Piece code", sortKey: "code", render: (r) => <span className="font-mono text-xs font-semibold">{r.code}</span> },
    { key: "item", label: "Item", render: (r) => <div data-list-cell=""><p><strong>{r.print_name || r.item_name}</strong><small>{[r.size ? `Size ${r.size}` : null, r.tier ? cap(r.tier) : null, r.colour, r.design_no ? `D:${r.design_no}` : null, r.supplier_code, r.variant_sku].filter(Boolean).join(" · ")}</small></p></div> },
    { key: "where", label: "Location", render: (r) => <span>{r.location_name}{r.origin_location_name && r.origin_location_name !== r.location_name && <span className="block text-xs text-muted-foreground">Origin: {r.origin_location_name}</span>}</span> },
    { key: "grn", label: "Source / date", sortKey: "created_at", render: (r) => (
      <span>
        {r.grn_no && r.grn_id ? (
          <Link to={`/purchase/receipts/${r.grn_id}`} onClick={(e) => e.stopPropagation()} className="text-primary hover:underline">{r.grn_no}</Link>
        ) : r.wo_no && r.wo_id ? (
          <Link to={`/production/work-orders/${r.wo_id}`} onClick={(e) => e.stopPropagation()} className="text-primary hover:underline">Work card {r.wo_no}</Link>
        ) : (
          r.grn_no ?? (r.wo_no ? `Work card ${r.wo_no}` : "Opening stock")
        )}
        <span className="block text-xs text-muted-foreground">{formatDate(r.created_at)}</span>
      </span>
    ) },
    { key: "price", label: "Price", align: "right", render: (r) => r.sale_rate != null ? inr(r.sale_rate) : "—" },
    { key: "status", label: "Status", sortKey: "status", render: (r) => {
      const m = PIECE_STATUS_META[r.status] ?? { label: cap(r.status.replace(/_/g, " ")), badge: r.status };
      const extra = r.status === "sold" && r.bill_no ? ` · ${r.bill_no}` : r.status === "in_transit" && r.transfer_no ? ` · ${r.transfer_no}` : "";
      return (
        <div className="flex flex-col items-start gap-0.5">
          <StatusBadge value={m.badge} label={`${m.label}${extra}`} />
          {r.printed_at && <span className="text-xs text-muted-foreground">Printed {formatDateTime(r.printed_at)}{(r.printed_count ?? 1) > 1 ? ` (${r.printed_count}×)` : ""}</span>}
        </div>
      );
    } },
  ];

  return (
    <div className="space-y-2 pt-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Every piece has its own code.</span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setRangeDialog(true)}><Printer className="h-4 w-4" /> Reprint a range</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setWoDialog(true)}><FileText className="h-4 w-4" /> Labels for a work card</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setGrnDialog(true)}><FileText className="h-4 w-4" /> Labels for a goods receipt</Button>
          <Button type="button" size="sm" onClick={() => setManualDialog(true)}><Plus className="h-4 w-4" /> Make codes for stock</Button>
        </div>
      </div>
      <ListShell list={list} columns={columns} itemLabel={list.pagination?.total === 1 ? "piece barcode" : "piece barcodes"} onRowClick={togglePieceRow} rowLabel={(r) => r.code}
        rowActions={(r) => r.status === "in_stock" || r.status === "preparation" ? <DropdownMenuItem onSelect={() => { setVoidTarget(r); setVoidReason(""); }}><Ban className="h-4 w-4" /> Void this code</DropdownMenuItem> : null}
        searchPlaceholder="Search piece code, SKU, short name, item, GRN or transfer…" empty="No piece barcodes yet — make them from a goods receipt, work card or opening stock"
        mainFilter={<div className="w-fit min-w-[13rem] max-w-full"><LocationSelect value={Number(list.filters.location_id) || null} onChange={(v) => list.setFilter("location_id", v ? String(v) : "")} types={["warehouse", "shop", "stall", "unit"]} mine placeholder="All locations" create={false} /></div>}
        moreFilters={<>
          <div className="w-fit min-w-[11rem] max-w-full">
            <NativeSelect
              aria-label="Piece status"
              value={list.filters.status || "in_stock"}
              onChange={(v) => list.setFilter("status", v || "in_stock")}
              options={[
                { value: "in_stock", label: "In stock" },
                { value: "preparation", label: "To label" },
                { value: "in_transit", label: "In transit" },
                { value: "reserved", label: "Reserved" },
                { value: "sold", label: "Sold" },
                { value: "quarantine", label: "Quarantine" },
                { value: "returned_to_supplier", label: "Returned to supplier" },
                { value: "lost", label: "Lost" },
                { value: "void", label: "Void" },
                { value: "any", label: "All statuses" },
              ]}
            />
          </div>
          <ChoiceChips value={list.filters.origin || ""} onChange={(v) => list.setFilter("origin", String(v))} options={[
            { value: "", label: "Any origin" },
            { value: "grn", label: "GRN" },
            { value: "work_order", label: "Work card" },
            { value: "manual", label: "Manual" },
          ]} />
          <label className="flex items-center gap-2 text-sm"><Switch checked={list.filters.unprinted === "1"} onCheckedChange={(v) => list.setFilter("unprinted", v ? "1" : "")} /> Unprinted only</label>
        </>}
        toolbar={<>
          {sourceFilters.length > 0 && <Button size="sm" variant="outline" onClick={() => setParams((current) => {
            const next = new URLSearchParams(current);
            sourceFilters.forEach((key) => next.delete(key));
            next.delete("page");
            return next;
          }, { replace: true })}>Clear source filter</Button>}
          <Button size="sm" variant="outline" onClick={() => {
            const pickable = list.rows.filter((r) => r.status === "in_stock" || r.status === "preparation");
            onPieceMeta?.(pickable.map((r) => ({ code: r.code, printed: r.printed_at !== null })));
            b.addMany(pickable.map(pieceEntry));
          }}><CheckCheck className="h-4 w-4" /> Pick shown</Button>
        </>} />
      {grnDialog && <GrnPieceDialog onClose={() => setGrnDialog(false)} onDone={(res) => { setGrnDialog(false); loadIntoBasket(res.codes); list.reload(); }} />}
      {woDialog && <WoPieceDialog onClose={() => setWoDialog(false)} onDone={(res) => { setWoDialog(false); loadIntoBasket(res.codes); list.reload(); }} />}
      {manualDialog && <ManualPieceDialog onClose={() => setManualDialog(false)} onDone={(res) => { setManualDialog(false); loadIntoBasket(res.codes); list.reload(); }} />}
      {rangeDialog && <ReprintRangeDialog onClose={() => setRangeDialog(false)} onDone={(codes) => { setRangeDialog(false); loadIntoBasket(codes); }} />}
      {voidTarget && (
        <FormDialog open onOpenChange={(o) => !o && setVoidTarget(null)} title={`Void piece barcode ${voidTarget.code}`} size="sm" submitLabel="Void code"
          description={`${voidTarget.item_name}${voidTarget.size ? ` · ${voidTarget.size}` : ""}. Record why this sticker is being voided.`}
          onSubmit={async () => { await submitVoid(); return { ok: true }; }}>
          <Field label="Reason"><Input autoFocus value={voidReason} onChange={(e) => setVoidReason(e.target.value)} placeholder="Sticker spoiled / damaged" /></Field>
        </FormDialog>
      )}
    </div>
  );
}

function WoPieceDialog({ onClose, onDone }: { onClose: () => void; onDone: (r: PieceGenerateResult) => void }) {
  const [woId, setWoId] = useState<number | null>(null);
  const wos = useAsyncOptions<WoPickRow>((search, page) => pickerPage("/label-jobs/work-cards", { search }, page), []);
  const [picked, setPicked] = useState<import("@/components/RecordCombobox").ComboOption | null>(null);
  const options = wos.rows.map((w) => ({
    value: String(w.id), label: `${w.wo_no} · ${w.style_name}`, hint: w.unit_name, meta: `${w.good_pcs} good / ${w.planned_pcs} planned`,
  }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Labels for a work card" submitLabel="Make & add to basket" disabled={!woId}
      description="Makes a code for each good piece already received on this work card that has none yet."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<PieceGenerateResult>("/piece-barcodes/generate", { wo_id: woId }, { idempotencyKey });
        onDone(r.data);
        return { message: `${r.data.wo_no ?? "Work card"}: ${r.data.created} new, ${r.data.existing} already made — ${r.data.total} in basket` };
      }}>
      <Field label="Work card" required>
        <RecordCombobox value={woId ? String(woId) : ""} onChange={(v) => { setWoId(v ? Number(v) : null); setPicked(options.find((o) => o.value === v) ?? null); }} options={options}
          selectedOption={picked} onSearch={wos.search} onLoadMore={wos.loadMore} hasMore={wos.hasMore} total={wos.total}
          loading={wos.loading} placeholder="Choose a work card…" emptyText="No matching work cards found" />
      </Field>
    </FormDialog>
  );
}

function ReprintRangeDialog({ onClose, onDone }: { onClose: () => void; onDone: (codes: PieceBarcodeRow[]) => void }) {
  const [fromCode, setFromCode] = useState("");
  const [toCode, setToCode] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Reprint a range" size="sm" submitLabel="Add range to basket"
      disabled={!fromCode.trim() || !toCode.trim()}
      description="Enter the first and last piece code (for example 2G00001 to 2G00020). Both must start with the same letters. Void and sold pieces are skipped."
      onSubmit={async () => {
        const res = await api.get<PieceBarcodeRow[]>("/piece-barcodes", {
          from_code: fromCode.trim(),
          to_code: toCode.trim(),
          status: "any",
          per_page: "all",
        });
        const valid = (res.data ?? []).filter((c) => c.status !== "void" && c.status !== "sold");
        if (!valid.length) throw new Error(`No printable piece barcodes found between ${fromCode.trim()} and ${toCode.trim()}`);
        onDone(valid);
        return { message: `${valid.length} piece barcode${valid.length === 1 ? "" : "s"} added to basket` };
      }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="From code" required><Input value={fromCode} onChange={(e) => setFromCode(e.target.value)} placeholder="2G00001" className="font-mono" /></Field>
        <Field label="To code" required><Input value={toCode} onChange={(e) => setToCode(e.target.value)} placeholder="2G00020" className="font-mono" /></Field>
      </div>
    </FormDialog>
  );
}

function GrnPieceDialog({ onClose, onDone }: { onClose: () => void; onDone: (r: PieceGenerateResult) => void }) {
  const [grnId, setGrnId] = useState<number | null>(null);
  const grns = useAsyncOptions<GrnPickRow>((search, page) => pickerPage("/goods-receipts", { exclude_cancelled: 1, has_accepted: 1, search }, page), []);
  const [picked, setPicked] = useState<import("@/components/RecordCombobox").ComboOption | null>(null);
  const detail = useFetch<{ id: number; grn_no: string; supplier_name: string; location_name: string; lines: { id: number; label: string; uom: string; qty_accepted: number; qty_received: number }[] }>(grnId ? `/goods-receipts/${grnId}` : null);
  const options = grns.rows.map((g) => ({
    value: String(g.id), label: g.grn_no, hint: g.supplier_name, meta: `${formatDate(g.receipt_date)} · ${g.accepted} accepted`,
  }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Labels for a goods receipt" confirmSubmit={{ title: "Make receipt barcodes?", body: `Permanent piece barcodes will be made for goods receipt ${grnId ?? ""} and added to the print basket.`, confirmLabel: "Make & add to basket" }} submitLabel="Make & add to basket" disabled={!grnId}
      description="Makes one unique code per accepted piece for items with per-piece barcodes on. Safe to run again: existing codes are reused."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<PieceGenerateResult>("/piece-barcodes/generate", { grn_id: grnId }, { idempotencyKey });
        onDone(r.data);
        return { message: `${r.data.grn_no ?? "Receipt"}: ${r.data.created} new, ${r.data.existing} already made — ${r.data.total} in basket` };
      }}>
      <Field label="Goods receipt" required>
        <RecordCombobox value={grnId ? String(grnId) : ""} onChange={(v) => { setGrnId(v ? Number(v) : null); setPicked(options.find((o) => o.value === v) ?? null); }} options={options}
          selectedOption={picked} onSearch={grns.search} onLoadMore={grns.loadMore} hasMore={grns.hasMore} total={grns.total}
          loading={grns.loading} placeholder="Choose a goods receipt…" emptyText="No accepted goods receipts found" />
      </Field>
      {detail.data && (
        <div className="rounded-md border bg-muted/30 p-3 text-xs">
          <p className="font-medium text-foreground">{detail.data.grn_no} · {detail.data.supplier_name} → {detail.data.location_name}</p>
          <p className="mt-1 text-muted-foreground">{detail.data.lines.map((l) => `${l.label} (${qty(l.qty_accepted, l.uom)})`).join(", ")}</p>
        </div>
      )}
    </FormDialog>
  );
}

function ManualPieceDialog({ onClose, onDone }: { onClose: () => void; onDone: (r: PieceGenerateResult) => void }) {
  const [variantId, setVariantId] = useState<string>("");
  const [loc, setLoc] = useState<number | null>(null);
  const [count, setCount] = useState("1");
  const [rate, setRate] = useState("");
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<PieceVariantOpt>(
    (q, page) => pickerPage<PieceVariantOpt>("/variants/search", { barcode_per_piece: 1, q }, page, "limit"), [],
  );
  const [picked, setPicked] = useState<PieceVariantOpt | null>(null);
  const options = rows.map((v) => ({ value: String(v.id), label: v.label, hint: v.variant_sku }));
  const n = Math.floor(Number(count) || 0);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Make codes for stock" confirmSubmit={{ title: "Make piece barcodes?", body: `${count} permanent piece barcode${n === 1 ? "" : "s"} will be made for the selected item and added to the print basket.`, confirmLabel: "Make & add to basket" }} size="sm" submitLabel="Make & add to basket"
      disabled={!variantId || !loc || n < 1 || n > 500}
      description="Only items marked 'A barcode for every piece' appear here."
      onSubmit={async ({ idempotencyKey }) => {
        const body: Record<string, unknown> = { variant_id: Number(variantId), location_id: loc, qty: n };
        if (rate !== "" && Number(rate) >= 0) body.sale_rate = Number(rate);
        const r = await api.post<PieceGenerateResult>("/piece-barcodes/generate", body, { idempotencyKey });
        onDone(r.data);
        return { message: `${r.data.created} piece barcode${r.data.created === 1 ? "" : "s"} made and added to basket` };
      }}>
      <Field label="Item & size" required>
        <RecordCombobox value={variantId} onChange={(v) => { setVariantId(v); setPicked(rows.find((r) => String(r.id) === v) ?? null); }} onSearch={search} options={options}
          selectedOption={picked ? { value: String(picked.id), label: picked.label, hint: picked.variant_sku } : null}
          loading={loading} onLoadMore={loadMore} hasMore={hasMore} total={total} placeholder="Choose an item…" emptyText="No items have 'A barcode for every piece' turned on" />
      </Field>
      <Field label="Location" required><LocationSelect value={loc} onChange={setLoc} types={["warehouse", "shop", "stall", "unit"]} mine /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="How many pieces" required><NumberStepper value={count} onChange={setCount} min={1} max={500} uom="pc" /></Field>
        <Field label="Tag price (optional)" hint="Leave empty for the normal price"><MoneyInput value={rate} onChange={setRate} /></Field>
      </div>
    </FormDialog>
  );
}
