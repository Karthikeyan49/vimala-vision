import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { CardTable } from "@/components/erp/CardTable";
import { FormSummary } from "@/components/erp/FormSections";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, MiniTable } from "@/components/erp/RecordDrawer";
import { PartyPicker } from "@/components/erp/Pickers";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, ReadonlyValue, SuggestSelect, SwitchRow } from "@/components/forms";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { formatDate, inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import { lineQuantity } from "./shared";
import { FabricRollEditor, type FabricLotEntry } from "./FabricRollEditor";
import { hasSupplierDoc, ReceiptLocationFields, SUPPLIER_DOC_RULE, useReceiptLocation } from "./PurchaseLocations";
import {
  applySizeStep,
  billDiffInfo,
  buildPoReceiptLinePayload,
  chunkReceiptLines,
  emptyReceiptDoc,
  emptyTransportAgent,
  extractLineErrors,
  fabricEnteredMetres,
  isFabricReceiptLine,
  marginFromSale,
  netUnitRate,
  receiptDocPayload,
  recomputeFabricQuantities,
  roundQty,
  saleFromMargin,
  transportPayload,
  type LastPurchaseMeta,
  type PoForReceipt,
  type ReceiptDefaults,
  type ReceiptDocValues,
  type TransportAgentValues,
} from "./receiptHelpers";

export function ReceiptDocFields({
  value,
  onChange,
  onDueDaysEdit,
  referencesOnly = false,
  errors = {},
  requireSupplierDoc = false,
  part = "all",
}: {
  value: ReceiptDocValues;
  onChange: (patch: Partial<ReceiptDocValues>) => void;
  onDueDaysEdit?: (v: string) => void;
  referencesOnly?: boolean;
  errors?: Record<string, string>;
  requireSupplierDoc?: boolean;
  part?: "all" | "bill" | "details";
}) {
  return (
    <>
      {part !== "details" && <Field label="Supplier bill date" error={errors.supplier_bill_date}>
        <DateInput value={value.supplier_bill_date} onChange={(v) => onChange({ supplier_bill_date: v })} presets={["today", "yesterday"]} />
      </Field>}
      {part !== "bill" && <FieldGroup title="Delivery challan and credit days" cols={2} className="sm:col-span-full" collapsible forceOpen={requireSupplierDoc || !!errors.dc_no || !!errors.dc_date}
        summary={[value.due_days !== "" && !referencesOnly && `${value.due_days} days credit`, value.dc_no && `DC ${value.dc_no}`].filter(Boolean).join(" · ") || "Nothing filled in (optional)"}>
      {!referencesOnly && <Field label="Due days" hint="Credit days for supplier bill">
        <NumberStepper
          uom="days"
          min={0}
          max={365}
          value={value.due_days}
          onChange={(v) => {
            if (onDueDaysEdit) onDueDaysEdit(v);
            else onChange({ due_days: v });
          }}
        />
      </Field>}
      <Field label="DC no." error={errors.dc_no}>
        <Input className="max-w-xs" value={value.dc_no} onChange={(e) => onChange({ dc_no: e.target.value })} placeholder="Supplier DC no." />
      </Field>
      <Field label="DC date" error={errors.dc_date}>
        <DateInput value={value.dc_date} onChange={(v) => onChange({ dc_date: v })} presets={["today", "yesterday"]} />
      </Field>
      </FieldGroup>}
      {part !== "bill" && requireSupplierDoc && (
        <p className="sm:col-span-4 rounded-md border border-warning/50 bg-warning/10 px-3 py-1.5 text-xs text-foreground">
          {SUPPLIER_DOC_RULE}
        </p>
      )}
    </>
  );
}

export function LastPurchaseHint({ lastPurchase }: { lastPurchase?: LastPurchaseMeta | null }) {
  if (!lastPurchase) return null;
  return (
    <span className="block text-[11px] text-muted-foreground">
      Last bought at {inr(lastPurchase.rate)} on {formatDate(lastPurchase.receipt_date)} from {lastPurchase.supplier_name}
    </span>
  );
}

const PRICING_KEYS = ["set_sale_prices", "default_margin_pct", "wholesale_margin_pct", "size_step_pct", "season_from", "season_to", "season_discount_pct"];
const TRANSPORT_KEYS = ["transporter", "lr_no", "lr_date", "bundles", "agent_party_id", "agent_pct", "cash_discount_days", "cash_discount_pct"];

export function ReceiptPricingHeader({
  marginPct,
  onMarginChange,
  wholesaleMarginPct,
  onWholesaleMarginChange,
  sizeStepPct,
  onSizeStepChange,
  seasonFrom,
  seasonTo,
  onSeasonRangeChange,
  seasonDiscountPct,
  onSeasonDiscountChange,
  enabled,
  onEnabledChange,
  errors = {},
}: {
  marginPct: string;
  onMarginChange: (v: string) => void;
  wholesaleMarginPct: string;
  onWholesaleMarginChange: (v: string) => void;
  sizeStepPct: string;
  onSizeStepChange: (v: string) => void;
  seasonFrom: string;
  seasonTo: string;
  onSeasonRangeChange: (from: string, to: string) => void;
  seasonDiscountPct: string;
  onSeasonDiscountChange: (v: string) => void;
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  errors?: Record<string, string>;
}) {
  const filled = [
    marginPct && `margin ${marginPct}%`,
    wholesaleMarginPct && `wholesale ${wholesaleMarginPct}%`,
    sizeStepPct && `size step ${sizeStepPct}%`,
    seasonDiscountPct && `season ${seasonDiscountPct}%`,
    (seasonFrom || seasonTo) && `season dates ${seasonFrom ? formatDate(seasonFrom) : "…"} to ${seasonTo ? formatDate(seasonTo) : "…"}`,
  ].filter(Boolean).join(" · ");
  // Closed, the heading must still say that posting will change prices: the switch can turn itself on.
  const summary = (
    <>
      <span className={enabled ? "font-semibold text-warning" : "text-muted-foreground"}>
        {enabled ? "Selling prices WILL be updated from this receipt" : "Selling prices will not be changed"}
      </span>
      {filled && <span className="text-muted-foreground"> · {filled}</span>}
    </>
  );
  const seasonDateError = seasonFrom && seasonTo && seasonTo < seasonFrom
    ? "Season discount end date cannot be before start date"
    : undefined;
  return (
    <FieldGroup title="Counter & wholesale pricing" hint="Selling prices include GST" cols={2}
      collapsible summary={summary} forceOpen={PRICING_KEYS.some((k) => errors[k])}>
      <Field label="Default margin %" hint="Overrides item default when changed" error={errors.default_margin_pct}>
        <PercentInput max={1000} allowNegative={false} value={marginPct} placeholder="e.g. 40" onChange={onMarginChange} />
      </Field>
      <Field label="Wholesale margin %" hint="Sets B2B rate from net cost" error={errors.wholesale_margin_pct}>
        <PercentInput max={1000} allowNegative={false} value={wholesaleMarginPct} placeholder="e.g. 25" onChange={onWholesaleMarginChange} />
      </Field>
      <Field label="Size step %" hint="Steps next sizes of an item" error={errors.size_step_pct}>
        <PercentInput max={500} allowNegative={false} value={sizeStepPct} placeholder="e.g. 10" onChange={onSizeStepChange} />
      </Field>
      <Field label="Season %" error={errors.season_discount_pct}>
        <PercentInput max={100} allowNegative={false} value={seasonDiscountPct} placeholder="e.g. 15" onChange={onSeasonDiscountChange} />
      </Field>
      <Field label="Season discount dates" hint="Creates an active retail/stall offer on post" className="sm:col-span-2" error={errors.season_from ?? errors.season_to ?? seasonDateError}>
        <DateRangeInput from={seasonFrom} to={seasonTo} onChange={onSeasonRangeChange} presets={[]} />
      </Field>
      <div className="sm:col-span-2 flex items-end">
        <div className="w-full">
          <SwitchRow
            label="Set selling prices from this receipt"
            hint="Updates retail and wholesale prices (GST included) and MRP without changing school or manual rules."
            checked={enabled}
            onChange={onEnabledChange}
          />
        </div>
      </div>
    </FieldGroup>
  );
}

export function TransportAgentFields({
  value,
  onChange,
  transporters,
  collapsible = false,
  errors = {},
}: {
  value: TransportAgentValues;
  onChange: (patch: Partial<TransportAgentValues>) => void;
  transporters: string[];
  /** Closed at first on the receiving forms; the edit page, which is for these details, stays open. */
  collapsible?: boolean;
  errors?: Record<string, string>;
}) {
  const filled = [
    value.transporter,
    value.lr_no && `LR no. ${value.lr_no}`,
    value.lr_date && `LR date ${formatDate(value.lr_date)}`,
    value.bundles && `bundles ${value.bundles}`,
    value.agent && `agent ${value.agent.name}`,
    value.agent_pct && `agent ${value.agent_pct}%`,
    value.cash_discount_days && `cash discount in ${value.cash_discount_days} days`,
    value.cash_discount_pct && `cash discount ${value.cash_discount_pct}%`,
  ].filter(Boolean).join(" · ");
  return (
    <FieldGroup title="Transport & reference details" hint="Dispatch details plus informational broker and cash-discount terms (for reference only — not posted to accounts)" cols={2}
      collapsible={collapsible} summary={<span className="text-muted-foreground">{filled || "Nothing filled in (optional)"}</span>} forceOpen={TRANSPORT_KEYS.some((k) => errors[k])}>
      <Field label="Transporter" error={errors.transporter}>
        <SuggestSelect what="transporter" className="max-w-xs" value={value.transporter} onChange={(transporter) => onChange({ transporter })} used={transporters} maxLength={120} placeholder="Transport / courier" />
      </Field>
      <Field label="LR / docket no" error={errors.lr_no}>
        <Input className="max-w-xs" value={value.lr_no} onChange={(e) => onChange({ lr_no: e.target.value })} placeholder="LR number" />
      </Field>
      <Field label="LR date" error={errors.lr_date}>
        <DateInput value={value.lr_date} onChange={(v) => onChange({ lr_date: v })} presets={["today", "yesterday"]} />
      </Field>
      <Field label="Bundles" error={errors.bundles}>
        <NumberStepper min={0} value={value.bundles} onChange={(v) => onChange({ bundles: v })} placeholder="0" />
      </Field>
      <Field label="Agent (reference only)" hint="Saved for reference — no commission payable is posted" className="sm:col-span-2" error={errors.agent_party_id}>
        <PartyPicker value={value.agent?.id} selectedLabel={value.agent?.name} onChange={(p) => onChange({ agent: p ? { id: p.id, name: p.name } : null })} placeholder="Search buying agent…" />
      </Field>
      <Field label="Agent % (reference only)" error={errors.agent_pct}>
        <PercentInput value={value.agent_pct} onChange={(v) => onChange({ agent_pct: v })} />
      </Field>
      <Field label="Cash discount days / % (reference only)" hint="Not auto-applied to supplier bill" error={errors.cash_discount_days ?? errors.cash_discount_pct}>
        <div className="flex items-center gap-2">
          <NumberStepper uom="d" min={0} max={365} value={value.cash_discount_days} onChange={(v) => onChange({ cash_discount_days: v })} />
          <PercentInput value={value.cash_discount_pct} onChange={(v) => onChange({ cash_discount_pct: v })} />
        </div>
      </Field>
    </FieldGroup>
  );
}

interface RfqSampleMeta {
  id: number;
  sample_no: string;
  status: string;
  sample_ref: string | null;
  score: number | null;
  notes: string | null;
}

interface OpenLineMeta {
  po_line_id: number;
  replacement_due: number;
  replacement_returns: { return_id: number; return_no: string; qty_due: number }[];
  rfq_sample: RfqSampleMeta | null;
}

/** qty_billed: what the supplier's bill says (brief v2 I3); packs: counted in cartons (I4). */
interface Line {
  rowKey: string; isExtraBatch?: boolean;
  po_line_id: number; item_id?: number; item_type?: string; sort_order: number | null; label: string; uom: string; balance: number;
  cost: number; po_discount_pct: number; last_purchase: LastPurchaseMeta | null; item_default_margin_pct: number | null;
  lot_no: string; supplier_lot: string; width_in: string; shade: string;
  qty_received: string; qty_accepted: string; qty_rejected: string;
  actual_metres: string; qc_status: string; rolls: number[];
  no_rolls_mode: boolean; billed_touched: boolean; is_replacement_non_billable?: boolean; pricing_touched?: boolean;
  qty_billed: string; packs: string; pack_qty: number | null; pack_name: string | null;
  margin_pct: string; sale_rate: string; wholesale_rate: string; mrp: string; initial_mrp: string; design_no: string;
}

/**
 * Receive goods — form (PU-02). Opened from a PO's drawer or the Goods
 * Receipts screen. Accepted quantity alone becomes usable stock; rejected and
 * QC-pending quantity is held in quarantine. One Idempotency-Key per opening,
 * so pressing Post twice never adds stock twice.
 *
 * Fabric comes in rolls (meeting 2): under a fabric line the receiver types each roll's metres as
 * read off it, Enter between rolls. Each roll becomes its own lot with its own barcode (RL-…), and
 * the accepted metres are the rolls' total.
 */
export function ReceiveDialog({ po, onClose, onDone }: { po: PoForReceipt; onClose: () => void; onDone: (id?: number) => void }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const canPrice = can("prices.manage");
  const defs = useFetch<ReceiptDefaults>("/goods-receipts/defaults");
  const [date, setDate] = useState(todayIso());
  const receiving = useReceiptLocation(po.location_id);
  const [bill, setBill] = useState("");
  const defaultDueDaysForPo = (p: PoForReceipt): string => {
    if (p.payment_mode === "on_delivery") return "0";
    if (p.credit_days != null) return String(p.credit_days);
    if (p.supplier_credit_days != null) return String(p.supplier_credit_days);
    return "";
  };
  const [docFields, setDocFields] = useState<ReceiptDocValues>(() => ({
    ...emptyReceiptDoc(),
    due_days: defaultDueDaysForPo(po),
  }));
  const [dueDaysTouched, setDueDaysTouched] = useState(false);
  const [remarks, setRemarks] = useState("");
  const [headerMargin, setHeaderMargin] = useState("");
  const [wholesaleMargin, setWholesaleMargin] = useState("");
  const [sizeStep, setSizeStep] = useState("");
  const [seasonFrom, setSeasonFrom] = useState("");
  const [seasonTo, setSeasonTo] = useState("");
  const [seasonDiscount, setSeasonDiscount] = useState("");
  const [setSalePrices, setSetSalePrices] = useState(false);
  const [marginTouched, setMarginTouched] = useState(false);
  const [transport, setTransport] = useState<TransportAgentValues>(emptyTransportAgent);
  const [lines, setLines] = useState<Line[]>([]);
  const [metaByLine, setMetaByLine] = useState<Record<number, OpenLineMeta>>({});
  const [batchSeq, setBatchSeq] = useState(1);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    const initial: Line[] = po.lines.filter((l) => l.balance_qty > 0).map((l) => {
      const poDisc = Number(l.discount_pct ?? 0);
      const cost = l.rate != null ? netUnitRate(l.rate, poDisc) : 0;
      const itemMargin = l.default_margin_pct != null ? String(l.default_margin_pct) : "";
      const isFabric = isFabricReceiptLine(l);
      const initMrp = l.mrp != null ? String(l.mrp) : "";
      const due = l.still_due_qty ?? l.balance_qty;
      const prefill = isFabric || due === 0 ? "" : String(due);
      return {
        rowKey: String(l.id),
        po_line_id: l.id, item_id: l.item_id, item_type: l.item_type, sort_order: l.sort_order ?? null,
        label: `${l.item_name}${l.size ? ` · ${l.size}` : ""}`, uom: l.uom, balance: due,
        cost, po_discount_pct: poDisc, last_purchase: l.last_purchase ?? null,
        item_default_margin_pct: l.default_margin_pct ?? null,
        lot_no: "", supplier_lot: "", width_in: "", shade: "",
        qty_received: prefill,
        qty_accepted: prefill,
        qty_rejected: "0",
        actual_metres: "", qc_status: "passed", rolls: [],
        no_rolls_mode: false,
        billed_touched: false,
        is_replacement_non_billable: false,
        pricing_touched: false,
        qty_billed: prefill,
        packs: l.pack_qty && due > 0 ? String(Math.round((due / l.pack_qty) * 1000) / 1000) : "",
        pack_qty: l.pack_qty ?? null, pack_name: l.pack_name ?? null,
        margin_pct: itemMargin,
        sale_rate: itemMargin !== "" ? saleFromMargin(cost, itemMargin) : "",
        wholesale_rate: wholesaleMargin !== "" ? saleFromMargin(cost, wholesaleMargin) : "",
        mrp: initMrp,
        initial_mrp: initMrp,
        design_no: "",
      };
    });
    setLines(applySizeStep(initial, sizeStep));
    setFieldErrors({});
    if (canPrice && initial.some((l) => l.item_default_margin_pct != null)) {
      setSetSalePrices(true);
    }
    if (!dueDaysTouched) {
      const nextDue = defaultDueDaysForPo(po);
      if (nextDue !== "") setDocFields((prev) => ({ ...prev, due_days: nextDue }));
    }
    setMetaByLine({});
    api.get<OpenLineMeta[]>("/purchase-orders/open-lines", { po_id: po.id })
      .then((res) => {
        if (!active) return;
        const map: Record<number, OpenLineMeta> = {};
        for (const m of res.data ?? []) map[m.po_line_id] = m;
        setMetaByLine(map);
        // Pre-mark full replacement lines as non-billable (empty billed qty) so they don't trigger a false bill mismatch.
        setLines((prev) => prev.map((line) => {
          const m = map[line.po_line_id];
          if (m && m.replacement_due >= line.balance - 0.0005 && (isFabricReceiptLine(line) || line.qty_billed === String(line.balance))) {
            return { ...line, qty_billed: "", billed_touched: true, is_replacement_non_billable: true };
          }
          return line;
        }));
      })
      .catch(() => { if (active) setMetaByLine({}); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [po]);

  useEffect(() => {
    if (!canPrice || marginTouched || !defs.data) return;
    const dm = defs.data.default_margin_pct;
    if (dm !== null && dm !== undefined) {
      const m = String(dm);
      setHeaderMargin(m);
      setSetSalePrices(true);
      setLines((prev) => applySizeStep(prev.map((l) => {
        // Item default margin takes precedence before the setting / receipt default.
        if (l.item_default_margin_pct != null) return l;
        return { ...l, margin_pct: m, sale_rate: saleFromMargin(l.cost, m), pricing_touched: false };
      }), sizeStep));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPrice, marginTouched, defs.data, po]);

  const applyHeaderMargin = (v: string) => {
    setMarginTouched(true);
    setHeaderMargin(v);
    if (v !== "") setSetSalePrices(true);
    setLines((prev) => applySizeStep(prev.map((l) => ({ ...l, margin_pct: v, sale_rate: saleFromMargin(l.cost, v), pricing_touched: false })), sizeStep));
  };

  const applyWholesaleMargin = (v: string) => {
    setWholesaleMargin(v);
    if (v !== "") setSetSalePrices(true);
    setLines((prev) => prev.map((l) => ({ ...l, wholesale_rate: v === "" ? "" : saleFromMargin(l.cost, v), pricing_touched: false })));
  };

  const applyStepPct = (v: string) => {
    setSizeStep(v);
    if (v !== "") setSetSalePrices(true);
    setLines((prev) => applySizeStep(prev, v));
  };

  const replacementRefs = Array.from(new Set(
    Object.values(metaByLine)
      .filter((m) => m.replacement_due > 0)
      .flatMap((m) => m.replacement_returns.map((r) => r.return_no)),
  ));

  const set = (i: number, patch: Partial<Line>) => {
    setFieldErrors({});
    setLines((prev) => {
    const mapped = prev.map((l, j) => {
      if (j !== i) return l;
      const n = { ...l, ...patch };
      if (patch.margin_pct !== undefined) {
        n.sale_rate = saleFromMargin(n.cost, patch.margin_pct);
        return n;
      }
      if (patch.sale_rate !== undefined) {
        n.margin_pct = marginFromSale(n.cost, patch.sale_rate);
        return n;
      }
      if (isFabricReceiptLine(l)) {
        const otherQty = prev.reduce(
          (sum, x, idx) => (idx !== i && x.po_line_id === l.po_line_id ? sum + fabricEnteredMetres(x) : sum),
          0,
        );
        const rem = Math.max(0, roundQty(l.balance - otherQty));
        return recomputeFabricQuantities(l, patch, {
          syncBilledToReceived: true,
          defaultTotalOnNoRolls: !l.isExtraBatch && rem > 0 ? String(rem) : undefined,
        });
      }
      // Counted in packs: the units are packs × units per pack.
      if (patch.packs !== undefined && n.pack_qty) {
        const units = Math.round(Number(n.packs || 0) * n.pack_qty * 1000) / 1000;
        n.qty_received = String(units);
        n.qty_accepted = String(Math.max(0, +(units - Number(n.qty_rejected || 0)).toFixed(3)));
        return n;
      }
      // Received drives accepted (minus anything rejected) until the user types accepted themselves.
      if (patch.qty_received !== undefined || patch.qty_rejected !== undefined) {
        const rec = Number(n.qty_received || 0), rej = Number(n.qty_rejected || 0);
        if (patch.qty_accepted === undefined) n.qty_accepted = String(Math.max(0, +(rec - rej).toFixed(3)));
      }
      return n;
    });
    if (patch.margin_pct !== undefined || patch.sale_rate !== undefined) {
      return applySizeStep(mapped, sizeStep, i);
    }
    return mapped;
    });
  };

  const splitBatch = (i: number) => {
    setFieldErrors({});
    const nextId = batchSeq;
    setBatchSeq((s) => s + 1);
    setLines((prev) => {
      const src = prev[i];
      if (!src) return prev;
      let insertAfter = i;
      while (insertAfter + 1 < prev.length && prev[insertAfter + 1].isExtraBatch) {
        insertAfter += 1;
      }
      const clone: Line = {
        ...src,
        rowKey: `${src.po_line_id}-b${nextId}`,
        isExtraBatch: true,
        lot_no: "",
        supplier_lot: "",
        shade: "",
        qty_received: "",
        qty_accepted: "",
        qty_rejected: "0",
        actual_metres: "",
        rolls: [],
        no_rolls_mode: false,
        billed_touched: false,
        pricing_touched: false,
        qty_billed: "",
        packs: "",
        design_no: "",
      };
      return [...prev.slice(0, insertAfter + 1), clone, ...prev.slice(insertAfter + 1)];
    });
  };

  const removeBatch = (i: number) => {
    setFieldErrors({});
    setLines((prev) => prev.filter((_, j) => j !== i));
  };

  const submitIndexByKey: Record<string, number> = {};
  let submitCursor = 0;
  for (const line of lines) {
    if (Number(line.qty_received) > 0) {
      submitIndexByKey[line.rowKey] = submitCursor;
      submitCursor += 1;
    }
  }
  const lineLevelErrors = Object.entries(fieldErrors).filter(([k]) => k === "lines" || k.startsWith("lines."));

  const showPriceCols = canPrice && setSalePrices;
  const chunks = chunkReceiptLines(lines);
  const receivedLines = po.lines.filter((line) => line.received_qty > 0 || (line.pending_qc_qty ?? 0) > 0);
  const incomingByLine = new Map<number, number>();
  for (const line of lines) {
    const incoming = Number(line.qc_status === "pending" ? line.qty_received : line.qty_accepted) || 0;
    incomingByLine.set(line.po_line_id, (incomingByLine.get(line.po_line_id) ?? 0) + incoming);
  }
  const overBalance = lines.some((line) => (incomingByLine.get(line.po_line_id) ?? 0) > line.balance + 0.0005);
  const remarksField = <Field label="Remarks" required={overBalance} error={fieldErrors.remarks}
    hint={overBalance ? "Say why you are receiving more than the order balance" : undefined}>
    <Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
  </Field>;

  const receiptDocs = {
    value: docFields,
    onChange: (patch: Partial<ReceiptDocValues>) => setDocFields((prev) => ({ ...prev, ...patch })),
    onDueDaysEdit: (v: string) => { setDueDaysTouched(true); setDocFields((prev) => ({ ...prev, due_days: v })); },
    errors: fieldErrors,
  };
  return (
    <FormDialog summary={<FormSummary rows={[
      { label: "Supplier", value: po.supplier_name },
      { label: "Received", value: lineQuantity(lines, (l) => Number(l.qty_received || 0)) },
      { label: "Accepted", value: lineQuantity(lines, (l) => Number(l.qty_accepted || 0)) },
      { label: "Rejected", value: lineQuantity(lines, (l) => Number(l.qty_rejected || 0)) },
    ]} />} open onOpenChange={(o) => !o && onClose()} title={`Receive goods — ${po.po_no}`} confirmSubmit={{ title: (`Receive goods — ${po.po_no}`) + "?", body: `${po.supplier_name}: ${lines.filter((line) => Number(line.qty_received) > 0).length} receipt lines and their QC results will be posted into stock.`, confirmLabel: "Post receipt" }} size="2xl" submitLabel="Post receipt"
      description={`From ${po.supplier_name}. Record what physically arrived; a part receipt leaves the PO open with its balance.`}
      onFieldErrors={setFieldErrors}
      disabled={!submitCursor || !receiving.valid || (receiving.isJobWorker && !hasSupplierDoc(bill, docFields))}
      onSubmit={async ({ idempotencyKey }) => {
        setFieldErrors({});
        const activeLines = lines.filter((l) => Number(l.qty_received) > 0);
        const body = {
          po_id: po.id, receipt_date: date, location_id: receiving.location, supplier_bill_no: bill || null, remarks: remarks || null,
          ...receiving.payload,
          ...receiptDocPayload(docFields),
          ...transportPayload(transport),
          ...(canPrice ? {
            set_sale_prices: setSalePrices,
            default_margin_pct: headerMargin === "" ? null : Number(headerMargin),
            wholesale_margin_pct: wholesaleMargin === "" ? null : Number(wholesaleMargin),
            size_step_pct: sizeStep === "" ? null : Number(sizeStep),
            season_from: seasonFrom || null,
            season_to: seasonTo || null,
            season_discount_pct: seasonDiscount === "" ? null : Number(seasonDiscount),
          } : {}),
          lines: activeLines.map((l) => buildPoReceiptLinePayload(l, showPriceCols)),
        };
        const r = await api.post<{ id: number; grn_no: string }>("/goods-receipts", body, { idempotencyKey });
        const createdRolls = activeLines.reduce(
          (sum, l) => sum + (isFabricReceiptLine(l) && (l.qc_status === "failed" || l.no_rolls_mode) ? 0 : l.rolls.length),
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
        onDone(r.data?.id);
        return r;
      }}>
      <FieldGroup title="Order and delivery">
        <Field label="Purchase order"><ReadonlyValue>{po.po_no}</ReadonlyValue></Field>
        <Field label="Supplier bill no" error={fieldErrors.supplier_bill_no}><Input value={bill} onChange={(e) => setBill(e.target.value)} /></Field>
        <Field label="Receipt date" required error={fieldErrors.receipt_date}><DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} /></Field>
        <ReceiptLocationFields selection={receiving} errors={fieldErrors} />
        <ReceiptDocFields {...receiptDocs} part={receiving.isJobWorker ? "all" : "bill"} requireSupplierDoc={receiving.isJobWorker} />
      </FieldGroup>
      {replacementRefs.length > 0 && (
        <p className="rounded border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground">
          Open replacement against <strong>{replacementRefs.join(", ")}</strong>. Replacement units are pre-marked non-billable so they are not billed twice.
        </p>
      )}
      {lineLevelErrors.length > 0 && (
        <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {lineLevelErrors.map(([k, msg]) => <p key={k}>{msg}</p>)}
        </div>
      )}
      {receivedLines.length > 0 && (
        <FieldGroup title="PO quantities">
          <div className="sm:col-span-full">
            <MiniTable rows={receivedLines} columns={[
              { label: "Item", render: (l) => [l.item_name, l.size].filter(Boolean).join(" · ") },
              { label: "Accepted", align: "right", render: (l) => qty(l.received_qty, l.uom) },
              { label: "Awaiting QC", align: "right", render: (l) => qty(l.pending_qc_qty ?? 0, l.uom) },
              { label: "Still due", align: "right", render: (l) => qty(l.still_due_qty ?? l.balance_qty, l.uom) },
            ]} />
          </div>
        </FieldGroup>
      )}
      {!lines.length ? (
        <div className="rounded-lg border px-3 py-6 text-center text-sm text-muted-foreground">
          Nothing is left to receive on this PO.
        </div>
      ) : (
        <div className="space-y-3">
          {chunks.map((chunk, chunkIdx) => {
            if (chunk.type === "fabric") {
              const head = chunk.items[0].line;
              const headIdx = chunk.items[0].index;
              const meta = metaByLine[head.po_line_id];
              const lots: FabricLotEntry[] = chunk.items.map(({ line: l, index: i }) => {
                const sIdx = submitIndexByKey[l.rowKey];
                const lineErrors = extractLineErrors(fieldErrors, sIdx);
                const otherSamePoQty = lines.reduce(
                  (sum, x, idx) => (idx !== i && x.po_line_id === l.po_line_id ? sum + fabricEnteredMetres(x) : sum),
                  0,
                );
                const remainingTarget = Math.max(0, roundQty(l.balance - otherSamePoQty));
                const defaultMarginPct =
                  l.item_default_margin_pct != null ? String(l.item_default_margin_pct) : headerMargin;
                const defaultSaleRate =
                  defaultMarginPct !== "" && l.cost > 0 ? saleFromMargin(l.cost, defaultMarginPct) : "";
                const defaultWholesaleRate =
                  wholesaleMargin !== "" && l.cost > 0 ? saleFromMargin(l.cost, wholesaleMargin) : "";
                return {
                  key: l.rowKey,
                  value: {
                    lot_no: l.lot_no,
                    supplier_lot: l.supplier_lot,
                    width_in: l.width_in,
                    shade: l.shade,
                    rolls: l.rolls,
                    qc_status: l.qc_status,
                    no_rolls_mode: l.no_rolls_mode,
                    qty_received: l.qty_received,
                    qty_accepted: l.qty_accepted,
                    qty_rejected: l.qty_rejected,
                    qty_billed: l.qty_billed,
                    billed_touched: l.billed_touched,
                    design_no: l.design_no,
                    margin_pct: l.margin_pct,
                    sale_rate: l.sale_rate,
                    wholesale_rate: l.wholesale_rate,
                    mrp: l.mrp,
                    pricing_touched: l.pricing_touched,
                  },
                  expected: remainingTarget > 0 ? remainingTarget : undefined,
                  isReplacementNonBillable: l.is_replacement_non_billable,
                  canRemove: Boolean(l.isExtraBatch),
                  onRemove: () => removeBatch(i),
                  onChange: (patch) => set(i, patch),
                  onToggleNoRollsMode: (nextNoRolls) => set(i, { no_rolls_mode: nextNoRolls }),
                  defaultMarginPct,
                  defaultSaleRate,
                  defaultWholesaleRate,
                  defaultMrp: l.initial_mrp,
                  errors: lineErrors,
                };
              });
              return (
                <FabricRollEditor
                  key={head.rowKey}
                  mode="po"
                  label={head.label}
                  onAddMillLot={() => splitBatch(headIdx)}
                  balance={head.balance}
                  cost={head.cost}
                  poDiscountPct={head.po_discount_pct}
                  replacementDue={meta?.replacement_due ?? 0}
                  replacementReturns={meta?.replacement_returns ?? []}
                  rfqSample={meta?.rfq_sample ?? null}
                  lastPurchase={head.last_purchase}
                  lots={lots}
                  showPriceCols={showPriceCols}
                  sizeStepActive={sizeStep !== ""}
                />
              );
            }

            return (
              <CardTable key={`table-${chunkIdx}`} always columns={showPriceCols ? 13 : 9}>
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="min-w-[14rem] px-2 py-2 text-left">Item / PO line</th>
                      <th className="px-2 py-2 text-right">Still due</th>
                      <th className="w-44 min-w-[11rem] px-2 py-2 text-right">On the bill</th>
                      <th className="w-32 min-w-[8rem] px-2 py-2 text-left">Lot / batch</th>
                      <th className="w-44 min-w-[11rem] px-2 py-2 text-right">Qty received</th>
                      <th className="w-36 min-w-[9rem] px-2 py-2 text-left">QC status</th>
                      <th className="w-44 min-w-[11rem] px-2 py-2 text-right">Accepted</th>
                      <th className="w-44 min-w-[11rem] px-2 py-2 text-right">Rejected</th>
                      {showPriceCols && (
                        <>
                          <th className="w-28 min-w-[7rem] px-2 py-2 text-right">Margin %</th>
                          <th className="w-32 min-w-[8rem] px-2 py-2 text-right">Selling ₹ (incl. GST)</th>
                          <th className="w-28 min-w-[7rem] px-2 py-2 text-right">Wholesale ₹</th>
                          <th className="w-32 min-w-[8rem] px-2 py-2 text-right">MRP ₹</th>
                        </>
                      )}
                      <th className="w-28 min-w-[7rem] px-2 py-2 text-left">Design no.</th>
                    </tr>
                  </thead>
                  <tbody>
                    {chunk.items.map(({ line: l, index: i }) => {
                      const meta = metaByLine[l.po_line_id];
                      const sIdx = submitIndexByKey[l.rowKey];
                      const rowError = sIdx != null ? (fieldErrors[`lines.${sIdx}.qty_received`] ?? fieldErrors[`lines.${sIdx}.lot_no`]) : undefined;
                      return (
                        <tr key={l.rowKey} className="border-t">
                          <td className="px-2 py-1.5">
                            <span>{l.label}</span>
                            <span className="block text-xs text-muted-foreground">
                              {l.uom === "pc" ? "pieces" : "sets"}
                              {l.cost > 0 ? ` · net cost ${inr(l.cost)}` : ""}
                              {l.po_discount_pct > 0 ? ` (${l.po_discount_pct}% disc)` : ""}
                            </span>
                            <LastPurchaseHint lastPurchase={l.last_purchase} />
                            {meta && meta.replacement_due > 0 && (
                              <span className="block text-[11px] font-medium text-primary">
                                Replacement for {meta.replacement_returns.map((rr) => rr.return_no).join(", ")}: {qty(meta.replacement_due, l.uom)} still to come
                              </span>
                            )}
                            {meta?.rfq_sample && (
                              <span className="block text-[11px] text-success">
                                Sample {meta.rfq_sample.sample_no}{meta.rfq_sample.sample_ref ? ` · ${meta.rfq_sample.sample_ref}` : ""}{meta.rfq_sample.score ? ` · ${meta.rfq_sample.score}/5` : ""}{meta.rfq_sample.notes ? ` — ${meta.rfq_sample.notes}` : ""}
                              </span>
                            )}
                            <BillDiff billed={l.qty_billed} received={l.qty_received} uom={l.uom} replacementDue={meta?.replacement_due ?? 0} />
                            {rowError && <span className="mt-1 block text-xs font-medium text-destructive">{rowError}</span>}
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{qty(l.balance, l.uom)}</td>
                          <td className="w-44 min-w-[11rem] px-2 py-1.5 text-right"><NumberStepper uom={l.uom} min={0} value={l.qty_billed} onChange={(v) => set(i, { qty_billed: v })} /></td>
                          <td className="w-32 min-w-[8rem] px-2 py-1.5"><Input className="h-9" value={l.lot_no} onChange={(e) => set(i, { lot_no: e.target.value })} placeholder="optional" /></td>
                          <td className="w-44 min-w-[11rem] px-2 py-1.5 text-right">
                            {l.pack_qty ? (
                              <div className="space-y-0.5"><NumberStepper min={0} value={l.packs} onChange={(v) => set(i, { packs: v })} />
                                <span className="block whitespace-nowrap text-[11px] text-muted-foreground">{(l.pack_name ?? "pack").toLowerCase()} × {l.pack_qty} = {qty(Number(l.qty_received || 0), l.uom)}</span></div>
                            ) : <NumberStepper uom={l.uom} min={0} value={l.qty_received} onChange={(v) => set(i, { qty_received: v })} />}
                          </td>
                          <td className="w-36 min-w-[9rem] px-2 py-1.5"><NativeSelect value={l.qc_status} onChange={(v) => set(i, { qc_status: v })} options={[{ value: "passed", label: "Passed" }, { value: "partial", label: "Part rejected" }, { value: "failed", label: "Failed" }, { value: "pending", label: "QC pending" }]} /></td>
                          <td className="w-44 min-w-[11rem] px-2 py-1.5 text-right"><NumberStepper uom={l.uom} min={0} disabled={l.qc_status === "pending"} value={l.qc_status === "pending" ? "" : l.qty_accepted} onChange={(v) => set(i, { qty_accepted: v })} /></td>
                          <td className="w-44 min-w-[11rem] px-2 py-1.5 text-right"><NumberStepper uom={l.uom} min={0} disabled={l.qc_status === "pending"} value={l.qc_status === "pending" ? "" : l.qty_rejected} onChange={(v) => set(i, { qty_rejected: v })} /></td>
                          {showPriceCols && (
                            <>
                              <td className="w-28 min-w-[7rem] px-2 py-1.5 text-right"><PercentInput max={1000} value={l.margin_pct} onChange={(v) => set(i, { margin_pct: v })} /></td>
                              <td className="w-32 min-w-[8rem] px-2 py-1.5 text-right"><MoneyInput value={l.sale_rate} onChange={(v) => set(i, { sale_rate: v })} /></td>
                              <td className="w-28 min-w-[7rem] px-2 py-1.5 text-right"><MoneyInput value={l.wholesale_rate} onChange={(v) => set(i, { wholesale_rate: v })} /></td>
                              <td className="w-32 min-w-[8rem] px-2 py-1.5 text-right"><MoneyInput value={l.mrp} min={l.sale_rate !== "" ? Number(l.sale_rate) : undefined} placeholder="opt." onChange={(v) => set(i, { mrp: v })} /></td>
                            </>
                          )}
                          <td className="w-28 min-w-[7rem] px-2 py-1.5"><Input className="h-9 w-28" value={l.design_no} onChange={(e) => set(i, { design_no: e.target.value })} placeholder="optional" /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </CardTable>
            );
          })}
        </div>
      )}
      {overBalance && remarksField}
      <FieldGroup title="More details" cols={1} collapsible summary={canPrice && setSalePrices ? "Selling prices will be updated" : "Challan, transport and prices"}
        forceOpen={(!overBalance && !!fieldErrors.remarks) || !!fieldErrors.dc_no || !!fieldErrors.dc_date || PRICING_KEYS.some((k) => fieldErrors[k]) || TRANSPORT_KEYS.some((k) => fieldErrors[k])}>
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
          onEnabledChange={setSetSalePrices}
          errors={fieldErrors}
        />
      )}
      <TransportAgentFields
        collapsible
        errors={fieldErrors}
        value={transport}
        onChange={(p) => setTransport((prev) => ({ ...prev, ...p }))}
        transporters={defs.data?.transporters ?? []}
      />
        {!overBalance && remarksField}
      </FieldGroup>
      <Checks items={["A difference between the bill and what was counted waits for the supplier (Goods Receipts → Bill differences); only what was counted enters stock.", "Each fabric roll typed here gets its own number and barcode for its label (Inventory → Barcode Labels).", "Roll RL-… is this system's barcode for one physical roll; Mill lot is the supplier's dye lot stamped on the fabric.", "Accepted qty alone increases usable stock.", "QC-pending and rejected quantity is held in quarantine until QC or a supplier return.", "Repeated GRN submission must not add stock twice."]} />
    </FormDialog>
  );
}

/** Billed − counted: a shortage (or excess) that waits for the supplier. */
function BillDiff({ billed, received, uom, replacementDue = 0 }: { billed: string; received: string; uom: string; replacementDue?: number }) {
  const info = billDiffInfo(billed, received, replacementDue);
  if (!info) return null;
  if (info.kind === "replacement") return <span className="block text-[11px] font-medium text-primary">Non-billable replacement</span>;
  return <span className="block text-[11px] font-medium text-warning">{info.kind === "short" ? `Short ${qty(info.diff, uom)} — waits for the supplier` : `${qty(info.diff, uom)} more than billed`}</span>;
}

export default ReceiveDialog;
