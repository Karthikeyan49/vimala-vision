import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Archive, Calculator, History, Pencil, Plus, Ruler, Scissors, Shirt, SlidersHorizontal, Trash2 } from "lucide-react";
import { ProductionPanel } from "./ProductionPanel";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ItemPicker, LocationSelect, SchoolSelect, VariantPicker } from "@/components/erp/Pickers";
import { PatternPicker } from "@/pages/jobwork/PatternPicker";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { CodeInput, DateInput, FieldGroup, NumberStepper, PercentInput, SegmentedControl, SizeQtyGrid, SuggestSelect, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { newIdempotencyKey } from "@/lib/api/client";
import type { Standard } from "@/pages/cutting/types";
import { EXPORTS } from "@/lib/exportColumns";
import { formatDate, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { versionOf } from "@/lib/editVersion";

export interface BomRow {
  id: number; bom_type: string; output_item_id: number; output_name: string; output_sku: string; size: string | null; size_group?: string | null;
  school_id: number | null; school_name: string | null; input_variant_id: number; fabric_sku: string; fabric_name: string;
  metres_per_pc: number; wastage_pct: number; wastage_included?: boolean; other_materials: string | null; version_no: number; effective_from: string; status: string;
  created_by_name: string | null; pattern_id?: number | null; pattern_code: string | null; pattern_name: string | null;
  component_no?: number; component?: string | null; slabs: { min_qty: number; metres_per_pc: number }[];
}

interface StandardPatternOption { id: number; code: string; name: string; school_id: number | null; fabric_variant_id: number | null }
interface ExtendedStandard extends Omit<Standard, "sizes" | "components"> {
  patterns?: StandardPatternOption[];
  sizes: (Standard["sizes"][number] & { size_group?: string | null; wastage_included?: boolean; in_pattern?: boolean })[];
  components: (Omit<Standard["components"][number], "sizes"> & {
    sizes: (Standard["components"][number]["sizes"][number] & { wastage_pct?: number; wastage_included?: boolean; size_group?: string | null })[];
  })[];
}

export interface TrimBomRow {
  id: number;
  output_item_id: number;
  output_name: string;
  output_sku: string;
  school_id?: number | null;
  school_name?: string | null;
  pattern_id?: number | null;
  pattern_code?: string | null;
  pattern_name?: string | null;
  size: string | null;
  trim_variant_id: number;
  trim_name: string;
  trim_sku: string;
  trim_uom: string;
  qty_per_piece: number;
  notes: string | null;
  is_active: boolean;
  warehouse_stock: number;
}

/**
 * PR-01 Cutting Standards — fabric per piece by school, pattern and size, with quantity slabs;
 * versioned, plus Trims BOM per garment/size.
 */
export default function Boms({ embedded = false }: { embedded?: boolean }) {
  const { can } = useAuth();
  const manage = can(["production.manage", "cutting.manage"]);
  const navigate = useNavigate();

  const [params] = useSearchParams();
  // The trim page (/production/bom/trims/…) comes back to the Trims tab.
  const [viewTab, setViewTab] = useState<string>(params.get("tab") === "trims" ? "trims" : "uniform");
  const list = useServerList<BomRow, CountsSummary>(listFetcher("/boms"), { defaultSort: "style", filterKeys: ["type", "status", "school_id"], defaultFilters: { type: "uniform", status: "active" }, tabKeys: ["type", "status"] });
  const trimsList = useServerList<TrimBomRow, CountsSummary>(listFetcher("/bom-trims"), { defaultSort: "garment", filterKeys: ["output_item_id", "school_id", "pattern_id", "status"], defaultFilters: { status: "active" } });
  const trimSearchParams = new URLSearchParams();
  if (trimsList.filters.output_item_id) trimSearchParams.set("output_item_id", trimsList.filters.output_item_id);
  if (trimsList.filters.school_id) trimSearchParams.set("school_id", trimsList.filters.school_id);
  if (trimsList.filters.pattern_id) trimSearchParams.set("pattern_id", trimsList.filters.pattern_id);
  const addTrimTo = trimSearchParams.toString() ? `/production/bom/trims/new?${trimSearchParams.toString()}` : "/production/bom/trims/new";
  const [estimate, setEstimate] = useState(false);
  const [historyBomId, setHistoryBomId] = useState<number | null>(null);

  const counts = list.summary?.counts ?? {};
  const trimCounts = trimsList.summary?.counts ?? {};
  const tab = viewTab === "trims" ? "trims" : list.filters.status === "all" ? "versions" : list.filters.type || "uniform";

  const columns: Column<BomRow>[] = [
    { key: "style", label: "Garment", sortKey: "style", render: (r) => <div data-list-cell=""><p><strong>{r.output_name}</strong><small>{r.output_sku}</small></p></div> },
    { key: "school", label: "School", render: (r) => <>{r.school_name ?? "Every school"}<Under>{r.pattern_name ?? r.pattern_code}</Under></> },
    { key: "size", label: "Size", sortKey: "size", render: (r) => r.size ?? (r.size_group ? `Group ${r.size_group}` : "All sizes") },
    { key: "fabric", label: "Fabric", render: (r) => <>{r.fabric_name}<Under>{r.fabric_sku}</Under></> },
    { key: "mpc", label: perUnitLabel(list.filters.type), align: "right", render: (r) => <><strong>{qty(r.metres_per_pc, "m")}</strong>{r.wastage_pct > 0 && <Under>{r.wastage_included ? `with ${r.wastage_pct}% waste` : `+ ${r.wastage_pct}% waste`}</Under>}</> },
    { key: "slabs", minor: true, label: "Big batches", render: (r) => r.slabs?.length ? <span className="text-xs tabular-nums">{r.slabs.map((x) => `from ${x.min_qty}: ${x.metres_per_pc} m`).join(" · ")}</span> : <span className="text-muted-foreground">—</span> },
    { key: "status", label: "Version", sortKey: "version", render: (r) => <><StatusBadge value={r.status} /><Under>v{r.version_no} from {formatDate(r.effective_from)}</Under></> },
  ];

  const trimColumns: Column<TrimBomRow>[] = [
    { key: "garment", label: "Garment", sortKey: "garment", render: (r) => <div data-list-cell=""><p><strong>{r.output_name}</strong><small>{r.output_sku}</small></p></div> },
    { key: "scope", label: "School", render: (r) => <>{r.school_name ?? "Every school"}<Under>{r.pattern_name ?? r.pattern_code ?? "all patterns"}</Under></> },
    { key: "size", label: "Size", sortKey: "size", render: (r) => r.size ?? "All sizes" },
    { key: "trim", label: "Trim", sortKey: "trim", render: (r) => <>{r.trim_name}<Under>{r.trim_sku}</Under></> },
    { key: "qty", label: "Per piece", sortKey: "qty", align: "right", render: (r) => <strong>{qty(r.qty_per_piece, r.trim_uom)}</strong> },
    { key: "stock", label: "In warehouse", align: "right", render: (r) => qty(r.warehouse_stock, r.trim_uom) },
    { key: "status", label: "Status", render: (r) => <><StatusBadge value={r.is_active ? "active" : "inactive"} /><Under>{r.notes}</Under></> },
  ];

  return (
    <ProductionPanel embedded={embedded} code="PR-01" title="Cutting Standards" description="Fabric per piece by school, pattern and size, with less per piece in big batches; plus buttons, thread, labels and trims per garment."
      actions={<>
        {manage && (tab === "trims"
          ? <Button onClick={() => navigate(addTrimTo)}><Plus className="h-4 w-4" /> Add trim</Button>
          : <Button onClick={() => navigate("/production/bom/standard")}><Ruler className="h-4 w-4" /> Set a standard</Button>)}
        <Button variant="outline" onClick={() => setEstimate(true)}><Calculator className="h-4 w-4" /> Estimate fabric</Button>
        {manage && tab !== "trims" && <Button variant="outline" onClick={() => navigate("/production/bom/new", { state: { bom_type: list.filters.type === "cut_kit" ? "cut_kit" : "uniform" } })}><Plus className="h-4 w-4" /> One size</Button>}
        <ListExport spec={EXPORTS.boms} list={list} />
      </>}>
      <div>
        <ListTabs ariaLabel="Cutting standards" value={tab} onValueChange={(v) => {
          setViewTab(v);
          // Both lists read ?status=, so the Trims tab goes back to active lines after Versions (status=all).
          if (v !== "trims") list.setFilters(v === "versions" ? { type: "all", status: "all" } : { type: v, status: "active" });
          else list.setFilters({ status: "active" });
        }}
          tabs={[
            { value: "uniform", label: "Uniforms", count: counts.uniform },
            { value: "cut_kit", label: "Cut pieces", count: counts.cut_kit },
            { value: "trims", label: "Trims", count: trimCounts.active },
            { value: "versions", label: "Versions", count: counts.versions },
          ]} />
        {tab === "trims" ? (
          <ListShell
            list={trimsList}
            columns={trimColumns}
            searchPlaceholder="Garment, trim or SKU…"
            itemLabel="trims"
            empty="No trims set yet"
            rowLabel={(r) => `${r.output_name}, ${r.trim_name}`}
            onRowClick={manage ? (r) => navigate(`/production/bom/trims/${r.id}/edit`, { state: { row: r } }) : undefined}
            mainFilter={
              <SchoolSelect
                aria-label="School"
                create={false}
                value={trimsList.filters.school_id ? Number(trimsList.filters.school_id) : null}
                onChange={(v) => trimsList.setFilters({ school_id: v ? String(v) : "", pattern_id: "" })}
                placeholder="All schools"
              />
            }
            moreFilters={
              <>
                <ItemPicker
                  value={trimsList.filters.output_item_id ? Number(trimsList.filters.output_item_id) : null}
                  onChange={(it) => trimsList.setFilters({ output_item_id: it ? String(it.id) : "", pattern_id: "" })}
                  types={["garment", "cut_kit"]}
                  placeholder="All garments"
                />
                <PatternPicker
                  value={trimsList.filters.pattern_id ? Number(trimsList.filters.pattern_id) : null}
                  itemId={trimsList.filters.output_item_id ? Number(trimsList.filters.output_item_id) : null}
                  schoolId={trimsList.filters.school_id ? Number(trimsList.filters.school_id) : null}
                  onChange={(p) => trimsList.setFilters({ pattern_id: p ? String(p.id) : "" })}
                  placeholder="All patterns"
                />
              </>
            }
            rowActions={manage ? (r) => <>
              <DropdownMenuItem onSelect={() => navigate(`/production/bom/trims/${r.id}/edit`, { state: { row: r } })}><Pencil className="h-4 w-4" /> Edit trim</DropdownMenuItem>
              <DropdownMenuItem onSelect={async () => { if (!(await confirmAction({ title: "Remove this trim line?", body: `${r.output_name}${r.size ? ` · ${r.size}` : ""} — ${r.trim_name}`, confirmLabel: "Remove", destructive: true }))) return; await api.delete(`/bom-trims/${r.id}`); trimsList.reload(); }}><Trash2 className="h-4 w-4" /> Remove</DropdownMenuItem>
            </> : undefined}
          />
        ) : (
          <ListShell list={list} columns={columns} moreSorts={[{ label: "Start date", sortKey: "effective" }]} searchPlaceholder="Garment, SKU or fabric…" itemLabel="standards" empty="No cutting standards here"
            onRowClick={(r) => setHistoryBomId(r.id)} rowLabel={(r) => `${r.output_name}${r.size ? `, ${r.size}` : ""}`}
            mainFilter={<SchoolSelect aria-label="School" create={false} value={list.filters.school_id ? Number(list.filters.school_id) : null} onChange={(v) => list.setFilters({ school_id: v ? String(v) : "" })} placeholder="All schools" />}
            rowActions={(r) => <>
              <DropdownMenuItem onSelect={() => setHistoryBomId(r.id)}><History className="h-4 w-4" /> Version history</DropdownMenuItem>
              {manage && r.status === "active" && <>
                <DropdownMenuItem onSelect={() => navigate(`/production/bom/standard?item=${r.output_item_id}${r.school_id ? `&school=${r.school_id}` : ""}${r.pattern_id ? `&pattern=${r.pattern_id}` : ""}`, { state: { name: r.output_name } })}><Ruler className="h-4 w-4" /> Edit the size chart</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => navigate(`/production/bom/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Change this size</DropdownMenuItem>
                <DropdownMenuItem onSelect={async () => { if (!(await confirmAction({ title: "Stop using this version?", body: `${r.output_name}${r.size ? ` · ${r.size}` : ""} v${r.version_no} will be retired.`, confirmLabel: "Retire", destructive: true }))) return; await api.post(`/boms/${r.id}/retire`, {}); list.reload(); }}><Archive className="h-4 w-4" /> Retire</DropdownMenuItem>
              </>}
            </>} />
        )}
      </div>
      <Checks items={["Old work cards and cuts keep the version used at the time.", "Each size uses its own length; a big batch can use less per piece.", "Trims set the buttons, thread, zips and labels per garment, by size or for all sizes."]} />
      {estimate && <EstimateDialog onClose={() => setEstimate(false)} />}
      <BomHistoryDrawer id={historyBomId} onClose={() => setHistoryBomId(null)} />
    </ProductionPanel>
  );
}

/** The second fact of a cell, in small grey text under the first. */
const Under = ({ children }: { children?: ReactNode }) => (children ? <small className="block text-xs font-normal text-muted-foreground">{children}</small> : null);

function BomHistoryDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const rec = useRecord<{ bom: BomRow; versions: BomRow[] }>("/boms", id);
  const bom = rec.data?.bom;
  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(v) => !v && onClose()}
      loading={rec.loading}
      error={rec.error}
      wide
      title={bom ? `${bom.output_name} · Version history` : "Version history"}
      subtitle={bom ? `${bom.output_sku}${bom.size ? ` · Size ${bom.size}` : bom.size_group ? ` · Group ${bom.size_group}` : " · All sizes"}${bom.school_name ? ` · ${bom.school_name}` : ""}` : undefined}
      badge={bom && <StatusBadge value={bom.status} />}
    >
      {bom && (
        <>
          <Facts cols={4} items={[
            ["Garment", `${bom.output_name} (${bom.output_sku})`],
            ["Pattern", bom.pattern_name ? `${bom.pattern_name} (${bom.pattern_code ?? ""})` : "General"],
            ["Size / group", bom.size ?? (bom.size_group ? `Group ${bom.size_group}` : "All sizes")],
            ["Fabric part", bom.component ?? (bom.component_no && bom.component_no > 1 ? `Fabric ${bom.component_no}` : "Main fabric")],
          ]} />
          <DrawerSection title={`All versions (${rec.data?.versions.length ?? 0})`}>
            <MiniTable
              rows={rec.data?.versions ?? []}
              empty="No versions recorded."
              columns={[
                { label: "Version", render: (v) => <strong>v{v.version_no}</strong> },
                { label: "Effective", render: (v) => formatDate(v.effective_from) },
                { label: "Fabric", render: (v) => `${v.fabric_name} (${v.fabric_sku})` },
                { label: "Metres per piece", align: "right", render: (v) => qty(v.metres_per_pc, "m") },
                { label: "Waste", align: "right", render: (v) => `${v.wastage_pct}%${v.wastage_included ? " (incl.)" : ""}` },
                { label: "Slabs", render: (v) => v.slabs?.length ? v.slabs.map((s) => `≥${s.min_qty}: ${s.metres_per_pc} m`).join(", ") : "—" },
                { label: "By", render: (v) => v.created_by_name ?? "—" },
                { label: "Status", render: (v) => <StatusBadge value={v.status} /> },
              ]}
            />
          </DrawerSection>
        </>
      )}
    </RecordDrawer>
  );
}

function perUnitLabel(type?: string) {
  return type === "cut_kit" ? "Metres per set" : "Metres per piece";
}

/** Add or change a trim line of a garment's BOM — on its own page (/production/bom/trims/new, /:id/edit; TrimBomFormPage). */
export function TrimBomDialog({ initial, onClose, onDone }: { initial: Partial<TrimBomRow>; onClose: () => void; onDone: () => void }) {
  const isEdit = Boolean(initial.id);
  const [outputItemId, setOutputItemId] = useState<number | null>(initial.output_item_id ?? null);
  const [schoolId, setSchoolId] = useState<number | null>(initial.school_id ?? null);
  const [patternId, setPatternId] = useState<number | null>(initial.pattern_id ?? null);
  const [patternLabel, setPatternLabel] = useState<string | null>(initial.pattern_name ?? initial.pattern_code ?? null);
  const [size, setSize] = useState(initial.size ?? "");
  const [trimVariantId, setTrimVariantId] = useState<number | null>(initial.trim_variant_id ?? null);
  const [qtyPerPc, setQtyPerPc] = useState(initial.qty_per_piece ? String(initial.qty_per_piece) : "");
  const [notes, setNotes] = useState(initial.notes ?? "");
  const itemDetail = useFetch<{ variants: { id: number; size: string | null; is_active?: boolean }[] }>(outputItemId ? `/items/${outputItemId}` : null);
  const patternDetail = useFetch<{ id: number; name: string; code: string }>(patternId && !patternLabel ? `/patterns/${patternId}` : null);
  const activeSizes = [...new Set((itemDetail.data?.variants ?? []).filter((v) => v.is_active !== false && v.size).map((v) => String(v.size)))];
  if (size && !activeSizes.includes(size)) activeSizes.unshift(size);

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={isEdit ? `Edit trim — ${initial.output_name}` : "Add trim"}
      submitLabel={isEdit ? "Save changes" : "Add trim"}
      disabled={!outputItemId || !trimVariantId || !qtyPerPc}
      onSubmit={async () => {
        const payload = {
          output_item_id: outputItemId,
          school_id: schoolId || null,
          pattern_id: patternId || null,
          size: size.trim() || null,
          trim_variant_id: trimVariantId,
          qty_per_piece: Number(qtyPerPc),
          notes: notes || null,
        };
        const r = isEdit ? await api.put(`/bom-trims/${initial.id}`, { ...payload, version: versionOf(initial) }) : await api.post("/bom-trims", payload);
        onDone();
        return r;
      }}
    >
      <FieldGroup title="Garment and trim" icon={Shirt}>
        <Field label="Garment" required>
          <ItemPicker
            value={outputItemId}
            selectedLabel={initial.output_name}
            disabled={isEdit}
            onChange={(i) => {
              setOutputItemId(i?.id ?? null);
              if (!isEdit) {
                setSize("");
                setPatternId(null);
                setPatternLabel(null);
              }
            }}
            types={["garment", "cut_kit"]}
          />
        </Field>
        <Field label="Size">
          <NativeSelect
            value={size}
            onChange={setSize}
            disabled={!outputItemId}
            options={
              outputItemId
                ? [
                    { value: "", label: "All sizes" },
                    ...activeSizes.map((s) => ({ value: s, label: s })),
                  ]
                : [{ value: "", label: "Choose a garment first" }]
            }
          />
        </Field>
        <Field label="Trim" required>
          <VariantPicker
            value={trimVariantId}
            selectedLabel={initial.trim_name ? `${initial.trim_name} (${initial.trim_sku})` : null}
            onChange={(v) => setTrimVariantId(v?.id ?? null)}
            types={["accessory"]}
          />
        </Field>
        <Field label="Quantity per piece" required>
          <NumberStepper allowDecimal step={1} min={0.001} value={qtyPerPc} onChange={setQtyPerPc} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Collar + cuff buttons" />
        </Field>
      </FieldGroup>
      <FieldGroup title="Only for one school or pattern" icon={SlidersHorizontal} collapsible summary={schoolId || patternId ? "Set for one school or pattern" : "Every school and pattern"}>
        <Field label="School">
          <SchoolSelect
            value={schoolId}
            onChange={(v) => {
              setSchoolId(v);
              setPatternId(null);
              setPatternLabel(null);
            }}
            placeholder="Every school"
          />
        </Field>
        <Field label="Pattern">
          <PatternPicker
            value={patternId}
            selectedLabel={patternLabel ?? patternDetail.data?.name ?? null}
            itemId={outputItemId}
            schoolId={schoolId}
            disabled={!outputItemId}
            onChange={(p) => {
              setPatternId(p?.id ?? null);
              setPatternLabel(p?.name ?? null);
            }}
            placeholder="Every pattern"
          />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function newBomForm(bomType: "uniform" | "cut_kit" = "uniform"): Record<string, any> {
  return { bom_type: bomType, output_item_id: null, size: "", school_id: null, input_variant_id: null, metres_per_pc: "", wastage_pct: "0", wastage_included: false, other_materials: "", effective_from: todayIso(), status: "active" };
}

// eslint-disable-next-line react-refresh/only-export-components
export function bomToReviseForm(r: BomRow): Record<string, any> {
  return { ...r, revise: true, metres_per_pc: String(r.metres_per_pc), wastage_pct: String(r.wastage_pct), wastage_included: Boolean(r.wastage_included), other_materials: r.other_materials ?? "", effective_from: todayIso(), fabric_label: `${r.fabric_name} (${r.fabric_sku})` };
}

export function BomForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id?: number) => void }) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const sizes = useFetch<{ variants: { id: number; size: string | null }[] }>(form.output_item_id && !form.revise ? `/items/${form.output_item_id}` : null);
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.revise ? `Change ${form.output_name}${form.size ? ` · ${form.size}` : ""}` : "Cutting standard for one size"} submitLabel={form.revise ? "Save new version" : "Save standard"}
      subtitle={form.revise ? `Version ${form.version_no} is kept for the work cards that used it.` : undefined}
      onSubmit={async ({ confirmed }) => {
        const body = { ...form, size: form.size || null, school_id: form.school_id || null, wastage_included: Boolean(form.wastage_included), confirmed };
        const r = form.revise ? await api.post<{ id?: number }>(`/boms/${form.id}/revise`, { metres_per_pc: form.metres_per_pc, wastage_pct: form.wastage_pct, wastage_included: Boolean(form.wastage_included), other_materials: form.other_materials || null, effective_from: form.effective_from, input_variant_id: form.input_variant_id, confirmed })
          : await api.post<{ id?: number }>("/boms", body);
        onDone((r.data as { id?: number } | null)?.id ?? form.id);
        return r;
      }}>
      <FieldGroup title={form.revise ? "New figures" : "Garment and fabric"} icon={Shirt}>
        {!form.revise && <>
          <Field label="Garment or cut piece" required className="sm:col-span-2"><ItemPicker value={form.output_item_id} onChange={(i) => setForm({ ...form, output_item_id: i?.id ?? null, size: "", bom_type: i?.item_type === "cut_kit" ? "cut_kit" : "uniform" })} types={["garment", "cut_kit"]} /></Field>
          <Field label="Size"><SuggestSelect what="size" value={form.size} onChange={(v) => set("size", v)} suggestions={[...new Set((sizes.data?.variants ?? []).flatMap((v) => (v.size ? [v.size] : [])))]} maxLength={20} placeholder={form.output_item_id ? "Every size" : "Choose the garment first"} /></Field>
          <Field label="School"><SchoolSelect value={form.school_id} onChange={(v) => set("school_id", v)} placeholder="Any school" /></Field>
        </>}
        <Field label="Fabric" required className="sm:col-span-2"><VariantPicker value={form.input_variant_id} selectedLabel={form.fabric_label} onChange={(v) => set("input_variant_id", v?.id ?? null)} types={["fabric"]} /></Field>
        <Field label={form.bom_type === "cut_kit" ? "Metres per set" : "Metres per piece"} required><NumberStepper uom="m" step={0.05} min={0.001} value={form.metres_per_pc} onChange={(v) => set("metres_per_pc", v)} /></Field>
        <Field label="Waste %"><PercentInput value={form.wastage_pct} onChange={(v) => set("wastage_pct", v)} /></Field>
        <div className="sm:col-span-2"><SwitchRow label="The metres already include the waste" checked={Boolean(form.wastage_included)} onChange={(v) => set("wastage_included", v)} /></div>
        <Field label="Use from" required><DateInput value={form.effective_from} onChange={(v) => set("effective_from", v)} presets={["today", "monthStart"]} /></Field>
        <Field label="Other materials" className="sm:col-span-2" ><Textarea rows={2} value={form.other_materials} onChange={(e) => set("other_materials", e.target.value)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

/** Quantity calculator: fabric needed for a size mix, and what is free at the warehouse. */
function EstimateDialog({ onClose }: { onClose: () => void }) {
  const { stockLocations } = useReference();
  const [item, setItem] = useState<number | null>(null);
  const [school, setSchool] = useState<number | null>(null);
  const [patternId, setPatternId] = useState<string>("");
  const [loc, setLoc] = useState<number | null>(stockLocations.find((l) => l.type === "warehouse")?.id ?? null);
  const sizes = useFetch<{ variants: { id: number; size: string | null }[] }>(item ? `/items/${item}` : null);
  const patterns = useFetch<{ id: number; code: string; name: string }[]>(item ? "/patterns" : null, item ? { item_id: item, school_id: school ?? undefined, status: "active", per_page: "all" } : undefined);
  const [qtys, setQtys] = useState<Record<number, string>>({});
  const [result, setResult] = useState<{ lines: { size: string; qty: number; metres: number; metres_per_pc: number; version_no: number }[]; fabrics: { label: string; metres: number; available: number | null; short: number | null }[]; missing: string[] } | null>(null);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Estimate fabric" size="lg" submitLabel="Calculate"
      onSubmit={async () => {
        const lines = (sizes.data?.variants ?? []).filter((v) => Number(qtys[v.id] || 0) > 0).map((v) => ({ variant_id: v.id, qty: Number(qtys[v.id]) }));
        const r = await api.post<typeof result>("/boms/estimate", { output_item_id: item, school_id: Number(school) > 0 ? Number(school) : null, pattern_id: patternId ? Number(patternId) : undefined, location_id: Number(loc) > 0 ? Number(loc) : null, lines });
        setResult(r.data);
        return { keepOpen: true };
      }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Garment or cut piece" required><ItemPicker value={item} onChange={(i) => { setItem(i?.id ?? null); setPatternId(""); setQtys({}); setResult(null); }} types={["garment", "cut_kit"]} /></Field>
        <Field label="School"><SchoolSelect value={school} onChange={(v) => { setSchool(v); setPatternId(""); setResult(null); }} /></Field>
        <Field label="Pattern"><NativeSelect value={patternId} disabled={!item} onChange={(v) => { setPatternId(v); setResult(null); }} options={item ? [{ value: "", label: "Usual pattern" }, ...(patterns.data ?? []).map((p) => ({ value: String(p.id), label: `${p.name} (${p.code})` }))] : [{ value: "", label: "Choose a garment first" }]} /></Field>
        <Field label="Check stock at"><LocationSelect value={loc} onChange={setLoc} types={["warehouse", "shop"]} /></Field>
      </div>
      {!!sizes.data?.variants.length && (
        <Field label="Pieces per size"><SizeQtyGrid sizes={sizes.data.variants.map((v) => ({ key: String(v.id), label: v.size || "Pieces" }))} values={qtys as Record<string, string>} onChange={(v) => setQtys(v as Record<number, string>)} /></Field>
      )}
      {result && <>
        <MiniTable rows={result.lines} columns={[{ label: "Size", render: (l) => l.size || "All" }, { label: "Pieces", align: "right", render: (l) => l.qty }, { label: "Metres per piece", align: "right", render: (l) => l.metres_per_pc }, { label: "Version", render: (l) => `v${l.version_no}` }, { label: "Metres", align: "right", render: (l) => qty(l.metres, "m") }]} />
        <MiniTable rows={result.fabrics} columns={[{ label: "Fabric", render: (f) => f.label }, { label: "Needed", align: "right", render: (f) => <strong>{qty(f.metres, "m")}</strong> }, { label: "Free", align: "right", render: (f) => qty(f.available, "m") }, { label: "Short", align: "right", render: (f) => (f.short ? <span className="font-semibold text-destructive">{qty(f.short, "m")}</span> : "—") }]} />
        {!!result.missing.length && <p className="text-sm text-warning">No cutting standard for: {result.missing.join(", ")}</p>}
      </>}
    </FormDialog>
  );
}

interface SlabTier { min_qty: string; values: Record<string, string> }

export function StandardForm({ start, onClose, onDone, onDirtyChange, onLoadedName }: { start: { item?: number; name?: string; school?: number | null; pattern?: number | null }; onClose: () => void; onDone: () => void; onDirtyChange?: (dirty: boolean) => void; onLoadedName?: (name: string) => void }) {
  const [item, setItem] = useState<number | null>(start.item ?? null);
  const [itemName, setItemName] = useState<string | null>(start.name ?? null);
  const [school, setSchool] = useState<number | null>(start.school ?? null);
  const [patternId, setPatternId] = useState<number | null>(start.pattern ?? null);
  const [std, setStd] = useState<ExtendedStandard | null>(null);
  const [fabric, setFabric] = useState<number | null>(null);
  const [fabricLabel, setFabricLabel] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [from, setFrom] = useState(todayIso());
  const [wastage, setWastage] = useState("0");
  const [wastageIncluded, setWastageIncluded] = useState(false);
  const [base, setBase] = useState<Record<string, string>>({});
  const [slabs, setSlabs] = useState<SlabTier[]>([{ min_qty: "100", values: {} }]);
  const [loadError, setLoadError] = useState<string | null>(null);
  // A set cut from two or three fabrics (brief v2 I1): each fabric has its own metres per size.
  const [comp, setComp] = useState<"1" | "2" | "3">("1");
  const [compName, setCompName] = useState("");
  const [reload, setReload] = useState(0);
  const [removing, setRemoving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!item) { setStd(null); setDirty(false); return; }
    api.get<ExtendedStandard>("/boms/standard", { output_item_id: item, school_id: school ?? undefined, pattern_id: patternId ?? undefined }).then((r) => {
      const d = r.data;
      setStd(d);
      setLoadError(null);
      if (d.item?.name) { setItemName(d.item.name); onLoadedName?.(d.item.name); }
      setCode(d.pattern.code ?? "");
      setName(d.pattern.name ?? "");
      if (patternId === null && d.pattern.id) setPatternId(d.pattern.id);
      const firstBom = d.sizes.find((s) => s.bom_id);
      if (firstBom) {
        setWastage(String(firstBom.wastage_pct));
        setWastageIncluded(Boolean(firstBom.wastage_included));
      }
      setDirty(false);
    }).catch((e) => setLoadError(errorMessage(e)));
  }, [item, school, patternId, reload, onLoadedName]);

  // The figures of the fabric being edited.
  useEffect(() => {
    if (!std) return;
    const c = std.components?.find((x) => x.component_no === Number(comp));
    const sizes = std.sizes.map((s) => ({ size: s.size, row: c?.sizes.find((x) => x.variant_id === s.variant_id) ?? null }));
    setFabric(c?.fabric_variant_id ?? (comp === "1" ? std.fabric_variant_id : null));
    setFabricLabel(c?.fabric_label ?? (comp === "1" ? std.fabric_label : null));
    setCompName(c && (comp !== "1" || c.component !== "Main fabric") ? c.component : "");
    setBase(Object.fromEntries(sizes.map(({ size, row }) => [size ?? "", row?.metres_per_pc !== null && row?.metres_per_pc !== undefined && row.bom_id ? String(row.metres_per_pc) : ""])));
    const firstCompBom = sizes.find(({ row }) => row?.bom_id)?.row;
    if (firstCompBom) {
      if (firstCompBom.wastage_pct !== undefined) setWastage(String(firstCompBom.wastage_pct));
      if (firstCompBom.wastage_included !== undefined) setWastageIncluded(Boolean(firstCompBom.wastage_included));
    }
    const minQtys = [...new Set(sizes.flatMap(({ row }) => (row?.slabs ?? []).map((sl) => sl.min_qty)))].sort((a, b) => a - b);
    if (minQtys.length > 0) {
      setSlabs(minQtys.map((mq) => ({
        min_qty: String(mq),
        values: Object.fromEntries(sizes.map(({ size, row }) => {
          const hit = row?.slabs?.find((sl) => sl.min_qty === mq);
          return [size ?? "", hit ? String(hit.metres_per_pc) : ""];
        })),
      })));
    } else {
      setSlabs([{ min_qty: "100", values: {} }]);
    }
    setDirty(false);
  }, [std, comp]);

  const isKit = std?.item.item_type === "cut_kit";
  const hasComp = (n: number) => !!std?.components?.some((c) => c.component_no === n && c.fabric_variant_id);
  const cells = (std?.sizes ?? []).map((s) => ({ key: s.size ?? "", label: s.size ?? "Free size" }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Set a cutting standard" size="xl" submitLabel="Save standard" disabled={!item || !fabric}
      description="Average fabric per piece for this school's pattern, size by size. Sizes left empty are not changed."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post("/boms/standard", {
          output_item_id: item, school_id: school, pattern_id: patternId, input_variant_id: fabric, pattern_code: code || null, pattern_name: name || null,
          effective_from: from, wastage_pct: wastage || 0, wastage_included: wastageIncluded,
          component_no: Number(comp), component: compName.trim() || null,
          sizes: (std?.sizes ?? []).map((s) => {
            const k = s.size ?? "";
            const rowSlabs = slabs
              .map((tier) => ({ min_qty: Number(tier.min_qty) || 0, metres_per_pc: Number(tier.values[k]) || 0 }))
              .filter((x) => x.min_qty >= 2 && x.metres_per_pc > 0);
            return { size: s.size, metres_per_pc: base[k] || null, slabs: rowSlabs };
          }).filter((x) => x.metres_per_pc),
        }, { idempotencyKey });
        setDirty(false);
        onDone();
        return r;
      }}>
      <FieldGroup title="Garment and fabric" icon={Shirt}>
        <Field label="Garment or cut piece" required><ItemPicker value={item} selectedLabel={itemName} onChange={(i) => { setItem(i?.id ?? null); setItemName(i?.name ?? null); setPatternId(null); }} types={["garment", "cut_kit"]} /></Field>
        <Field label="School"><SchoolSelect value={school} onChange={(v) => { setSchool(v); setPatternId(null); }} placeholder="Every school" /></Field>
        {isKit && (
          <Field label="Fabric of the set" hint="A set cut from two fabrics (shirting + suiting) has metres for each" className="sm:col-span-2">
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl size="sm" ariaLabel="Fabric of the set" value={comp} onChange={(v) => setComp(v as "1" | "2" | "3")} options={[
                { value: "1", label: "Main fabric" }, { value: "2", label: hasComp(2) ? "2nd fabric" : "+ 2nd fabric" }, ...(hasComp(2) ? [{ value: "3" as const, label: hasComp(3) ? "3rd fabric" : "+ 3rd fabric" }] : []),
              ]} />
              <Input className="h-8 w-40" value={compName} onChange={(e) => { setCompName(e.target.value); setDirty(true); }} placeholder={comp === "1" ? "Shirting" : "Suiting"} aria-label="Name of this fabric part" />
              {comp !== "1" && hasComp(Number(comp)) && (
                <Button type="button" size="sm" variant="destructiveOutline" disabled={removing} onClick={async () => {
                  setRemoving(true);
                  try { await api.post("/boms/standard/remove-fabric", { output_item_id: item, school_id: school, pattern_id: patternId ?? std?.pattern.id ?? null, component_no: Number(comp) }, { idempotencyKey: newIdempotencyKey() }); setComp("1"); setReload((n) => n + 1); }
                  catch (e) { setLoadError(errorMessage(e)); } finally { setRemoving(false); }
                }}><Trash2 className="h-4 w-4" /> Remove this fabric</Button>
              )}
            </div>
          </Field>
        )}
        <Field label={comp === "1" ? "Fabric" : "This part is cut from"} required><VariantPicker value={fabric} selectedLabel={fabricLabel} onChange={(v) => { setFabric(v?.id ?? null); setFabricLabel(v?.label ?? null); setDirty(true); }} types={["fabric"]} /></Field>
        <Field label="Use from" required><DateInput value={from} onChange={(v) => { setFrom(v); setDirty(true); }} presets={["today", "monthStart"]} /></Field>
        <Field label="Waste %"><PercentInput value={wastage} onChange={(v) => { setWastage(v); setDirty(true); }} /></Field>
        <div className="flex items-end"><div className="w-full"><SwitchRow label="The metres already include the waste" checked={wastageIncluded} onChange={(v) => { setWastageIncluded(v); setDirty(true); }} /></div></div>
        {loadError && <p className="text-sm text-destructive sm:col-span-2">{loadError}</p>}
        {comp === "1" && (std?.pattern as { fabric_variant_id?: number | null; fabric_label?: string | null } | undefined)?.fabric_variant_id && fabric && (std?.pattern as { fabric_variant_id?: number | null; fabric_label?: string | null }).fabric_variant_id !== fabric && (
          <div role="alert" className="sm:col-span-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
            Pattern says {(std?.pattern as { fabric_label?: string | null }).fabric_label}, not {fabricLabel ?? "the chosen fabric"}. Change the pattern&apos;s fabric first or choose {(std?.pattern as { fabric_label?: string | null }).fabric_label}.
          </div>
        )}
      </FieldGroup>
      {cells.length > 0 && (
        <FieldGroup title="Metres by size" icon={Ruler} cols={1}>
        <Field label="Metres per piece" required><SizeQtyGrid sizes={cells} values={base} onChange={(v) => { setBase(v); setDirty(true); }} uom="m" autoFocus /></Field>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">Less cloth in big batches</p>
            {slabs.length < 10 && (
              <Button type="button" size="sm" variant="outline" onClick={() => { setSlabs([...slabs, { min_qty: "", values: {} }]); setDirty(true); }}>
                <Plus className="h-4 w-4" /> Add a batch size
              </Button>
            )}
          </div>
          {slabs.map((tier, ti) => (
            <div key={ti} className="grid grid-cols-1 gap-3 rounded-lg border p-3 sm:grid-cols-[11rem_1fr_auto] sm:items-end">
              <Field label="In batches of at least"><NumberStepper min={0} value={tier.min_qty} onChange={(v) => { setSlabs(slabs.map((t, j) => (j === ti ? { ...t, min_qty: v } : t))); setDirty(true); }} uom="pc" /></Field>
              <Field label="…metres per piece is" hint="Leave a size empty if it does not change"><SizeQtyGrid sizes={cells} values={tier.values} onChange={(v) => { setSlabs(slabs.map((t, j) => (j === ti ? { ...t, values: v } : t))); setDirty(true); }} uom="m" /></Field>
              <Button type="button" size="icon" variant="outline" aria-label={`Remove batch size ${ti + 1}`} onClick={() => { setSlabs(slabs.filter((_, j) => j !== ti)); setDirty(true); }}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
        </FieldGroup>
      )}
      <FieldGroup title="Pattern" icon={Scissors} collapsible summary={name || code || "The usual pattern"}>
        <Field label="Pattern" className="sm:col-span-2">
          <NativeSelect
            value={patternId ? String(patternId) : ""}
            disabled={!item}
            onChange={(v) => { setPatternId(v ? Number(v) : null); setDirty(true); }}
            options={
              item
                ? [
                    { value: "", label: "Usual or new pattern" },
                    ...(std?.patterns ?? []).map((p) => ({ value: String(p.id), label: `${p.name} (${p.code})` })),
                  ]
                : [{ value: "", label: "Choose a garment first" }]
            }
          />
        </Field>
        <Field label="Pattern code" hint="For a new pattern, type its code and name"><CodeInput value={code} onChange={(v) => { setCode(v); setDirty(true); }} extra="-_" placeholder="GP-SH-B" /></Field>
        <Field label="Pattern name"><Input value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} placeholder="Green Park boys shirt" /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
