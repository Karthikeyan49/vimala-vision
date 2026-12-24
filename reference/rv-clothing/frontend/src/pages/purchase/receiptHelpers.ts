export interface LastPurchaseMeta {
  rate: number;
  receipt_date: string;
  supplier_name: string;
  grn_no?: string | null;
}

export interface VariantReceiptMeta {
  variant_id?: number;
  item_id: number;
  sort_order: number | null;
  mrp: number | null;
  default_margin_pct: number | null;
  last_purchase: LastPurchaseMeta | null;
}

export interface PoForReceipt {
  id: number; po_no: string; supplier_id?: number; supplier_name: string;
  payment_mode?: "credit" | "advance" | "on_delivery" | string;
  credit_days?: number | null;
  supplier_credit_days?: number | null;
  location_id: number;
  lines: { id: number; variant_id: number; item_id?: number; sort_order?: number | null; item_name: string; item_type?: string; size: string | null; variant_sku: string; uom: string; qty: number; received_qty: number; balance_qty: number;
    pending_qc_qty?: number; still_due_qty?: number;
    rate?: number; discount_pct?: number; tax_rate?: number; mrp?: number | null; default_margin_pct?: number | null; last_purchase?: LastPurchaseMeta | null;
    pack_qty?: number | null; pack_name?: string | null; roll_count?: number }[];
}

export interface ReceiptDefaults {
  default_margin_pct: number | null;
  transporters: string[];
}

export type QcStatus = "passed" | "partial" | "failed" | "pending";

export interface FabricRollFields {
  lot_no: string;
  supplier_lot: string;
  width_in: string;
  shade: string;
  rolls: number[];
}

export interface FabricBlockValue extends FabricRollFields {
  qc_status: string;
  no_rolls_mode: boolean;
  qty_received: string;
  qty_accepted: string;
  qty_rejected: string;
  qty_billed: string;
  billed_touched: boolean;
  design_no: string;
  margin_pct: string;
  sale_rate: string;
  wholesale_rate: string;
  mrp: string;
  pricing_touched?: boolean;
}

export interface FabricLineErrors {
  variant_id?: string;
  rolls?: string;
  metres?: string;
  supplier_lot?: string;
  shade?: string;
  width_in?: string;
  qty_received?: string;
  qty?: string;
  qty_accepted?: string;
  qty_rejected?: string;
  lot_no?: string;
  qty_billed?: string;
  design_no?: string;
  rate?: string;
  discount_pct?: string;
  tax_rate?: string;
  margin_pct?: string;
  sale_rate?: string;
  wholesale_rate?: string;
  mrp?: string;
}

export const roundQty = (n: number): number => Math.round(n * 1000) / 1000;

export function extractLineErrors(fieldErrors: Record<string, string>, submitIdx: number | undefined): FabricLineErrors {
  if (submitIdx == null) return {};
  const prefix = `lines.${submitIdx}.`;
  const firstRollSub = (sub: string): string | undefined => {
    const re = new RegExp(`^lines\\.${submitIdx}\\.rolls\\.\\d+\\.${sub}$`);
    for (const [k, msg] of Object.entries(fieldErrors)) {
      if (re.test(k)) return msg;
    }
    return undefined;
  };
  return {
    variant_id: fieldErrors[`${prefix}variant_id`],
    rolls: fieldErrors[`${prefix}rolls`],
    metres: firstRollSub("metres"),
    supplier_lot: firstRollSub("supplier_lot"),
    shade: firstRollSub("shade"),
    width_in: firstRollSub("width_in"),
    qty_received: fieldErrors[`${prefix}qty_received`],
    qty: fieldErrors[`${prefix}qty`],
    qty_accepted: fieldErrors[`${prefix}qty_accepted`],
    qty_rejected: fieldErrors[`${prefix}qty_rejected`],
    lot_no: fieldErrors[`${prefix}lot_no`],
    qty_billed: fieldErrors[`${prefix}qty_billed`],
    design_no: fieldErrors[`${prefix}design_no`],
    rate: fieldErrors[`${prefix}rate`],
    discount_pct: fieldErrors[`${prefix}discount_pct`],
    tax_rate: fieldErrors[`${prefix}tax_rate`],
    margin_pct: fieldErrors[`${prefix}margin_pct`],
    sale_rate: fieldErrors[`${prefix}sale_rate`],
    wholesale_rate: fieldErrors[`${prefix}wholesale_rate`],
    mrp: fieldErrors[`${prefix}mrp`],
  };
}

export interface FabricRecomputeState {
  qc_status: string;
  no_rolls_mode: boolean;
  rolls: number[];
  lot_no: string;
  actual_metres?: string;
  qty_received: string;
  qty_accepted: string;
  qty_rejected: string;
  qty_billed: string;
  billed_touched: boolean;
  is_replacement_non_billable?: boolean;
}

/**
 * Recompute fabric line quantities (received, accepted, rejected, rolls, billed)
 * consistently across PO receipts and direct receipts.
 */
export function recomputeFabricQuantities<T extends FabricRecomputeState>(
  prev: T,
  patch: Partial<T>,
  options: { syncBilledToReceived: boolean; defaultTotalOnNoRolls?: string },
): T {
  const next: T = { ...prev, ...patch };
  if (patch.qc_status !== undefined && patch.qc_status !== prev.qc_status) {
    if (patch.qc_status === "failed") {
      next.rolls = [];
      if (next.qty_rejected === "0") next.qty_rejected = "";
    } else if (patch.qc_status === "partial") {
      if (next.qty_rejected === "0") next.qty_rejected = "";
    } else {
      next.qty_rejected = "0";
    }
  }

  if (patch.no_rolls_mode !== undefined && patch.no_rolls_mode !== prev.no_rolls_mode) {
    if (patch.no_rolls_mode) {
      next.rolls = [];
      if (!next.qty_received && options.defaultTotalOnNoRolls) {
        next.qty_received = options.defaultTotalOnNoRolls;
      }
    } else {
      next.lot_no = "";
      if (next.actual_metres !== undefined) next.actual_metres = "";
      next.qty_received = "";
      next.qty_accepted = "";
    }
  }

  if (next.qc_status === "failed") {
    next.rolls = [];
    next.qty_accepted = "0";
    next.qty_received = next.qty_rejected;
  } else if (next.no_rolls_mode) {
    next.rolls = [];
    const rec = Number(next.qty_received || 0);
    const rej = next.qc_status === "partial" ? Number(next.qty_rejected || 0) : 0;
    if (next.qc_status === "pending") {
      next.qty_accepted = "0";
    } else {
      next.qty_accepted = next.qty_received === "" ? "" : String(Math.max(0, roundQty(rec - rej)));
    }
  } else {
    const rollTotal = roundQty(next.rolls.reduce((a, b) => a + b, 0));
    const rej = next.qc_status === "partial" ? Number(next.qty_rejected || 0) : 0;
    if (next.qc_status === "pending") {
      next.qty_accepted = "0";
      next.qty_received = next.rolls.length > 0 ? String(rollTotal) : "";
    } else if (next.qc_status === "partial") {
      next.qty_accepted = next.rolls.length > 0 ? String(rollTotal) : rej > 0 ? "0" : "";
      next.qty_received = next.rolls.length > 0 || rej > 0 ? String(roundQty(rollTotal + rej)) : "";
    } else {
      next.qty_accepted = next.rolls.length > 0 ? String(rollTotal) : "";
      next.qty_received = next.rolls.length > 0 ? String(rollTotal) : "";
    }
  }

  if (
    options.syncBilledToReceived &&
    patch.qty_billed === undefined &&
    !next.billed_touched &&
    !next.is_replacement_non_billable
  ) {
    next.qty_billed = next.qty_received;
  }

  return next;
}

export function hasNonDefaultMoreFields(params: {
  qtyReceived: string;
  qtyBilled: string;
  billedTouched?: boolean;
  isReplacementNonBillable?: boolean;
  designNo: string;
  showPriceCols: boolean;
  marginPct: string;
  saleRate: string;
  wholesaleRate: string;
  mrp: string;
  defaultMarginPct: string;
  defaultSaleRate: string;
  defaultWholesaleRate: string;
  defaultMrp: string;
  pricingTouched?: boolean;
  sizeStepActive?: boolean;
  errors?: FabricLineErrors;
}): boolean {
  const e = params.errors;
  if (e && (e.qty_billed || e.design_no || e.margin_pct || e.sale_rate || e.wholesale_rate || e.mrp)) {
    return true;
  }
  if (params.designNo.trim() !== "") return true;
  if (params.isReplacementNonBillable) {
    if (params.qtyBilled !== "") return true;
  } else if (params.qtyBilled !== "") {
    const rec = Number(params.qtyReceived || 0);
    const bil = Number(params.qtyBilled);
    if (Math.abs(bil - rec) > 0.0005) return true;
  } else if (params.billedTouched && Number(params.qtyReceived || 0) > 0) {
    return true;
  }
  if (params.showPriceCols && (!params.sizeStepActive || params.pricingTouched)) {
    if (
      params.marginPct !== params.defaultMarginPct ||
      params.saleRate !== params.defaultSaleRate ||
      params.wholesaleRate !== params.defaultWholesaleRate ||
      params.mrp !== params.defaultMrp
    ) {
      return true;
    }
  }
  return false;
}

export function billDiffInfo(
  billed: string,
  received: string,
  replacementDue = 0,
): { kind: "replacement" | "short" | "excess"; diff: number } | null {
  if (billed === "") {
    return replacementDue > 0 ? { kind: "replacement", diff: 0 } : null;
  }
  const d = roundQty(Number(billed) - Number(received || 0));
  if (Math.abs(d) < 0.0005) return null;
  return d > 0 ? { kind: "short", diff: d } : { kind: "excess", diff: -d };
}

export function fabricEnteredMetres(
  v: Pick<FabricRecomputeState, "qc_status" | "qty_received" | "qty_accepted">,
): number {
  if (v.qc_status === "failed") return 0;
  if (v.qc_status === "pending") return Number(v.qty_received || 0);
  return Number(v.qty_accepted || 0);
}

export type ReceiptChunk<T> =
  | { type: "fabric"; items: { line: T; index: number }[] }
  | { type: "table"; items: { line: T; index: number }[] };

export function isFabricReceiptLine(line: { item_type?: string; uom?: string }): boolean {
  return line.item_type ? line.item_type === "fabric" : line.uom === "m";
}

export function chunkReceiptLines<T extends { item_type?: string; uom?: string; isExtraBatch?: boolean }>(lines: T[]): ReceiptChunk<T>[] {
  const out: ReceiptChunk<T>[] = [];
  lines.forEach((line, index) => {
    if (isFabricReceiptLine(line)) {
      const last = out[out.length - 1];
      if (line.isExtraBatch && last && last.type === "fabric") {
        last.items.push({ line, index });
      } else {
        out.push({ type: "fabric", items: [{ line, index }] });
      }
    } else {
      const last = out[out.length - 1];
      if (last && last.type === "table") last.items.push({ line, index });
      else out.push({ type: "table", items: [{ line, index }] });
    }
  });
  return out;
}

export interface PoLinePayloadSource {
  po_line_id: number;
  item_type?: string;
  uom: string;
  lot_no: string;
  supplier_lot: string;
  width_in: string;
  shade: string;
  qty_received: string;
  qty_accepted: string;
  qty_rejected: string;
  actual_metres: string;
  qc_status: string;
  rolls: number[];
  no_rolls_mode?: boolean;
  qty_billed: string;
  packs: string;
  pack_qty: number | null;
  design_no: string;
  margin_pct: string;
  sale_rate: string;
  wholesale_rate: string;
  mrp: string;
}

export function buildPoReceiptLinePayload(l: PoLinePayloadSource, showPriceCols: boolean) {
  const isFabric = isFabricReceiptLine(l);
  const effectiveRolls = isFabric && (l.qc_status === "failed" || l.no_rolls_mode) ? [] : l.rolls;
  const qtyRejected = l.qc_status === "pending" ? 0 : isFabric && l.qc_status === "passed" ? 0 : l.qty_rejected || 0;
  const qtyAccepted = l.qc_status === "pending" || (isFabric && l.qc_status === "failed") ? 0 : l.qty_accepted;
  return {
    po_line_id: l.po_line_id,
    lot_no: effectiveRolls.length ? "" : l.lot_no,
    qty_received: l.qty_received,
    qty_accepted: qtyAccepted,
    qty_rejected: qtyRejected,
    actual_metres: effectiveRolls.length ? null : l.actual_metres || null,
    qc_status: l.qc_status,
    rolls: effectiveRolls.map((m) => ({
      metres: m,
      supplier_lot: l.supplier_lot.trim() || null,
      width_in: l.width_in === "" ? null : Number(l.width_in),
      shade: l.shade.trim() || null,
    })),
    qty_billed: l.qty_billed === "" ? null : Number(l.qty_billed),
    design_no: l.design_no.trim() || null,
    ...(l.pack_qty && l.packs !== "" ? { packs: Number(l.packs), pack_qty: l.pack_qty } : {}),
    ...(showPriceCols
      ? {
          margin_pct: l.margin_pct === "" ? null : Number(l.margin_pct),
          sale_rate: l.sale_rate === "" ? null : Number(l.sale_rate),
          wholesale_rate: l.wholesale_rate === "" ? null : Number(l.wholesale_rate),
          mrp: l.mrp === "" ? null : Number(l.mrp),
        }
      : {}),
  };
}

export interface DirectLinePayloadSource {
  item_type?: string;
  variant_id: number | null;
  uom?: string;
  qty: string;
  rate: string;
  discount_pct: string;
  tax_rate: string;
  qc: string;
  rejected: string;
  lot_no: string;
  supplier_lot: string;
  width_in: string;
  shade: string;
  design_no: string;
  rolls: number[];
  no_rolls_mode?: boolean;
  billed: string;
  margin_pct: string;
  sale_rate: string;
  wholesale_rate: string;
  mrp: string;
}

export function buildDirectReceiptLinePayload(l: DirectLinePayloadSource, showPriceCols: boolean) {
  const isFabric = isFabricReceiptLine(l);
  const effectiveRolls = isFabric && (l.qc === "failed" || l.no_rolls_mode) ? [] : l.rolls;
  const rej = l.qc === "partial" ? Number(l.rejected || 0) : l.qc === "failed" ? Number(l.qty) : 0;
  const mrpVal = l.mrp === "" ? null : Number(l.mrp);
  const saleVal = l.sale_rate === "" ? null : Number(l.sale_rate);
  const wholesaleVal = l.wholesale_rate === "" ? null : Number(l.wholesale_rate);
  const marginVal = l.margin_pct === "" ? null : Number(l.margin_pct);
  return {
    variant_id: l.variant_id,
    qty_received: l.qty,
    qty_rejected: rej,
    qty_accepted: l.qc === "pending" ? 0 : Math.max(0, roundQty(Number(l.qty) - rej)),
    rate: l.rate || 0,
    discount_pct: l.discount_pct === "" ? null : Number(l.discount_pct),
    tax_rate: l.tax_rate || 0,
    lot_no: effectiveRolls.length ? "" : l.lot_no,
    design_no: l.design_no.trim() || null,
    qc_status: l.qc,
    rolls: effectiveRolls.map((m) => ({
      metres: m,
      supplier_lot: l.supplier_lot.trim() || null,
      width_in: l.width_in === "" ? null : Number(l.width_in),
      shade: l.shade.trim() || null,
    })),
    qty_billed: l.billed === "" ? null : Number(l.billed),
    ...(showPriceCols ? { margin_pct: marginVal, sale_rate: saleVal, wholesale_rate: wholesaleVal, mrp: mrpVal } : {}),
  };
}

export interface TransportAgentValues {
  transporter: string;
  lr_no: string;
  lr_date: string;
  bundles: string;
  agent: { id: number; name: string } | null;
  agent_pct: string;
  cash_discount_days: string;
  cash_discount_pct: string;
}

export const emptyTransportAgent = (): TransportAgentValues => ({
  transporter: "",
  lr_no: "",
  lr_date: "",
  bundles: "",
  agent: null,
  agent_pct: "",
  cash_discount_days: "",
  cash_discount_pct: "",
});

/** Compute net unit cost after row discount %. */
export function netUnitRate(rate: number | string, discountPct: number | string): number {
  const r = Number(rate || 0);
  const d = Number(discountPct || 0);
  if (!Number.isFinite(r) || r <= 0) return 0;
  const clamped = Math.max(0, Math.min(100, Number.isFinite(d) ? d : 0));
  return Math.round(r * (1 - clamped / 100) * 100) / 100;
}

/** Compute selling / wholesale price (rounded to nearest rupee, GST included) from net cost and margin %. */
export function saleFromMargin(cost: number, marginPct: string): string {
  if (marginPct === "" || cost <= 0) return "";
  const m = Number(marginPct);
  if (!Number.isFinite(m)) return "";
  return String(Math.max(1, Math.round(cost * (1 + m / 100))));
}

/** Recompute margin % when the user edits the selling price directly. */
export function marginFromSale(cost: number, saleRate: string): string {
  if (saleRate === "" || cost <= 0) return "";
  const s = Number(saleRate);
  if (!Number.isFinite(s) || s <= 0) return "";
  return String(Math.round(((s / cost - 1) * 100) * 100) / 100);
}

export interface SizeStepLine {
  item_id?: number | null;
  sort_order?: number | null;
  cost: number;
  sale_rate: string;
  margin_pct: string;
}

/**
 * Size step %: for lines of the same item ordered by variant sort_order ascending, the smallest size keeps its
 * selling price and each subsequent size gets previous * (1 + stepPct / 100) rounded to Rs 1.
 */
export function applySizeStep<T extends SizeStepLine>(
  lines: T[],
  stepPct: string,
  onlyIfSmallestChangedIdx?: number,
): T[] {
  if (stepPct === "") return lines;
  const step = Number(stepPct);
  if (!Number.isFinite(step) || step < 0) return lines;

  const groups = new Map<number, number[]>();
  lines.forEach((l, idx) => {
    if (l.item_id == null) return;
    const arr = groups.get(l.item_id) ?? [];
    arr.push(idx);
    groups.set(l.item_id, arr);
  });

  const out = [...lines];
  let changed = false;
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    const sorted = [...idxs].sort((a, b) => (out[a].sort_order ?? 0) - (out[b].sort_order ?? 0) || a - b);
    if (onlyIfSmallestChangedIdx !== undefined && sorted[0] !== onlyIfSmallestChangedIdx) continue;
    let prev = Number(out[sorted[0]].sale_rate || 0);
    if (!Number.isFinite(prev) || prev <= 0) continue;
    for (let k = 1; k < sorted.length; k++) {
      const idx = sorted[k];
      const nextRate = Math.max(1, Math.round(prev * (1 + step / 100)));
      const sr = String(nextRate);
      const nextMargin = out[idx].cost > 0 ? marginFromSale(out[idx].cost, sr) : out[idx].margin_pct;
      if (out[idx].sale_rate !== sr || out[idx].margin_pct !== nextMargin) {
        out[idx] = { ...out[idx], sale_rate: sr, margin_pct: nextMargin };
        changed = true;
      }
      prev = nextRate;
    }
  }
  return changed ? out : lines;
}

export interface ReceiptDocValues {
  supplier_bill_date: string;
  due_days: string;
  dc_no: string;
  dc_date: string;
}

export const emptyReceiptDoc = (): ReceiptDocValues => ({
  supplier_bill_date: "",
  due_days: "",
  dc_no: "",
  dc_date: "",
});

export function receiptDocPayload(v: ReceiptDocValues) {
  return {
    supplier_bill_date: v.supplier_bill_date || null,
    due_days: v.due_days === "" ? null : Number(v.due_days),
    dc_no: v.dc_no.trim() || null,
    dc_date: v.dc_date || null,
  };
}

export function transportPayload(v: TransportAgentValues) {
  return {
    transporter: v.transporter.trim() || null,
    lr_no: v.lr_no.trim() || null,
    lr_date: v.lr_date || null,
    bundles: v.bundles === "" ? null : Number(v.bundles),
    agent_party_id: v.agent?.id ?? null,
    agent_pct: v.agent_pct === "" ? null : Number(v.agent_pct),
    cash_discount_days: v.cash_discount_days === "" ? null : Number(v.cash_discount_days),
    cash_discount_pct: v.cash_discount_pct === "" ? null : Number(v.cash_discount_pct),
  };
}
