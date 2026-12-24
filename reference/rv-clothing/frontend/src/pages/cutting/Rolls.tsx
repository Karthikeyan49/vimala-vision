import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { DetailTabs } from "@/components/DetailTabs";
import { AlertTriangle, CalendarDays, Cylinder, MapPin, Palette, Pencil, Printer, Ruler, Scissors, ShieldAlert, Split, Tag, Trash, Truck } from "lucide-react";
import { toast } from "sonner";
import { LabelPrintPreviewDialog } from "@/pages/catalog/LabelPrintPreviewDialog";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { LabelSize } from "@/lib/barcode/labels";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FormSummary } from "@/components/erp/FormSections";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, VariantPicker } from "@/components/erp/Pickers";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { FieldGroup, NumberStepper, SegmentedControl } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { RollLengths } from "./RollLengths";
import { metres, type Roll } from "./types";

interface RollSummary { counts: Record<string, number>; metres_in_stock: number }
interface RollDetail extends Omit<Roll, "cuts"> {
  grn_id?: number | null;
  fabric_item_id?: number;
  movements: { moved_at: string; qty: number; bucket: string; movement_type: string; movement_label: string; source_type: string; reason: string | null; location_name: string; by_name: string | null }[];
  cuts: { id: number; cut_no: string; cut_date: string; metres_before: number; metres_pieces: number; metres_wastage: number; metres_left: number; remnant_action: string; output_name: string; school_name: string | null }[];
}

const ROLL_STATE_LABEL: Partial<Record<Roll["state"], string>> = {
  in_transit: "In transit",
  consumed: "Used up",
  pending_qc: "Awaiting QC",
  rejected: "Rejected at QC",
  returned_to_supplier: "Returned to supplier",
};

const ROLL_CHECKS = [
  "A roll is one physical piece with its own barcode. A mill lot is the mill's batch — many rolls can share it.",
  "A roll's metres left stay correct wherever the roll moves.",
  "Print a roll label right from the roll page, or many at once from Inventory → Barcode Labels.",
  "QC hold: rolls received with QC pending (finish QC on the goods receipt) or rejected at QC (send them back from Purchase Returns).",
];

/** Reusable Fabric Rolls ledger panel — rendered both inside Stock Overview -> Fabric -> By roll and on standalone /inventory/rolls. */
export function RollsPanel({ embedded = false }: { embedded?: boolean }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { stockLocations } = useReference();
  const list = useServerList<Roll, RollSummary>(listFetcher("/rolls"), { defaultSort: "received", defaultDir: "desc", filterKeys: ["status", "location_id"], defaultFilters: { status: "in_stock" }, tabKeys: ["status"] });
  const counts = list.summary?.counts ?? {};

  const columns: Column<Roll>[] = [
    { key: "roll", label: "Roll", sortKey: "roll", render: (r) => <div data-list-cell=""><p><strong className="font-mono">{r.roll_no}</strong><small>{r.supplier_lot ? `Mill lot ${r.supplier_lot}` : r.lot_no !== r.roll_no ? `Lot ${r.lot_no}` : "—"}</small></p></div> },
    { key: "fabric", label: "Fabric", sortKey: "fabric", render: (r) => <span>{r.fabric_name}<span className="block font-mono text-xs text-muted-foreground">{r.variant_sku}{r.colour ? ` · ${r.colour}` : ""}</span></span> },
    { key: "left", label: "Metres left", sortKey: "left", align: "right", render: (r) => <LeftBar left={r.metres_left} of={r.metres_received} /> },
    { key: "where", label: "Location", render: (r) => r.location_name ?? <span className="text-muted-foreground">—</span> },
    { key: "spec", minor: true, label: "Width / shade", render: (r) => [r.width_in ? `${r.width_in}"` : null, r.shade].filter(Boolean).join(" · ") || "—" },
    { key: "cuts", minor: true, label: "Cuts", align: "right", render: (r) => r.cuts || "—" },
    { key: "received", label: "Received", sortKey: "received", render: (r) => formatDate(r.created_at) },
    { key: "state", label: "State", render: (r) => <StatusBadge value={r.state} label={ROLL_STATE_LABEL[r.state]} /> },
  ];

  return (
    <div className="space-y-4">
      <FigureRow items={[
        { label: "Rolls in stock", value: counts.in_stock ?? 0 },
        { label: "Metres on rolls", value: metres(list.summary?.metres_in_stock ?? 0) },
        { label: "Used up", value: counts.consumed ?? 0 },
        { label: "Scrapped", value: counts.scrapped ?? 0, tone: counts.scrapped ? "warn" : "default" },
      ]} />
      <div>
        <ListTabs ariaLabel="Roll state" value={list.filters.status ?? "in_stock"} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[
            { value: "in_stock", label: "In stock", count: counts.in_stock },
            { value: "in_transit", label: "In transit", count: counts.in_transit },
            { value: "held", label: "QC hold", count: counts.held },
            { value: "returned_to_supplier", label: "Returned to supplier", count: counts.returned_to_supplier },
            { value: "consumed", label: "Used up", count: counts.consumed },
            { value: "scrapped", label: "Scrapped", count: counts.scrapped },
            { value: "all", label: "All", count: counts.all },
          ]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Scan a roll, or search roll no, mill lot, fabric…" rowHref={(r) => `/inventory/rolls/${r.id}`} rowLabel={(r) => r.roll_no} itemLabel="rolls"
          rowActions={(r) => <DropdownMenuItem onSelect={() => navigate(`/inventory/rolls/${r.id}`)}>Open</DropdownMenuItem>}
          searchAction={<CameraScanButton onScan={list.setSearch} />}
          mainFilter={<FilterSelect icon={MapPin} value={list.filters.location_id} onChange={(v) => list.setFilter("location_id", v)} allLabel="All locations" options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))} />} />
      </div>
      {!embedded && <Checks items={ROLL_CHECKS} />}
    </div>
  );
}

/** IN-04 Fabric Rolls — redirects to Stock Overview -> Fabric -> By roll when the login can open stock. */
export default function Rolls() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const open = params.get("open");
  if (open && /^\d+$/.test(open)) {
    return <Navigate to={`/inventory/rolls/${open}`} replace />;
  }
  if (can("stock.view")) {
    const next = new URLSearchParams(params);
    next.set("category", "fabric");
    next.set("view", "rolls");
    return <Navigate to={`/inventory/stock?${next.toString()}`} replace />;
  }
  const canMake = can(["stock.adjust", "purchase.receive", "cutting.manage"]);

  return (
    <Screen code="IN-04" title="Fabric Rolls" description="Every roll by its barcode: metres left, where it is, what was cut from it."
      actions={canMake && <Button onClick={() => navigate("/inventory/rolls/new")}><Split className="h-4 w-4" /> Measure into rolls</Button>}>
      <RollsPanel />
    </Screen>
  );
}

function LeftBar({ left, of }: { left: number; of: number }) {
  const pct = of > 0 ? Math.max(0, Math.min(100, (left / of) * 100)) : 0;
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="tabular-nums font-semibold">{metres(left)}<span className="ml-1 text-xs font-normal text-muted-foreground">of {metres(of)}</span></span>
      <span className="h-1.5 w-24 overflow-hidden rounded-full bg-muted"><span className={cn("block h-full rounded-full", pct < 15 ? "bg-warning" : "bg-primary")} style={{ width: `${pct}%` }} /></span>
    </span>
  );
}

export function RollDrawer({ id, onClose, onCut }: { id: number | null; onClose: () => void; onCut: (r: RollDetail) => void }) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const r = useFetch<RollDetail>(id ? `/rolls/${id}` : null);
  const roll = r.data;
  const [tab, setTab] = useState("locations");
  const [waste, setWaste] = useState(false);
  const [editSpecs, setEditSpecs] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [labelSize, setLabelSize] = useState<LabelSize>("38x25");
  const [printAt, setPrintAt] = useState<number | null>(null);
  const [reprintMode, setReprintMode] = useState(false);
  const [reprintReason, setReprintReason] = useState("");
  const [printBusy, setPrintBusy] = useState(false);
  const canEditSpecs = can(["stock.adjust", "purchase.receive", "cutting.manage"]);
  useEffect(() => {
    if (roll && !printAt) {
      setPrintAt(roll.location_id ?? roll.home_location_id ?? stockLocations[0]?.id ?? null);
    }
  }, [roll, printAt, stockLocations]);
  const rollLabelEntry = roll ? [{
    key: `r${roll.id}`,
    copies: 1,
    label: {
      title: roll.fabric_name,
      detail: `Roll ${roll.roll_no} · ${metres(roll.metres_left > 0 ? roll.metres_left : (roll.metres_held ?? roll.metres_received))}`,
      lot: roll.supplier_lot?.trim() || (roll.lot_no && roll.lot_no !== roll.roll_no ? roll.lot_no : null),
      shade: roll.shade?.trim() || null,
      width: roll.width_in != null && Number(roll.width_in) > 0 ? `${roll.width_in} in` : null,
      barcode: roll.barcode,
    },
  }] : [];
  const handleRollPrint = async () => {
    if (!roll || !printAt || printBusy) return;
    setPrintBusy(true);
    try {
      await api.post(
        "/label-prints",
        {
          location_id: printAt,
          lines: [{ roll_id: roll.id, source_kind: "roll", qty: 1 }],
          reprint: reprintMode,
          reason: reprintReason.trim() || null,
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      toast.success(`Roll label ${roll.roll_no} logged`);
      setPrintOpen(false);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPrintBusy(false);
    }
  };
  const step: NextStep | null = !roll ? null : ({
    in_stock: { title: `${metres(roll.metres_left)} ready to cut`, detail: "Plan a cut to see how many pieces this roll gives.", action: "cut" },
    in_transit: { title: "The roll is on its way", detail: "It can be cut after the other location receives it.", action: null },
    pending_qc: { title: "Finish the quality check", detail: "The roll can be used after its goods receipt is checked.", action: "qc" },
    rejected: { title: "Send this roll back", detail: "It failed the quality check.", action: "return" },
    returned_to_supplier: { title: "Returned to the supplier", detail: "Nothing more to do.", action: null, done: true },
    consumed: { title: "This roll is used up", detail: "Nothing more to do.", action: null, done: true },
    scrapped: { title: "This roll was scrapped", detail: "Nothing more to do.", action: null, done: true },
  } satisfies Record<Roll["state"], NextStep>)[roll.state] ?? null;

  return (
    <RecordDrawer open={!!id} onOpenChange={(o) => !o && onClose()} loading={r.loading} error={r.error}
      title={roll ? `Roll ${roll.roll_no}` : "Roll"} icon={Cylinder} badge={roll && <StatusBadge value={roll.state} label={ROLL_STATE_LABEL[roll.state]} />}
      subtitle={roll?.fabric_name}
      eyebrow={roll && "Fabric roll"}
      facts={roll ? [
        ...(roll.location_name ? [{ icon: MapPin, label: "Location", value: roll.location_name }] : []),
        ...(roll.width_in ? [{ icon: Ruler, label: "Width", value: `${roll.width_in}"` }] : []),
        ...(roll.shade ? [{ icon: Palette, label: "Shade", value: roll.shade }] : []),
        { icon: CalendarDays, label: "Received on", value: formatDate(roll.created_at) },
      ] : undefined}
      figures={roll ? [
        { label: "Metres left", value: metres(roll.metres_left), sub: roll.metres_received > 0 ? `${Math.round((roll.metres_left / roll.metres_received) * 100)}% of the roll` : undefined, icon: Cylinder },
        { label: "Received", value: metres(roll.metres_received), sub: roll.supplier_lot ? `mill lot ${roll.supplier_lot}` : "when it came in", icon: Ruler },
        { label: "In transit", value: metres(roll.metres_in_transit ?? 0), sub: "between locations", icon: Truck },
        { label: "Held (QC)", value: metres(roll.metres_held ?? 0), sub: roll.metres_held ? "cannot be cut yet" : "nothing held", tone: roll.metres_held ? "warn" : "default", icon: ShieldAlert },
      ] : undefined}
      next={roll && step && <NextStepBanner step={step} action={step.action === "cut" && can("cutting.view") ? <Button size="sm" onClick={() => onCut(roll)}><Scissors className="h-4 w-4" /> Plan a cut from this roll</Button>
        : step.action === "qc" && roll.grn_id && can("purchase.view") ? <Button size="sm" asChild><Link to={`/purchase/receipts/${roll.grn_id}`}>Open goods receipt</Link></Button>
        : step.action === "return" && roll.grn_id && can(["purchase.receive", "purchase.manage"]) ? <Button size="sm" asChild><Link to={`/purchase/returns/new?grn_id=${roll.grn_id}`}>Return to supplier</Link></Button> : undefined} />}
      side={roll && <>
        <Facts cols={2} items={[
          ["Barcode", <span className="font-mono">{roll.barcode}</span>], ["Fabric", roll.fabric_item_id ? <Link className="text-primary hover:underline" to={`/inventory/items/${roll.fabric_item_id}`}>{roll.fabric_name} ({roll.variant_sku})</Link> : `${roll.fabric_name} (${roll.variant_sku})`], ["Stock lot", <span className="font-mono">{roll.lot_no}</span>],
          ["GSM", roll.gsm != null ? String(roll.gsm) : null],
          ["Shrinkage %", roll.shrinkage_pct != null ? `${roll.shrinkage_pct}%` : null],
          ["Received at", <Link className="text-primary hover:underline" to={`/inventory/locations/${roll.home_location_id}`}>{roll.home_location_name}</Link>], ["Goods receipt", roll.grn_id ? <Link className="text-primary hover:underline" to={`/purchase/receipts/${roll.grn_id}`}>{roll.grn_no}</Link> : roll.grn_no], ["Supplier", roll.supplier_name],
        ]} />
        {roll.defect_notes && <Facts title="Notes" cols={2} items={[["Defects", roll.defect_notes]]} />}
      </>}
      actions={roll && <>
        {can("labels.print") && <Button size="sm" variant="outline" onClick={() => { setReprintMode(false); setReprintReason(""); setPrintOpen(true); }}><Printer className="h-4 w-4" /> Print label</Button>}
        {canEditSpecs && <Button size="sm" variant="outline" onClick={() => setEditSpecs(true)}><Pencil className="h-4 w-4" /> Edit specs</Button>}
        {roll.state === "in_stock" && (can("stock.adjust") || can("cutting.manage") || can("pos.use")) && <Button size="sm" variant="outline" onClick={() => setWaste(true)}><Trash className="h-4 w-4" /> Record waste</Button>}
      </>}>
      {printOpen && roll && (
        <LabelPrintPreviewDialog
          open
          onOpenChange={(o) => !o && setPrintOpen(false)}
          title={`Print label — ${roll.roll_no}`}
          entries={rollLabelEntry}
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
          onPrintNow={handleRollPrint}
        />
      )}
      {editSpecs && roll && <EditRollSpecsDialog roll={roll} onClose={() => setEditSpecs(false)} onDone={() => { setEditSpecs(false); r.reload(); }} />}
      {waste && roll && <WasteDialog roll={roll} onClose={() => setWaste(false)} onDone={() => { setWaste(false); r.reload(); }} />}
      {roll && <>
        <DetailTabs value={tab} onValueChange={setTab} tabs={[{ value: "locations", label: "Stock by location" }, { value: "cuts", label: "Cuts from this roll", count: roll.cuts.length }, { value: "history", label: "History", count: roll.movements.length }]} />
        {tab === "locations" && <DrawerSection title="Stock by location">
          <MiniTable rows={roll.places ?? []} empty="Nothing left on this roll" columns={[{ label: "Location", render: (p) => <Link className="text-primary hover:underline" to={`/inventory/locations/${p.location_id}`}>{p.location_name}</Link> }, { label: "Type", render: (p) => <StatusBadge value={p.location_type} /> }, { label: "Metres", align: "right", render: (p) => metres(p.on_hand) }]} />
        </DrawerSection>
        }
        {tab === "cuts" && <DrawerSection title="Cuts from this roll">
          <MiniTable rows={roll.cuts} defaultSort="cut_date" defaultDir="desc" empty="Not cut yet" columns={[
            { label: "Cut", sortKey: "cut_date", render: (c) => <Link to={`/production/cutting/${c.id}`} className="font-medium text-primary hover:underline">{c.cut_no}<span className="block text-xs text-muted-foreground">{formatDate(c.cut_date)}</span></Link> },
            { label: "For", render: (c) => `${c.output_name}${c.school_name ? ` · ${c.school_name}` : ""}` },
            { label: "Pieces", align: "right", render: (c) => metres(c.metres_pieces) }, { label: "Wastage", align: "right", render: (c) => metres(c.metres_wastage) },
            { label: "Left", align: "right", render: (c) => <span>{metres(c.metres_left)}{c.remnant_action === "scrap" && <span className="block text-xs text-muted-foreground">scrapped</span>}</span> },
          ]} />
        </DrawerSection>
        }
        {tab === "history" && <DrawerSection title="History">
          <MiniTable rows={roll.movements} defaultSort="moved_at" defaultDir="desc" columns={[
            { label: "When", sortKey: "moved_at", render: (m) => formatDateTime(m.moved_at) }, { label: "What", render: (m) => <span>{m.movement_label}{m.reason && <span className="block text-xs text-muted-foreground">{m.reason}</span>}</span> },
            { label: "Location", render: (m) => m.location_name }, { label: "Metres", align: "right", render: (m) => <span className={m.qty < 0 ? "text-destructive" : "text-success"}>{m.qty > 0 ? "+" : ""}{metres(m.qty)}</span> },
          ]} />
        </DrawerSection>}
      </>}
    </RecordDrawer>
  );
}

/** Edit roll-level quality and fabric specifications (GSM, shrinkage %, defect notes, width, shade, mill lot). */
function EditRollSpecsDialog({ roll, onClose, onDone }: { roll: RollDetail; onClose: () => void; onDone: () => void }) {
  const [supplierLot, setSupplierLot] = useState(roll.supplier_lot ?? "");
  const [widthIn, setWidthIn] = useState(roll.width_in != null ? String(roll.width_in) : "");
  const [shade, setShade] = useState(roll.shade ?? "");
  const [gsm, setGsm] = useState(roll.gsm != null ? String(roll.gsm) : "");
  const [shrinkage, setShrinkage] = useState(roll.shrinkage_pct != null ? String(roll.shrinkage_pct) : "");
  const [defectNotes, setDefectNotes] = useState(roll.defect_notes ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog
      size="md"
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit specs — ${roll.roll_no}`}
      submitLabel="Save specs"
      onFieldErrors={setErrors}
      onSubmit={async () => {
        const r = await api.put(`/rolls/${roll.id}`, {
          supplier_lot: supplierLot.trim() || null,
          width_in: widthIn.trim() === "" ? null : Number(widthIn),
          shade: shade.trim() || null,
          gsm: gsm.trim() === "" ? null : Number(gsm),
          shrinkage_pct: shrinkage.trim() === "" ? null : Number(shrinkage),
          defect_notes: defectNotes.trim() || null,
        });
        onDone();
        return r;
      }}
    >
      <FieldGroup cols={2}>
        <Field label="GSM" error={errors.gsm}>
          <Input inputMode="decimal" value={gsm} onChange={(e) => setGsm(e.target.value)} placeholder="e.g. 180" />
        </Field>
        <Field label="Shrinkage %" error={errors.shrinkage_pct} hint="0 to 100%">
          <Input inputMode="decimal" value={shrinkage} onChange={(e) => setShrinkage(e.target.value)} placeholder="e.g. 2.5" />
        </Field>
        <Field label="Width (in)" error={errors.width_in}>
          <Input inputMode="decimal" value={widthIn} onChange={(e) => setWidthIn(e.target.value)} placeholder="e.g. 58" />
        </Field>
        <Field label="Shade" error={errors.shade}>
          <Input value={shade} onChange={(e) => setShade(e.target.value)} placeholder="e.g. A1 / Navy" />
        </Field>
        <Field label="Mill lot" error={errors.supplier_lot} className="sm:col-span-2">
          <Input value={supplierLot} onChange={(e) => setSupplierLot(e.target.value)} placeholder="Mill batch / lot number" />
        </Field>
      </FieldGroup>
      <Field label="Defect notes" error={errors.defect_notes}>
        <Textarea rows={3} value={defectNotes} onChange={(e) => setDefectNotes(e.target.value)} placeholder="Weaving flaws, edge shade variation, stains…" />
      </Field>
    </FormDialog>
  );
}

/** Waste found on a roll (a stained end, a fault), recorded on its own — never mixed into a sale (brief v2 I2). */
function WasteDialog({ roll, onClose, onDone }: { roll: RollDetail; onClose: () => void; onDone: () => void }) {
  const places = roll.places ?? [];
  const [loc, setLoc] = useState<number | null>(places[0]?.location_id ?? null);
  const [m, setM] = useState("");
  const [reason, setReason] = useState("");
  const here = places.find((p) => p.location_id === loc)?.on_hand ?? 0;
  return (
    <FormDialog size="sm" open onOpenChange={(o) => !o && onClose()} title={`Record waste on ${roll.roll_no}`} confirmSubmit={{ title: (`Record waste on ${roll.roll_no}`) + "?", body: "The entered waste metres will be permanently deducted from this roll.", confirmLabel: "Record waste", destructive: true }} submitLabel="Record waste" disabled={!loc || !(Number(m) > 0) || Number(m) > here || !reason.trim()}
      description="The roll's metres go down by the waste, with who and why. A sale is never used for this."
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post(`/rolls/${roll.id}/waste`, { location_id: loc, metres: Number(m), reason: reason.trim() }, { idempotencyKey }); onDone(); return r; }}>
      <FieldGroup cols={2}>
        <Field label="Where the roll is" required>
          <SegmentedControl value={loc ? String(loc) : ""} onChange={(v) => setLoc(Number(v))} options={places.map((p) => ({ value: String(p.location_id), label: `${p.location_name} · ${metres(p.on_hand)}` }))} />
        </Field>
        <Field label="Metres wasted" required hint={`At most ${metres(here)}`}><NumberStepper value={m} onChange={setM} uom="m" step={0.1} max={here} autoFocus /></Field>
      </FieldGroup>
      <Field label="Reason" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Stained end, weaving fault…" /></Field>
    </FormDialog>
  );
}

interface UnrolledLot { lot_no: string; metres: number }
interface UnrolledStock { loose: number; lots: UnrolledLot[] }

/** Loose or unrolled fabric measured into rolls (opening stock, an old receipt without rolls), or an existing lot given a single roll label.
 *  Opens on its own page (/inventory/rolls/new, RollsMeasurePage). */
export function SplitDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { stockLocations } = useReference();
  const [mode, setMode] = useState<"split" | "register">("split");
  const [variant, setVariant] = useState<number | null>(null);
  const [loc, setLoc] = useState<number | null>(stockLocations.find((l) => l.type === "warehouse")?.id ?? null);
  const [fromLot, setFromLot] = useState("");
  const [unrolled, setUnrolled] = useState<UnrolledStock | null>(null);
  const [lengths, setLengths] = useState<number[]>([]);
  const [lot, setLot] = useState("");
  const [supplierLot, setSupplierLot] = useState("");
  const [width, setWidth] = useState("");
  const [shade, setShade] = useState("");

  useEffect(() => {
    setFromLot("");
    if (!variant || !loc) {
      setUnrolled(null);
      return;
    }
    let active = true;
    api.get<UnrolledStock>("/rolls/unrolled", { variant_id: variant, location_id: loc })
      .then((res) => { if (active) setUnrolled(res.data ?? { loose: 0, lots: [] }); })
      .catch(() => { if (active) setUnrolled(null); });
    return () => { active = false; };
  }, [variant, loc]);

  const selectedLot = unrolled?.lots.find((l) => l.lot_no === fromLot) ?? null;
  const availableMetres = unrolled ? (selectedLot ? selectedLot.metres : unrolled.loose) : null;
  const totalEntered = Math.round(lengths.reduce((s, n) => s + n, 0) * 1000) / 1000;
  const leftover = availableMetres !== null ? Math.round((availableMetres - totalEntered) * 1000) / 1000 : null;
  const overLimit = availableMetres !== null && totalEntered > availableMetres + 0.0005;

  const fromOptions = [
    {
      value: "",
      label: unrolled ? `Loose metres (no lot) — ${metres(unrolled.loose)}` : "Loose metres (no lot)",
    },
    ...(unrolled?.lots ?? []).map((l) => ({
      value: l.lot_no,
      label: `Lot ${l.lot_no} — ${metres(l.metres)}`,
    })),
  ];

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Measure fabric into rolls" confirmSubmit={{ title: ("Measure fabric into rolls") + "?", body: "The entered fabric lengths will be registered as rolls at the selected location.", confirmLabel: mode === "split" ? `Make ${lengths.length || ""} roll${lengths.length === 1 ? "" : "s"}` : "Register roll" }} size="lg" submitLabel={mode === "split" ? `Make ${lengths.length || ""} roll${lengths.length === 1 ? "" : "s"}` : "Register roll"}
      disabled={!variant || !loc || (mode === "split" ? !lengths.length || overLimit : !lot)}
      summary={<FormSummary rows={[
        { label: "Rolls", value: mode === "split" ? lengths.length : lot ? 1 : 0 },
        { label: "Available", value: availableMetres != null ? metres(availableMetres) : "—" },
        ...(mode === "split" ? [{ label: "Left after measuring", value: leftover != null ? metres(leftover) : "—" }] : []),
      ]} />}
      onSubmit={async ({ idempotencyKey }) => {
        const extra = { supplier_lot: supplierLot.trim() || null, width_in: width || null, shade: shade || null };
        const r = mode === "split"
          ? await api.post("/rolls/split", {
              variant_id: variant,
              location_id: loc,
              ...(fromLot ? { from_lot: fromLot } : {}),
              rolls: lengths.map((m) => ({ metres: m, ...extra })),
            }, { idempotencyKey })
          : await api.post("/rolls/register", { variant_id: variant, location_id: loc, lot_no: lot, ...extra }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <SegmentedControl value={mode} onChange={setMode} ariaLabel="How" options={[
        { value: "split", label: "Split into rolls", icon: Split, hint: "Loose metres or an unrolled lot divided into separate rolls" },
        { value: "register", label: "Label an existing lot", icon: Tag, hint: "One existing lot becomes one uncut roll" },
      ]} />
      <FieldGroup title="Fabric and location" cols={2}>
        <Field label="Fabric" required><VariantPicker value={variant} onChange={(v) => { setVariant(v?.id ?? null); setFromLot(""); }} types={["fabric"]} locationId={loc ?? undefined} /></Field>
        <Field label="Location" required><LocationSelect value={loc} onChange={(v) => { setLoc(v); setFromLot(""); }} types={["warehouse", "shop", "stall", "unit"]} mine /></Field>
      </FieldGroup>
      {mode === "split" ? (
        <FieldGroup title="Rolls to make" cols={1}>
          <Field label="From" hint={unrolled ? (selectedLot ? `Lot ${selectedLot.lot_no} here: ${metres(selectedLot.metres)}` : `Loose here: ${metres(unrolled.loose)}`) : "Choose fabric and location first"}>
            <NativeSelect value={fromLot} disabled={!variant || !loc} onChange={setFromLot} options={fromOptions} />
          </Field>
          {unrolled && availableMetres !== null && (
            <div className={cn("flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs", overLimit ? "border-destructive/50 bg-destructive/5 text-destructive" : "bg-muted/30 text-muted-foreground")}>
              <span>
                {selectedLot ? `Lot ${selectedLot.lot_no} here:` : "Loose here:"}{" "}
                <strong className="text-foreground tabular-nums">{metres(availableMetres)}</strong>
                {unrolled.loose <= 0 && !fromLot && unrolled.lots.length > 0 && " · Pick an unrolled lot above to split it into rolls"}
              </span>
              {lengths.length > 0 && leftover !== null && (
                <span className={cn("font-medium tabular-nums", overLimit ? "text-destructive" : leftover === 0 ? "text-success" : "text-foreground")}>
                  {overLimit ? `${metres(Math.abs(leftover))} over limit` : `${metres(leftover)} left after these rolls`}
                </span>
              )}
            </div>
          )}
          <Field label="Roll lengths" required hint="Type each length and press Enter. For many equal rolls type 20x50 (20 rolls of 50 m). The total cannot be more than the stock chosen above.">
            <RollLengths value={lengths} onChange={setLengths} expected={availableMetres ?? undefined} />
          </Field>
        </FieldGroup>
      ) : (
        <FieldGroup title="Lot to label" cols={1}>
          <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
            <span><strong>Makes one roll.</strong> Use this only if the whole lot is one uncut roll. To split a lot (e.g. 1,000 m across 20 rolls), switch to <strong>Split into rolls</strong> and pick the lot under <strong>From</strong>.</span>
          </div>
          <Field label="Lot number" required hint="As it shows in Stock Overview">
            <Input value={lot} onChange={(e) => setLot(e.target.value)} autoFocus className="max-w-[12rem]" />
          </Field>
          {unrolled && unrolled.lots.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>Unrolled lots here:</span>
              {unrolled.lots.map((l) => (
                <Button key={l.lot_no} type="button" size="sm" variant={lot === l.lot_no ? "default" : "outline"} onClick={() => setLot(l.lot_no)} className="h-7 px-2 font-mono text-xs">
                  {l.lot_no} ({metres(l.metres)})
                </Button>
              ))}
            </div>
          )}
        </FieldGroup>
      )}
      <FieldGroup title="More details" collapsible summary="Mill lot, width and shade" cols={2}>
        <Field label="Mill lot / batch no."><Input value={supplierLot} onChange={(e) => setSupplierLot(e.target.value)} placeholder="MILL-88" /></Field>
        <Field label="Width (inches)"><NumberStepper allowDecimal step={0.5} uom="in" value={width} onChange={setWidth} placeholder="58" /></Field>
        <Field label="Shade"><Input value={shade} onChange={(e) => setShade(e.target.value)} placeholder="Navy, batch A…" /></Field>
      </FieldGroup>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Cylinder className="h-3.5 w-3.5" /> Each roll gets its own number and barcode (RL-…); the location's total metres do not change.</p>
    </FormDialog>
  );
}
