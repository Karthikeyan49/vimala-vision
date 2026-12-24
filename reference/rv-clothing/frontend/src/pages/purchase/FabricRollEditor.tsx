import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { MoneyInput, NumberStepper, PercentInput } from "@/components/forms";
import { VariantPicker } from "@/components/erp/Pickers";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDate, formatQty, inr } from "@/lib/format";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { RollLengths } from "@/pages/cutting/RollLengths";
import {
  billDiffInfo,
  fabricEnteredMetres,
  hasNonDefaultMoreFields,
  netUnitRate,
  roundQty,
  type FabricBlockValue,
  type FabricLineErrors,
  type LastPurchaseMeta,
} from "./receiptHelpers";

export interface FabricBlockVariantPick {
  id: number;
  item_id?: number | null;
  item_type?: string;
  label: string;
  uom: string;
  tax_rate?: number | null;
}

export interface FabricLotEntry {
  key: string;
  value: FabricBlockValue;
  expected?: number;
  isReplacementNonBillable?: boolean;
  canRemove?: boolean;
  onRemove?: () => void;
  onChange: (patch: Partial<FabricBlockValue>) => void;
  onToggleNoRollsMode: (nextNoRolls: boolean) => void;
  defaultMarginPct?: string;
  defaultSaleRate?: string;
  defaultWholesaleRate?: string;
  defaultMrp?: string;
  errors?: FabricLineErrors;
}

export interface FabricRollEditorProps {
  mode: "po" | "direct";
  label?: string;
  onAddMillLot?: () => void;

  // PO-mode metadata
  balance?: number;
  cost?: number;
  poDiscountPct?: number;
  replacementDue?: number;
  replacementReturns?: { return_id: number; return_no: string; qty_due: number }[];
  rfqSample?: { sample_no: string; sample_ref: string | null; score: number | null; notes: string | null } | null;

  // Direct-mode picker & purchase pricing (shared across all mill lots of the fabric card)
  variantId?: number | null;
  onPickVariant?: (v: FabricBlockVariantPick | null) => void;
  rate?: string;
  discountPct?: string;
  taxRate?: string;
  onRateChange?: (v: string) => void;
  onDiscountPctChange?: (v: string) => void;
  onTaxRateChange?: (v: string) => void;
  lastPurchase?: LastPurchaseMeta | null;

  // Grouped mill lots (Lot 1, Lot 2, ...)
  lots: FabricLotEntry[];
  expectedTotal?: number;

  // More disclosure defaults & selling prices
  showPriceCols?: boolean;
  sizeStepActive?: boolean;
}

const QC_OPTIONS = [
  { value: "passed", label: "Passed" },
  { value: "partial", label: "Part rejected" },
  { value: "failed", label: "Failed" },
  { value: "pending", label: "QC pending" },
];

const GST_OPTIONS = ["0", "5", "12", "18"].map((g) => ({ value: g, label: `${g}%` }));

const COMPACT_FIELD_CLS = "space-y-0.5 [&_label]:text-xs [&_label]:leading-4";
const METRES_FIELD_CLS = `${COMPACT_FIELD_CLS} w-44 max-w-full`;

function enteredToneClass(target: number, entered: number): string {
  const diff = roundQty(target - entered);
  if (Math.abs(diff) < 0.0005) return "text-success";
  if (diff > 0) return "text-warning";
  return "text-destructive";
}

function LotBadge({ lotNumber }: { lotNumber: number }) {
  return (
    <div className="shrink-0 lg:pt-5">
      <span className="inline-flex h-6 items-center rounded bg-muted px-2 text-xs font-semibold text-foreground lg:h-9">
        Lot {lotNumber}
      </span>
    </div>
  );
}

interface FabricLotRowProps {
  mode: "po" | "direct";
  lot: FabricLotEntry;
  lotIndex: number;
  replacementDue: number;
  showPriceCols: boolean;
  sizeStepActive: boolean;
}

function FabricLotRow({ mode, lot, lotIndex, replacementDue, showPriceCols, sizeStepActive }: FabricLotRowProps) {
  const {
    value,
    expected,
    isReplacementNonBillable = false,
    canRemove = false,
    onRemove,
    onChange,
    onToggleNoRollsMode,
    defaultMarginPct = "",
    defaultSaleRate = "",
    defaultWholesaleRate = "",
    defaultMrp = "",
    errors,
  } = lot;

  const nonDefaultMore = hasNonDefaultMoreFields({
    qtyReceived: value.qty_received,
    qtyBilled: value.qty_billed,
    billedTouched: value.billed_touched,
    isReplacementNonBillable,
    designNo: value.design_no,
    showPriceCols,
    marginPct: value.margin_pct,
    saleRate: value.sale_rate,
    wholesaleRate: value.wholesale_rate,
    mrp: value.mrp,
    defaultMarginPct,
    defaultSaleRate,
    defaultWholesaleRate,
    defaultMrp,
    pricingTouched: value.pricing_touched,
    sizeStepActive,
    errors,
  });

  const [moreOpen, setMoreOpen] = useState(nonDefaultMore);

  useEffect(() => {
    if (nonDefaultMore) setMoreOpen(true);
  }, [nonDefaultMore]);

  const isExtra = lotIndex > 0;
  const isFailed = value.qc_status === "failed";
  const isPartial = value.qc_status === "partial";
  const isPending = value.qc_status === "pending";
  const rollsLabel = isPending ? "Rolls received" : isPartial ? "Rolls accepted" : "Rolls";

  const liveFigure = isFailed
    ? `${qty(Number(value.qty_rejected || 0), "m")} rejected`
    : value.no_rolls_mode
      ? `${qty(Number(value.qty_received || 0), "m")} · no rolls`
      : null;

  const onBillDisplay =
    mode === "direct" && !value.billed_touched && value.qty_billed === "" ? value.qty_received : value.qty_billed;

  const diff = billDiffInfo(
    value.qty_billed,
    value.qty_received,
    isReplacementNonBillable ? Math.max(1, replacementDue) : replacementDue,
  );

  return (
    <div
      data-testid="fabric-lot-row"
      className={cn(isExtra ? "mt-1.5 border-t pt-1.5" : "pt-1.5")}
    >
      {isFailed ? (
        <div className="flex flex-col gap-2 lg:flex-row lg:items-start">
          {isExtra && <LotBadge lotNumber={lotIndex + 1} />}
          <div className="min-w-0 flex-1">
            <Field
              label="Rejected metres"
              hint="Rejected fabric gets no roll barcodes and is held in quarantine."
              error={errors?.qty_rejected ?? errors?.qty_received ?? errors?.qty}
              className={METRES_FIELD_CLS}
            >
              <NumberStepper
                uom="m"
                min={0}
                value={value.qty_rejected}
                onChange={(qty_rejected) => onChange({ qty_rejected })}
              />
            </Field>
          </div>
        </div>
      ) : value.no_rolls_mode ? (
        <div className="space-y-1.5">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-start">
            {isExtra && <LotBadge lotNumber={lotIndex + 1} />}
            <div className="flex flex-1 flex-wrap items-start gap-2.5">
              <Field
                label="Total metres"
                error={errors?.qty_received ?? errors?.qty ?? errors?.qty_accepted}
                className={METRES_FIELD_CLS}
              >
                <NumberStepper
                  uom="m"
                  min={0}
                  value={value.qty_received}
                  onChange={(qty_received) => onChange({ qty_received })}
                />
              </Field>
              <Field
                label="Bale / lot no."
                hint="optional — single lot ID when not listing rolls"
                error={errors?.lot_no}
                className={COMPACT_FIELD_CLS}
              >
                <Input
                  className="h-9 w-40"
                  value={value.lot_no}
                  onChange={(e) => onChange({ lot_no: e.target.value })}
                  placeholder="e.g. GP-27-B"
                />
              </Field>
              {isPartial && (
                <Field
                  label="Rejected metres"
                  error={errors?.qty_rejected}
                  className={METRES_FIELD_CLS}
                >
                  <NumberStepper
                    uom="m"
                    min={0}
                    max={Number(value.qty_received || 0) || undefined}
                    value={value.qty_rejected}
                    onChange={(qty_rejected) => onChange({ qty_rejected })}
                  />
                </Field>
              )}
            </div>
          </div>
          {Number(value.qty_received || 0) > 0 && (
            <p className="text-xs text-muted-foreground">
              {value.lot_no.trim()
                ? `No rolls listed — stock enters under lot ${value.lot_no.trim()} (you can split it into rolls later under Measure fabric into rolls).`
                : "No rolls listed — enters stock as loose metres (you can measure them into rolls later)."}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-start">
            {isExtra && <LotBadge lotNumber={lotIndex + 1} />}
            <div className="min-w-0 flex-1">
              <Field
                label={rollsLabel}
                error={errors?.rolls ?? errors?.metres ?? errors?.qty_received ?? errors?.qty ?? errors?.qty_accepted}
                className={COMPACT_FIELD_CLS}
              >
                <RollLengths
                  value={value.rolls}
                  expected={expected}
                  onChange={(rolls) => onChange({ rolls })}
                  placeholder="Roll metres, or 14x50, then Enter"
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-start gap-2 lg:shrink-0">
              <Field
                label="Mill lot"
                error={errors?.supplier_lot ?? errors?.lot_no}
                className={COMPACT_FIELD_CLS}
              >
                <Input
                  className="h-9 w-36"
                  value={value.supplier_lot}
                  onChange={(e) => onChange({ supplier_lot: e.target.value })}
                  placeholder="e.g. GP-27-A"
                  title="the lot number printed on the fabric / packing slip"
                />
              </Field>
              <Field label="Shade" error={errors?.shade} className={COMPACT_FIELD_CLS}>
                <Input
                  className="h-9 w-32"
                  value={value.shade}
                  onChange={(e) => onChange({ shade: e.target.value })}
                  placeholder="e.g. White"
                />
              </Field>
              <Field label="Width (in)" error={errors?.width_in} className={COMPACT_FIELD_CLS}>
                <Input
                  inputMode="decimal"
                  className="h-9 w-24 tabular-nums"
                  value={value.width_in}
                  onChange={(e) => onChange({ width_in: e.target.value.replace(/[^\d.]/g, "") })}
                  placeholder="58"
                />
              </Field>
            </div>
          </div>

          {isPartial && (
            <div className="flex flex-wrap items-start gap-2">
              <Field
                label="Rejected metres"
                hint="Held in quarantine (no roll barcodes)"
                error={errors?.qty_rejected}
                className={METRES_FIELD_CLS}
              >
                <NumberStepper
                  uom="m"
                  min={0}
                  value={value.qty_rejected}
                  onChange={(qty_rejected) => onChange({ qty_rejected })}
                />
              </Field>
            </div>
          )}
        </div>
      )}

      {diff && (
        <p className={cn("mt-1.5 text-xs font-medium", diff.kind === "replacement" ? "text-primary" : "text-warning")}>
          {diff.kind === "replacement"
            ? "Non-billable replacement"
            : diff.kind === "short"
              ? `Short ${qty(diff.diff, "m")} — waits for the supplier`
              : `${qty(diff.diff, "m")} more than billed`}
        </p>
      )}

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {!isFailed && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-auto min-h-7 px-2.5 py-1 text-xs"
              onClick={() => onToggleNoRollsMode(!value.no_rolls_mode)}
            >
              {value.no_rolls_mode ? "Enter rolls instead" : "Don't know the roll lengths? Enter total metres"}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((o) => !o)}
            className="h-7 px-2.5 text-xs"
          >
            {moreOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <span>More</span>
          </Button>
        </div>

        {isExtra && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {liveFigure && (
              <span
                data-testid="fabric-live-figure"
                className="rounded bg-muted/60 px-2 py-0.5 text-xs font-semibold tabular-nums text-foreground"
              >
                {liveFigure}
              </span>
            )}
            <div className="w-36">
              <NativeSelect
                aria-label="QC"
                className="h-7 px-2.5 py-0.5 text-xs"
                value={value.qc_status}
                onChange={(qc_status) => onChange({ qc_status })}
                options={QC_OPTIONS}
              />
            </div>
            {canRemove && onRemove && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground hover:border-destructive/50 hover:text-destructive"
                onClick={onRemove}
              >
                <Trash2 className="h-3.5 w-3.5" /> Remove
              </Button>
            )}
          </div>
        )}
      </div>

      {moreOpen && (
        <div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2.5 rounded-md border bg-muted/20 p-2.5">
          <Field
            label="On the bill"
            hint="Supplier's billed metres (default = received)"
            error={errors?.qty_billed}
            className={METRES_FIELD_CLS}
          >
            <NumberStepper
              uom="m"
              min={0}
              value={onBillDisplay}
              onChange={(v) => onChange({ qty_billed: v, billed_touched: true })}
            />
          </Field>
          <Field label="Design no." error={errors?.design_no} className={COMPACT_FIELD_CLS}>
            <Input
              className="h-9 w-36"
              value={value.design_no}
              onChange={(e) => onChange({ design_no: e.target.value })}
              placeholder="e.g. D-104"
            />
          </Field>
          {showPriceCols && (
            <>
              <Field label="Margin %" error={errors?.margin_pct} className={COMPACT_FIELD_CLS}>
                <PercentInput
                  max={1000}
                  value={value.margin_pct}
                  onChange={(v) => onChange({ margin_pct: v, pricing_touched: true })}
                />
              </Field>
              <Field label="Selling ₹ (incl. GST)" error={errors?.sale_rate} className={COMPACT_FIELD_CLS}>
                <MoneyInput
                  value={value.sale_rate}
                  onChange={(v) => onChange({ sale_rate: v, pricing_touched: true })}
                />
              </Field>
              <Field label="Wholesale ₹" error={errors?.wholesale_rate} className={COMPACT_FIELD_CLS}>
                <MoneyInput
                  value={value.wholesale_rate}
                  onChange={(v) => onChange({ wholesale_rate: v, pricing_touched: true })}
                />
              </Field>
              <Field label="MRP ₹" error={errors?.mrp} className={COMPACT_FIELD_CLS}>
                <MoneyInput
                  value={value.mrp}
                  min={value.sale_rate !== "" ? Number(value.sale_rate) : undefined}
                  placeholder="opt."
                  onChange={(v) => onChange({ mrp: v, pricing_touched: true })}
                />
              </Field>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Compact grouped card editor for a fabric (metres) receipt line and any extra
 * mill lots of the same fabric, shared by PO receipts and direct receipts without a PO.
 */
export function FabricRollEditor({
  mode,
  label,
  onAddMillLot,
  balance,
  cost,
  poDiscountPct = 0,
  replacementDue = 0,
  replacementReturns = [],
  rfqSample,
  variantId,
  onPickVariant,
  rate = "",
  discountPct = "",
  taxRate = "5",
  onRateChange,
  onDiscountPctChange,
  onTaxRateChange,
  lastPurchase,
  lots,
  expectedTotal,
  showPriceCols = false,
  sizeStepActive = false,
}: FabricRollEditorProps) {
  const firstLot = lots[0];
  if (!firstLot) return null;

  const firstFailed = firstLot.value.qc_status === "failed";
  const firstLiveFigure = firstFailed
    ? `${qty(Number(firstLot.value.qty_rejected || 0), "m")} rejected`
    : firstLot.value.no_rolls_mode
      ? `${qty(Number(firstLot.value.qty_received || 0), "m")} · no rolls`
      : null;

  const totalEntered = roundQty(lots.reduce((sum, lot) => sum + fabricEnteredMetres(lot.value), 0));
  const hasAnyActivity =
    totalEntered > 0 ||
    lots.length > 1 ||
    lots.some((lot) => Number(lot.value.qty_received || 0) > 0);
  const targetTotal = mode === "po" ? balance : expectedTotal && expectedTotal > 0 ? expectedTotal : undefined;

  const directVariantError = lots.map((l) => l.errors?.variant_id).find(Boolean);
  const directRateError = lots.map((l) => l.errors?.rate).find(Boolean);
  const directDiscountError = lots.map((l) => l.errors?.discount_pct).find(Boolean);
  const directTaxError = lots.map((l) => l.errors?.tax_rate).find(Boolean);

  return (
    <div data-testid="fabric-receive-block" className="rounded-lg border bg-card p-3">
      <div className="flex flex-col gap-2 border-b pb-2 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 space-y-0.5">
          {mode === "po" ? (
            <>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-sm font-semibold text-foreground">{label}</span>
                {targetTotal != null && (
                  hasAnyActivity ? (
                    <span
                      data-testid="fabric-group-total"
                      className={cn("text-xs font-semibold tabular-nums", enteredToneClass(targetTotal, totalEntered))}
                    >
                      {formatQty(totalEntered)} of {qty(targetTotal, "m")} entered
                    </span>
                  ) : (
                    <span className="text-xs font-medium tabular-nums text-primary">
                      {qty(targetTotal, "m")} to receive
                    </span>
                  )
                )}
              </div>
              {((cost != null && cost > 0) || lastPurchase) && (
                <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] leading-snug text-muted-foreground">
                  {cost != null && cost > 0 && (
                    <span>
                      net cost {inr(cost)}
                      {poDiscountPct > 0 ? ` (${poDiscountPct}% disc)` : ""}
                    </span>
                  )}
                  {cost != null && cost > 0 && lastPurchase && <span aria-hidden="true">·</span>}
                  {lastPurchase && (
                    <span>
                      Last bought at {inr(lastPurchase.rate)} on {formatDate(lastPurchase.receipt_date)} from{" "}
                      {lastPurchase.supplier_name}
                    </span>
                  )}
                </div>
              )}
              {replacementDue > 0 && (
                <span className="block text-[11px] font-medium text-primary">
                  Replacement for {replacementReturns.map((rr) => rr.return_no).join(", ")}: {qty(replacementDue, "m")}{" "}
                  still to come
                </span>
              )}
              {rfqSample && (
                <span className="block text-[11px] text-success">
                  Sample {rfqSample.sample_no}
                  {rfqSample.sample_ref ? ` · ${rfqSample.sample_ref}` : ""}
                  {rfqSample.score ? ` · ${rfqSample.score}/5` : ""}
                  {rfqSample.notes ? ` — ${rfqSample.notes}` : ""}
                </span>
              )}
            </>
          ) : (
            <div className="space-y-1">
              <div className="flex flex-wrap items-start gap-2">
                <div className="w-full min-w-0 sm:max-w-xs sm:flex-1 sm:pt-5">
                  <VariantPicker
                    value={variantId}
                    selectedLabel={label}
                    onChange={(v) => onPickVariant?.(v)}
                  />
                  {directVariantError && (
                    <span className="mt-1 block text-xs font-medium text-destructive">{directVariantError}</span>
                  )}
                </div>
                <Field label="Rate ₹" error={directRateError} className={COMPACT_FIELD_CLS}>
                  <MoneyInput className="w-[7.5rem]" value={rate} onChange={(v) => onRateChange?.(v)} />
                </Field>
                <Field label="Disc %" error={directDiscountError} className={COMPACT_FIELD_CLS}>
                  <PercentInput
                    className="w-[5.5rem]"
                    max={100}
                    allowNegative={false}
                    value={discountPct}
                    onChange={(v) => onDiscountPctChange?.(v)}
                  />
                </Field>
                <Field label="GST %" error={directTaxError} className={COMPACT_FIELD_CLS}>
                  <NativeSelect
                    className="w-[5.25rem]"
                    value={taxRate}
                    onChange={(v) => onTaxRateChange?.(v)}
                    options={GST_OPTIONS}
                  />
                </Field>
              </div>
              {((Number(discountPct || 0) > 0 && Number(rate || 0) > 0) ||
                lastPurchase ||
                targetTotal != null ||
                (lots.length > 1 && totalEntered > 0)) && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] leading-snug text-muted-foreground">
                  {targetTotal != null ? (
                    <span
                      data-testid="fabric-group-total"
                      className={cn("font-semibold tabular-nums", enteredToneClass(targetTotal, totalEntered))}
                    >
                      {formatQty(totalEntered)} of {qty(targetTotal, "m")} entered
                    </span>
                  ) : (
                    lots.length > 1 &&
                    totalEntered > 0 && (
                      <span
                        data-testid="fabric-group-total"
                        className="font-semibold tabular-nums text-foreground"
                      >
                        {qty(totalEntered, "m")} entered
                      </span>
                    )
                  )}
                  {Number(discountPct || 0) > 0 && Number(rate || 0) > 0 && (
                    <span>net {inr(netUnitRate(rate, discountPct))}</span>
                  )}
                  {lastPurchase && (
                    <span>
                      Last bought at {inr(lastPurchase.rate)} on {formatDate(lastPurchase.receipt_date)} from{" "}
                      {lastPurchase.supplier_name}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className={cn("flex shrink-0 flex-wrap items-center gap-2", mode === "direct" && "lg:pt-5")}>
          {firstLiveFigure && (
            <span
              data-testid="fabric-live-figure"
              className="rounded bg-muted/60 px-2 py-0.5 text-xs font-semibold tabular-nums text-foreground"
            >
              {firstLiveFigure}
            </span>
          )}
          <div className="w-36">
            <NativeSelect
              aria-label="QC"
              className="h-8 px-2.5 py-1 text-xs"
              value={firstLot.value.qc_status}
              onChange={(qc_status) => firstLot.onChange({ qc_status })}
              options={QC_OPTIONS}
            />
          </div>
          {onAddMillLot && (
            <Button type="button" variant="outline" size="sm" className="h-8 px-2.5 text-xs" onClick={onAddMillLot}>
              <Plus className="h-3.5 w-3.5" /> Another mill lot
            </Button>
          )}
          {firstLot.canRemove && firstLot.onRemove && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-2 text-xs text-muted-foreground hover:border-destructive/50 hover:text-destructive"
              onClick={firstLot.onRemove}
            >
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </Button>
          )}
        </div>
      </div>

      {lots.map((lot, lotIndex) => (
        <FabricLotRow
          key={lot.key}
          mode={mode}
          lot={lot}
          lotIndex={lotIndex}
          replacementDue={replacementDue}
          showPriceCols={showPriceCols}
          sizeStepActive={sizeStepActive}
        />
      ))}
    </div>
  );
}

export default FabricRollEditor;
