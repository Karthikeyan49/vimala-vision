import { useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { Loader2, Printer } from "lucide-react";
import { LocationSelect } from "@/components/erp/Pickers";
import { NumberStepper, SegmentedControl } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useReference } from "@/contexts/ReferenceDataContext";
import {
  LABEL_SIZES,
  SHEET_CAPACITY,
  expandCopies,
  labelsDocument,
  printable,
  type BasketEntry,
  type LabelSize,
} from "@/lib/barcode/labels";

export interface LabelPrintPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  entries: BasketEntry[];
  size: LabelSize;
  onSizeChange: (size: LabelSize) => void;
  /** Editable printing location (standalone prints). */
  printAt?: number | null;
  onPrintAtChange?: (loc: number | null) => void;
  /** Fixed print location name (for Label Jobs). */
  printAtFixedName?: string | null;
  /** Only shown on Piece codes tab. */
  showCopiesPerPiece?: boolean;
  copiesPerPiece?: string;
  onCopiesPerPieceChange?: (value: string) => void;
  /** Only shown on Garments, Piece codes, and Label Jobs. */
  showCostCodeToggle?: boolean;
  showCostCode: boolean;
  onShowCostCodeChange: (on: boolean) => void;
  costCodeEnabled: boolean;
  reprintMode: boolean;
  onReprintModeChange: (on: boolean) => void;
  reprintLocked?: boolean;
  reprintReason: string;
  onReprintReasonChange: (reason: string) => void;
  busy: boolean;
  onPrintNow: () => Promise<void> | void;
}

export function LabelPrintPreviewDialog({
  open,
  onOpenChange,
  title = "Print preview",
  entries,
  size,
  onSizeChange,
  printAt,
  onPrintAtChange,
  printAtFixedName,
  showCopiesPerPiece = false,
  copiesPerPiece = "1",
  onCopiesPerPieceChange,
  showCostCodeToggle = false,
  showCostCode,
  onShowCostCodeChange,
  costCodeEnabled,
  reprintMode,
  onReprintModeChange,
  reprintLocked = false,
  reprintReason,
  onReprintReasonChange,
  busy,
  onPrintNow,
}: LabelPrintPreviewDialogProps) {
  const { business } = useReference();
  const previewFrame = useRef<HTMLIFrameElement>(null);
  const perPiece = showCopiesPerPiece ? Math.max(1, Math.min(5, Math.floor(Number(copiesPerPiece) || 1))) : 1;

  const { html, drawableCount, skippedCount } = useMemo(() => {
    const scaled = entries.map((e) => ({ ...e, copies: Math.max(0, Math.floor(e.copies)) * perPiece }));
    const labels = expandCopies(scaled).map((e) => ({
      ...e.label,
      costCode: showCostCodeToggle && showCostCode ? (e.label.costCode ?? null) : null,
      business: business?.name ?? null,
    }));
    const drawable = labels.filter(printable);
    return {
      html: drawable.length ? labelsDocument(drawable, size) : "",
      drawableCount: drawable.length,
      skippedCount: labels.length - drawable.length,
    };
  }, [entries, perPiece, showCostCodeToggle, showCostCode, business?.name, size]);

  const spec = LABEL_SIZES[size];
  const sheets = Math.ceil(drawableCount / SHEET_CAPACITY);

  const handlePrint = async () => {
    if (busy || !drawableCount) return;
    previewFrame.current?.contentWindow?.focus();
    previewFrame.current?.contentWindow?.print();
    await onPrintNow();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[92vh] max-w-5xl flex-col gap-3 p-4">
        <DialogHeader className="space-y-0 pr-8">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div>
              {drawableCount} label{drawableCount === 1 ? "" : "s"} on {spec.label}
              {size === "a4-65" && drawableCount > 0 ? ` · ${sheets} sheet${sheets === 1 ? "" : "s"}` : ""}
              {spec.cols === 2 && drawableCount > 0 ? ` · ${Math.ceil(drawableCount / 2)} row${Math.ceil(drawableCount / 2) === 1 ? "" : "s"}` : ""}
              {skippedCount ? ` · ${skippedCount} skipped (barcode cannot be drawn)` : ""}. Pick the label printer in the print window and set margins to none.
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
          {printAtFixedName ? (
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">Printing at</span>
              <span className="font-medium text-foreground">{printAtFixedName}</span>
            </div>
          ) : onPrintAtChange ? (
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">Printing at</span>
              <div className="w-fit min-w-[12rem] max-w-full">
                <LocationSelect value={printAt ?? null} onChange={onPrintAtChange} mine placeholder="Printing at" aria-label="Printing at" />
              </div>
            </div>
          ) : null}
          <SegmentedControl<LabelSize>
            ariaLabel="Label size"
            size="sm"
            fullWidth={false}
            className="shrink-0 flex-wrap"
            value={size}
            onChange={onSizeChange}
            options={(Object.keys(LABEL_SIZES) as LabelSize[]).map((k) => ({
              value: k,
              label: LABEL_SIZES[k].label,
              hint: LABEL_SIZES[k].hint,
            }))}
          />
          {showCopiesPerPiece && onCopiesPerPieceChange && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Copies per piece</span>
              <NumberStepper
                className="w-24 shrink-0"
                aria-label="Copies per piece"
                value={copiesPerPiece}
                onChange={onCopiesPerPieceChange}
                min={1}
                max={5}
                uom="pc"
              />
            </div>
          )}
          {showCostCodeToggle && (
            <div className="flex flex-wrap items-center gap-2">
              <label
                className="flex items-center gap-2 text-sm"
                title="Settings → Website Sync & POS Devices → Business rules → Sticker cost-code letters"
              >
                <Switch checked={showCostCode} onCheckedChange={onShowCostCodeChange} />
                Print the cost code
              </label>
              {!costCodeEnabled ? (
                <span className="text-xs text-warning">
                  Cost-code letters not set —{" "}
                  <Link to="/settings/integrations?tab=rules" className="underline hover:text-primary" onClick={() => onOpenChange(false)}>
                    Set in Business rules
                  </Link>
                </span>
              ) : (
                <Link to="/settings/integrations?tab=rules" className="text-xs text-muted-foreground underline hover:text-primary" onClick={() => onOpenChange(false)}>
                  Business rules
                </Link>
              )}
            </div>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <label className="mr-auto flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={reprintMode} onCheckedChange={onReprintModeChange} disabled={reprintLocked} /> Reprint
            </label>
            {reprintMode && (
              <Input
                value={reprintReason}
                onChange={(e) => onReprintReasonChange(e.target.value)}
                placeholder="Reason for reprinting…"
                className="h-8 w-56 text-xs"
              />
            )}
            <Button
              disabled={busy || !drawableCount || (reprintMode && !reprintReason.trim()) || (!printAtFixedName && onPrintAtChange !== undefined && !printAt)}
              onClick={() => void handlePrint()}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />} Print
            </Button>
          </div>
          {html ? (
            <iframe ref={previewFrame} title="Print preview" srcDoc={html} className="min-h-0 w-full flex-1 rounded-md border bg-muted" />
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-md border bg-muted text-sm text-muted-foreground">
              No printable barcodes in this selection.
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
