import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { Barcode, Boxes, GraduationCap, Package, Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useReference } from "@/contexts/ReferenceDataContext";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { LabelSize } from "@/lib/barcode/labels";
import { LabelPrintPreviewDialog } from "@/pages/catalog/LabelPrintPreviewDialog";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, SchoolSelect, VariantPicker } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, FieldGroup, MoneyInput, NumberStepper, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDateTime, inr } from "@/lib/format";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";

interface SetRow { stocked?: boolean; variant_id?: number | null; school_group_id?: number | null; school_group_name?: string | null; id: number; code: string; name: string; kind: "set" | "package"; tier: string | null; school_id: number | null; school_name: string | null; size: string | null; barcode: string | null; price: number; is_active: boolean; part_count: number; parts_text: string | null; version: number }
interface SetDetail extends SetRow {
  package_sku?: string | null; package_barcode?: string | null; saving?: number; mixed_tax_rate?: number;
  stock?: { location_id: number; location_name: string; on_hand: number }[];
  builds?: { id: number; build_no: string; kind: string; qty: number; unit_cost?: number | null; total_cost?: number | null; note?: string | null; location_name: string; by_name: string | null; created_at: string }[];
  parts: { variant_id: number; variant_sku?: string; qty: number; label: string; uom: string; tax_rate?: number; single_rate: number | null }[];
  parts_value: number;
}
interface Part { variant_id: number | null; label: string | null; qty: string; rate: number | null }
interface SetAvailability {
  location_id: number; max_assemble: number; max_unpack: number; estimated_unit_cost?: number | null; build_block?: string | null;
  parts: { variant_id: number; label: string; uom: string; qty_per_package: number; available: number }[];
}

/** MD-06 Sets & Packages hosted inside MD-05 Pricing. */
export function SetsScreen({ topTabs }: { topTabs?: ReactNode }) {
  const { can } = useAuth();
  const manage = can(["masters.manage", "prices.manage"]);
  const list = useServerList<SetRow, CountsSummary>(listFetcher("/bundles"), { defaultSort: "name", filterKeys: ["kind", "active", "school_id"], defaultFilters: { active: "1" }, tabKeys: ["active"] });
  const navigate = useNavigate();
  const [build, setBuild] = useState<SetRow | null>(null);
  const counts = list.summary?.counts ?? {};
  const columns: Column<SetRow>[] = [
    { key: "name", label: "Set / package", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{r.code}{r.barcode ? ` · ${r.barcode}` : ""}</small></p></div> },
    { key: "kind", label: "Kind", render: (r) => <span className="flex flex-wrap gap-1"><StatusBadge value={r.kind} />{r.tier && <StatusBadge value={r.tier} />}</span> },
    { key: "for", label: "School / size", render: (r) => [r.school_name ?? (r.school_group_name ? `${r.school_group_name} (every branch)` : null), r.size].filter(Boolean).join(" · ") || "—" },
    { key: "parts", label: "Pieces", render: (r) => <span className="line-clamp-2 max-w-[24rem] text-xs">{r.parts_text}</span> },
    { key: "price", label: "Set price", sortKey: "price", align: "right", render: (r) => <strong className="tabular-nums">{inr(r.price)}</strong> },
    { key: "stocked", label: "Status", render: (r) => <><StatusBadge value={r.is_active ? "active" : "inactive"} />{r.stocked && <small className="block text-muted-foreground">Kept in stock</small>}</> },
  ];
  return (
    <Screen code="MD-05" title="Pricing" description="Chudidar sets, uniform sets and hostel packages: one set price, parts deducted from stock."
      actions={manage && <Button onClick={() => navigate("/sales/sets/new")}><Plus className="h-4 w-4" /> New set or package</Button>}>
      {topTabs}
      <div>
        <ListTabs ariaLabel="Set status" value={list.filters.active ?? "1"} onValueChange={(v) => list.setFilter("active", v)}
          tabs={[{ value: "1", label: "Sold now" }, { value: "0", label: "Not sold now" }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Name, code or barcode…" rowHref={(r) => `/sales/sets/${r.id}`} rowLabel={(r) => r.name} itemLabel="sets"
          mainFilter={<NativeSelect aria-label="Kind" value={list.filters.kind} onChange={(v) => list.setFilter("kind", v)} placeholder="Sets and packages"
            options={[{ value: "set", label: counts.set == null ? "Sets" : `Sets (${counts.set})` }, { value: "package", label: counts.package == null ? "Packages" : `Packages (${counts.package})` }]} />}
          moreFilters={<SchoolSelect aria-label="School" value={Number(list.filters.school_id) || null} create={false} placeholder="All schools" onChange={(id) => list.setFilter("school_id", id ? String(id) : "")} />}
          rowActions={(r) => <>
            {manage && <DropdownMenuItem asChild><Link to={`/sales/sets/${r.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></DropdownMenuItem>}
            {r.stocked && can("packages.build") && <DropdownMenuItem onSelect={() => setBuild(r)}><Boxes className="h-4 w-4" /> Assemble / unpack</DropdownMenuItem>}
          </>} />
      </div>
      <Checks items={["At the counter a set is scanned by its own barcode or picked with F4; it sells at the set price.", "Each piece leaves stock as itself, so stock and sales by item stay right.", "A set can be made only while every piece has a price and stock."]} />
      {build && <BuildDialog set={build} onClose={() => setBuild(null)} onDone={() => { setBuild(null); list.reload(); }} />}
    </Screen>
  );
}

/** Legacy `/sales/sets` URL: forwards into MD-05 Pricing → Sets & packages (or its detail page). */
export default function Sets() {
  const [params] = useSearchParams();
  const openId = params.get("open");
  if (openId && /^[1-9]\d*$/.test(openId)) return <Navigate to={`/sales/sets/${openId}`} replace />;
  const next = new URLSearchParams(params);
  next.set("tab", "sets");
  return <Navigate to={`/sales/prices?${next.toString()}`} replace />;
}

/** MD-06 set / package detail drawer — also opened as /sales/sets/:id via SetDetailPage. */
export function SetDrawer({ id, onClose, onChanged, onEdit }: { id: number | null; onClose: () => void; onChanged?: () => void; onEdit: (d: SetDetail) => void }) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const manage = can(["masters.manage", "prices.manage"]);
  const d = useFetch<SetDetail>(id ? `/bundles/${id}` : null);
  const [buildOpen, setBuildOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [printBarcode, setPrintBarcode] = useState<string>("");
  const [labelSize, setLabelSize] = useState<LabelSize>("38x25");
  const [printAt, setPrintAt] = useState<number | null>(null);
  const [reprintMode, setReprintMode] = useState(false);
  const [reprintReason, setReprintReason] = useState("");
  const [printBusy, setPrintBusy] = useState(false);
  const s = d.data;
  const saving = s?.saving ?? ((s?.parts_value ?? 0) - (s?.price ?? 0));
  useEffect(() => {
    if (!printAt && stockLocations.length) {
      setPrintAt((stockLocations.find((l) => l.type === "warehouse") ?? stockLocations[0]).id);
    }
  }, [stockLocations, printAt]);

  const openSetPrint = async () => {
    if (!s) return;
    let code = s.barcode || s.package_barcode || "";
    if (!code) {
      setPrintBusy(true);
      try {
        const res = await api.post<{ count: number; set_codes: Record<string, string> }>("/labels/assign-barcodes", { bundle_ids: [s.id] });
        code = res.data.set_codes?.[String(s.id)] ?? "";
        if (res.data.count) {
          toast.success("Barcode assigned");
          void d.reload();
        }
      } catch (e) {
        toast.error(errorMessage(e));
        setPrintBusy(false);
        return;
      } finally {
        setPrintBusy(false);
      }
    }
    if (!code) { toast.error("Could not assign a barcode for this set."); return; }
    setPrintBarcode(code);
    setReprintMode(false);
    setReprintReason("");
    setPrintOpen(true);
  };

  const handleSetPrint = async () => {
    if (!s || !printAt || printBusy) return;
    setPrintBusy(true);
    try {
      await api.post(
        "/label-prints",
        {
          location_id: printAt,
          lines: [{ bundle_id: s.id, source_kind: "bundle", qty: 1 }],
          reprint: reprintMode,
          reason: reprintReason.trim() || null,
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      toast.success(`Label for ${s.name} logged`);
      setPrintOpen(false);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPrintBusy(false);
    }
  };

  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  const setLabelEntry = s ? [{
    key: `b${s.id}`,
    bundleId: s.id,
    copies: 1,
    label: {
      title: s.name,
      detail: [s.kind === "set" ? "Set" : "Package", s.tier ? cap(s.tier) : null, s.size ? `Size ${s.size}` : null].filter(Boolean).join(" · "),
      school: s.school_name,
      price: s.price,
      barcode: printBarcode,
    },
  }] : [];
  return (
    <RecordDrawer open={!!id} onOpenChange={(o) => !o && onClose()} loading={d.loading} error={d.error} wide title={s?.name ?? "Set / package"}
      figures={s ? [
        { label: "Set price", value: inr(s.price) },
        { label: "Pieces bought separately", value: inr(s.parts_value) },
        { label: "Customer saves", value: saving > 0 ? inr(saving) : "—", tone: saving > 0 ? "good" : undefined },
        { label: "Pieces in set", value: s.parts.reduce((total, part) => total + part.qty, 0) },
      ] : undefined}
      badge={s && <><StatusBadge value={s.kind} />{s.tier && <StatusBadge value={s.tier} />}<StatusBadge value={s.is_active ? "active" : "inactive"} label={s.is_active ? "Sold now" : "Not sold now"} /></>}
      subtitle={s && [s.code, s.size ? `Size ${s.size}` : null].filter(Boolean).join(" · ")}
      facts={s ? [
        { label: "For", icon: GraduationCap, value: s.school_name ?? (s.school_group_name ? `${s.school_group_name} (every branch)` : "Every school") },
        { label: "Barcode", icon: Barcode, value: s.barcode ?? s.package_barcode ?? "Not given yet" },
      ] : undefined}
      actions={s && <>
        {can("labels.print") && <Button size="sm" variant="outline" disabled={printBusy} onClick={() => void openSetPrint()}><Printer className="h-4 w-4" /> Print label</Button>}
        {manage && <Button size="sm" variant="outline" onClick={() => onEdit(s)}><Pencil className="h-4 w-4" /> Edit</Button>}
        {s.stocked && can("packages.build") && <Button size="sm" onClick={() => setBuildOpen(true)}><Boxes className="h-4 w-4" /> Assemble / unpack</Button>}
      </>}>
      {s && <>
        <Facts cols={4} items={[
          ["Mixed GST rate", s.mixed_tax_rate !== undefined ? `${s.mixed_tax_rate}%` : "—"],
          ["Kept in stock", s.stocked ? `Yes${s.package_sku ? ` (${s.package_sku})` : ""}` : "No — unpacked at counter"],
        ]} />
        <DrawerSection title="Pieces in it">
          <MiniTable rows={s.parts} columns={[
            { label: "Item / size", render: (p) => <span>{p.label}{p.variant_sku && <span className="block font-mono text-xs text-muted-foreground">{p.variant_sku}</span>}</span> },
            { label: "Qty", align: "right", render: (p) => qty(p.qty, p.uom) },
            { label: "Single price", align: "right", render: (p) => (p.single_rate !== null ? inr(p.single_rate) : "No single rate") },
            { label: "GST %", align: "right", render: (p) => (p.tax_rate !== undefined ? `${p.tax_rate}%` : "—") },
          ]} />
        </DrawerSection>
        {s.stocked && (
          <>
            <DrawerSection title="Packages in stock">
              <MiniTable rows={s.stock ?? []} empty="No assembled packages in stock yet" columns={[
                { label: "Location", render: (st) => st.location_name },
                { label: "On hand", align: "right", render: (st) => st.on_hand },
              ]} />
            </DrawerSection>
            {!!s.builds?.length && (
              <DrawerSection title="Assembly and unpack history" aside>
                <MiniTable rows={s.builds} defaultSort={null} columns={[
                  { label: "Doc", sortKey: "build_no", sortValue: (b) => b.build_no, render: (b) => <span className="font-mono text-xs">{b.build_no}</span> },
                  { label: "Action", render: (b) => <StatusBadge value={b.kind === "assemble" ? "active" : "pending"} label={b.kind === "assemble" ? "Assemble" : "Unpack"} /> },
                  { label: "Location", render: (b) => b.location_name },
                  { label: "Qty", align: "right", sortKey: "qty", sortValue: (b) => b.qty, render: (b) => b.qty },
                  { label: "Unit cost", align: "right", render: (b) => (b.unit_cost != null ? inr(b.unit_cost) : "—") },
                  { label: "Total cost", align: "right", render: (b) => (b.total_cost != null ? inr(b.total_cost) : "—") },
                  { label: "By / when", render: (b) => <span className="text-xs">{b.by_name ?? "—"}<span className="block text-muted-foreground">{formatDateTime(b.created_at)}{b.note ? ` · ${b.note}` : ""}</span></span> },
                ]} />
              </DrawerSection>
            )}
          </>
        )}
      </>}
      {printOpen && s && (
        <LabelPrintPreviewDialog
          open
          onOpenChange={(o) => !o && setPrintOpen(false)}
          title={`Print label — ${s.name}`}
          entries={setLabelEntry}
          size={labelSize}
          onSizeChange={setLabelSize}
          printAt={printAt}
          onPrintAtChange={setPrintAt}
          showCopiesPerPiece={false}
          showCostCodeToggle={false}
          showCostCode={false}
          onShowCostCodeChange={() => undefined}
          costCodeEnabled={false}
          reprintMode={reprintMode}
          onReprintModeChange={setReprintMode}
          reprintReason={reprintReason}
          onReprintReasonChange={setReprintReason}
          busy={printBusy}
          onPrintNow={handleSetPrint}
        />
      )}
      {buildOpen && s && <BuildDialog set={s} onClose={() => setBuildOpen(false)} onDone={() => { setBuildOpen(false); void d.reload(); onChanged?.(); }} />}
    </RecordDrawer>
  );
}

/** MD-06 set / package form — on its own page (SetFormPage); it loads the set itself when editing. */
export function SetForm({ id, onClose, onDone }: { id?: number; onClose: () => void; onDone: (id?: number) => void }) {
  const [f, setF] = useState<{ name: string; kind: "set" | "package"; tier: string | null; school_id: number | null; school_group_id: number | null; size: string; barcode: string; price: string; is_active: boolean; stocked?: boolean; version?: number }>(
    { name: "", kind: "set", tier: null, school_id: null, school_group_id: null, size: "", barcode: "", price: "", is_active: true, stocked: false });
  const groups = useFetch<{ id: number; name: string }[]>("/school-groups");
  const [parts, setParts] = useState<Part[]>([{ variant_id: null, label: null, qty: "1", rate: null }, { variant_id: null, label: null, qty: "1", rate: null }]);
  useEffect(() => {
    if (!id) return;
    void api.get<SetDetail>(`/bundles/${id}`).then((r) => {
      const d = r.data;
      setF({ name: d.name, kind: d.kind, tier: d.tier, school_id: d.school_id, school_group_id: d.school_group_id ?? null, stocked: !!d.stocked, size: d.size ?? "", barcode: d.barcode ?? "", price: String(d.price), is_active: d.is_active, version: d.version });
      setParts(d.parts.map((p) => ({ variant_id: p.variant_id, label: p.label, qty: String(p.qty), rate: p.single_rate })));
    });
  }, [id]);
  const single = parts.reduce((s, p) => s + (p.rate ?? 0) * (Number(p.qty) || 0), 0);
  const saving = single - (Number(f.price) || 0);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={id ? `Edit ${f.name}` : "New set or package"} size="lg" submitLabel="Save" disabled={!f.name.trim() || !(Number(f.price) > 0) || !parts.some((p) => p.variant_id)}
      summary={<FormSummary rows={[
        { label: "Pieces", value: qty(parts.filter((p) => p.variant_id).reduce((total, p) => total + (Number(p.qty) || 0), 0), "pc") },
        { label: "Bought separately", value: inr(single) },
        ...(saving > 0 ? [{ label: "Customer saves", value: inr(saving) }] : []),
        { label: "Set price", value: inr(Number(f.price || 0)), strong: true },
      ]} />}
      onSubmit={async ({ idempotencyKey }) => {
        const body = { ...f, size: f.size || null, barcode: f.barcode || null, tier: f.kind === "package" ? f.tier : null, parts: parts.filter((p) => p.variant_id).map((p) => ({ variant_id: p.variant_id, qty: p.qty })) };
        const r = id ? await api.put(`/bundles/${id}`, body) : await api.post<{ id?: number }>("/bundles", body, { idempotencyKey });
        onDone((r.data as { id?: number } | null)?.id ?? id);
        return r;
      }}>
      <FieldGroup title="Set details">
        <Field label="Kind" className="sm:col-span-2"><SegmentedControl value={f.kind} onChange={(k) => setF({ ...f, kind: k })} options={[{ value: "set", label: "Uniform set", icon: Package }, { value: "package", label: "Hostel package", icon: Package }]} /></Field>
        <Field label="Name" required><Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={f.kind === "set" ? "Green Park chudidar set — 32" : "Hostel package — standard"} /></Field>
        <Field label="Set price" required><MoneyInput value={f.price} onChange={(v) => setF({ ...f, price: v })} /></Field>
        {f.kind === "set"
          ? <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-3"><Field label="School"><SchoolSelect value={f.school_id} onChange={(v) => setF({ ...f, school_id: v })} /></Field><Field label="Size"><Input className="max-w-[10rem]" value={f.size} onChange={(e) => setF({ ...f, size: e.target.value })} /></Field></div>
          : <Field label="Quality"><ChoiceChips value={f.tier} onChange={(t) => setF({ ...f, tier: t as string })} options={[{ value: "basic", label: "Basic" }, { value: "standard", label: "Standard" }, { value: "premium", label: "Premium" }]} /></Field>}
        {f.kind === "package" && (
          <div className="grid grid-cols-1 gap-3 sm:col-span-2 sm:grid-cols-2">
            <Field label="For one branch" hint="Only this school's counter offers it"><SchoolSelect value={f.school_id} onChange={(v) => setF({ ...f, school_id: v, school_group_id: v ? null : f.school_group_id })} placeholder="Every school" /></Field>
            <Field label="…or every branch of" hint="A school group"><NativeSelect value={f.school_group_id ?? ""} onChange={(v) => setF({ ...f, school_group_id: v ? Number(v) : null, school_id: v ? null : f.school_id })} placeholder="No group"
              options={(groups.data ?? []).map((g) => ({ value: g.id, label: g.name }))} /></Field>
          </div>
        )}
      </FieldGroup>
      <FieldGroup title="Items" cols={1}>
        <div className="space-y-2">
          {parts.map((p, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto_2.25rem] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_6rem_2.25rem]">
              <div className="col-span-full sm:col-span-1"><VariantPicker channel="retail" schoolId={f.school_id} value={p.variant_id} selectedLabel={p.label} onChange={(v) => setParts(parts.map((x, j) => (j === i ? { ...x, variant_id: v?.id ?? null, label: v?.label ?? null, rate: v?.price?.rate ?? null } : x)))} /></div>
              <NumberStepper aria-label="Piece quantity" value={p.qty} onChange={(v) => setParts(parts.map((x, j) => (j === i ? { ...x, qty: v } : x)))} min={1} />
              <span className="text-right text-xs tabular-nums text-muted-foreground">{p.rate ? inr(p.rate) : ""}</span>
              <Button type="button" size="icon" variant="outline" aria-label="Remove piece" onClick={() => setParts(parts.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
          <Button type="button" size="sm" variant="outline" onClick={() => setParts([...parts, { variant_id: null, label: null, qty: "1", rate: null }])}><Plus className="h-4 w-4" /> Add piece</Button>
        </div>
      </FieldGroup>
      <FieldGroup title="More details" collapsible>
        <Field label="Barcode" hint="Empty = give one from Barcode Labels"><Input className="max-w-xs" value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value })} /></Field>
        {id && <SwitchRow label="Sold now" checked={f.is_active} onChange={(v) => setF({ ...f, is_active: v })} />}
        {f.kind === "package" && <SwitchRow label="Kept in stock as a package" hint="Assembled ahead and sold as itself; off = its pieces leave stock when it is sold" checked={!!f.stocked} onChange={(v) => setF({ ...f, stocked: v })} />}
      </FieldGroup>
    </FormDialog>
  );
}

/** A stocked package: assemble ahead (the pieces out, the packages in) or unpack back (brief v2 S3). */
function BuildDialog({ set, onClose, onDone }: { set: SetRow; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<"assemble" | "unpack">("assemble");
  const [loc, setLoc] = useState<number | null>(null);
  const [n, setN] = useState("1");
  const [note, setNote] = useState("");
  const availability = useFetch<SetAvailability>(loc ? `/bundles/${set.id}/availability` : null, { location_id: loc ?? undefined });
  const atLocation = !availability.loading && !availability.error && availability.data?.location_id === loc ? availability.data : null;
  const max = atLocation ? (kind === "assemble" ? atLocation.max_assemble : atLocation.max_unpack) : 0;
  const requested = Number(n);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={set.name} confirmSubmit={{ title: (set.name) + "?", body: "Assembling takes the pieces out of stock. Unpacking puts them back.", confirmLabel: kind === "assemble" ? "Assemble" : "Unpack" }} size="lg" submitLabel={kind === "assemble" ? "Assemble" : "Unpack"} disabled={!atLocation || !Number.isInteger(requested) || requested <= 0 || requested > max}
      description="Each package made takes its pieces out of stock; unpacking puts them back. Selling it takes only the package."
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post(`/bundles/${set.id}/${kind}`, { location_id: loc, qty: Number(n), note: note || null }, { idempotencyKey }); onDone(); return r; }}>
      <SegmentedControl ariaLabel="Assemble or unpack" value={kind} onChange={setKind} options={[{ value: "assemble", label: "Assemble" }, { value: "unpack", label: "Unpack" }]} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Where" required><LocationSelect value={loc} onChange={setLoc} types={["warehouse", "shop", "stall", "school"]} mine /></Field>
        <Field label="Packages" required><NumberStepper value={n} onChange={setN} min={1} /></Field>
      </div>
      {loc && availability.loading && <p role="status" className="text-sm text-muted-foreground">Checking stock…</p>}
      {loc && availability.error && <p role="alert" className="text-sm text-destructive">{availability.error}</p>}
      {atLocation && (
        <DrawerSection title="Availability at this location">
          {atLocation.build_block
            ? <p className="mb-2 text-sm" role="status">{atLocation.build_block}</p>
            : <p className="mb-2 text-sm" role="status">{kind === "assemble" ? "Can assemble" : "Can unpack"} {qty(max, "set")}{kind === "assemble" && atLocation.estimated_unit_cost != null ? ` · Estimated unit cost ${inr(atLocation.estimated_unit_cost)}` : ""}</p>}
          <MiniTable rows={atLocation.parts} columns={[
            { label: "Piece", render: (p) => p.label },
            { label: "Free now", align: "right", render: (p) => qty(p.available, p.uom) },
            { label: kind === "assemble" ? "Required" : "Returned to stock", align: "right", render: (p) => qty(p.qty_per_package * (requested || 0), p.uom) },
          ]} />
        </DrawerSection>
      )}
      <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </FormDialog>
  );
}
