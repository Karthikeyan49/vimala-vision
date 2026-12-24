import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Barcode, Boxes, Copy, Eye, FileText, FileUp, IndianRupee, PackageCheck, Pencil, Plus, Printer, School, Tag, Trash2 } from "lucide-react";
import * as XLSX from "xlsx";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PartyPicker, SchoolSelect } from "@/components/erp/Pickers";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { MoneyInput, NumberStepper, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { filesApi } from "@/lib/api/files";
import { formatDate, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { qty, UOM_LONG } from "@/lib/units";
import type { CountsSummary, ItemType } from "@/types/common";
import { ITEM_EXPORT } from "@/pages/catalog/itemExport";
import { VariantFormDialog } from "@/pages/catalog/VariantForm";
import { type DhobiMark, type IncentiveType, type Tier, type Wearer } from "@/pages/catalog/ItemForm";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { DetailTabs } from "@/components/DetailTabs";

const WEARER: Record<Wearer, string> = { boys: "Boys", girls: "Girls", unisex: "Boys and girls", men: "Men", women: "Women" };
import { versionOf } from "@/lib/editVersion";

interface ItemRow {
  id: number; sku: string; name: string; print_name?: string | null; short_name?: string | null;
  type_label?: string | null; item_group?: string | null; section_group?: string | null;
  item_type: ItemType; sourcing: "manufactured" | "purchased" | "both"; category: string; uom: "m" | "pc" | "set"; colour: string | null; section: string | null; floor: string | null; school_id: number | null; school_name: string | null;
  party_id: number | null; client_name: string | null; wearer: Wearer | null; class_range: string | null;
  base_rate: number | null; tax_rate: number | null; stock_tracked: boolean; customizable: boolean; barcode_per_piece?: boolean; needs_logo?: boolean; is_active: boolean; variant_count: number; brand?: string | null; manufacturer?: string | null; needs_labelling?: boolean; dhobi_stitch?: boolean; dhobi_mark?: DhobiMark; sizes: string | null; barcodes: string | null; on_hand: number;
  image_path?: string | null; image_file_id?: number | null;
  default_margin_pct?: number | null; sales_discount_pct?: number | null; lock_discount?: boolean | number | null; loyalty_discount_pct?: number | null;
  incentive_type?: IncentiveType | null; incentive_value?: number | null;
  updated_at?: string | null;
  fabric_composition?: string | null;
  wash_care?: string | null;
  season?: string | null;
  shrinkage_pct?: number | null;
  defect_notes?: string | null;
  manufacturer_name?: string | null;
}
export interface ItemDetail {
  item: ItemRow & { hsn_code: string | null; fabric_width: number | null; gsm: number | null; kit_fabric_variant_id: number | null; kit_metres: number | null; kit_fabric_label: string | null; has_movements: boolean; version: number };
  variants: { id: number; variant_sku: string; size: string | null; colour: string | null; model?: string | null; capacity?: string | null; tier: Tier | null; rate: number | null; size_rate?: number | null; size_price_rule_id?: number | null; barcode: string | null; is_active: boolean; on_hand: number; available: number; sort_order: number }[];
  stock: { location_id: number; location: string; type: string; variant_sku: string; size: string | null; on_hand: number; reserved: number; in_transit: number; available: number; preparation: number; quarantine: number; owned: number }[];
  barcodes?: { id: number; variant_sku: string; barcode: string; kind: string; pack_qty: number; supplier_name: string | null }[];
  suppliers?: { id: number; supplier_id: number; supplier_name: string; variant_sku: string; vendor_sku: string | null; lead_days: number | null; moq: number | null; purchase_uom: string | null; conversion_factor: number | null; last_rate: number | null }[];
  boms: { id: number; size: string | null; metres_per_pc: number; wastage_pct: number; version_no: number; status: string; fabric: string }[];
}

function ItemThumb({ fileId, alt, className }: { fileId?: number | null; alt: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!fileId) { setUrl(null); return; }
    filesApi.cachedUrl(fileId, "thumb").then((u) => { if (alive) setUrl(u); }).catch(() => { if (alive) setUrl(null); });
    return () => { alive = false; };
  }, [fileId]);
  if (!url) return null;
  return <img src={url} alt={alt} className={className} />;
}

const ITEM_TYPES = [
  { value: "fabric", label: "Fabrics", key: "fabric" },
  { value: "garment", label: "Uniforms", key: "garment" },
  { value: "cut_kit", label: "Cut kits", key: "cut_kit" },
  { value: "accessory", label: "Accessories", key: "accessory" },
  { value: "essential", label: "Hostel essentials", key: "essential" },
];

// eslint-disable-next-line react-refresh/only-export-components
export function toFormState(d: ItemDetail) {
  const it = d.item;
  const tiers: Partial<Record<Tier, string>> = {};
  const existing_tiers: Tier[] = [];
  for (const v of d.variants) {
    if (v.tier) {
      tiers[v.tier] = v.rate != null ? String(v.rate) : "";
      existing_tiers.push(v.tier);
    }
  }
  return {
    id: it.id,
    version: it.version,
    has_movements: it.has_movements,
    item_type: it.item_type,
    sourcing: it.sourcing,
    sku: it.sku,
    name: it.name,
    print_name: it.print_name ?? "",
    short_name: it.short_name ?? "",
    type_label: it.type_label ?? "",
    item_group: it.item_group ?? "",
    section_group: it.section_group ?? "",
    category: it.category,
    uom: it.uom,
    colour: it.colour ?? "",
    section: it.section ?? "",
    floor: it.floor ?? "",
    school_id: it.school_id,
    party_id: it.party_id, client_name: it.client_name, wearer: it.wearer, class_range: it.class_range ?? "",
    fabric_width: it.fabric_width != null ? String(it.fabric_width) : "",
    gsm: it.gsm != null ? String(it.gsm) : "",
    base_rate: it.base_rate != null ? String(it.base_rate) : "",
    tax_rate: it.tax_rate != null ? String(it.tax_rate) : "",
    hsn_code: it.hsn_code ?? "",
    default_margin_pct: it.default_margin_pct != null ? String(it.default_margin_pct) : "",
    sales_discount_pct: it.sales_discount_pct != null ? String(it.sales_discount_pct) : "",
    lock_discount: !!it.lock_discount,
    loyalty_discount_pct: it.loyalty_discount_pct != null ? String(it.loyalty_discount_pct) : "",
    incentive_type: it.incentive_type ?? "none",
    incentive_value: it.incentive_value != null ? String(it.incentive_value) : "",
    image_path: it.image_path ?? null,
    image_file_id: it.image_file_id ?? null,
    stock_tracked: it.stock_tracked,
    customizable: it.customizable,
    is_active: it.is_active,
    brand: it.brand ?? "", manufacturer: it.manufacturer ?? "", needs_labelling: !!it.needs_labelling, needs_logo: !!it.needs_logo, barcode_per_piece: !!it.barcode_per_piece,
    fabric_composition: it.fabric_composition ?? "", wash_care: it.wash_care ?? "", season: it.season ?? "",
    shrinkage_pct: it.shrinkage_pct?.toString() ?? "", defect_notes: it.defect_notes ?? "",
    dhobi_mark: it.dhobi_mark ?? (it.dhobi_stitch ? "stitch" : "none"),
    dhobi_stitch: (it.dhobi_mark && it.dhobi_mark !== "none") || !!it.dhobi_stitch,
    sizes: [],
    tiers,
    existing_tiers,
    kit_fabric_variant_id: it.kit_fabric_variant_id,
    kit_fabric_label: it.kit_fabric_label,
    kit_metres: it.kit_metres != null ? String(it.kit_metres) : "",
  };
}

/** MD-01 Items & Variants — one catalog for fabrics (metres), garments (pieces), cut-piece kits (sets) and hostel essentials (quality tiers). */
export default function Items() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const manage = can("masters.manage");
  const list = useServerList<ItemRow, CountsSummary & { sections?: string[]; floors?: string[]; type_labels?: string[]; item_groups?: string[]; section_groups?: string[]; colours?: string[] }>(listFetcher("/items"), {
    defaultSort: "updated", defaultDir: "desc", filterKeys: ["type", "sourcing", "school_id", "section", "floor", "type_label", "item_group", "section_group", "status", "location_id", "stock_type", "colour"], tabKeys: ["type", "status"],
  });
  const [importOpen, setImportOpen] = useState(false);
  const sectionOpts = (list.summary?.sections ?? []).map((s) => ({ value: s, label: s }));
  const floorOpts = (list.summary?.floors ?? []).map((f) => ({ value: f, label: f }));
  const typeLabelOpts = (list.summary?.type_labels ?? []).map((t) => ({ value: t, label: t }));
  const itemGroupOpts = (list.summary?.item_groups ?? []).map((g) => ({ value: g, label: g }));
  const sectionGroupOpts = (list.summary?.section_groups ?? []).map((sg) => ({ value: sg, label: sg }));
  useOpenRedirect((id) => `/inventory/items/${id}`);

  const columns: Column<ItemRow>[] = [
    {
      key: "name",
      label: "Item",
      sortKey: "name",
      render: (r) => (
        <div className="flex items-center gap-2.5" data-list-cell="">
          {r.image_file_id ? <ItemThumb fileId={r.image_file_id} alt={r.name} className="h-8 w-8 shrink-0 rounded border border-border object-cover" /> : null}
          <p>
            <strong>{r.name}</strong>
            <small>{[r.sku, r.short_name, r.category, r.dhobi_mark && r.dhobi_mark !== "none" ? `Dhobi: ${statusLabel(r.dhobi_mark)}` : ""].filter(Boolean).join(" · ")}</small>
          </p>
        </div>
      ),
    },
    { key: "type", label: "Type", sortKey: "type", render: (r) => <><StatusBadge value={r.item_type} /><small className="block text-muted-foreground">{statusLabel(r.sourcing)}</small></> },
    { key: "school", label: "For", render: (r) => <span>{r.school_name ?? r.client_name ?? "General"}{(r.wearer || r.class_range) && <small className="block text-muted-foreground">{[r.wearer && WEARER[r.wearer], r.class_range && `Classes ${r.class_range}`].filter(Boolean).join(" · ")}</small>}</span> },
    { key: "sizes", label: "Sizes", render: (r) => <>{r.sizes || "—"}{r.colour && r.colour !== r.sizes && <small className="block text-muted-foreground">{r.colour}</small>}</> },
    { key: "tax", label: "Rate / GST", align: "right", render: (r) => <>{r.base_rate != null ? inr(r.base_rate) : "—"}{r.tax_rate != null && <small className="block text-muted-foreground">{r.tax_rate}% GST</small>}</> },
    { key: "stock", label: "On hand", align: "right", render: (r) => qty(r.on_hand, r.uom) },
    { key: "active", label: "Status", render: (r) => <><StatusBadge value={r.is_active ? "active" : "inactive"} />{r.updated_at && <small className="block text-muted-foreground">{formatDate(r.updated_at)}</small>}</> },
  ];

  return (
    <Screen code="MD-01" title="Items & Variants" description="Everything you buy, make and sell: fabric, uniforms, cut kits and hostel items."
      actions={<>
        <ListExport spec={ITEM_EXPORT} list={list} />
        {can("labels.print") && <Button variant="outline" onClick={() => navigate("/inventory/labels")}><Printer className="h-4 w-4" /> Barcode labels</Button>}
        {manage && <Button variant="outline" onClick={() => setImportOpen(true)}><FileUp className="h-4 w-4" /> Import</Button>}
        {manage && <Button onClick={() => navigate("/inventory/items/new", list.filters.type ? { state: { item_type: list.filters.type as ItemType } } : undefined)}><Plus className="h-4 w-4" /> New item</Button>}
      </>}>
      <div>
        <ListTabs ariaLabel="Item status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[{ value: "", label: "All items" }, { value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Name, SKU, style or barcode…" rowHref={(r) => `/inventory/items/${r.id}`} rowLabel={(r) => r.name} itemLabel="items"
          mainFilter={<NativeSelect aria-label="Item type" value={list.filters.type} onChange={(v) => list.setFilter("type", v)} placeholder="All types" options={ITEM_TYPES} />}
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/inventory/items/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
            {manage && <DropdownMenuItem onSelect={() => navigate(`/inventory/items/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
            {manage && <DropdownMenuItem onSelect={() => navigate(`/inventory/items/new?from=${r.id}`)}><Copy className="h-4 w-4" /> Copy</DropdownMenuItem>}
          </>}
          moreFilters={<>
            <NativeSelect value={list.filters.sourcing} onChange={(v) => list.setFilter("sourcing", v)} placeholder="Made & purchased"
              options={[{ value: "manufactured", label: "Manufactured" }, { value: "purchased", label: "Purchased" }, { value: "both", label: "Both" }]} className="w-fit min-w-[11rem] max-w-full" />
            <div className="w-fit min-w-[12rem] max-w-full"><SchoolSelect value={Number(list.filters.school_id) || null} onChange={(v) => list.setFilter("school_id", v ? String(v) : "")} placeholder="Any school" create={false} /></div>
            <div className="w-fit min-w-[12rem] max-w-full"><LocationSelect value={Number(list.filters.location_id) || null} onChange={(v) => list.setFilter("location_id", v ? String(v) : "")} placeholder="All locations" create={false} mine types={["warehouse", "shop", "stall", "unit", "school", "samples"]} /></div>
            <NativeSelect value={list.filters.stock_type} onChange={(v) => list.setFilter("stock_type", v)} placeholder="Any stock" options={[
              { value: "available", label: "Available" }, { value: "owned", label: "Owned stock" },
              { value: "preparation", label: "To label" }, { value: "quarantine", label: "Quarantine" },
            ]} />
            {!!sectionOpts.length && <NativeSelect value={list.filters.section} onChange={(v) => list.setFilter("section", v)} placeholder="All sections" options={sectionOpts} className="w-fit min-w-[10rem] max-w-full" />}
            {!!floorOpts.length && <NativeSelect value={list.filters.floor} onChange={(v) => list.setFilter("floor", v)} placeholder="All floors" options={floorOpts} className="w-fit min-w-[9.5rem] max-w-full" />}
            {!!typeLabelOpts.length && <NativeSelect value={list.filters.type_label} onChange={(v) => list.setFilter("type_label", v)} placeholder="All types" options={typeLabelOpts} className="w-fit min-w-[9.5rem] max-w-full" />}
            {!!itemGroupOpts.length && <NativeSelect value={list.filters.item_group} onChange={(v) => list.setFilter("item_group", v)} placeholder="All groups" options={itemGroupOpts} className="w-fit min-w-[9.5rem] max-w-full" />}
            {!!sectionGroupOpts.length && <NativeSelect value={list.filters.section_group} onChange={(v) => list.setFilter("section_group", v)} placeholder="All section groups" options={sectionGroupOpts} className="w-fit min-w-[10rem] max-w-full" />}
            <NativeSelect aria-label="Colour" value={list.filters.colour} onChange={(v) => list.setFilter("colour", v)} placeholder="All colours" options={(list.summary?.colours ?? []).map((value) => ({ value, label: value }))} />
          </>} />
      </div>


      {importOpen && <ImportDialog open onOpenChange={setImportOpen} onDone={list.reload} />}
    </Screen>
  );
}

export function ItemDrawer({ id, onClose, manage, onChanged, onEdit }: { id: number | null; onClose: () => void; manage: boolean; onChanged: () => void; onEdit: (d: ItemDetail) => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [tab, setTab] = useState("variants");
  const { data, loading, error, reload } = useRecord<ItemDetail>("/items", id);
  const [variantOpen, setVariantOpen] = useState(false);
  const [barcodeFor, setBarcodeFor] = useState<{ id: number; barcode: string; size: string | null; colour: string | null; model?: string | null; capacity?: string | null; tier: Tier | null; rate: string; sort_order: string; is_active: boolean; version?: number } | null>(null);
  const [addAltCode, setAddAltCode] = useState(false);
  const [altVariantId, setAltVariantId] = useState("");
  const [altBarcode, setAltBarcode] = useState("");
  const [altSupplier, setAltSupplier] = useState<{ id: number; name: string } | null>(null);
  const [altPackQty, setAltPackQty] = useState("1");
  const canManageBarcodes = can(["masters.manage", "labels.print"]);
  const it = data?.item;

  const removeAltBarcode = async (bc: { id: number; barcode: string; variant_sku: string }) => {
    if (!(await confirmAction({ title: "Remove barcode?", body: `Remove ${bc.barcode} from ${bc.variant_sku}?`, confirmLabel: "Remove", destructive: true }))) return;
    try {
      await api.delete(`/variant-barcodes/${bc.id}`);
      toast.success("Barcode removed");
      void reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const existingTiers = new Set((data?.variants ?? []).map((x) => x.tier).filter(Boolean));
  const missingBarcodes = it && it.item_type !== "fabric" ? (data?.variants ?? []).filter((x) => x.is_active && !x.barcode).length : 0;

  const giveBarcodes = async () => {
    if (!it) return;
    try {
      const r = await api.post<{ count: number }>("/labels/assign-barcodes", { item_id: it.id });
      toast.success(r.message ?? `${r.data.count} barcode${r.data.count === 1 ? "" : "s"} assigned`);
      void reload();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide
      title={it ? it.name : "Item"} badge={it && <><StatusBadge value={it.is_active ? "active" : "inactive"} /><StatusBadge value={it.item_type} /></>}
      subtitle={it && <span className="font-mono">{it.sku}</span>}
      icon={Boxes}
      eyebrow={it && statusLabel(it.sourcing)}
      facts={it ? [
        { icon: School, label: "For", value: it.school_name ?? it.client_name ?? "General" },
        { icon: Tag, label: "Category", value: it.category },
        ...(it.hsn_code ? [{ icon: FileText, label: "HSN", value: it.hsn_code }] : []),
      ] : undefined}
      figures={it && data ? [
        { label: it.item_type === "essential" ? "Quality tiers" : "Sizes and colours", value: qty(data.variants.length), sub: `${data.variants.filter((v) => v.is_active).length} active`, icon: Tag },
        { label: "On hand", value: qty(data.variants.reduce((sum, v) => sum + Number(v.on_hand), 0), it.uom), sub: "in all locations", icon: Boxes },
        { label: "Available", value: qty(data.variants.reduce((sum, v) => sum + Number(v.available), 0), it.uom), sub: "free to sell or use", icon: PackageCheck },
        { label: "Base rate", value: it.base_rate != null ? inr(it.base_rate) : "—", sub: it.tax_rate != null ? `${it.tax_rate}% GST` : "GST not set", icon: IndianRupee },
      ] : undefined}
      next={it && can("labels.print") && missingBarcodes > 0 && <NextStepBanner
        step={{ title: `${missingBarcodes} ${missingBarcodes === 1 ? "size has" : "sizes have"} no barcode`, detail: "A barcode is needed before labels are printed or the item is scanned at the counter.", action: "barcodes" }}
        action={<Button size="sm" onClick={giveBarcodes}><Barcode className="h-4 w-4" /> Give {missingBarcodes} barcode{missingBarcodes === 1 ? "" : "s"}</Button>} />}
      side={it && <>
        <Facts title="Details" cols={2} items={[
          ["Unit", UOM_LONG[it.uom] ?? it.uom], ["Colour", it.colour], ["Group", it.item_group], ["Brand", it.brand],
          ["Shelf place", [it.section, it.floor].filter(Boolean).join(" · ")], ["Last updated", it.updated_at ? formatDate(it.updated_at) : null],
        ]} />
        {(it.wash_care || it.defect_notes) && <Facts title="Notes" cols={2} items={([["Wash care", it.wash_care], ["Defect notes", it.defect_notes]] as [string, string | null | undefined][]).filter(([, v]) => v)} />}
      </>}
      actions={<>
{it && <>{can("labels.print") && it.item_type !== "fabric" && (<Button size="sm" variant="outline" onClick={() => navigate(
  it.item_type === "essential"
    ? "/inventory/labels?tab=print&mode=counter"
    : it.barcode_per_piece
      ? `/inventory/labels?tab=print&mode=pieces&q=${encodeURIComponent(it.sku)}`
      : `/inventory/labels?tab=print&mode=garments&item_id=${it.id}`,
)}><Printer className="h-4 w-4" /> Labels</Button>)}</>}
{it && manage && <RowActionsMenu ariaLabel="Record actions">{it && <>{manage && <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => navigate(`/inventory/items/new?from=${it.id}`)}><Copy className="h-4 w-4" /> Copy</Button></DropdownMenuItem>}
{manage && <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => data && onEdit(data)}><Pencil className="h-4 w-4" /> Edit</Button></DropdownMenuItem>}
{manage && (it.item_type !== "essential" || existingTiers.size < 3) && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setVariantOpen(true)}><Plus className="h-4 w-4" /> Add {it.item_type === "essential" ? "tier" : "variant"}</Button></DropdownMenuItem>)}</>}</RowActionsMenu>}
</>}>
      {it && data && <>

        <DetailTabs value={tab} onValueChange={setTab} tabs={[{ value: "profile", label: "Profile" }, { value: "variants", label: "Variants", count: data.variants.length }, { value: "stock", label: "Stock by location" }, { value: "barcodes", label: "Barcodes", count: data.barcodes?.length ?? 0 }, ...(can("purchase.view") ? [{ value: "suppliers", label: "Suppliers", count: data.suppliers?.length ?? 0 }] : []), ...(it.item_type !== "fabric" && it.item_type !== "essential" ? [{ value: "bom", label: "BOM" }] : [])]} />
        {tab === "profile" && <>
        {it.image_file_id ? (
          <div className="mb-4">
            <ItemThumb fileId={it.image_file_id} alt={it.name} className="max-h-40 rounded-lg border border-border bg-muted/20 object-contain" />
          </div>
        ) : null}
        <Facts items={[
          ["Print name", it.print_name || "—"],
          ["Short name", it.short_name || "—"],
          ["Type label", it.type_label || "—"],
          ["Section group", it.section_group || "—"],
          ["Manufacturer", it.manufacturer_name ?? it.manufacturer],
          ["Needs our label", it.needs_labelling ? "Yes" : "No"],
          ...(it.item_type === "garment" ? [["Logo before sale", it.needs_logo ? "Yes" : "No"] as [string, string]] : []),
          ["Fabric composition / blend", it.fabric_composition],
          ["Season", it.season],
          ["Shrinkage", it.shrinkage_pct != null ? `${it.shrinkage_pct}%` : "—"],
          ["Per-piece barcode", it.barcode_per_piece ? "Yes — unique code per piece" : "No"],
          ["Worn by", it.wearer ? WEARER[it.wearer] : "—"], ["Classes", it.class_range ?? "—"],
          ["Default margin %", it.default_margin_pct != null ? `${it.default_margin_pct}%` : "—"],
          ["Counter discount", it.lock_discount ? "Locked (0% at counter)" : (it.sales_discount_pct != null && Number(it.sales_discount_pct) > 0 ? `${it.sales_discount_pct}%` : "—")],
          ["Loyalty discount", it.loyalty_discount_pct != null && Number(it.loyalty_discount_pct) > 0 ? `${it.loyalty_discount_pct}%` : "—"],
          ["Salesman incentive", it.incentive_type === "pct" ? `${it.incentive_value ?? 0}%` : it.incentive_type === "per_piece" ? `${inr(it.incentive_value ?? 0)} / pc` : "None"],
          ...(it.item_type === "fabric" ? [["Width / GSM", `${it.fabric_width ?? "—"} in · ${it.gsm ?? "—"}`] as [string, string]] : []),
          ...(it.item_type === "cut_kit" ? [["Fabric per set", `${qty(it.kit_metres, "m")} of ${it.kit_fabric_label ?? "—"}`] as [string, string]] : []),
          ["Dhobi marking", it.dhobi_mark && it.dhobi_mark !== "none" ? statusLabel(it.dhobi_mark) : "None"],
          ["Stock tracked", it.stock_tracked ? "Yes" : "No — fabric deducted at sale"],
        ]} />
        </>}
        {tab === "variants" && <DrawerSection title={`Variants (${data.variants.length})`}>
          <MiniTable rows={data.variants} columns={[
            { label: "Variant SKU", render: (r) => <span className="font-mono text-xs">{r.variant_sku}</span> },
            { label: it.item_type === "essential" ? "Quality tier" : "Size / colour", render: (r) => r.tier ? <StatusBadge value={r.tier} /> : ([r.size, r.colour, r.model, r.capacity].filter(Boolean).join(" · ") || "—") },
            { label: "Selling price", align: "right", render: (r) => <>
              {r.rate != null ? inr(r.rate) : "—"}
              {r.size_price_rule_id && can("prices.manage") && <Link className="block text-xs text-primary hover:underline" to={`/sales/prices/${r.size_price_rule_id}/edit`}>Edit size price</Link>}
            </> },
            { label: "Barcode", render: (r) => manage ? <Button type="button" size="sm" variant="outline" title="Edit variant" className="h-7 px-2 font-mono text-xs" onClick={() => setBarcodeFor({ id: r.id, barcode: r.barcode ?? "", size: r.size, colour: r.colour, model: r.model, capacity: r.capacity, tier: r.tier, rate: r.rate != null ? String(r.rate) : "", sort_order: String(r.sort_order ?? 0), is_active: r.is_active, version: versionOf(r) })}>{r.barcode || "Set barcode"}</Button> : <span className="font-mono text-xs">{r.barcode || "—"}</span> },
            { label: "On hand", align: "right", render: (r) => qty(r.on_hand, it.uom) },
            { label: "Available", align: "right", render: (r) => qty(r.available, it.uom) },
            { label: "Status", render: (r) => <StatusBadge value={r.is_active ? "active" : "inactive"} /> },
          ]} />
        </DrawerSection>
        }
        {tab === "stock" && <DrawerSection title="Stock by location">
          <MiniTable rows={data.stock} empty="No stock anywhere yet" columns={[
            { label: "Location", render: (r) => <Link to={`/inventory/locations/${r.location_id}`} className="text-primary hover:underline">{r.location}</Link> }, { label: "Variant", render: (r) => r.size || r.variant_sku },
            { label: "On hand", align: "right", render: (r) => qty(r.on_hand, it.uom) }, { label: "Reserved", align: "right", render: (r) => qty(r.reserved, it.uom) },
            { label: "In transit", align: "right", render: (r) => qty(r.in_transit, it.uom) },
            { label: "Available", align: "right", render: (r) => qty(r.available, it.uom) },
            { label: "To label", align: "right", render: (r) => qty(r.preparation, it.uom) },
            { label: "Quarantine", align: "right", render: (r) => qty(r.quarantine, it.uom) },
            { label: "Owned stock", align: "right", render: (r) => qty(r.owned, it.uom) },
          ]} />
        </DrawerSection>
        }
        {tab === "barcodes" && <DrawerSection title="Supplier & additional barcodes" action={canManageBarcodes && data.variants.length > 0 ? (
          <Button size="sm" variant="outline" onClick={() => { setAltVariantId(String(data.variants[0]?.id ?? "")); setAltBarcode(""); setAltSupplier(null); setAltPackQty("1"); setAddAltCode(true); }}>
            <Plus className="h-4 w-4" /> Add barcode
          </Button>
        ) : undefined}>
          <MiniTable rows={data.barcodes ?? []} empty="No supplier or pack barcodes on this item yet." columns={[
            { label: "SKU", render: (r) => <span className="font-mono text-xs">{r.variant_sku}</span> },
            { label: "Barcode", render: (r) => <span className="font-mono text-xs">{r.barcode}</span> },
            { label: "Type", render: (r) => statusLabel(r.kind) },
            { label: "Supplier", render: (r) => r.supplier_name ?? "—" },
            { label: "Units per scan", align: "right", render: (r) => qty(r.pack_qty, it.uom) },
            ...(canManageBarcodes ? [{ label: "", align: "right" as const, render: (r: NonNullable<ItemDetail["barcodes"]>[number]) => (
              <Button size="icon" variant="destructiveOutline" className="h-7 w-7" aria-label={`Remove ${r.barcode}`} onClick={() => void removeAltBarcode(r)}><Trash2 className="h-3.5 w-3.5" /></Button>
            ) }] : []),
          ]} />
        </DrawerSection>}
        {tab === "suppliers" && can("purchase.view") && <DrawerSection title="Suppliers">
          <MiniTable rows={data.suppliers ?? []} empty="No suppliers linked to these variants." columns={[
            { label: "Supplier", render: (r) => <Link to={`/purchase/vendors/${r.supplier_id}`} className="text-primary hover:underline">{r.supplier_name}</Link> },
            { label: "SKU / supplier's code", render: (r) => [r.variant_sku, r.vendor_sku].filter(Boolean).join(" · ") },
            { label: "Purchase unit", render: (r) => r.purchase_uom && r.conversion_factor ? `1 ${r.purchase_uom} = ${qty(r.conversion_factor, it.uom)}` : it.uom },
            { label: "Minimum order", align: "right", render: (r) => r.moq == null ? "—" : qty(r.moq, r.purchase_uom ?? it.uom) },
            { label: "Lead time", align: "right", render: (r) => r.lead_days == null ? "—" : `${r.lead_days} days` },
            { label: "Last ordered rate", align: "right", render: (r) => r.last_rate == null ? "—" : inr(r.last_rate) },
          ]} />
        </DrawerSection>}
        {tab === "bom" && it.item_type !== "fabric" && it.item_type !== "essential" && <DrawerSection title="BOM (fabric per piece)">
          <MiniTable rows={data.boms} empty="No BOM — define one in BOM & Consumption (PR-01)" columns={[
            { label: "Size", render: (r) => r.size ?? "All" }, { label: "Fabric", render: (r) => r.fabric }, { label: "m / pc", align: "right", render: (r) => r.metres_per_pc },
            { label: "Waste %", align: "right", render: (r) => r.wastage_pct }, { label: "Version", render: (r) => `v${r.version_no}` }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
          ]} />
        </DrawerSection>}
        <Checks items={["Two items cannot have the same SKU or barcode.", "The unit cannot change once stock has moved.", "A hostel item has one price for each quality (Basic, Standard, Premium)."]} />
      </>}
      {variantOpen && it && (
        <VariantFormDialog item={it} colour={it.colour ?? ""} existingTiers={[...existingTiers] as Tier[]} onClose={() => setVariantOpen(false)} onDone={() => { void reload(); onChanged(); }} />
      )}
      {barcodeFor && (
        <FormDialog open onOpenChange={(o) => !o && setBarcodeFor(null)} title="Edit variant" size="sm"
          onSubmit={async () => {
            const r = await api.put(`/variants/${barcodeFor.id}`, {
              barcode: barcodeFor.barcode || null,
              size: barcodeFor.size,
              colour: barcodeFor.colour,
              ...(barcodeFor.tier ? {} : { model: barcodeFor.model || null, capacity: barcodeFor.capacity || null }),
              sort_order: barcodeFor.sort_order || null,
              is_active: barcodeFor.is_active,
              rate: barcodeFor.tier && barcodeFor.rate !== "" ? barcodeFor.rate : undefined,
              version: barcodeFor.version,
            });
            void reload();
            onChanged();
            return r;
          }}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Barcode" hint="Scan or type; must be unique"><Input className="max-w-xs" autoFocus value={barcodeFor.barcode} onChange={(e) => setBarcodeFor({ ...barcodeFor, barcode: e.target.value })} /></Field>
            {barcodeFor.tier && <Field label="Selling rate"><MoneyInput value={barcodeFor.rate} onChange={(rate) => setBarcodeFor({ ...barcodeFor, rate })} /></Field>}
            {!barcodeFor.tier && <Field label="Size"><Input className="max-w-[10rem]" value={barcodeFor.size ?? ""} onChange={(e) => setBarcodeFor({ ...barcodeFor, size: e.target.value })} /></Field>}
            <Field label="Colour"><Input value={barcodeFor.colour ?? ""} onChange={(e) => setBarcodeFor({ ...barcodeFor, colour: e.target.value })} /></Field>
            {!barcodeFor.tier && <Field label="Model"><Input value={barcodeFor.model ?? ""} onChange={(e) => setBarcodeFor({ ...barcodeFor, model: e.target.value })} /></Field>}
            {!barcodeFor.tier && <Field label="Capacity"><Input className="max-w-[10rem]" value={barcodeFor.capacity ?? ""} onChange={(e) => setBarcodeFor({ ...barcodeFor, capacity: e.target.value })} /></Field>}
            <Field label="Sort order"><NumberStepper allowNegative value={barcodeFor.sort_order} onChange={(sort_order) => setBarcodeFor({ ...barcodeFor, sort_order })} /></Field>
          </div>
          <SwitchRow label="Variant active" checked={barcodeFor.is_active} onChange={(x) => setBarcodeFor({ ...barcodeFor, is_active: x })} />
        </FormDialog>
      )}
      {addAltCode && it && data && (
        <FormDialog
          open
          onOpenChange={(o) => !o && setAddAltCode(false)}
          title={`Add supplier / pack barcode — ${it.name}`}
          size="sm"
          submitLabel="Add barcode"
          disabled={!altVariantId || !altBarcode.trim()}
          onSubmit={async ({ idempotencyKey }) => {
            const r = await api.post(
              "/variant-barcodes",
              {
                variant_id: Number(altVariantId),
                barcode: altBarcode.trim(),
                kind: "supplier",
                supplier_id: altSupplier?.id ?? null,
                pack_qty: Number(altPackQty) || 1,
              },
              { idempotencyKey },
            );
            setAddAltCode(false);
            void reload();
            return r;
          }}
        >
          <Field label="Size / variant" required>
            <NativeSelect
              value={altVariantId}
              onChange={setAltVariantId}
              options={data.variants.map((vr) => ({
                value: String(vr.id),
                label: [vr.size ? `Size ${vr.size}` : null, vr.tier, vr.colour, vr.variant_sku].filter(Boolean).join(" · "),
              }))}
            />
          </Field>
          <Field label="Barcode" required hint="Scan it from the supplier's label">
            <Input autoFocus value={altBarcode} onChange={(e) => setAltBarcode(e.target.value)} className="max-w-xs font-mono" />
          </Field>
          <Field label="Supplier">
            <PartyPicker role="supplier" value={altSupplier?.id} selectedLabel={altSupplier?.name} onChange={(p) => setAltSupplier(p ? { id: p.id, name: p.name } : null)} />
          </Field>
          <Field label="Units per scan" hint="More than 1 for a pack sold as a pack">
            <NumberStepper value={altPackQty} onChange={setAltPackQty} min={1} uom={it.uom} />
          </Field>
        </FormDialog>
      )}
    </RecordDrawer>
  );
}

/** Import → CSV / Excel validation: every row is checked first; nothing is created unless all are valid. */
function ImportDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [result, setResult] = useState<{ valid: number; errors: { row: number; message: string }[] } | null>(null);
  const [text, setText] = useState("");
  const parse = (wb: XLSX.WorkBook) => {
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" }).map((r) => Object.fromEntries(Object.entries(r).map(([k, val]) => [k.trim().toLowerCase(), val])));
    setRows(data);
    setResult(null);
  };
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title="Import items" size="lg" submitLabel={result && !result.errors.length ? `Import ${result.valid} items` : "Check rows"}
      description="Columns: sku, name, print_name, short_name, item_type (fabric / garment / cut_kit / accessory / essential), sourcing (manufactured / purchased / both), category, type_label, item_group, section_group, uom (m / pc / set), colour, section, floor, base_rate, tax_rate, hsn_code, default_margin_pct, sales_discount_pct, lock_discount (0/1), loyalty_discount_pct, incentive_type (none/pct/per_piece), incentive_value, barcode_per_piece (0/1), sizes (S|M|L), tiers (basic=450|standard=600|premium=800)."
      onSubmit={async () => {
        if (!rows.length) throw new Error("Choose a file or paste CSV rows first");
        const dry = !(result && !result.errors.length);
        const r = await api.post<{ valid: number; errors: { row: number; message: string }[]; imported: number }>("/items/import", { rows, dry_run: dry });
        setResult(r.data);
        if (dry) {
          if (r.data.errors.length) toast.error(`${r.data.errors.length} rows need fixing`);
          else toast.success(`All ${r.data.valid} rows are valid — press Import`);
          return { keepOpen: true };
        }
        onDone();
        return r;
      }}>
      <Field label="File (CSV or Excel)"><Input type="file" accept=".csv,.xlsx,.xls" onChange={async (e) => { const f = e.target.files?.[0]; if (f) parse(XLSX.read(await f.arrayBuffer())); }} /></Field>
      <Field label="…or paste CSV" hint="With a header row"><Textarea rows={4} placeholder={"sku,name,item_type,uom\nSH-WHT-32,White shirt,garment,pc"} value={text} onChange={(e) => { setText(e.target.value); if (e.target.value.trim()) parse(XLSX.read(e.target.value, { type: "string" })); }} /></Field>
      <p className="text-sm text-muted-foreground"><Boxes className="mr-1 inline h-4 w-4" />{rows.length} rows read{result ? ` · ${result.valid} valid` : ""}</p>
      {!!result?.errors.length && (
        <ul className="max-h-40 overflow-y-auto rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          {result.errors.map((e) => <li key={e.row}><Tag className="mr-1 inline h-3 w-3" />Row {e.row}: {e.message}</li>)}
        </ul>
      )}
    </FormDialog>
  );
}
