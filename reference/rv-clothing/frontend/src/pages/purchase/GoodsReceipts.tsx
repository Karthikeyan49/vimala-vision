import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { grnNextStep } from "@/lib/nextSteps";
import { useEffect, useId, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Ban, ClipboardCheck, Eye, PackageCheck, PackagePlus, Pencil, Plus, Printer, Scale, Tag, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { CardTable } from "@/components/erp/CardTable";
import { Pipeline } from "@/components/erp/Pipeline";
import { FormSummary } from "@/components/erp/FormSections";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LineEditor, type LineColumn } from "@/components/erp/LineEditor";
import { LocationSelect, PartyPicker, VariantPicker, combinedPickerPage, pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { hasSupplierDoc, ReceiptLocationFields, useReceiptLocation } from "./PurchaseLocations";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { RecordCombobox } from "@/components/RecordCombobox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { newIdempotencyKey } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { EXPORTS } from "@/lib/exportColumns";
import { FieldLabelContext } from "@/lib/fieldLabel";
import { formatDate, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CountsSummary } from "@/types/common";
import { lineQuantity, purchaseSteps, SupplierFilter } from "./shared";
import { AttachmentsPanel, SamplePhotoThumb } from "./AttachmentsPanel";
import { FabricRollEditor, type FabricLotEntry } from "./FabricRollEditor";
import {
  applySizeStep,
  buildDirectReceiptLinePayload,
  chunkReceiptLines,
  emptyReceiptDoc,
  emptyTransportAgent,
  extractLineErrors,
  fabricEnteredMetres,
  marginFromSale,
  netUnitRate,
  receiptDocPayload,
  recomputeFabricQuantities,
  roundQty,
  saleFromMargin,
  transportPayload,
  type FabricBlockValue,
  type LastPurchaseMeta,
  type PoForReceipt,
  isFabricReceiptLine,
  type ReceiptDefaults,
  type ReceiptDocValues,
  type TransportAgentValues,
  type VariantReceiptMeta,
} from "./receiptHelpers";
import {
  LastPurchaseHint,
  ReceiptDocFields,
  ReceiptPricingHeader,
  TransportAgentFields,
} from "./ReceiveDialog";

interface RfqSampleSummary {
  id: number; sample_no: string; round_no?: number; status: string; sample_ref: string | null; score: number | null;
  checks: Record<string, boolean | string> | null; notes: string | null;
  received_on: string | null; checked_at: string | null; checked_by_name: string | null;
  photo_id?: number | null; photo_count?: number;
}
interface GrnRow { id: number; grn_no: string; receipt_date: string; status: string; supplier_bill_no: string | null; po_id: number | null; po_no: string | null; direct: boolean; supplier_name: string; location_name: string; lots: string | null; uoms?: string | null; received: number; accepted: number; rejected: number; returned: number; value: number; taxable_value?: number; value_with_gst?: number; landed: number; replaces_return_id?: number | null; replaces_return_no?: string | null; billable_value?: number }
/** Billed − counted at receipt (brief v2 I3): waits for the supplier until settled. */
export interface ReceiptDiff {
  id: number; grn_id: number; grn_no: string; supplier_id?: number; receipt_date: string; supplier_bill_no: string | null; supplier_name: string; location_name: string; label: string; uom: string;
  kind: "shortage" | "excess" | "wrong_item"; qty: number; rate: number; value: number; status: string; resolution_note: string | null; resolved_by_name: string | null; resolved_at: string | null;
  qty_billed: number | null; qty_received: number | null; ref_grn_id?: number | null; ref_grn_no: string | null; ref_return_id?: number | null; ref_return_no: string | null; ref_debit_note_id?: number | null; ref_dn_no?: string | null; approval_id?: number | null;
}
const DIFF_KIND: Record<string, string> = { shortage: "Shortage", excess: "Excess", wrong_item: "Wrong item" };
const DIFF_STATUS: Record<string, string> = { awaiting: "Awaiting supplier", pending_approval: "Waiting for approval", supplier_sent: "Supplier sent it", debit_note: "Debit note", written_off: "Written off", accepted: "Kept" };
// eslint-disable-next-line react-refresh/only-export-components
export const QC_REJECT_REASONS: Record<string, string> = {
  shade_mismatch: "Shade mismatch",
  stain: "Stain / soil",
  weaving_fault: "Weaving / fabric fault",
  stitching_defect: "Stitching defect",
  measurement_defect: "Measurement / size defect",
  wrong_item: "Wrong item",
  damaged: "Damaged in transit",
  other: "Other",
};
interface GrnLine { qty_billed?: number | null; packs?: number | null; pack_qty?: number | null; id: number; po_line_id: number | null; variant_id: number; variant_sku: string; size: string | null; item_name: string; item_type?: string | null; barcode_per_piece?: boolean; label: string; uom: string; lot_no: string; roll_id?: number | null; roll_no?: string | null; supplier_lot?: string | null; width_in?: number | null; shade?: string | null; design_no?: string | null; discount_pct?: number | null; qty_received: number; qty_accepted: number; qty_rejected: number; qty_returned: number; actual_metres: number | null; qc_status: string; qc_checked_by_name?: string | null; qc_checked_at?: string | null; rejection_reason_code?: string | null; qc_remarks?: string | null; rate: number; tax_rate: number; landed_amount: number; landed_rate: number | null; rfq_sample_id?: number | null; rfq_sample?: RfqSampleSummary | null; replaces_return_line_id?: number | null; replaces_return_id?: number | null; replaces_return_no?: string | null; replaces_qty?: number; billable_qty?: number; billable_amount?: number; margin_pct?: number | null; sale_rate?: number | null; wholesale_rate?: number | null; wholesale_rule_id?: number | null; wholesale_rule_name?: string | null; mrp?: number | null; variant_mrp?: number | null; price_rule_id?: number | null; price_rule_name?: string | null; price_tax_included?: boolean }
interface LandedCost { id: number; lc_no: string; description: string; amount: number; basis: string; bill_ref: string | null; supplier_bill_id?: number | null; supplier_bill_no?: string | null; expense_id?: number | null; expense_no?: string | null; lc_date: string; supplier_name: string | null; lines: { grn_line_id: number; label: string; amount: number; qty_basis: number }[] }
interface GrnRollSummary { id: number; roll_no: string; lot_no: string; supplier_lot: string | null; metres_received: number; metres_left: number; width_in: number | null; shade: string | null; barcode: string }
interface GrnDetail {
  id: number; grn_no: string; po_id: number | null; po_no: string | null; po_freight?: number | null; direct: boolean; supplier_id: number; supplier_name: string; location_name: string; location_id: number; receipt_date: string; supplier_bill_no: string | null; supplier_bill_date?: string | null; due_days?: number | null; dc_no?: string | null; dc_date?: string | null; status: string; remarks: string | null; created_by_name: string | null;
  taxable_value?: number; tax_amount?: number; value_with_gst?: number; place_of_supply_label?: string; gst?: { cgst: number; sgst: number; igst: number; intra: boolean };
  roll_count?: number; rolls?: GrnRollSummary[];
  label_jobs?: { id: number; job_no: string; status: string; labels: number }[];
  label_qty_uncovered?: number;
  piece_barcode_count?: number;
  work_order_id?: number | null; work_order_no?: string | null;
  challans?: { id: number; challan_no: string; issue_date: string; status: string; value: number }[];
  set_sale_prices?: boolean; default_margin_pct?: number | null; average_margin_pct?: number | null;
  wholesale_margin_pct?: number | null; size_step_pct?: number | null;
  season_from?: string | null; season_to?: string | null; season_discount_pct?: number | null;
  season_promotion_id?: number | null; season_promotion_name?: string | null; season_promotion_status?: string | null;
  transporter?: string | null; lr_no?: string | null; lr_date?: string | null; bundles?: number | null;
  agent_party_id?: number | null; agent_name?: string | null; agent_pct?: number | null;
  cash_discount_days?: number | null; cash_discount_pct?: number | null;
  cancel_reason: string | null; cancelled_by_name: string | null; cancelled_at: string | null; cancel_blockers: string[]; landed_costs: LandedCost[]; landed_total: number; bills: { id: number; bill_no: string; bill_date: string; total: number; paid: number; status: string }[];
  replaces_return_id?: number | null; replaces_return_no?: string | null; is_replacement?: boolean; billable_value?: number;
  differences: ReceiptDiff[];
  lines: GrnLine[]; returns: { id: number; return_no: string; purchase_return_no: string | null; dn_no: string | null; qty: number; from_bucket: string; reason: string; return_date: string; item_name: string; uom: string }[];
}

function formatGrnQty(val: number, uoms?: string | null): string {
  const parts = (uoms ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 1) return qty(val, parts[0]);
  if (parts.length > 1) return `${qty(val)} (mixed)`;
  return qty(val);
}

const fetchReceiptRows = listFetcher<GrnRow, CountsSummary>("/goods-receipts");
const fetchReceipts = ({ receipt_type, ...params }: Record<string, string>) =>
  fetchReceiptRows(receipt_type === "direct" ? { ...params, status: "direct" } : params);

/** PU-02 Goods Receipts - receive against a PO or without one, record roll / lot metres, QC, landed cost, returns and cancellation. */
export default function GoodsReceipts() {
  const { can } = useAuth();
  const list = useServerList<GrnRow, CountsSummary>(fetchReceipts, { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "supplier_id", "receipt_type"], tabKeys: ["status"] });
  const navigate = useNavigate();
  const counts = list.summary?.counts ?? {};
  useOpenRedirect((id) => `/purchase/receipts/${id}`);
  const [diffTab, setDiffTab] = useState(false);
  const [openDiffs, setOpenDiffs] = useState<number | undefined>(undefined);
  useEffect(() => {
    listFetcher<ReceiptDiff, { counts: Record<string, number> }>("/receipt-differences")({ status: "open", per_page: "1" }).then((r) => setOpenDiffs(r.summary?.counts.open)).catch(() => undefined);
  }, [diffTab]);

  const columns: Column<GrnRow>[] = [
    { key: "no", label: "GRN no", sortKey: "grn_no", render: (r) => <span><strong>{r.grn_no}</strong>{r.lots && <small className="block max-w-52 break-words text-muted-foreground">{r.lots}</small>}</span> },
    { key: "po", label: "PO", render: (r) => <span>{r.po_no ?? <span className="text-muted-foreground">No PO</span>}{r.replaces_return_no && <span className="block text-[11px] font-medium text-primary">Replaces {r.replaces_return_no}</span>}</span> },
    { key: "supplier", label: "Supplier", sortKey: "supplier", render: (r) => <span>{r.supplier_name}<small className="block text-muted-foreground">{r.location_name}{r.supplier_bill_no ? ` · ${r.supplier_bill_no}` : ""}</small></span> },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.receipt_date) },
    { key: "received", label: "Received", align: "right", render: (r) => <span>
      {formatGrnQty(r.received, r.uoms)}
      {r.accepted !== r.received && <small className="block text-muted-foreground">{formatGrnQty(r.accepted, r.uoms)} accepted</small>}
      {r.rejected > 0 && <small className="block text-muted-foreground">{formatGrnQty(r.rejected, r.uoms)} rejected</small>}
    </span> },
    { key: "value", label: "Value (taxable)", sortKey: "value", align: "right", render: (r) => (r.status === "cancelled" ? "—" : <span>{inr(r.taxable_value ?? r.value, 0)}{r.value_with_gst != null && r.value_with_gst > (r.taxable_value ?? r.value) + 0.01 && <span className="block text-[11px] text-muted-foreground">{inr(r.value_with_gst, 0)} incl. GST</span>}{r.replaces_return_no && r.billable_value !== undefined && <span className="block text-[11px] text-primary">{r.billable_value > 0 ? `billable ${inr(r.billable_value, 0)}` : "non-billable"}</span>}{r.landed > 0 && <span className="block text-[11px] text-muted-foreground">+ {inr(r.landed, 0)} landed</span>}</span>) },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  return (
    <Screen code="PU-02" title="Goods Receipts" description="Receive goods, check what arrived and record the supplier bill."
      actions={<>
        <ListExport spec={EXPORTS.receipts} list={list} />
        {can("purchase.receive") && <Button variant="outline" onClick={() => navigate("/purchase/receipts/direct/new")}><PackagePlus className="h-4 w-4" /> Receive without PO</Button>}
        {can("purchase.receive") && <Button onClick={() => navigate("/purchase/receipts/new")}><PackageCheck className="h-4 w-4" /> Receive goods</Button>}
      </>}>
      <div>
        <ListTabs ariaLabel="Receipt status" value={diffTab ? "differences" : list.filters.status === "direct" ? "" : list.filters.status ?? ""} onValueChange={(v) => { if (v === "differences") setDiffTab(true); else { setDiffTab(false); list.setFilters({ status: v, receipt_type: "" }); } }}
          tabs={[{ value: "", label: "All receipts", count: counts.all }, { value: "pending_qc", label: "Pending QC", count: counts.pending_qc }, { value: "unbilled", label: "To bill", count: counts.unbilled }, { value: "rejected", label: "QC rejected", count: counts.rejected, badgeTone: counts.rejected ? "danger" : undefined }, { value: "accepted", label: "Accepted", count: counts.accepted },
            { value: "returned", label: "Returned", count: counts.returned }, { value: "cancelled", label: "Cancelled", count: counts.cancelled },
            { value: "differences", label: "Bill differences", count: openDiffs }]} />
        {diffTab ? <DifferencesList onOpenGrn={(id) => navigate(`/purchase/receipts/${id}`)} />
          : <ListShell list={list} columns={columns} searchPlaceholder="Search GRN, PO, supplier, bill or lot…" rowHref={(r) => `/purchase/receipts/${r.id}`} itemLabel="receipts"
            mainFilter={<SupplierFilter value={list.filters.supplier_id} onChange={(v) => list.setFilter("supplier_id", v)} />}
            moreFilters={<NativeSelect aria-label="Receipt type" placeholder="All receipt types" value={list.filters.receipt_type || (list.filters.status === "direct" ? "direct" : "")}
              options={[{ value: "direct", label: "Without PO" }]} onChange={(v) => list.setFilters({ receipt_type: v, status: "" })} />}
            rowLabel={(r) => r.grn_no} rowActions={(r) => r.status !== "cancelled" && <>
              {r.status !== "cancelled" && can("purchase.receive") && <DropdownMenuItem onSelect={() => navigate(`/purchase/receipts/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
              {r.status !== "cancelled" && <DropdownMenuItem onSelect={() => openPrintPreview(`/print/goods-receipts/${r.id}`, r.grn_no)}><Printer className="h-4 w-4" /> Print</DropdownMenuItem>}
            </>} rowClassName={(r) => (r.status === "cancelled" ? "opacity-60" : undefined)} />}
      </div>
    </Screen>
  );
}

/** Step 1 of receiving on its page (/purchase/receipts/new, ReceiveFormPage): which open PO the goods came on. */
export function PickPoDialog({ onClose, onPicked }: { onClose: () => void; onPicked: (po: PoForReceipt) => void }) {
  const [supplier, setSupplier] = useState<{ id: number; name: string } | null>(null);
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<{ id: number; po_no: string; supplier_name: string; expected_date: string }>(
    (search, page) => combinedPickerPage("/purchase-orders", ["awaiting", "part_received"].map((status) => ({ status, supplier_id: supplier?.id, search })), page),
    [supplier?.id],
  );
  const [id, setId] = useState("");
  const [picked, setPicked] = useState<import("@/components/RecordCombobox").ComboOption | null>(null);
  const options = rows.map((p) => ({ value: String(p.id), label: p.po_no, hint: p.supplier_name, meta: `ETA ${formatDate(p.expected_date)}` }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Receive goods" size="sm" submitLabel="Continue" disabled={!id}
      onSubmit={async () => { const r = await api.get<PoForReceipt>(`/purchase-orders/${id}`); onPicked(r.data); return { keepOpen: true, resetDirty: true }; }}>
      <Field label="Supplier (optional)" hint="Filter open POs to one supplier">
        <PartyPicker
          role="supplier"
          create={false}
          value={supplier?.id ?? null}
          selectedLabel={supplier?.name}
          placeholder="All suppliers"
          onChange={(p) => {
            setSupplier(p ? { id: p.id, name: p.name } : null);
            setId("");
            setPicked(null);
          }}
        />
      </Field>
      <Field label="Linked PO" required hint="A PO waiting for approval cannot be received yet.">
        <RecordCombobox value={id} onChange={(v) => { setId(v); setPicked(options.find((o) => o.value === v) ?? null); }} placeholder="Choose an open PO…" options={options}
          selectedOption={picked} onSearch={search} loading={loading} onLoadMore={loadMore} hasMore={hasMore} total={total} />
      </Field>
    </FormDialog>
  );
}

interface DLine {
  rowKey: string; isExtraBatch?: boolean;
  variant_id: number | null; item_id?: number | null; sort_order?: number | null;
  label?: string; item_type?: string; uom?: string; qty: string; rate: string; discount_pct: string; tax_rate: string;
  qc: string; rejected: string; lot_no: string; supplier_lot: string; width_in: string; shade: string; design_no: string; rolls: number[]; billed: string;
  no_rolls_mode: boolean; billed_touched: boolean; pricing_touched?: boolean;
  margin_pct: string; sale_rate: string; wholesale_rate: string; mrp: string; initial_mrp: string;
  item_default_margin_pct?: number | null; last_purchase?: LastPurchaseMeta | null;
}
let directRowSeq = 1;
const nextDirectRowKey = () => `d-${directRowSeq++}`;
const blank = (): DLine => ({
  rowKey: nextDirectRowKey(),
  variant_id: null, item_id: null, sort_order: null, qty: "", rate: "", discount_pct: "", tax_rate: "5",
  qc: "passed", rejected: "", lot_no: "", supplier_lot: "", width_in: "", shade: "", design_no: "", rolls: [], billed: "",
  no_rolls_mode: false, billed_touched: false, pricing_touched: false,
  margin_pct: "", sale_rate: "", wholesale_rate: "", mrp: "", initial_mrp: "",
  item_default_margin_pct: null, last_purchase: null,
});

/** A local or cash purchase: no PO, the same QC, lots and fabric rolls. */
/** PU-02 receive without a PO — on its own page (DirectReceiptFormPage). */
export function DirectReceiptDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const canPrice = can("prices.manage");
  const { data: defaults } = useFetch<ReceiptDefaults>("/goods-receipts/defaults");
  const [supplier, setSupplier] = useState<{ id: number; name: string } | null>(null);
  const receiving = useReceiptLocation();
  const [date, setDate] = useState(todayIso());
  const [bill, setBill] = useState("");
  const [docFields, setDocFields] = useState<ReceiptDocValues>(emptyReceiptDoc);
  const [dueDaysTouched, setDueDaysTouched] = useState(false);
  const [remarks, setRemarks] = useState("");
  const [setSalePrices, setSetSalePrices] = useState(false);
  const [headerMargin, setHeaderMargin] = useState("");
  const [wholesaleMargin, setWholesaleMargin] = useState("");
  const [sizeStep, setSizeStep] = useState("");
  const [seasonFrom, setSeasonFrom] = useState("");
  const [seasonTo, setSeasonTo] = useState("");
  const [seasonDiscount, setSeasonDiscount] = useState("");
  const [pricingTouched, setPricingTouched] = useState(false);
  const [transport, setTransport] = useState<TransportAgentValues>(emptyTransportAgent);
  const [lines, setLines] = useState<DLine[]>([blank()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const tableUid = useId();
  const defaultMarginLoaded = defaults?.default_margin_pct;

  const toStepLines = (arr: DLine[]) => arr.map((l) => ({
    ...l,
    cost: netUnitRate(l.rate, l.discount_pct),
  }));

  useEffect(() => {
    if (!canPrice || pricingTouched || defaultMarginLoaded === undefined || defaultMarginLoaded === null) return;
    const dm = String(defaultMarginLoaded);
    setPricingTouched(true);
    setSetSalePrices(true);
    setHeaderMargin(dm);
    setLines((prev) => applySizeStep(toStepLines(prev.map((l) => {
      if (l.item_default_margin_pct != null || l.margin_pct !== "" || l.sale_rate !== "") return l;
      const cost = netUnitRate(l.rate, l.discount_pct);
      return { ...l, margin_pct: dm, pricing_touched: false, ...(cost > 0 ? { sale_rate: saleFromMargin(cost, dm) } : {}) };
    })), sizeStep));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPrice, pricingTouched, defaultMarginLoaded]);

  const applyHeaderMargin = (nextMargin: string) => {
    setPricingTouched(true);
    setHeaderMargin(nextMargin);
    if (nextMargin !== "") setSetSalePrices(true);
    setLines((prev) => applySizeStep(toStepLines(prev.map((l) => {
      const cost = netUnitRate(l.rate, l.discount_pct);
      return {
        ...l,
        margin_pct: nextMargin,
        pricing_touched: false,
        sale_rate: nextMargin !== "" && cost > 0 ? saleFromMargin(cost, nextMargin) : nextMargin === "" ? "" : l.sale_rate,
      };
    })), sizeStep));
  };

  const applyWholesaleMargin = (nextMargin: string) => {
    setWholesaleMargin(nextMargin);
    if (nextMargin !== "") setSetSalePrices(true);
    setLines((prev) => prev.map((l) => {
      const cost = netUnitRate(l.rate, l.discount_pct);
      return { ...l, pricing_touched: false, wholesale_rate: nextMargin === "" ? "" : cost > 0 ? saleFromMargin(cost, nextMargin) : l.wholesale_rate };
    }));
  };

  const applyStepPct = (nextStep: string) => {
    setSizeStep(nextStep);
    if (nextStep !== "") setSetSalePrices(true);
    setLines((prev) => applySizeStep(toStepLines(prev), nextStep));
  };

  const loadVariantMeta = (variantId: number, itemId: number | null) => {
    api.get<{ variants?: Record<string, VariantReceiptMeta> } & Partial<VariantReceiptMeta>>("/goods-receipts/variant-info", { variant_ids: String(variantId) })
      .then((res) => {
        const meta = res.data?.variants?.[String(variantId)] ?? (res.data?.item_id !== undefined ? (res.data as VariantReceiptMeta) : null);
        if (!meta) return;
        if (meta.default_margin_pct != null && canPrice) setSetSalePrices(true);
        setLines((prev) => applySizeStep(toStepLines(prev.map((l) => {
          if (l.variant_id !== variantId) return l;
          const cost = netUnitRate(l.rate, l.discount_pct);
          const effectiveMargin = !pricingTouched && meta.default_margin_pct != null
            ? String(meta.default_margin_pct)
            : (l.margin_pct !== "" ? l.margin_pct : (meta.default_margin_pct != null ? String(meta.default_margin_pct) : headerMargin));
          const nextSale = effectiveMargin !== "" && cost > 0 ? saleFromMargin(cost, effectiveMargin) : l.sale_rate;
          const nextWholesale = l.wholesale_rate !== "" ? l.wholesale_rate : (wholesaleMargin !== "" && cost > 0 ? saleFromMargin(cost, wholesaleMargin) : "");
          const initMrp = meta.mrp != null ? String(meta.mrp) : "";
          return {
            ...l,
            item_id: meta.item_id ?? itemId ?? l.item_id,
            sort_order: meta.sort_order ?? null,
            item_default_margin_pct: meta.default_margin_pct ?? null,
            last_purchase: meta.last_purchase ?? null,
            mrp: l.mrp === "" && meta.mrp != null ? String(meta.mrp) : l.mrp,
            initial_mrp: initMrp,
            margin_pct: effectiveMargin,
            sale_rate: nextSale,
            wholesale_rate: nextWholesale,
          };
        })), sizeStep));
      })
      .catch(() => undefined);
  };

  const handleLinesChange = (next: DLine[]) => {
    setErrors({});
    let smallestStepIdx: number | undefined;
    const updated = next.map((l, idx) => {
      if (idx >= lines.length) {
        const cost = netUnitRate(l.rate, l.discount_pct);
        if (canPrice && setSalePrices && headerMargin !== "" && l.margin_pct === "" && l.sale_rate === "") {
          return {
            ...l,
            margin_pct: headerMargin,
            ...(cost > 0 ? { sale_rate: saleFromMargin(cost, headerMargin) } : {}),
            ...(wholesaleMargin !== "" && cost > 0 ? { wholesale_rate: saleFromMargin(cost, wholesaleMargin) } : {}),
          };
        }
        return l;
      }
      const prev = lines[idx];
      const cost = netUnitRate(l.rate, l.discount_pct);
      const out = { ...l };
      if (out.qc !== prev.qc && out.qc !== "partial") {
        out.rejected = "";
      }
      if (l.margin_pct !== prev.margin_pct) {
        out.sale_rate = cost > 0 && l.margin_pct !== "" ? saleFromMargin(cost, l.margin_pct) : l.margin_pct === "" ? "" : out.sale_rate;
        smallestStepIdx = idx;
      } else if (l.sale_rate !== prev.sale_rate) {
        out.margin_pct = cost > 0 && l.sale_rate !== "" ? marginFromSale(cost, l.sale_rate) : l.sale_rate === "" ? "" : out.margin_pct;
        smallestStepIdx = idx;
      } else if (l.rate !== prev.rate || l.discount_pct !== prev.discount_pct) {
        if (cost > 0 && out.margin_pct !== "") out.sale_rate = saleFromMargin(cost, out.margin_pct);
        else if (cost > 0 && out.sale_rate !== "") out.margin_pct = marginFromSale(cost, out.sale_rate);
        if (wholesaleMargin !== "" && cost > 0) out.wholesale_rate = saleFromMargin(cost, wholesaleMargin);
        smallestStepIdx = idx;
      }
      return out;
    });
    setLines(smallestStepIdx !== undefined ? applySizeStep(toStepLines(updated), sizeStep, smallestStepIdx) : updated);
  };

  const updateLineAt = (idx: number, patch: Partial<DLine>) => {
    const next = lines.map((line, j) => (j === idx ? { ...line, ...patch } : line));
    handleLinesChange(next);
  };

  const updateFabricGroupAt = (headIdx: number, patch: Partial<DLine>, dropExtraIfNonFabric = false) => {
    if (dropExtraIfNonFabric) {
      setErrors({});
      setLines((prev) => {
        let end = headIdx;
        while (end + 1 < prev.length && prev[end + 1].isExtraBatch) end += 1;
        return [...prev.slice(0, headIdx), { ...prev[headIdx], ...patch }, ...prev.slice(end + 1)];
      });
      return;
    }
    let groupEnd = headIdx;
    while (groupEnd + 1 < lines.length && lines[groupEnd + 1].isExtraBatch) {
      groupEnd += 1;
    }
    const next = lines.map((line, j) => (j >= headIdx && j <= groupEnd ? { ...line, ...patch } : line));
    handleLinesChange(next);
  };

  const updateFabricAt = (idx: number, patch: Partial<FabricBlockValue>) => {
    setErrors({});
    setLines((prev) => {
      let smallestStepIdx: number | undefined;
      const mapped = prev.map((l, j) => {
        if (j !== idx) return l;
        const nextLine: DLine = { ...l };
        if (patch.supplier_lot !== undefined) nextLine.supplier_lot = patch.supplier_lot;
        if (patch.width_in !== undefined) nextLine.width_in = patch.width_in;
        if (patch.shade !== undefined) nextLine.shade = patch.shade;
        if (patch.design_no !== undefined) nextLine.design_no = patch.design_no;
        if (patch.wholesale_rate !== undefined) nextLine.wholesale_rate = patch.wholesale_rate;
        if (patch.mrp !== undefined) nextLine.mrp = patch.mrp;
        if (patch.pricing_touched !== undefined) nextLine.pricing_touched = patch.pricing_touched;
        if (patch.qty_billed !== undefined) nextLine.billed = patch.qty_billed;
        if (patch.billed_touched !== undefined) nextLine.billed_touched = patch.billed_touched;

        const cost = netUnitRate(nextLine.rate, nextLine.discount_pct);
        if (patch.margin_pct !== undefined) {
          nextLine.margin_pct = patch.margin_pct;
          nextLine.sale_rate = cost > 0 && patch.margin_pct !== "" ? saleFromMargin(cost, patch.margin_pct) : patch.margin_pct === "" ? "" : nextLine.sale_rate;
          smallestStepIdx = idx;
        } else if (patch.sale_rate !== undefined) {
          nextLine.sale_rate = patch.sale_rate;
          nextLine.margin_pct = cost > 0 && patch.sale_rate !== "" ? marginFromSale(cost, patch.sale_rate) : patch.sale_rate === "" ? "" : nextLine.margin_pct;
          smallestStepIdx = idx;
        }

        const fabricRes = recomputeFabricQuantities(
          {
            qc_status: l.qc,
            no_rolls_mode: l.no_rolls_mode,
            rolls: l.rolls,
            lot_no: l.lot_no,
            qty_received: l.qty,
            qty_accepted: "",
            qty_rejected: l.rejected,
            qty_billed: nextLine.billed,
            billed_touched: nextLine.billed_touched,
          },
          {
            ...(patch.qc_status !== undefined ? { qc_status: patch.qc_status } : {}),
            ...(patch.no_rolls_mode !== undefined ? { no_rolls_mode: patch.no_rolls_mode } : {}),
            ...(patch.rolls !== undefined ? { rolls: patch.rolls } : {}),
            ...(patch.lot_no !== undefined ? { lot_no: patch.lot_no } : {}),
            ...(patch.qty_received !== undefined ? { qty_received: patch.qty_received } : {}),
            ...(patch.qty_rejected !== undefined ? { qty_rejected: patch.qty_rejected } : {}),
          },
          { syncBilledToReceived: false },
        );
        nextLine.qc = fabricRes.qc_status;
        nextLine.no_rolls_mode = fabricRes.no_rolls_mode;
        nextLine.rolls = fabricRes.rolls;
        nextLine.lot_no = fabricRes.lot_no;
        nextLine.qty = fabricRes.qty_received;
        nextLine.rejected = fabricRes.qty_rejected;
        return nextLine;
      });
      return smallestStepIdx !== undefined ? applySizeStep(toStepLines(mapped), sizeStep, smallestStepIdx) : mapped;
    });
  };

  const splitBatch = (i: number) => {
    setErrors({});
    setLines((prev) => {
      const src = prev[i];
      if (!src) return prev;
      let insertAfter = i;
      while (insertAfter + 1 < prev.length && prev[insertAfter + 1].isExtraBatch) {
        insertAfter += 1;
      }
      const clone: DLine = {
        ...src,
        rowKey: nextDirectRowKey(),
        isExtraBatch: true,
        lot_no: "",
        supplier_lot: "",
        shade: "",
        qty: "",
        rejected: "",
        rolls: [],
        no_rolls_mode: false,
        billed_touched: false,
        pricing_touched: false,
        billed: "",
        design_no: "",
      };
      return [...prev.slice(0, insertAfter + 1), clone, ...prev.slice(insertAfter + 1)];
    });
  };
  const removeBatch = (i: number) => {
    setErrors({});
    setLines((prev) => {
      const next = prev.filter((_, j) => j !== i);
      if (!prev[i]?.isExtraBatch && next[i]?.isExtraBatch) {
        next[i] = { ...next[i], isExtraBatch: false };
      }
      return next;
    });
  };
  const addBlankLine = () => {
    handleLinesChange([
      ...lines,
      { ...blank(), margin_pct: canPrice && setSalePrices ? headerMargin : "" },
    ]);
  };
  const submitIndexByKey: Record<string, number> = {};
  let submitCursor = 0;
  for (const line of lines) {
    if (line.variant_id && Number(line.qty) > 0) {
      submitIndexByKey[line.rowKey] = submitCursor;
      submitCursor += 1;
    }
  }
  const lineLevelErrors = Object.entries(errors).filter(([k]) => k === "lines" || k.startsWith("lines."));
  const value = lines.reduce((s, l) => s + Number(l.qty || 0) * netUnitRate(l.rate, l.discount_pct) * (1 + Number(l.tax_rate || 0) / 100), 0);
  const showPriceCols = canPrice && setSalePrices;
  const hasAnyFabric = lines.some(isFabricReceiptLine);
  const chunks = chunkReceiptLines(lines);

  const nonFabricColumns: LineColumn<DLine>[] = [
    { label: "Item", width: "min-w-[14rem]", render: (l, u) => {
      const sIdx = submitIndexByKey[l.rowKey];
      const rowError = sIdx != null ? (errors[`lines.${sIdx}.qty_received`] ?? errors[`lines.${sIdx}.qty`] ?? errors[`lines.${sIdx}.lot_no`] ?? errors[`lines.${sIdx}.variant_id`]) : undefined;
      return (
      <div className="space-y-1">
        <div className="min-w-0 flex-1">
          <VariantPicker
            value={l.variant_id}
            selectedLabel={l.label}
            onChange={(v) => {
              u({
                variant_id: v?.id ?? null,
                item_id: v?.item_id ?? null,
                sort_order: null,
                label: v?.label,
                item_type: v?.item_type,
                uom: v?.uom,
                tax_rate: v?.tax_rate != null ? String(v.tax_rate) : l.tax_rate,
                rolls: [],
                no_rolls_mode: false,
                last_purchase: null,
                item_default_margin_pct: null,
                initial_mrp: "",
              });
              if (v?.id) loadVariantMeta(v.id, v.item_id ?? null);
            }}
          />
        </div>
        {rowError && <span className="block text-xs font-medium text-destructive">{rowError}</span>}
      </div>);
    } },
    { label: "Qty received", width: "w-44 min-w-[11rem]", align: "right", render: (l, u) => <NumberStepper uom={l.uom} min={0} value={l.qty} onChange={(v) => u({ qty: v })} /> },
    { label: "On the bill", width: "w-44 min-w-[11rem]", align: "right", render: (l, u) => <NumberStepper uom={l.uom} min={0} value={l.billed} onChange={(v) => u({ billed: v })} /> },
    { label: "Rate ₹", width: "w-44 min-w-[11rem]", align: "right", render: (l, u) => (
      <div className="space-y-0.5 text-left">
        <MoneyInput className="h-9" value={l.rate} onChange={(v) => u({ rate: v })} />
        {Number(l.discount_pct || 0) > 0 && Number(l.rate || 0) > 0 && (
          <span className="block text-[11px] text-muted-foreground">net {inr(netUnitRate(l.rate, l.discount_pct))}</span>
        )}
        {l.last_purchase && (
          <span className="block text-[11px] text-muted-foreground">
            Last bought at {inr(l.last_purchase.rate)} on {formatDate(l.last_purchase.receipt_date)} from {l.last_purchase.supplier_name}
          </span>
        )}
      </div>
    ) },
    { label: "Disc %", width: "w-24 min-w-[6rem]", align: "right", render: (l, u) => <PercentInput max={100} allowNegative={false} className="w-24" value={l.discount_pct} onChange={(v) => u({ discount_pct: v })} /> },
    { label: "GST %", width: "w-24 min-w-[6rem]", align: "right", render: (l, u) => <NativeSelect value={l.tax_rate} onChange={(v) => u({ tax_rate: v })} options={["0", "5", "12", "18"].map((g) => ({ value: g, label: `${g}%` }))} /> },
    { label: "QC", width: "w-36 min-w-[9rem]", render: (l, u) => <NativeSelect value={l.qc} onChange={(v) => u({ qc: v })} options={[{ value: "passed", label: "Passed" }, { value: "partial", label: "Part rejected" }, { value: "failed", label: "Failed" }, { value: "pending", label: "QC pending" }]} /> },
    { label: "Rejected", width: "w-44 min-w-[11rem]", align: "right", render: (l, u) => <NumberStepper uom={l.uom} min={0} disabled={l.qc !== "partial"} value={l.qc === "partial" ? l.rejected : ""} onChange={(v) => u({ rejected: v })} /> },
    { label: "Lot / batch", width: "w-32 min-w-[8rem]", render: (l, u) => <Input className="h-9" value={l.lot_no} onChange={(e) => u({ lot_no: e.target.value })} placeholder="optional" /> },
    ...(showPriceCols ? [
      { label: "Margin %", width: "w-24", render: (l: DLine, u: (p: Partial<DLine>) => void) => <PercentInput max={1000} value={l.margin_pct} onChange={(v) => u({ margin_pct: v })} /> },
      { label: "Selling ₹ (incl. GST)", width: "w-28", render: (l: DLine, u: (p: Partial<DLine>) => void) => <MoneyInput value={l.sale_rate} onChange={(v) => u({ sale_rate: v })} /> },
      { label: "Wholesale ₹", width: "w-28", render: (l: DLine, u: (p: Partial<DLine>) => void) => <MoneyInput value={l.wholesale_rate} onChange={(v) => u({ wholesale_rate: v })} /> },
      { label: "MRP ₹", width: "w-28", render: (l: DLine, u: (p: Partial<DLine>) => void) => <MoneyInput value={l.mrp} onChange={(v) => u({ mrp: v })} /> },
    ] : []),
    { label: "Design no.", width: "w-28 min-w-[7rem]", render: (l, u) => <Input className="h-9 w-28" value={l.design_no} onChange={(e) => u({ design_no: e.target.value })} placeholder="optional" /> },
  ];

  const receiptDocs = {
    value: docFields,
    onChange: (patch: Partial<ReceiptDocValues>) => setDocFields((prev) => ({ ...prev, ...patch })),
    onDueDaysEdit: (v: string) => { setDueDaysTouched(true); setDocFields((prev) => ({ ...prev, due_days: v })); },
    errors,
  };
  return (
    <FormDialog summary={<FormSummary rows={[
      { label: "Items", value: lines.filter((l) => l.variant_id && Number(l.qty) > 0).length },
      { label: "Value with GST", value: inr(value), strong: true },
    ]} />} open onOpenChange={(o) => !o && onClose()} title="Receive without a PO" confirmSubmit={{ title: ("Receive without a PO") + "?", body: `${supplier?.name ?? "The selected supplier"}: ${lines.length} receipt lines will be posted into the selected location.`, confirmLabel: "Post receipt" }} size="2xl" submitLabel="Post receipt" onFieldErrors={setErrors}
      description="For accessories, consumables and local or cash purchases. The goods go through the same QC, lots and rolls as a PO receipt."
      disabled={!receiving.valid || (receiving.isJobWorker && !hasSupplierDoc(bill, docFields))}
      onSubmit={async ({ idempotencyKey }) => {
        setErrors({});
        const activeLines = lines.filter((l) => l.variant_id && Number(l.qty) > 0);
        const body = {
          supplier_id: supplier?.id, location_id: receiving.location, receipt_date: date, supplier_bill_no: bill || null, remarks: remarks || null,
          ...receiving.payload,
          ...receiptDocPayload(docFields),
          ...(canPrice ? {
            set_sale_prices: setSalePrices,
            default_margin_pct: headerMargin === "" ? null : Number(headerMargin),
            wholesale_margin_pct: wholesaleMargin === "" ? null : Number(wholesaleMargin),
            size_step_pct: sizeStep === "" ? null : Number(sizeStep),
            season_from: seasonFrom || null,
            season_to: seasonTo || null,
            season_discount_pct: seasonDiscount === "" ? null : Number(seasonDiscount),
          } : {}),
          ...transportPayload(transport),
          lines: activeLines.map((l) => buildDirectReceiptLinePayload(l, showPriceCols)),
        };
        const r = await api.post<{ id: number }>("/goods-receipts/direct", body, { idempotencyKey });
        const createdRolls = activeLines.reduce(
          (sum, l) => sum + (isFabricReceiptLine(l) && (l.qc === "failed" || l.no_rolls_mode) ? 0 : l.rolls.length),
          0,
        );
        if (createdRolls > 0 && r.data?.id) {
          const grnId = r.data.id;
          toast.success(`${createdRolls} roll${createdRolls === 1 ? "" : "s"} made — print their labels`, {
            action: { label: "Print labels", onClick: () => navigate(`/inventory/labels?tab=rolls&grn_id=${grnId}`) },
          });
          onDone(grnId);
          return;
        }
        onDone(r.data.id);
        return r;
      }}>
      <FieldGroup title="Supplier and delivery">
        <Field label="Supplier" required error={errors.supplier_id} className="sm:col-span-2">
          <PartyPicker
            role="supplier"
            value={supplier?.id}
            selectedLabel={supplier?.name}
            onChange={(p) => {
              setSupplier(p ? { id: p.id, name: p.name } : null);
              if (!dueDaysTouched && p?.credit_days != null) {
                setDocFields((prev) => ({ ...prev, due_days: String(p.credit_days) }));
              }
            }}
          />
        </Field>
        <Field label="Supplier bill no" error={errors.supplier_bill_no}><Input value={bill} onChange={(e) => setBill(e.target.value)} /></Field>
        <Field label="Receipt date" required error={errors.receipt_date}><DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} /></Field>
        <ReceiptLocationFields selection={receiving} errors={errors} />
        <ReceiptDocFields {...receiptDocs} part={receiving.isJobWorker ? "all" : "bill"} requireSupplierDoc={receiving.isJobWorker} />
      </FieldGroup>
      {lineLevelErrors.length > 0 && (
        <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {lineLevelErrors.map(([k, msg]) => <p key={k}>{msg}</p>)}
        </div>
      )}
      {!hasAnyFabric ? (
        <LineEditor<DLine>
          lines={lines}
          onChange={handleLinesChange}
          blank={() => ({ ...blank(), margin_pct: canPrice && setSalePrices ? headerMargin : "" })}
          addLabel="Add item"
          columns={nonFabricColumns}
          footer={<p className="text-sm">Value with GST <strong>{inr(value)}</strong></p>}
        />
      ) : (
        <div className="space-y-3">
          {chunks.map((chunk, chunkIdx) => {
            if (chunk.type === "fabric") {
              const directAcceptedQty = (d: DLine) =>
                d.qc === "pending" || d.qc === "failed"
                  ? "0"
                  : String(Math.max(0, roundQty(Number(d.qty || 0) - (d.qc === "partial" ? Number(d.rejected || 0) : 0))));
              const head = chunk.items[0].line;
              const headIdx = chunk.items[0].index;
              const sameVariantBilled = head.variant_id
                ? lines.reduce((sum, x) => (x.variant_id === head.variant_id ? sum + Number(x.billed || 0) : sum), 0)
                : chunk.items.reduce((sum, x) => sum + Number(x.line.billed || 0), 0);
              const lots: FabricLotEntry[] = chunk.items.map(({ line: l, index: i }) => {
                const sIdx = submitIndexByKey[l.rowKey];
                const lineErrors = extractLineErrors(errors, sIdx);
                const otherSameVariantAccepted = l.variant_id
                  ? lines.reduce(
                      (sum, x, idx) =>
                        idx !== i && x.variant_id === l.variant_id
                          ? sum +
                            fabricEnteredMetres({
                              qc_status: x.qc,
                              qty_received: x.qty,
                              qty_accepted: directAcceptedQty(x),
                            })
                          : sum,
                      0,
                    )
                  : 0;
                const target =
                  sameVariantBilled > 0 ? Math.max(0, roundQty(sameVariantBilled - otherSameVariantAccepted)) : 0;
                const cost = netUnitRate(l.rate, l.discount_pct);
                const computedMargin = l.item_default_margin_pct != null ? String(l.item_default_margin_pct) : headerMargin;
                const computedSale = computedMargin !== "" && cost > 0 ? saleFromMargin(cost, computedMargin) : "";
                const computedWholesale =
                  wholesaleMargin !== "" && cost > 0 ? saleFromMargin(cost, wholesaleMargin) : "";
                return {
                  key: l.rowKey,
                  value: {
                    lot_no: l.lot_no,
                    supplier_lot: l.supplier_lot,
                    width_in: l.width_in,
                    shade: l.shade,
                    rolls: l.rolls,
                    qc_status: l.qc,
                    no_rolls_mode: l.no_rolls_mode,
                    qty_received: l.qty,
                    qty_accepted: directAcceptedQty(l),
                    qty_rejected: l.rejected,
                    qty_billed: l.billed,
                    billed_touched: l.billed_touched,
                    design_no: l.design_no,
                    margin_pct: l.margin_pct,
                    sale_rate: l.sale_rate,
                    wholesale_rate: l.wholesale_rate,
                    mrp: l.mrp,
                    pricing_touched: l.pricing_touched,
                  },
                  expected: target > 0 ? target : undefined,
                  canRemove: Boolean(l.isExtraBatch) || lines.length > 1,
                  onRemove: () => removeBatch(i),
                  onChange: (patch) => updateFabricAt(i, patch),
                  onToggleNoRollsMode: (nextNoRolls) => updateFabricAt(i, { no_rolls_mode: nextNoRolls }),
                  defaultMarginPct: l.pricing_touched ? computedMargin : l.margin_pct,
                  defaultSaleRate: l.pricing_touched ? computedSale : l.sale_rate,
                  defaultWholesaleRate: l.pricing_touched ? computedWholesale : l.wholesale_rate,
                  defaultMrp: l.pricing_touched ? l.initial_mrp : l.mrp,
                  errors: lineErrors,
                };
              });
              return (
                <FabricRollEditor
                  key={head.rowKey}
                  mode="direct"
                  label={head.label}
                  onAddMillLot={() => splitBatch(headIdx)}
                  variantId={head.variant_id}
                  onPickVariant={(v) => {
                    const isFabric = v != null && isFabricReceiptLine(v);
                    updateFabricGroupAt(
                      headIdx,
                      {
                        variant_id: v?.id ?? null,
                        item_id: v?.item_id ?? null,
                        sort_order: null,
                        label: v?.label,
                        item_type: v?.item_type,
                        uom: v?.uom,
                        tax_rate: v?.tax_rate != null ? String(v.tax_rate) : head.tax_rate,
                        rolls: isFabric ? head.rolls : [],
                        no_rolls_mode: isFabric ? head.no_rolls_mode : false,
                        last_purchase: null,
                        item_default_margin_pct: null,
                        initial_mrp: "",
                      },
                      Boolean(v && !isFabric),
                    );
                    if (v?.id) loadVariantMeta(v.id, v.item_id ?? null);
                  }}
                  rate={head.rate}
                  discountPct={head.discount_pct}
                  taxRate={head.tax_rate}
                  onRateChange={(v) => updateFabricGroupAt(headIdx, { rate: v })}
                  onDiscountPctChange={(v) => updateFabricGroupAt(headIdx, { discount_pct: v })}
                  onTaxRateChange={(v) => updateFabricGroupAt(headIdx, { tax_rate: v })}
                  lastPurchase={head.last_purchase}
                  lots={lots}
                  expectedTotal={sameVariantBilled > 0 ? sameVariantBilled : undefined}
                  showPriceCols={showPriceCols}
                  sizeStepActive={sizeStep !== ""}
                />
              );
            }

            return (
              <CardTable key={`table-${chunkIdx}`} always columns={nonFabricColumns.length}>
                <table className="w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr>
                      {nonFabricColumns.map((c, ci) => (
                        <th
                          key={ci}
                          id={c.label ? `${tableUid}-col${ci}` : undefined}
                          className={cn("whitespace-nowrap px-2 py-2 text-left text-xs font-medium text-muted-foreground", c.width, c.align === "right" && "text-right")}
                        >
                          {c.label}
                        </th>
                      ))}
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {chunk.items.map(({ line: l, index: i }) => (
                      <tr key={l.rowKey} className="border-t align-top">
                        {nonFabricColumns.map((c, ci) => (
                          <td key={ci} className={cn("px-2 py-1.5", c.width, c.align === "right" && "text-right")}>
                            <FieldLabelContext.Provider value={c.label ? { labelId: `${tableUid}-col${ci}`, descId: null } : null}>
                              {c.render(l, (p) => updateLineAt(i, p), i)}
                            </FieldLabelContext.Provider>
                          </td>
                        ))}
                        <td data-line-remove="" className="px-1 py-1.5">
                          <Button
                            type="button"
                            data-form-edit=""
                            size="icon"
                            variant="destructiveOutline"
                            className="h-8 w-8"
                            disabled={lines.length <= 1}
                            title={lines.length <= 1 ? "At least 1 line required" : "Remove line"}
                            onClick={() => removeBatch(i)}
                            aria-label="Remove line"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardTable>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" data-form-edit="" size="sm" variant="outline" onClick={addBlankLine}>
              <Plus className="h-4 w-4" /> Add item
            </Button>
            <p className="text-sm">Value with GST <strong>{inr(value)}</strong></p>
          </div>
        </div>
      )}
      <FieldGroup title="More details" cols={1} collapsible summary={canPrice && setSalePrices ? "Selling prices will be updated" : "Challan, transport and prices"} forceOpen={Object.keys(errors).some((key) => !key.startsWith("lines.") && !["supplier_id", "supplier_bill_no", "supplier_bill_date", "receipt_date", "location_id"].includes(key))}>
        {!receiving.isJobWorker && <ReceiptDocFields {...receiptDocs} part="details" />}
      {canPrice && (
        <ReceiptPricingHeader
          marginPct={headerMargin}
          onMarginChange={applyHeaderMargin}
          wholesaleMarginPct={wholesaleMargin}
          onWholesaleMarginChange={applyWholesaleMargin}
          sizeStepPct={sizeStep}
          onSizeStepChange={applyStepPct}
          seasonFrom={seasonFrom}
          seasonTo={seasonTo}
          onSeasonRangeChange={(f, t) => { setSeasonFrom(f); setSeasonTo(t); }}
          seasonDiscountPct={seasonDiscount}
          onSeasonDiscountChange={setSeasonDiscount}
          enabled={setSalePrices}
          onEnabledChange={(v) => { setPricingTouched(true); setSetSalePrices(v); }}
          errors={errors}
        />
      )}
      <TransportAgentFields collapsible errors={errors} value={transport} onChange={(patch) => setTransport((prev) => ({ ...prev, ...patch }))} transporters={defaults?.transporters ?? []} />
      <Field label="Remarks"><Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

/** A selling price with, in small text under it, the margin and MRP and the price rule it came from. */
function PriceCell({ rate, rule, notes = [] }: { rate?: number | null; rule?: string | null; notes?: (string | null)[] }) {
  return (
    <span>
      {rate != null ? inr(rate) : "—"}
      {[...notes, rate != null ? rule : null].filter(Boolean).map((t) => <span key={t} className="ml-auto block max-w-40 whitespace-normal text-[11px] text-muted-foreground">{t}</span>)}
    </span>
  );
}

export function GrnDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged?: () => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { data: g, loading, error, reload } = useRecord<GrnDetail>("/goods-receipts", id);
  const [qc, setQc] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [landed, setLanded] = useState(false);
  const [settle, setSettle] = useState<ReceiptDiff | null>(null);
  const refresh = () => { void reload(); onChanged?.(); };
  const existingLabelJob = g?.label_jobs?.[0] ?? null;
  const hasUncoveredLabels = (g?.label_qty_uncovered ?? (existingLabelJob ? 0 : 1)) > 0;
  const hasPerPiece = (g?.piece_barcode_count ?? 0) > 0 || (g?.lines.some((l) => l.barcode_per_piece && l.qty_accepted > 0) ?? false);
  const labelJob = async () => {
    if (!g) return;
    if (existingLabelJob && !hasUncoveredLabels) {
      navigate(`/inventory/labels/jobs/${existingLabelJob.id}`);
      return;
    }
    try { const r = await api.post<{ id: number }>(`/label-jobs/from-receipt/${g.id}`, {}, { idempotencyKey: newIdempotencyKey() }); toast.success(r.message ?? "Labels queued"); navigate(`/inventory/labels/jobs/${r.data.id}`); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const pending = g?.lines.filter((l) => l.qc_status === "pending") ?? [];
  const returnable = g?.lines.filter((l) => l.qty_rejected + l.qty_accepted - l.qty_returned > 0) ?? [];
  const hasLabelableItems = !g?.work_order_id && (g?.lines.some((l) => l.qty_accepted > 0 && l.item_type !== "fabric" && !l.roll_id) ?? false);
  const live = !!g && g.status !== "cancelled";
  const cancelBlockers = g?.cancel_blockers.map((reason) => reason.replace(/\bvendor\b/g, "supplier")) ?? [];
  const removeLanded = async (lc: LandedCost) => {
    if (!(await confirmAction({ title: `Remove ${lc.description}?`, body: `${inr(lc.amount)} will be removed from the stock cost.`, confirmLabel: "Remove", destructive: true }))) return;
    try { await api.delete(`/landed-costs/${lc.id}`); toast.success("Landed cost removed"); refresh(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const step = g ? grnNextStep(g, { labelsLeft: hasLabelableItems && hasUncoveredLabels && !existingLabelJob && can("labels.print") }) : null;
  const openBill = g?.bills.find((b) => b.total - b.paid > 0.5);
  const recordBill = () => g && navigate("/accounts/invoices/bills/new", {
    state: { supplier_id: g.supplier_id, supplier_name: g.supplier_name, po_id: g.po_id, grn_id: g.id, bill_no: g.supplier_bill_no ?? "", bill_date: g.supplier_bill_date ?? g.receipt_date, due_days: g.due_days ?? null },
  });
  const billButton = g && live && can("accounts.manage") && !g.bills.length && g.status !== "pending_qc" && (g.billable_value ?? 0) > 0.004
    ? (main: boolean) => <Button size="sm" variant={main ? "default" : "outline"} onClick={recordBill}>Record supplier bill</Button> : null;
  const stepButton = !g || !step ? null
    : step.action === "qc" && can("purchase.receive") ? <Button size="sm" onClick={() => setQc(true)}><ClipboardCheck className="h-4 w-4" /> Finish QC</Button>
    : step.action === "labels" ? <Button size="sm" onClick={() => void labelJob()}><Tag className="h-4 w-4" /> Print labels</Button>
    : step.action === "bill" ? billButton?.(true) ?? null
    : step.action === "open_bill" && openBill && can("accounts.view") ? <Button size="sm" onClick={() => navigate(`/accounts/invoices/bills/${openBill.id}`)}>Open the bill</Button> : null;
  return (
    <RecordDrawer figures={g ? [
      { label: "Received", value: lineQuantity(g.lines, (l) => l.qty_received) },
      { label: "Accepted", value: lineQuantity(g.lines, (l) => l.qty_accepted) },
      { label: "Rejected", value: lineQuantity(g.lines, (l) => l.qty_rejected) },
      { label: "Value with GST", value: g.status === "cancelled" ? "—" : inr(g.value_with_gst ?? g.lines.reduce((sum, l) => sum + l.qty_accepted * l.rate * (1 + l.tax_rate / 100), 0)) },
    ] : undefined} next={step && <NextStepBanner step={step} action={stepButton} />} open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide title={g?.grn_no ?? "Goods receipt"} badge={g && <StatusBadge value={g.status} />}
      subtitle={g && <>{g.supplier_name} · {g.po_id && g.po_no ? <Link className="text-primary hover:underline" to={`/purchase/orders/${g.po_id}`}>{g.po_no}</Link> : "received without a PO"} · into {g.location_name}
        {g.work_order_no && <> · {can("production.view") ? <Link className="text-primary hover:underline" to={`/production/work-orders/${g.work_order_id}`}>{g.work_order_no}</Link> : g.work_order_no}</>}</>}
      actions={g && <>
        {live && <>
        {can("labels.print") && (g.roll_count ?? 0) > 0 && <Button size="sm" variant="outline" onClick={() => navigate(`/inventory/labels?tab=rolls&grn_id=${g.id}`)}><Tag className="h-4 w-4" /> Roll labels ({g.roll_count})</Button>}
        {can("labels.print") && hasPerPiece && <Button size="sm" variant="outline" onClick={() => navigate(`/inventory/labels?tab=pieces&grn_id=${g.id}`)}><Tag className="h-4 w-4" /> Piece codes{g.piece_barcode_count ? ` (${g.piece_barcode_count})` : ""}</Button>}
        {can("labels.print") && hasLabelableItems && step?.action !== "labels" && <Button size="sm" variant="outline" onClick={() => void labelJob()}><Tag className="h-4 w-4" /> {existingLabelJob ? (hasUncoveredLabels ? "Print remaining labels" : `Label job ${existingLabelJob.job_no}`) : "Print labels"}</Button>}
        </>}
        {can("purchase.receive") && <Button size="sm" variant="outline" disabled={!live} title={!live ? "Cancelled receipts cannot be edited. Make a new receipt." : "Edit references and transport only; stock and money stay on the original document."} onClick={() => navigate(`/purchase/receipts/${g.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
        {live && <>
        {can(["purchase.receive", "purchase.manage"]) && !!returnable.length && <Button size="sm" variant="outline" onClick={() => navigate(`/purchase/returns/new?grn_id=${g.id}`)}><Undo2 className="h-4 w-4" /> Return to supplier</Button>}
        {step?.action !== "bill" && billButton?.(false)}
        {can("purchase.manage") && <Button size="sm" variant="outline" onClick={() => setLanded(true)}><Plus className="h-4 w-4" /> Landed cost</Button>}
        <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/goods-receipts/${g.id}`, g.grn_no)}><Printer className="h-4 w-4" /> Print</Button>
        {can(["purchase.receive", "purchase.manage"]) && <Button size="sm" variant="destructiveOutline" onClick={() => setCancel(true)}><Ban className="h-4 w-4" /> Cancel receipt</Button>}
        </>}
      </>}>
      {g && <>
        {g.status === "cancelled" && <p className="rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">Cancelled{g.cancelled_by_name ? ` by ${g.cancelled_by_name}` : ""}{g.cancelled_at ? ` on ${formatDate(g.cancelled_at)}` : ""}: {g.cancel_reason}. The stock it added was taken out again.</p>}
        {g.replaces_return_no && (
          <p className="rounded border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground">
            Replacement for return <Link className="font-medium underline" to={`/purchase/returns?q=${g.replaces_return_no}`}>{g.replaces_return_no}</Link>
            {(g.billable_value ?? 0) > 0 ? ` · ${inr(g.billable_value ?? 0)} billable (replaced portion is non-billable).` : " · Non-billable replacement receipt (do not bill again)."}
          </p>
        )}
        <Pipeline label="Receipt progress" steps={purchaseSteps(["Received", "Quality check", "Supplier bill"], !live ? 0 : g.status === "pending_qc" ? 1 : !g.bills.length && (g.billable_value ?? 0) > 0.004 ? 2 : 3, !live)} />
        <Facts cols={4} items={[["Location", g.location_name], ["Receipt date", formatDate(g.receipt_date)], ["Supplier bill", g.supplier_bill_no], ["Received by", g.created_by_name]]} />
        {g.remarks && <DrawerSection title="Notes"><p className="whitespace-pre-line text-sm">{g.remarks}</p></DrawerSection>}
        {(() => {
          const extraFacts: [string, string][] = [];
          if (g.supplier_bill_date) extraFacts.push(["Supplier bill date", formatDate(g.supplier_bill_date)]);
          if (g.due_days != null) extraFacts.push(["Due days", `${g.due_days} days`]);
          const dc = [g.dc_no, g.dc_date ? formatDate(g.dc_date) : null].filter(Boolean).join(" · ");
          if (dc) extraFacts.push(["DC no. / date", dc]);
          if (g.average_margin_pct != null) extraFacts.push(["Average margin", `${g.average_margin_pct}%`]);
          else if (g.default_margin_pct != null) extraFacts.push(["Default margin", `${g.default_margin_pct}%`]);
          if (g.wholesale_margin_pct != null) extraFacts.push(["Wholesale margin", `${g.wholesale_margin_pct}%`]);
          if (g.size_step_pct != null) extraFacts.push(["Size step", `${g.size_step_pct}%`]);
          if (g.season_discount_pct != null && g.season_from && g.season_to) {
            extraFacts.push([
              "Season discount",
              `${g.season_discount_pct}% (${formatDate(g.season_from)} – ${formatDate(g.season_to)})${g.season_promotion_status ? ` · ${g.season_promotion_status}` : ""}`,
            ]);
          }
          if (g.transporter) extraFacts.push(["Transporter", g.transporter]);
          const lr = [g.lr_no, g.lr_date ? formatDate(g.lr_date) : null].filter(Boolean).join(" · ");
          if (lr) extraFacts.push(["LR / Date", lr]);
          if (g.bundles != null) extraFacts.push(["Bundles", String(g.bundles)]);
          if (g.agent_name || g.agent_pct != null) {
            extraFacts.push(["Agent (ref. only)", g.agent_name ? `${g.agent_name}${g.agent_pct != null ? ` (${g.agent_pct}%)` : ""}` : `${g.agent_pct}%`]);
          }
          if (g.cash_discount_pct != null || g.cash_discount_days != null) {
            extraFacts.push(["Cash discount (ref. only)", [g.cash_discount_pct != null ? `${g.cash_discount_pct}%` : null, g.cash_discount_days != null ? `${g.cash_discount_days} days` : null].filter(Boolean).join(" in ")]);
          }
          return extraFacts.length > 0 ? <Facts cols={4} items={extraFacts} /> : null;
        })()}
        <DrawerSection title="Lines">
          {(() => {
            const rollLines = g.lines.filter((l) => l.roll_id != null);
            const rollCount = g.roll_count ?? rollLines.length;
            if (rollCount <= 0) return null;
            const rollMetres = Math.round(rollLines.reduce((s, l) => s + Number(l.qty_received || 0), 0) * 1000) / 1000;
            return (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-1.5 text-xs">
                <span><strong>{rollCount} fabric roll{rollCount === 1 ? "" : "s"}</strong> · {qty(rollMetres, "m")}</span>
              </div>
            );
          })()}
          <MiniTable rows={g.lines} columns={[
            { label: "Item", render: (l) => (
              <span>
                {l.item_name}{l.size ? ` · ${l.size}` : ""}
                {l.design_no && <span className="block text-[11px] text-muted-foreground">Design no. {l.design_no}</span>}
                {l.rfq_sample && (
                  <span className="block text-[11px] text-success">
                    Approved sample {l.rfq_sample.sample_no}
                    {l.rfq_sample.sample_ref ? ` · ${l.rfq_sample.sample_ref}` : ""}
                    {l.rfq_sample.score ? ` · ${l.rfq_sample.score}/5` : ""}
                    {l.rfq_sample.notes ? ` — ${l.rfq_sample.notes}` : ""}
                  </span>
                )}
                {(l.replaces_qty ?? 0) > 0 && (
                  <span className="block text-[11px] text-primary">
                    Replaces {qty(l.replaces_qty!, l.uom)}{l.replaces_return_no ? ` (${l.replaces_return_no})` : ""}
                  </span>
                )}
              </span>
            ) },
            { label: "Lot / roll", render: (l) => (
              <span>
                {l.roll_no && l.roll_id
                  ? <Link className="font-medium text-primary hover:underline" to={`/inventory/rolls/${l.roll_id}`}>Roll {l.roll_no}</Link>
                  : (l.lot_no || "—")}
                {l.supplier_lot && <span className="block text-[11px] text-muted-foreground">Mill lot {l.supplier_lot}</span>}
              </span>
            ) },
            { label: "Received", align: "right", render: (l) => <span>{qty(l.qty_received, l.uom)}{l.packs ? <span className="block text-[11px] text-muted-foreground">{l.packs} × {l.pack_qty}</span> : null}{l.qty_billed !== null && l.qty_billed !== undefined && Math.abs(l.qty_billed - l.qty_received) > 0.0005 ? <span className="block text-[11px] text-warning">billed {qty(l.qty_billed, l.uom)}</span> : null}</span> },
            { label: "Accepted", align: "right", render: (l) => (
              <span>
                {qty(l.qty_accepted, l.uom)}
                {l.qty_rejected ? <span className="block text-[11px] text-destructive">Rejected {qty(l.qty_rejected, l.uom)}</span> : null}
                {l.qty_returned ? <span className="block text-[11px] text-muted-foreground">Returned {qty(l.qty_returned, l.uom)}</span> : null}
              </span>
            ) },
            { label: "QC", render: (l) => (
              <span>
                <StatusBadge value={l.qc_status === "pending" ? "pending_qc" : l.qc_status} />
                {l.rejection_reason_code && <span className="block text-[11px] text-destructive">{QC_REJECT_REASONS[l.rejection_reason_code] ?? l.rejection_reason_code}</span>}
                {l.qc_remarks && <span className="block text-[11px] text-muted-foreground">{l.qc_remarks}</span>}
                {l.qc_checked_by_name && <span className="block text-[11px] text-muted-foreground">by {l.qc_checked_by_name}{l.qc_checked_at ? ` · ${formatDate(l.qc_checked_at)}` : ""}</span>}
              </span>
            ) },
            { label: "Rate", align: "right", render: (l) => <span>{inr(l.rate)}{(l.discount_pct ?? 0) > 0 && <span className="block text-[11px] text-muted-foreground">after {l.discount_pct}% disc</span>}{l.landed_rate !== null && l.landed_amount > 0 && <span className="block text-[11px] text-muted-foreground">landed {inr(l.landed_rate)}</span>}</span> },
            { label: "Value", align: "right", render: (l) => <span>{inr(l.qty_accepted * l.rate)}{(l.replaces_qty ?? 0) > 0 && <span className="block text-[11px] text-primary">{(l.billable_qty ?? 0) > 0 ? `billable ${inr(l.billable_amount ?? 0)}` : "non-billable"}</span>}</span> },
            ...(g.set_sale_prices || g.lines.some((l) => l.sale_rate != null || l.wholesale_rate != null || l.mrp != null || l.margin_pct != null) ? [
              { label: "Selling", align: "right" as const, render: (l: GrnLine) => <PriceCell rate={l.sale_rate} rule={l.price_rule_name} notes={[l.margin_pct != null ? `Margin ${l.margin_pct}%` : null, (l.mrp ?? l.variant_mrp) != null ? `MRP ${inr((l.mrp ?? l.variant_mrp)!)}` : null]} /> },
              { label: "Wholesale", align: "right" as const, render: (l: GrnLine) => <PriceCell rate={l.wholesale_rate} rule={l.wholesale_rule_name} /> },
            ] : []),
          ]} />
        </DrawerSection>
        {!!g.differences?.length && (
          <DrawerSection title="Bill vs counted">
            <MiniTable rows={g.differences} columns={[
              { label: "Item", render: (d) => d.label }, { label: "Difference", render: (d) => <span className="font-medium">{DIFF_KIND[d.kind]}</span> },
              { label: "Qty", align: "right", render: (d) => qty(d.qty, d.uom) }, { label: "Value", align: "right", render: (d) => inr(d.value) },
              { label: "Status", render: (d) => (
                <span>
                  {d.status === "awaiting" ? <StatusBadge value="pending" label="Awaiting supplier" /> : d.status === "pending_approval" ? <StatusBadge value="pending_approval" label="Waiting for approval" /> : DIFF_STATUS[d.status]}
                  {d.ref_grn_no && <span className="block text-[11px] text-primary">Follow-up: {d.ref_grn_no}</span>}
                  {d.ref_dn_no && <span className="block text-[11px] text-primary">DN: {d.ref_dn_no}</span>}
                  {d.ref_return_no && <span className="block text-[11px] text-primary">Return: {d.ref_return_no}</span>}
                  {d.resolution_note && <span className="block text-[11px] text-muted-foreground">{d.resolution_note}</span>}
                </span>
              ) },
              { label: "", render: (d) => d.status === "awaiting" && can(["purchase.receive", "purchase.manage"]) ? <Button size="sm" variant="outline" onClick={() => setSettle(d)}>Settle</Button> : null },
            ]} />
          </DrawerSection>
        )}
        <DrawerSection title="Landed cost" action={live && can("purchase.manage") ? <Button size="sm" variant="outline" onClick={() => setLanded(true)}><Plus className="h-4 w-4" /> Add</Button> : undefined}>
          {g.landed_costs.length ? (
            <div className="space-y-2">
              {g.landed_costs.map((lc) => (
                <div key={lc.id} className="rounded border px-3 py-2 text-sm">
                  <p className="flex flex-wrap items-center justify-between gap-2"><span><strong>{lc.lc_no}</strong> · {lc.description}{lc.supplier_name ? ` · ${lc.supplier_name}` : ""}{lc.bill_ref ? ` · ${lc.bill_ref}` : ""}{lc.supplier_bill_no ? ` · Bill ${lc.supplier_bill_no}` : ""}{lc.expense_no ? ` · Exp ${lc.expense_no}` : ""}</span>
                    <span className="flex items-center gap-2"><strong>{inr(lc.amount)}</strong><span className="text-xs text-muted-foreground">by {lc.basis === "qty" ? "quantity" : "value"}</span>
                      {can("purchase.manage") && <Button size="icon" variant="outline" className="h-7 w-7" aria-label={`Remove ${lc.lc_no}`} onClick={() => removeLanded(lc)}><Trash2 className="h-4 w-4" /></Button>}</span></p>
                  <p className="text-xs text-muted-foreground">{lc.lines.map((x) => `${x.label}: ${inr(x.amount)}`).join(" · ")}</p>
                </div>
              ))}
              <p className="text-right text-sm">Total landed cost <strong>{inr(g.landed_total)}</strong> - added to the stock cost</p>
            </div>
          ) : <p className="rounded border border-dashed px-4 py-4 text-center text-sm text-muted-foreground">No freight, loading or transport cost added. Add it so the stock value shows what the goods really cost.</p>}
        </DrawerSection>
        {!!g.challans?.length && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-1.5 text-xs">
            <span className="font-medium text-muted-foreground">Job-work challan:</span>
            {g.challans.map((ch) => (
              <Link key={ch.id} to={`/production/challans/${ch.id}`} className="inline-flex items-center gap-1 rounded border bg-background px-2 py-0.5 font-medium text-primary hover:underline">
                {ch.challan_no}
              </Link>
            ))}
          </div>
        )}
        {!!g.label_jobs?.length && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-1.5 text-xs">
            <span className="font-medium text-muted-foreground">Label job{g.label_jobs.length === 1 ? "" : "s"}:</span>
            {g.label_jobs.map((lj) => (
              <Link key={lj.id} to={`/inventory/labels/jobs/${lj.id}`} className="inline-flex items-center gap-1 rounded border bg-background px-2 py-0.5 font-medium text-primary hover:underline">
                {lj.job_no} · {lj.status} ({lj.labels})
              </Link>
            ))}
          </div>
        )}
        {!!g.bills.length && <DrawerSection title="Supplier bills"><MiniTable rows={g.bills} columns={[{ label: "Bill", render: (b) => can("accounts.view") ? <Link className="text-primary hover:underline" to={`/accounts/invoices/bills/${b.id}`}>{b.bill_no}</Link> : b.bill_no }, { label: "Date", render: (b) => formatDate(b.bill_date) }, { label: "Total", align: "right", render: (b) => inr(b.total) }, { label: "Paid", align: "right", render: (b) => inr(b.paid) }, { label: "Status", render: (b) => <StatusBadge value={b.status} /> }]} /></DrawerSection>}
        <DrawerSection title="Supplier returns">
          <MiniTable rows={g.returns} empty="No returns" columns={[{ label: "Return", render: (r) => (r.purchase_return_no ? <Link className="text-primary hover:underline" to={`/purchase/returns?q=${r.purchase_return_no}`}>{r.purchase_return_no}</Link> : r.return_no) }, { label: "Date", render: (r) => formatDate(r.return_date) }, { label: "Item", render: (r) => r.item_name },
            { label: "Qty", align: "right", render: (r) => qty(r.qty, r.uom) }, { label: "From", render: (r) => r.from_bucket }, { label: "Reason", render: (r) => r.reason }, { label: "Debit note", render: (r) => r.dn_no ?? "—" }]} />
        </DrawerSection>
        <DrawerSection title="History"><Facts items={[
          ["Received", [formatDate(g.receipt_date), g.created_by_name].filter(Boolean).join(" · ")],
          ["Cancelled", g.cancelled_at ? [formatDate(g.cancelled_at), g.cancelled_by_name].filter(Boolean).join(" · ") : null],
        ]} /></DrawerSection>
        <DrawerSection title="Files">
          <AttachmentsPanel entityType="goods_receipt" entityId={g.id} compact />
        </DrawerSection>
        {live && !!cancelBlockers.length && <p className="rounded border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground">This receipt cannot be cancelled now: {cancelBlockers.join(" ")}</p>}
        <Checks items={["Accepted qty alone increases usable stock.", "A receipt is cancelled only while its stock is untouched and no bill refers to it.", "Landed cost raises the cost of the accepted stock; it never changes the quantity."]} />
      </>}
      {qc && g && <QcDialog grn={g} lines={pending} onClose={() => setQc(false)} onDone={refresh} />}
      {cancel && g && <ReasonDialog title={`Cancel ${g.grn_no}`} submit="Cancel receipt" description={cancelBlockers.length ? `This will be refused: ${cancelBlockers.join(" ")}` : "The stock it added is taken out and the PO balance is restored."} onClose={() => setCancel(false)}
        onSubmit={async (reason, key) => { const x = await api.post(`/goods-receipts/${g.id}/cancel`, { reason }, { idempotencyKey: key }); refresh(); return x; }} />}
      {landed && g && <LandedCostDialog grn={g} onClose={() => setLanded(false)} onDone={refresh} />}
      {settle && <SettleDiffDialog diff={settle} onClose={() => setSettle(null)} onDone={() => { setSettle(null); refresh(); }} />}
    </RecordDrawer>
  );
}

/** Every bill difference, open first: shortages waiting for the supplier, excess and wrong items (brief v2 I3). */
function DifferencesList({ onOpenGrn }: { onOpenGrn: (id: number) => void }) {
  const { can } = useAuth();
  const list = useServerList<ReceiptDiff, { counts: Record<string, number>; open_shortage_value: number; writeoff_approval_threshold?: number }>(({ diff_status, ...params }) => listFetcher<ReceiptDiff, { counts: Record<string, number>; open_shortage_value: number; writeoff_approval_threshold?: number }>("/receipt-differences")({ ...params, status: diff_status }), { defaultSort: "date", defaultDir: "desc", filterKeys: ["diff_status", "supplier_id", "location_id"], tabKeys: ["diff_status"], defaultFilters: { diff_status: "open" } });
  const [settle, setSettle] = useState<ReceiptDiff | null>(null);
  const columns: Column<ReceiptDiff>[] = [
    { key: "grn", label: "Receipt", sortKey: "date", render: (d) => <span><strong>{d.grn_no}</strong><span className="block text-[11px] text-muted-foreground">{formatDate(d.receipt_date)}{d.supplier_bill_no ? ` · bill ${d.supplier_bill_no}` : ""}</span></span> },
    { key: "supplier", label: "Supplier", sortKey: "supplier", render: (d) => <span>{d.supplier_name}<span className="block text-[11px] text-muted-foreground">{d.location_name}</span></span> },
    { key: "item", label: "Item", render: (d) => d.label },
    { key: "kind", label: "Difference", render: (d) => <span className="font-medium">{DIFF_KIND[d.kind]}{d.qty_billed !== null && <span className="block text-[11px] font-normal text-muted-foreground">billed {qty(d.qty_billed, d.uom)} · counted {qty(d.qty_received ?? 0, d.uom)}</span>}</span> },
    { key: "qty", label: "Qty", sortKey: "qty", align: "right", render: (d) => qty(d.qty, d.uom) },
    { key: "value", label: "Value", sortKey: "value", align: "right", render: (d) => inr(d.value) },
    { key: "status", label: "Status", render: (d) => (
      <span>
        {d.status === "awaiting" ? <StatusBadge value="pending" label="Awaiting supplier" /> : d.status === "pending_approval" ? <StatusBadge value="pending_approval" label="Waiting for approval" /> : DIFF_STATUS[d.status]}
        {d.ref_grn_no && <span className="block text-[11px] text-primary">GRN {d.ref_grn_no}</span>}
        {d.ref_dn_no && <span className="block text-[11px] text-primary">DN {d.ref_dn_no}</span>}
        {d.ref_return_no && <span className="block text-[11px] text-primary">Return {d.ref_return_no}</span>}
        {d.resolution_note && <span className="block max-w-[14rem] truncate text-[11px] text-muted-foreground" title={d.resolution_note}>{d.resolution_note}</span>}
      </span>
    ) },
  ];
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
        <ListTabs ariaLabel="Difference status" value={list.filters.diff_status || "open"} onValueChange={(v) => list.setFilter("diff_status", v)}
          tabs={[{ value: "open", label: "Awaiting", count: list.summary?.counts.open }, { value: "resolved", label: "Settled", count: list.summary?.counts.resolved }, { value: "any", label: "All" }]} />
        {(list.summary?.open_shortage_value ?? 0) > 0 && <span className="text-muted-foreground">Shortages awaiting: <strong className="text-warning">{inr(list.summary?.open_shortage_value ?? 0)}</strong></span>}
      </div>
      <ListShell list={list} columns={columns} searchPlaceholder="Search receipt, bill, supplier or item…" rowHref={(d) => `/purchase/receipts/${d.grn_id}`} itemLabel="differences"
        mainFilter={<SupplierFilter value={list.filters.supplier_id} onChange={(v) => list.setFilter("supplier_id", v)} />}
        moreFilters={<LocationSelect aria-label="Location" placeholder="All locations" value={Number(list.filters.location_id) || null} onChange={(v) => list.setFilter("location_id", v ? String(v) : "")} create={false} mine includeInactive />}
        rowLabel={(d) => d.grn_no} rowActions={(d) => <>
          <DropdownMenuItem onSelect={() => onOpenGrn(d.grn_id)}><Eye className="h-4 w-4" /> Open receipt</DropdownMenuItem>
          {d.status === "awaiting" && can(["purchase.receive", "purchase.manage"]) && <DropdownMenuItem onSelect={() => setSettle(d)}><Scale className="h-4 w-4" /> Settle</DropdownMenuItem>}
        </>} />
      {settle && <SettleDiffDialog diff={settle} threshold={list.summary?.writeoff_approval_threshold ?? 2500} onClose={() => setSettle(null)} onDone={() => { setSettle(null); list.reload(); }} />}
    </>
  );
}

export function SettleDiffDialog({ diff, threshold = 2500, onClose, onDone }: { diff: ReceiptDiff; threshold?: number; onClose: () => void; onDone: () => void }) {
  const [action, setAction] = useState<string>(diff.kind === "shortage" ? "supplier_sent" : "accepted");
  const [note, setNote] = useState("");
  const [part, setPart] = useState(String(diff.qty));
  const [refGrnId, setRefGrnId] = useState("");
  const [pickedGrn, setPickedGrn] = useState<import("@/components/RecordCombobox").ComboOption | null>(null);
  const [raiseDn, setRaiseDn] = useState(true);
  const [refDnId, setRefDnId] = useState("");
  const [pickedDn, setPickedDn] = useState<import("@/components/RecordCombobox").ComboOption | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const grnOpts = useAsyncOptions<{ id: number; grn_no: string; receipt_date: string; supplier_name: string }>(
    (search, page) => pickerPage("/goods-receipts", { exclude_cancelled: 1, ...(diff.supplier_id ? { supplier_id: diff.supplier_id } : {}), search }, page),
    [diff.supplier_id],
  );
  const dnOpts = useAsyncOptions<{ id: number; dn_no: string; dn_date: string; total: number; status: string }>(
    (search, page) => pickerPage("/debit-notes", { ...(diff.supplier_id ? { supplier_id: diff.supplier_id } : {}), search }, page),
    [diff.supplier_id],
  );

  const followUpOptions = grnOpts.rows
    .filter((g) => g.id !== diff.grn_id)
    .map((g) => ({ value: String(g.id), label: g.grn_no, hint: g.supplier_name, meta: formatDate(g.receipt_date) }));
  const debitNoteOptions = dnOpts.rows
    .filter((d) => d.status !== "cancelled")
    .map((d) => ({ value: String(d.id), label: d.dn_no, hint: inr(d.total), meta: formatDate(d.dn_date) }));

  const options = diff.kind === "shortage"
    ? [{ value: "supplier_sent", label: "Supplier sent it" }, { value: "debit_note", label: "Debit note" }, { value: "written_off", label: "Write off" }]
    : [{ value: "accepted", label: "Keep it" }, { value: "debit_note", label: "Returned / debit note" }, { value: "written_off", label: "Write off" }];

  const needsApproval = action === "written_off" && threshold > 0 && diff.value > threshold + 0.004;
  const disabled = (action === "written_off" && !note.trim())
    || (action === "supplier_sent" && !refGrnId)
    || (action === "debit_note" && !raiseDn && !refDnId);

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Settle: ${DIFF_KIND[diff.kind].toLowerCase()} of ${qty(diff.qty, diff.uom)}`} confirmSubmit={{ title: (`Settle: ${DIFF_KIND[diff.kind].toLowerCase()} of ${qty(diff.qty, diff.uom)}`) + "?", body: needsApproval ? `This write-off (${inr(diff.value)}) exceeds ${inr(threshold)} and will be sent for approval.` : "This settles the selected receipt difference using the chosen action.", confirmLabel: needsApproval ? "Send for approval" : "Settle" }} size="md" submitLabel={needsApproval ? "Send for approval" : "Settle"}
      disabled={disabled} onFieldErrors={setErrors}
      description={`${diff.label} · ${diff.grn_no} from ${diff.supplier_name} · ${inr(diff.value)}`}
      onSubmit={async ({ idempotencyKey }) => {
        const body: Record<string, unknown> = { action, note: note.trim() || null, ...(Number(part) > 0 && Number(part) < diff.qty ? { qty: Number(part) } : {}) };
        if (action === "supplier_sent") body.ref_grn_id = Number(refGrnId);
        if (action === "debit_note") {
          if (raiseDn) body.raise_debit_note = true;
          else body.ref_debit_note_id = Number(refDnId);
        }
        const r = await api.post(`/receipt-differences/${diff.id}/resolve`, body, { idempotencyKey });
        onDone();
        return r;
      }}>
      <Field label="How many" hint="Fewer than all: the rest stays open"><NumberStepper uom={diff.uom} min={0} max={diff.qty} value={part} onChange={setPart} /></Field>
      <Field label="How it was settled" required><ChoiceChips value={action} onChange={(v) => setAction(String(v))} options={options} /></Field>
      {action === "supplier_sent" && (
        <Field label="Follow-up goods receipt" required error={errors.ref_grn_id} hint="Select the later receipt where the supplier delivered this item">
          <RecordCombobox value={refGrnId} onChange={(v) => { setRefGrnId(v); setPickedGrn(followUpOptions.find((o) => o.value === v) ?? null); }}
            options={followUpOptions} selectedOption={pickedGrn} onSearch={grnOpts.search} loading={grnOpts.loading} onLoadMore={grnOpts.loadMore} hasMore={grnOpts.hasMore} total={grnOpts.total} placeholder="Choose follow-up GRN…" />
        </Field>
      )}
      {action === "debit_note" && (
        <div className="space-y-3">
          <SwitchRow label="Raise a new debit note automatically" hint={`Creates a shortage debit note for ${qty(diff.qty, diff.uom)} (${inr(diff.value)} + GST) against ${diff.supplier_name}`} checked={raiseDn} onChange={setRaiseDn} />
          {!raiseDn && (
            <Field label="Existing debit note" required error={errors.ref_debit_note_id}>
              <RecordCombobox value={refDnId} onChange={(v) => { setRefDnId(v); setPickedDn(debitNoteOptions.find((o) => o.value === v) ?? null); }}
                options={debitNoteOptions} selectedOption={pickedDn} onSearch={dnOpts.search} loading={dnOpts.loading} onLoadMore={dnOpts.loadMore} hasMore={dnOpts.hasMore} total={dnOpts.total} placeholder="Choose debit note…" />
            </Field>
          )}
        </div>
      )}
      {needsApproval && (
        <p className="rounded border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
          Write-off value ({inr(diff.value)}) exceeds the approval limit ({inr(threshold)}). Submitting will send this write-off to Approvals.
        </p>
      )}
      <Field label="Note" required={action === "written_off"} error={errors.note} hint={action === "written_off" ? "Explain why the shortage is written off" : "Optional reference note"}>
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

const LC_KINDS = ["Freight", "Loading / unloading", "Transport", "Insurance", "Other"];

function LandedCostDialog({ grn, onClose, onDone }: { grn: GrnDetail; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState("Freight");
  const [other, setOther] = useState("");
  const [amount, setAmount] = useState("");
  const [basis, setBasis] = useState<"value" | "qty">("value");
  const [vendor, setVendor] = useState<{ id: number; name: string } | null>(null);
  const [ref, setRef] = useState("");
  const [billId, setBillId] = useState("");
  const [pickedBill, setPickedBill] = useState<import("@/components/RecordCombobox").ComboOption | null>(null);
  const [date, setDate] = useState(todayIso());
  const [preview, setPreview] = useState<{ grn_line_id: number; label: string; amount: number; per_unit: number }[]>([]);
  const mixedUom = new Set(grn.lines.filter((l) => l.qty_accepted > 0).map((l) => l.uom)).size > 1;
  const bills = useAsyncOptions<{ id: number; bill_no: string; supplier_name?: string; bill_date: string; total: number }>(
    (search, page) => pickerPage("/supplier-bills", { ...(vendor?.id ? { supplier_id: vendor.id } : {}), search }, page),
    [vendor?.id],
  );
  const billOptions = bills.rows.map((b) => ({ value: String(b.id), label: b.bill_no, hint: b.supplier_name ? `${b.supplier_name} · ${inr(b.total)}` : inr(b.total), meta: formatDate(b.bill_date) }));
  useEffect(() => {
    if (mixedUom && basis === "qty") setBasis("value");
  }, [mixedUom, basis]);
  useEffect(() => {
    const a = Number(amount);
    if (!(a > 0)) { setPreview([]); return; }
    const t = window.setTimeout(() => {
      api.get<{ lines: typeof preview }>(`/goods-receipts/${grn.id}/landed-costs/preview`, { amount: a, basis }).then((r) => setPreview(r.data.lines)).catch(() => setPreview([]));
    }, 250);
    return () => window.clearTimeout(t);
  }, [amount, basis, grn.id]);
  const rateOf = (id: number) => grn.lines.find((l) => l.id === id)?.rate ?? 0;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Landed cost - ${grn.grn_no}`} confirmSubmit={{ title: (`Landed cost - ${grn.grn_no}`) + "?", body: `${inr(Number(amount || 0))} will be added to the stock value of ${grn.grn_no}.`, confirmLabel: "Add landed cost" }} size="lg" submitLabel="Add landed cost"
      description="Spread over the accepted lines of this receipt and added to their stock cost."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/goods-receipts/${grn.id}/landed-costs`, {
          description: kind === "Other" ? other : kind,
          amount,
          basis,
          supplier_id: vendor?.id,
          bill_ref: ref || null,
          supplier_bill_id: billId ? Number(billId) : null,
          lc_date: date,
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      {(grn.po_freight ?? 0) > 0 && !amount && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground">
          <span>Linked PO {grn.po_no} carries freight of <strong>{inr(grn.po_freight!)}</strong>.</span>
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setKind("Freight"); setAmount(String(grn.po_freight)); }}>Use PO freight</Button>
        </div>
      )}
      <Field label="What is it?"><ChoiceChips value={kind} onChange={(v) => setKind(String(v))} options={LC_KINDS.map((k) => ({ value: k, label: k }))} /></Field>
      {kind === "Other" && <Field label="Describe it" required><Input value={other} onChange={(e) => setOther(e.target.value)} /></Field>}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Amount" required><MoneyInput autoFocus value={amount} onChange={setAmount} /></Field>
        <Field label="Spread by" hint={mixedUom ? "Mixed units on this receipt — value basis required" : undefined}>
          <SegmentedControl value={basis} onChange={(v) => { if (!mixedUom || v === "value") setBasis(v); }} options={[{ value: "value", label: "Value" }, { value: "qty", label: "Quantity", disabled: mixedUom }]} />
        </Field>
        <Field label="Date"><DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} /></Field>
        <Field label="Charged by" className="sm:col-span-2" hint="Transporter or agent (optional)"><PartyPicker value={vendor?.id} selectedLabel={vendor?.name} onChange={(p) => { setVendor(p ? { id: p.id, name: p.name } : null); setBillId(""); setPickedBill(null); }} /></Field>
        <Field label="Bill / LR no."><Input className="max-w-xs" value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
        <Field label="Linked transporter bill" className="sm:col-span-3" hint="Optional: link to the accounts supplier bill for audit traceability">
          <RecordCombobox value={billId} onChange={(v) => { setBillId(v); setPickedBill(billOptions.find((o) => o.value === v) ?? null); }}
            options={billOptions} selectedOption={pickedBill} onSearch={bills.search} loading={bills.loading} onLoadMore={bills.loadMore} hasMore={bills.hasMore} total={bills.total} placeholder="Optional supplier bill…" />
        </Field>
      </div>
      <MiniTable rows={preview} empty="Enter an amount to see how it is spread." columns={[
        { label: "Item", render: (p) => p.label }, { label: "Share", align: "right", render: (p) => inr(p.amount) }, { label: "Per unit", align: "right", render: (p) => inr(p.per_unit, 4) },
        { label: "Unit cost", align: "right", render: (p) => `${inr(rateOf(p.grn_line_id))} → ${inr(rateOf(p.grn_line_id) + p.per_unit)}` }]} />
    </FormDialog>
  );
}

export function QcDialog({ grn, lines, onClose, onDone }: { grn: GrnDetail; lines: GrnLine[]; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState(lines.map((l) => ({
    grn_line_id: l.id,
    label: l.label || `${l.item_name}${l.size ? ` · ${l.size}` : ""}`,
    variant_sku: l.variant_sku,
    roll_no: l.roll_no ?? null,
    lot_no: l.lot_no || null,
    supplier_lot: l.supplier_lot ?? null,
    shade: l.shade ?? null,
    width_in: l.width_in ?? null,
    design_no: l.design_no ?? null,
    uom: l.uom,
    received: l.qty_received,
    qty_accepted: String(l.qty_received),
    qty_rejected: "0",
    rejection_reason_code: "",
    qc_remarks: "",
    sample: l.rfq_sample ?? null,
  })));
  const rejectReasonOptions = Object.entries(QC_REJECT_REASONS).map(([value, label]) => ({ value, label }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`QC — ${grn.grn_no}`} confirmSubmit={{ title: (`QC — ${grn.grn_no}`) + "?", body: `QC for ${rows.length} lines of ${grn.grn_no} will release accepted quantities into usable stock and hold the rejected quantities.`, confirmLabel: "Record QC" }} size="xl" submitLabel="Record QC"
      description="Accepted quantity moves from quarantine to usable stock; rejected stays held for a supplier return. Compare against approved RFQ sample where linked."
      onSubmit={async ({ idempotencyKey }) => {
        const payload = rows.map((r) => ({
          grn_line_id: r.grn_line_id,
          qty_accepted: r.qty_accepted,
          qty_rejected: r.qty_rejected,
          rejection_reason_code: Number(r.qty_rejected || 0) > 0 && r.rejection_reason_code ? r.rejection_reason_code : null,
          qc_remarks: r.qc_remarks.trim() || null,
        }));
        const r = await api.post(`/goods-receipts/${grn.id}/qc`, { lines: payload }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <MiniTable rows={rows} columns={[
        { label: "Item & batch", render: (r) => (
          <div className="flex items-start gap-2">
            {r.sample?.photo_id ? <SamplePhotoThumb photoId={r.sample.photo_id} alt={r.sample.sample_no} /> : null}
            <div>
              <span className="font-medium">{r.label}</span>
              <span className="block text-[11px] text-muted-foreground">
                {[r.variant_sku, r.roll_no ? `Roll ${r.roll_no}` : (r.lot_no ? `Lot ${r.lot_no}` : null), r.supplier_lot ? `Mill ${r.supplier_lot}` : null, r.shade ? `Shade ${r.shade}` : null, r.width_in ? `${r.width_in}"` : null, r.design_no ? `Design ${r.design_no}` : null].filter(Boolean).join(" · ")}
              </span>
              {r.sample && (
                <span className="block text-[11px] text-success">
                  Sample {r.sample.sample_no}
                  {r.sample.sample_ref ? ` · ${r.sample.sample_ref}` : ""}
                  {r.sample.score ? ` · ${r.sample.score}/5` : ""}
                  {r.sample.notes ? ` — ${r.sample.notes}` : ""}
                </span>
              )}
            </div>
          </div>
        ) }, { label: "Received", align: "right", render: (r) => qty(r.received, r.uom) },
        { label: "Accepted", width: "w-44 min-w-[11rem]", align: "right", render: (r) => <NumberStepper uom={r.uom} value={r.qty_accepted} onChange={(v) => setRows(rows.map((x) => (x === r ? { ...x, qty_accepted: v, qty_rejected: String(Math.max(0, +(x.received - Number(v || 0)).toFixed(3))) } : x)))} /> },
        { label: "Rejected", width: "w-44 min-w-[11rem]", align: "right", render: (r) => <NumberStepper uom={r.uom} value={r.qty_rejected} onChange={(v) => setRows(rows.map((x) => (x === r ? { ...x, qty_rejected: v } : x)))} /> },
        { label: "Defect reason & remarks", width: "w-56 min-w-[13rem]", render: (r) => (
          <div className="space-y-1">
            {Number(r.qty_rejected || 0) > 0 && (
              <NativeSelect value={r.rejection_reason_code} placeholder="Defect reason…" options={rejectReasonOptions}
                onChange={(v) => setRows(rows.map((x) => (x === r ? { ...x, rejection_reason_code: v } : x)))} />
            )}
            <Input className="h-8 text-xs" placeholder={Number(r.qty_rejected || 0) > 0 ? "Rejection remarks" : "Optional QC note"}
              value={r.qc_remarks} onChange={(e) => setRows(rows.map((x) => (x === r ? { ...x, qc_remarks: e.target.value } : x)))} />
          </div>
        ) },
      ]} />
    </FormDialog>
  );
}
