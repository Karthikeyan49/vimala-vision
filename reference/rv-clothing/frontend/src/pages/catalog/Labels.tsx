import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { confirmAction } from "@/lib/confirm";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Loader2, Printer, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { ListTabs } from "@/components/raymond/ListTabs";
import { SegmentedControl } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { useReference } from "@/contexts/ReferenceDataContext";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { printable, type LabelSize } from "@/lib/barcode/labels";
import { CounterSheet } from "./CounterSheet";
import { GarmentTab, PieceTab, RollTab, SetTab, fetchLabelMeta, type Basket } from "./LabelTabs";
import { BundleTagsTab, PrintLogTab, QueueTab } from "./LabelJobs";
import { LabelPrintPreviewDialog } from "./LabelPrintPreviewDialog";
import { newIdempotencyKey } from "@/lib/api/client";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";

type TopTab = "print" | "queue" | "tags" | "log";
type PrintMode = "garments" | "pieces" | "rolls" | "sets" | "counter";

const TOP_TABS: { value: TopTab; label: string }[] = [
  { value: "print", label: "Print" },
  { value: "queue", label: "Print queue" },
  { value: "tags", label: "Bundle tags" },
  { value: "log", label: "Print log" },
];

const PRINT_MODES: { value: PrintMode; label: string }[] = [
  { value: "garments", label: "Garments" },
  { value: "pieces", label: "Piece codes" },
  { value: "rolls", label: "Fabric rolls" },
  { value: "sets", label: "Sets" },
  { value: "counter", label: "Counter sheet" },
];

const LEGACY_PRINT_MODES = new Set<string>(["garments", "pieces", "rolls", "sets", "counter"]);

interface AssignResult { count: number; codes: Record<string, string>; set_codes: Record<string, string> }

/**
 * IN-05 Barcode Labels — 4 clear tabs: Print (Garments · Piece codes · Fabric rolls · Sets · Counter sheet),
 * To prepare & queue, Bundle tags, and Print log.
 */
export default function Labels() {
  const navigate = useNavigate();
  useOpenRedirect((id) => `/inventory/labels/jobs/${id}`);
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab") ?? "";
  const rawMode = params.get("mode") ?? "";

  // Old ?tab=codes link redirects to Items & Variants (where the Barcodes tab now lives).
  useEffect(() => {
    if (rawTab === "codes") {
      const search = params.get("q") ?? params.get("search");
      navigate(`/inventory/items${search ? `?q=${encodeURIComponent(search)}` : ""}`, { replace: true });
    }
  }, [rawTab, params, navigate]);

  const tab: TopTab =
    rawTab === "queue" || rawTab === "tags" || rawTab === "log"
      ? rawTab
      : "print";
  const mode: PrintMode =
    LEGACY_PRINT_MODES.has(rawTab)
      ? (rawTab as PrintMode)
      : LEGACY_PRINT_MODES.has(rawMode)
        ? (rawMode as PrintMode)
        : "garments";

  const activePickKey: PrintMode | "tags" | null =
    tab === "tags" ? "tags" : tab === "print" && mode !== "counter" ? mode : null;

  const [size, setSize] = useState<LabelSize>("38x25");
  const [basket, setBasket] = useState<Basket>({});
  const [busy, setBusy] = useState(false);
  const [copiesPerPiece, setCopiesPerPiece] = useState("1");
  const [showCostCode, setShowCostCode] = useState(false);
  const [costCodeEnabled, setCostCodeEnabled] = useState(false);
  const [previewEntries, setPreviewEntries] = useState<Basket[string][] | null>(null);
  const [piecePrintedMap, setPiecePrintedMap] = useState<Record<string, boolean>>({});
  const recordPieceMeta = useCallback((rows: { code: string; printed: boolean }[]) => {
    setPiecePrintedMap((prev) => ({ ...prev, ...Object.fromEntries(rows.map((row) => [row.code, row.printed])) }));
  }, []);
  const [reprintMode, setReprintMode] = useState(false);
  const [reprintReason, setReprintReason] = useState("");
  const { stockLocations } = useReference();
  const [printAt, setPrintAt] = useState<number | null>(null);
  useEffect(() => {
    if (!printAt && stockLocations.length) {
      setPrintAt((stockLocations.find((l) => l.type === "warehouse") ?? stockLocations[0]).id);
    }
  }, [stockLocations, printAt]);
  useEffect(() => {
    fetchLabelMeta([]).then((r) => setCostCodeEnabled(Boolean(r.cost_code_enabled ?? r.cost_code_letters))).catch(() => {});
  }, []);
  const openJob = Number(params.get("job")) || null;

  const entryMatchesView = (e: Basket[string], v: PrintMode | "tags") =>
    v === "garments" ? !!e.variantId
      : v === "pieces" ? !!e.pieceCode
        : v === "sets" ? !!e.bundleId
          : v === "rolls" ? e.key.startsWith("r")
            : v === "tags" ? !!e.tagId
              : false;

  const allEntries = useMemo(() => Object.values(basket), [basket]);
  const entries = useMemo(
    () => (activePickKey ? allEntries.filter((e) => entryMatchesView(e, activePickKey)) : []),
    [allEntries, activePickKey],
  );

  const printedBasket = useRef("{}");
  const { markClean } = useUnsavedChanges(
    allEntries.length > 0 && JSON.stringify(basket) !== printedBasket.current,
    "label-basket",
    () => setBasket({}),
    { title: "Leave the label basket?", body: "The unprinted label selection will be cleared." },
    { allowSearchChanges: true },
  );

  // Copies multiplier ONLY applies on Piece codes (no hidden multiplier doubling Garments / Rolls / Sets / Tags).
  const isPieceView = activePickKey === "pieces";
  const perPiece = isPieceView ? Math.max(1, Math.min(5, Math.floor(Number(copiesPerPiece) || 1))) : 1;
  const total = entries.reduce((s, e) => s + Math.max(0, Math.floor(e.copies)) * perPiece, 0);

  const logPrint = async (current: Basket[string][], asReprint: boolean, reason: string | null) => {
    try {
      const pieceCodes = current.filter((e) => e.pieceCode && e.copies > 0).map((e) => e.pieceCode!);
      if (pieceCodes.length) {
        const pieceReprint = asReprint || pieceCodes.some((c) => piecePrintedMap[c]);
        await api.post("/piece-barcodes/printed", {
          codes: pieceCodes,
          reprint: pieceReprint,
          reason: reason ?? undefined,
          location_id: printAt,
          copies_per_piece: perPiece,
        });
        setPiecePrintedMap((prev) => ({ ...prev, ...Object.fromEntries(pieceCodes.map((c) => [c, true])) }));
      }
      const lines = current
        .filter((e) => !e.pieceCode && e.copies > 0 && (e.variantId || e.bundleId || e.tagId || e.key.startsWith("r")))
        .map((e) => {
          const isRoll = e.key.startsWith("r");
          return {
            variant_id: e.variantId ?? null,
            bundle_id: e.bundleId ?? null,
            bundle_tag_id: e.tagId ?? null,
            roll_id: isRoll ? Number(e.key.slice(1)) : null,
            source_kind: isRoll ? "roll" : e.bundleId || e.tagId ? "bundle" : "variant",
            qty: Math.floor(e.copies),
          };
        });
      if (lines.length && printAt) {
        await api.post("/label-prints", { location_id: printAt, lines, reprint: asReprint, reason }, { idempotencyKey: newIdempotencyKey() });
      }
    } catch (e) {
      toast.error(`Printed, but the print log was not saved: ${errorMessage(e)}`);
    }
  };

  const openPreview = async () => {
    const needV = entries.filter((e) => e.variantId && !e.label.barcode).map((e) => e.variantId!);
    const needB = entries.filter((e) => e.bundleId && !e.label.barcode).map((e) => e.bundleId!);
    const missingCount = needV.length + needB.length;
    if (missingCount > 0) {
      const ok = await confirmAction({
        title: `Assign ${missingCount} missing barcode${missingCount === 1 ? "" : "s"}?`,
        body: "New barcodes will be saved for items without one and the print preview will open.",
        confirmLabel: "Assign & preview",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      let current = entries;
      if (missingCount > 0) {
        const r = await api.post<AssignResult>("/labels/assign-barcodes", {
          variant_ids: needV.length ? needV : undefined,
          bundle_ids: needB.length ? needB : undefined,
        });
        current = entries.map((e) => {
          const code = e.variantId ? r.data.codes[String(e.variantId)] : e.bundleId ? r.data.set_codes[String(e.bundleId)] : undefined;
          return code && !e.label.barcode ? { ...e, label: { ...e.label, barcode: code } } : e;
        });
        setBasket((prev) => ({ ...prev, ...Object.fromEntries(current.map((e) => [e.key, e])) }));
        if (r.data.count) toast.success(`${r.data.count} new barcode${r.data.count === 1 ? "" : "s"} given`);
      }
      const metaIds = current.filter((e) => e.variantId && e.label.costCode === undefined).map((e) => e.variantId!);
      if (metaIds.length) {
        const metaRes = await fetchLabelMeta(metaIds).catch(() => null);
        if (metaRes) {
          setCostCodeEnabled(Boolean(metaRes.cost_code_enabled ?? metaRes.cost_code_letters));
          current = current.map((e) => {
            const m = e.variantId ? metaRes.variants[String(e.variantId)] : undefined;
            if (!m) return e;
            return {
              ...e,
              label: {
                ...e.label,
                title: m.print_name || e.label.title,
                costCode: e.label.costCode ?? m.cost_code ?? null,
              },
            };
          });
        }
      }
      if (!current.some((e) => e.copies > 0 && printable(e.label))) {
        toast.error("None of the picked rows has a barcode that can be printed.");
        return;
      }
      const hasPrintedPiece = current.some((e) => e.pieceCode && piecePrintedMap[e.pieceCode]);
      setReprintMode(hasPrintedPiece);
      setReprintReason("");
      setPreviewEntries(current);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handlePrintNow = async () => {
    if (!previewEntries || busy) return;
    setBusy(true);
    try {
      await logPrint(previewEntries, reprintMode, reprintReason.trim() || null);
      const printedKeys = new Set(previewEntries.map((entry) => entry.key));
      const remaining = Object.fromEntries(Object.entries(basket).filter(([k]) => !printedKeys.has(k)));
      printedBasket.current = JSON.stringify(remaining);
      setBasket(remaining);
      markClean();
      setPreviewEntries(null);
    } finally {
      setBusy(false);
    }
  };

  const switchTopTab = (next: string) => {
    if (next === "print") setParams({ tab: "print", mode }, { replace: true });
    else setParams({ tab: next }, { replace: true });
  };

  const switchPrintMode = (next: PrintMode) => {
    setParams({ tab: "print", mode: next }, { replace: true });
  };

  const printCount = allEntries.filter((e) => !e.tagId).length;
  const tagCount = allEntries.filter((e) => !!e.tagId).length;
  const requiresReprint = Boolean(previewEntries?.some((entry) => entry.pieceCode && piecePrintedMap[entry.pieceCode]));
  const showCostCodeToggle = activePickKey === "garments" || activePickKey === "pieces";

  return (
    <Screen code="IN-05" title="Barcode Labels" description="Print labels for garments, pieces, fabric rolls and sets, manage the queue, and check the print log.">
      <div>
        <div className="max-sm:[&_[role=tablist]]:!flex-nowrap max-sm:[&_[role=tablist]]:overflow-x-auto max-sm:[&_[role=tab]]:!px-2 max-sm:[&_[role=tab]]:!gap-1 max-sm:[&_[role=tab]]:whitespace-nowrap max-sm:[&_[data-list-tab-count]]:!px-1">
          <ListTabs
            ariaLabel="Barcode label sections"
            value={tab}
            onValueChange={switchTopTab}
            tabs={TOP_TABS.map((t) => ({
              ...t,
              count: t.value === "print" ? (printCount || undefined) : t.value === "tags" ? (tagCount || undefined) : undefined,
            }))}
          />
        </div>

        {tab === "print" && (
          <div className="space-y-2 pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl<PrintMode>
                ariaLabel="What to print"
                size="sm"
                fullWidth={false}
                className="flex-wrap"
                value={mode}
                onChange={switchPrintMode}
                options={PRINT_MODES}
              />
            </div>
            {mode === "garments" && <GarmentTab basket={basket} setBasket={setBasket} />}
            {mode === "pieces" && <PieceTab basket={basket} setBasket={setBasket} onPieceMeta={recordPieceMeta} />}
            {mode === "rolls" && <RollTab basket={basket} setBasket={setBasket} />}
            {mode === "sets" && <SetTab basket={basket} setBasket={setBasket} />}
            {mode === "counter" && <div className="pt-1"><CounterSheet printAt={printAt} /></div>}
          </div>
        )}

        {tab === "queue" && <QueueTab openJob={openJob} />}
        {tab === "tags" && <BundleTagsTab basket={basket} setBasket={setBasket} />}
        {tab === "log" && <PrintLogTab />}

        {activePickKey && entries.length > 0 && (
          <div
            role="region"
            aria-label="Picked labels"
            className="sticky bottom-2 z-20 mt-3 flex flex-wrap items-center gap-3 rounded-lg border bg-card/95 px-4 py-2.5 shadow-md backdrop-blur"
          >
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">{total}</strong> label{total === 1 ? "" : "s"} picked
            </p>
            <div className="ml-auto flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={async () => {
                  const ok = await confirmAction({
                    title: "Clear the picked labels?",
                    body: "Your picked labels on this tab will be cleared.",
                    confirmLabel: "Clear",
                  });
                  if (!ok) return;
                  setBasket((prev) => Object.fromEntries(Object.entries(prev).filter(([, e]) => !entryMatchesView(e, activePickKey))));
                }}
              >
                <Trash2 className="h-4 w-4" /> Clear
              </Button>
              <Button size="sm" disabled={!total || busy} onClick={() => void openPreview()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />} Preview & print
              </Button>
            </div>
          </div>
        )}
      </div>

      {previewEntries && (
        <LabelPrintPreviewDialog
          open
          onOpenChange={(o) => !o && setPreviewEntries(null)}
          entries={previewEntries}
          size={size}
          onSizeChange={setSize}
          printAt={printAt}
          onPrintAtChange={setPrintAt}
          showCopiesPerPiece={isPieceView}
          copiesPerPiece={copiesPerPiece}
          onCopiesPerPieceChange={setCopiesPerPiece}
          showCostCodeToggle={showCostCodeToggle}
          showCostCode={showCostCode}
          onShowCostCodeChange={setShowCostCode}
          costCodeEnabled={costCodeEnabled}
          reprintMode={reprintMode}
          onReprintModeChange={setReprintMode}
          reprintLocked={requiresReprint}
          reprintReason={reprintReason}
          onReprintReasonChange={setReprintReason}
          busy={busy}
          onPrintNow={handlePrintNow}
        />
      )}
    </Screen>
  );
}
