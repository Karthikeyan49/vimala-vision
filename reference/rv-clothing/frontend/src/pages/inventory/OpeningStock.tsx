import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, CalendarDays, CheckCircle2, Download, Package, Plus, RotateCcw, Send, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { FormSection, FormSummary } from "@/components/erp/FormSections";
// Its cards use the form page's look; without this they are plain until another form page has been opened.
import "@/styles/record-form.css";
import { CardTable } from "@/components/erp/CardTable";
import { Screen } from "@/components/erp/Screen";
import { Checks } from "@/components/erp/RecordDrawer";
import { ListShell } from "@/components/raymond/ListShell";
import { VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { DateInput, MoneyInput, NumberStepper } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { api, listFetcher } from "@/lib/api/admin";
import { useServerList } from "@/hooks/useServerList";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import { OPENING_CSV_TEMPLATE } from "./inventoryHelpers";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { confirmAction } from "@/lib/confirm";

/** A name box in the table: two lines instead of a cut name, and never wider than its column. */
const TWO_LINES = "max-w-0 [[data-cards]_&]:min-w-0 [[data-cards]_&]:max-w-none [&_[role=combobox]]:h-auto [&_[role=combobox]]:min-h-10 [&_[role=combobox]]:min-w-0 [&_[role=combobox]>span]:line-clamp-2 [&_[role=combobox]>span]:whitespace-normal";

interface GridRow {
  key: string;
  sourceRow?: number;
  variant: { id: number; sku: string; label: string; uom: string; item_type: string } | null;
  sku: string;
  barcode: string;
  location_code: string;
  qty: string;
  unit_cost: string;
  lot_no: string;
  supplier_lot?: string;
  shade?: string;
  width_in?: string;
}

interface PreviewRowResult {
  row: number;
  errors: string[];
  warnings: string[];
  resolved: {
    variant_id: number;
    location_id: number;
    lot_no: string;
    qty: number;
    unit_cost: number;
    uom: string;
    label: string;
    sku: string;
    location_name: string;
    value: number;
  } | null;
  label: string | null;
  location_name: string | null;
}

interface PreviewResponse {
  as_of: string;
  rows: PreviewRowResult[];
  totals: {
    rows: number;
    errors: number;
    ok: number;
    value: number;
    qty_by_uom: Record<string, number>;
  };
}

interface PostedBatch {
  id: number;
  batch_no: string;
  rows: number;
  value: number;
  as_of: string;
}

function OpeningBatchHistory() {
  const history = useServerList<{ id: number; batch_no: string; as_of: string; row_count: number; total_value: number; notes: string | null }>(
    listFetcher("/stock/opening"), { defaultSort: "posted", defaultDir: "desc" },
  );
  return (
    <ListShell list={history} itemLabel="batches" empty="No opening batches posted at your locations." columns={[
      { key: "batch", label: "Batch", sortKey: "posted", render: (r) => <><strong>{r.batch_no}</strong>{r.notes && <small className="block text-xs text-muted-foreground">{r.notes}</small>}</> },
      { key: "date", label: "Opening date", sortKey: "date", render: (r) => formatDate(r.as_of) },
      { key: "rows", label: "Lines", align: "right", render: (r) => r.row_count },
      { key: "value", label: "Total value", align: "right", render: (r) => <strong>{inr(r.total_value)}</strong> },
    ]} />
  );
}

function makeEmptyRow(defaultLocationCode = ""): GridRow {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    variant: null,
    sku: "",
    barcode: "",
    location_code: defaultLocationCode,
    qty: "",
    unit_cost: "",
    lot_no: "",
  };
}

/** IN-08 Opening Stock — grid entry + CSV upload parsed in browser, row-by-row validation preview, and atomic posting. */
export default function OpeningStock() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const defaultLocCode = stockLocations[0]?.code ?? "";

  const [asOf, setAsOf] = useState<string>(todayIso());
  const [notes, setNotes] = useState<string>("");
  const [rows, setRows] = useState<GridRow[]>(() => [
    makeEmptyRow(defaultLocCode),
    makeEmptyRow(defaultLocCode),
    makeEmptyRow(defaultLocCode),
  ]);

  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [posting, setPosting] = useState(false);
  const [postedBatch, setPostedBatch] = useState<PostedBatch | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [postIdemKey, setPostIdemKey] = useState(() => newIdempotencyKey());
  const { markClean } = useUnsavedChanges(!postedBatch && (notes !== "" || rows.some((r) => !!(r.variant || r.sku || r.barcode || r.qty || r.unit_cost || r.lot_no))), "opening-stock",
    undefined, { title: "Leave opening stock?", body: "The unposted rows in this opening stock grid will be cleared." });
  const confirmDiscard = useDiscardConfirm();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const updateRow = (idx: number, patch: Partial<GridRow>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
    setPreview(null);
  };

  const addRows = (count = 1) => {
    setRows((prev) => [
      ...prev,
      ...Array.from({ length: count }, () =>
        makeEmptyRow(prev[prev.length - 1]?.location_code || defaultLocCode),
      ),
    ]);
    setPreview(null);
  };

  const removeRow = (idx: number) => {
    setRows((prev) =>
      prev.length <= 1 ? [makeEmptyRow(defaultLocCode)] : prev.filter((_, i) => i !== idx),
    );
    setPreview(null);
  };

  const clearAll = () => {
    markClean();
    setNotes("");
    setRows([makeEmptyRow(defaultLocCode), makeEmptyRow(defaultLocCode)]);
    setPreview(null);
    setPostedBatch(null);
    setPostIdemKey(newIdempotencyKey());
  };

  const downloadTemplate = () => {
    const blob = new Blob([OPENING_CSV_TEMPLATE], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "opening-stock-template.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleStockFile = async (file: File) => {
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { raw: true });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const source = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: "", blankrows: true });
      if (!source.some((cells) => cells.some((cell) => cell.trim()))) {
        toast.error("No data rows found in the stock file.");
        return;
      }
      const first = source.findIndex((cells) => cells.some((cell) => cell.trim()));
      const header = source[first].map((cell) => cell.trim().toLowerCase().replace(/[\s-]+/g, "_"));
      const columns = [
        ["sku", "variant_sku"], ["barcode"], ["location_code", "location"], ["qty", "quantity"],
        ["unit_cost", "cost", "rate"], ["lot_no", "lot", "roll_no"], ["supplier_lot"], ["width_in"], ["shade"], ["metres"],
      ];
      const hasHeader = columns.some((names) => header.some((name) => names.includes(name)));
      const indexes = columns.map((names, i) => hasHeader ? header.findIndex((name) => names.includes(name)) : (i < 9 ? i : -1));
      const dataStart = first + (hasHeader ? 1 : 0);
      const offset = XLSX.utils.decode_range(sheet["!ref"] ?? "A1").s.r + dataStart + 1;
      const mapped: GridRow[] = source.slice(dataStart).flatMap((cells, i) => {
        if (cells.every((cell) => cell.trim() === "")) return [];
        const [sku, barcode, location_code, quantity, unit_cost, lot_no, supplier_lot, width_in, shade, metres] = indexes.map((index) => cells[index]?.trim() ?? "");
        return [{ ...makeEmptyRow(), sourceRow: offset + i, sku, barcode, location_code, qty: quantity || metres, unit_cost, lot_no,
          supplier_lot, width_in, shade }];
      });
      if (!mapped.length) {
        toast.error("No data rows found in the stock file.");
        return;
      }
      setRows(mapped);
      setPreview(null);
      setPostedBatch(null);
      toast.success(`Loaded ${mapped.length} ${mapped.length === 1 ? "line" : "lines"} from ${file.name}. Click "Check preview" to check them.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const rowNumbers = useMemo(() => {
    const lastImported = Math.max(0, ...rows.map((r) => r.sourceRow ?? 0));
    let next = lastImported;
    return rows.map((r, i) => r.sourceRow ?? (lastImported ? ++next : i + 1));
  }, [rows]);

  const buildPayloadRows = () =>
    rows
      .map((r, index) => ({ ...r, row: rowNumbers[index] }))
      .filter(
        (r) =>
          r.variant !== null ||
          r.sku.trim() !== "" ||
          r.barcode.trim() !== "" ||
          r.qty.trim() !== "" ||
          r.unit_cost.trim() !== "" ||
          r.lot_no.trim() !== "",
      )
      .map((r) => ({
        row: r.row,
        variant_id: r.variant?.id ?? undefined,
        sku: r.sku.trim() || r.variant?.sku || undefined,
        barcode: r.barcode.trim() || undefined,
        location_code: r.location_code.trim(),
        qty: r.qty.trim() || null,
        unit_cost: r.unit_cost.trim() || null,
        lot_no: r.lot_no.trim() || undefined,
        supplier_lot: r.supplier_lot,
        shade: r.shade,
        width_in: r.width_in,
      }));

  /** What is typed so far; the server's own total replaces it after the check. */
  const entered = buildPayloadRows();
  const enteredValue = entered.reduce((sum, r) => sum + Math.round((Number(r.qty) || 0) * (Number(r.unit_cost) || 0) * 100) / 100, 0);

  const runPreview = async () => {
    const payloadRows = buildPayloadRows();
    if (payloadRows.length === 0) {
      toast.error("Enter at least one row or upload a CSV file first.");
      return;
    }
    setPreviewing(true);
    try {
      const r = await api.post<PreviewResponse>("/stock/opening/preview", {
        as_of: asOf || undefined,
        rows: payloadRows,
      });
      setPreview(r.data);
      setPostIdemKey(newIdempotencyKey());
      const errs = r.data.totals.errors;
      if (errs > 0) {
        toast.error(`${errs} ${errs === 1 ? "line has a mistake" : "lines have mistakes"}. See the Check column.`);
      } else {
        toast.success(
          `No mistakes in ${r.data.totals.ok} ${r.data.totals.ok === 1 ? "line" : "lines"} (${inr(r.data.totals.value)}). Ready to post.`,
        );
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPreviewing(false);
    }
  };

  const postOpeningStock = async () => {
    if (!preview || preview.totals.errors > 0 || preview.totals.ok === 0) {
      toast.error("Check the preview and fix every mistake before you post.");
      return;
    }
    const payloadRows = buildPayloadRows();
    if (!(await confirmAction({ title: "Post opening stock?", body: `${preview.totals.ok} rows totalling ${inr(preview.totals.value)} will be added to the selected locations' stock and opening value.`, confirmLabel: "Post opening stock" }))) return;
    setPosting(true);
    try {
      const r = await api.post<PostedBatch>(
        "/stock/opening",
        {
          as_of: asOf || undefined,
          notes: notes.trim() || undefined,
          rows: payloadRows,
        },
        { idempotencyKey: postIdemKey },
      );
      setPostedBatch(r.data);
      markClean();
      toast.success(
        `Posted opening stock batch ${r.data.batch_no} (${r.data.rows} ${Number(r.data.rows) === 1 ? "line" : "lines"} · ${inr(r.data.value)})`,
      );
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPosting(false);
    }
  };

  const previewByRowNumber = useMemo(() => {
    const map = new Map<number, PreviewRowResult>();
    if (preview) {
      preview.rows.forEach((pr) => map.set(pr.row, pr));
    }
    return map;
  }, [preview]);

  return (
    <Screen
      code="IN-08"
      title="Opening Stock"
      description="Enter or upload the stock you had on the first day, with its cost. Check the lines, then post them once."
      actions={
        <>
          <Button variant="outline" onClick={() => setShowHistory(!showHistory)}>
            {showHistory ? "Opening stock grid" : "Posted batches"}
          </Button>
          <Button variant="outline" onClick={() => navigate("/inventory/counts")}>
            <ArrowLeft className="h-4 w-4" /> Stock Count
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.xls,.xlsx,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleStockFile(f);
            }}
          />
          <Button variant="outline" onClick={downloadTemplate}>
            <Download className="h-4 w-4" /> Template CSV
          </Button>
          <Button variant="outline" onClick={() => fileInputRef.current?.click()}>
            <Upload className="h-4 w-4" /> Upload CSV or Excel
          </Button>
          <Button variant="outline" onClick={() => confirmDiscard(clearAll)}>
            <RotateCcw className="h-4 w-4" /> Reset
          </Button>
        </>
      }
    >
      {showHistory ? <OpeningBatchHistory /> : <>
      {postedBatch && (
        <div className="rounded-xl border border-success/30 bg-success/10 p-4 text-success">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-5 w-5 text-success" />
              <div>
                <p className="text-sm font-semibold">
                  Opening stock batch {postedBatch.batch_no} posted
                </p>
                <p className="text-xs text-success">
                  {postedBatch.rows} {Number(postedBatch.rows) === 1 ? "line" : "lines"} · Total value {inr(postedBatch.value)} · As of{" "}
                  {formatDate(postedBatch.as_of)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => navigate("/inventory/counts")}>
                Stock Count
              </Button>
              <Button size="sm" variant="outline" onClick={() => navigate("/inventory/stock")}>
                Stock Overview
              </Button>
              <Button size="sm" variant="outline" onClick={() => navigate("/inventory/valuation")}>
                Stock Valuation
              </Button>
              <Button size="sm" onClick={clearAll}>
                Start another batch
              </Button>
            </div>
          </div>
        </div>
      )}

      <p role="note" className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-foreground">
        Only for items that never had stock at that place. Once an item is sold or received there, use{" "}
        <button type="button" className="font-medium underline" onClick={() => navigate("/inventory/stock?tab=adjustments")}>Adjust stock</button> with a cost instead.
      </p>

      <div className="record-form !grid !gap-4 !pt-0 lg:grid-cols-[minmax(0,1fr)_minmax(14rem,0.35fr)]">
        <FormSection title="Batch details" icon={CalendarDays}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Opening date" required>
            <DateInput
              value={asOf}
              presets={["today", "yesterday"]}
              onChange={(v) => {
                setAsOf(v);
                setPreview(null);
              }}
            />
          </Field>
          <Field label="Batch note" className="sm:col-span-2">
            <Textarea rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Opening stock for 2026–27"
            />
          </Field>
        </div>
        </FormSection>
        <FormSummary rows={[
          { label: "Lines", value: preview?.totals.rows ?? entered.length },
          { label: "Correct lines", value: preview?.totals.ok ?? "Not checked" },
          { label: "Lines to fix", value: preview?.totals.errors ?? "Not checked" },
          { label: "Quantity", value: Object.entries(preview?.totals.qty_by_uom ?? {}).map(([unit, amount]) => qty(amount, unit)).join(" · ") || "Not checked" },
          { label: "Total value", value: inr(preview ? preview.totals.value : enteredValue), strong: true },
        ]} />
      </div>

      <div className="record-form !block !pt-0">
      <FormSection title={`Items (${entered.length})`} hint="One line for each item, size, lot and location" icon={Package} action={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => addRows(1)}>
              <Plus className="h-3.5 w-3.5" /> Add row
            </Button>
            <Button size="sm" variant="outline" onClick={() => addRows(5)}>
              <Plus className="h-3.5 w-3.5" /> Add 5 rows
            </Button>
          </div>}>
        <CardTable columns={8} always className="rounded-lg border">
          <table className="w-full text-sm">
            <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                <th className="w-10 px-3 py-2 font-medium">#</th>
                <th className="w-[28%] px-3 py-2 font-medium">Item</th>
                <th className="w-[13rem] px-3 py-2 font-medium">Location</th>
                <th className="w-32 px-3 py-2 font-medium">Lot / roll no.</th>
                <th className="w-32 px-3 py-2 text-right font-medium">Quantity</th>
                <th className="w-32 px-3 py-2 text-right font-medium">Cost each</th>
                <th className="min-w-[11rem] px-3 py-2 font-medium">Check</th>
                <th className="w-10 px-2 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r, idx) => {
                const rowNumber = rowNumbers[idx];
                const pr = previewByRowNumber.get(rowNumber);
                const hasErr = (pr?.errors.length ?? 0) > 0;
                const hasWarn = (pr?.warnings.length ?? 0) > 0;
                return (
                  <tr
                    key={r.key}
                    className={
                      hasErr
                        ? "bg-destructive/10"
                        : pr?.resolved
                          ? "bg-success/10"
                          : undefined
                    }
                  >
                    <td className="px-3 py-2.5 align-top font-mono text-xs text-muted-foreground">
                      {rowNumber}
                    </td>
                    <td data-wide="" className={`min-w-[14rem] px-3 py-2 align-top ${TWO_LINES}`}>
                      <div className="space-y-1.5">
                        <VariantPicker
                          value={r.variant?.id ?? null}
                          selectedLabel={r.variant?.label}
                          placeholder="Search item or pick SKU…"
                          onChange={(v: VariantHit | null) =>
                            updateRow(idx, {
                              variant: v
                                ? {
                                    id: v.id,
                                    sku: v.variant_sku,
                                    label: v.label,
                                    uom: v.uom,
                                    item_type: v.item_type,
                                  }
                                : null,
                              sku: v?.variant_sku ?? "",
                            })
                          }
                        />
                        {!r.variant && (
                          <div className="grid grid-cols-2 gap-1.5">
                            <Input
                              value={r.sku}
                              onChange={(e) => updateRow(idx, { sku: e.target.value })}
                              placeholder="Or type SKU"
                              className="h-8 font-mono text-xs"
                            />
                            <Input
                              value={r.barcode}
                              onChange={(e) => updateRow(idx, { barcode: e.target.value })}
                              placeholder="Or barcode"
                              className="h-8 font-mono text-xs"
                            />
                          </div>
                        )}
                      </div>
                    </td>
                    <td data-wide="" className={`min-w-[13rem] px-3 py-2 align-top ${TWO_LINES}`}>
                      <NativeSelect
                        value={r.location_code}
                        onChange={(v) => updateRow(idx, { location_code: v })}
                        placeholder="Select location…"
                        options={[
                          ...stockLocations.map((l) => ({
                            value: l.code,
                            label: `${l.name} (${l.code})`,
                          })),
                          ...(r.location_code &&
                          !stockLocations.some(
                            (l) =>
                              l.code.toUpperCase() === r.location_code.toUpperCase() ||
                              l.name.toUpperCase() === r.location_code.toUpperCase(),
                          )
                            ? [
                                {
                                  value: r.location_code,
                                  label: `${r.location_code} (CSV)`,
                                },
                              ]
                            : []),
                        ]}
                      />
                    </td>
                    <td className="w-32 px-3 py-2 align-top">
                      <Input
                        value={r.lot_no}
                        onChange={(e) => updateRow(idx, { lot_no: e.target.value })}
                        placeholder={r.variant?.uom === "m" ? "Required for fabric" : "Fabric only"}
                        className="h-9 font-mono text-xs"
                      />
                    </td>
                    <td className="w-32 px-3 py-2 align-top">
                      <NumberStepper
                        uom={r.variant ? r.variant.uom : "m"}
                        step={r.variant ? undefined : 1}
                        min={0}
                        value={r.qty}
                        onChange={(v) => updateRow(idx, { qty: v })}
                      />
                    </td>
                    <td className="w-32 px-3 py-2 align-top">
                      <MoneyInput
                        value={r.unit_cost}
                        onChange={(v) => updateRow(idx, { unit_cost: v })}
                        placeholder="0.00"
                      />
                    </td>
                    <td className="px-3 py-2 align-top text-xs">
                      {!pr && (
                        <span className="text-muted-foreground">
                          Not checked yet
                        </span>
                      )}
                      {pr && (
                        <div className="space-y-1">
                          {pr.resolved && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge value="posted" label="OK" />
                              <span className="font-medium">{pr.resolved.label}</span>
                              <span className="font-mono text-muted-foreground">
                                · {qty(pr.resolved.qty, pr.resolved.uom)} = {inr(pr.resolved.value)}
                              </span>
                            </div>
                          )}
                          {hasErr && (
                            <div className="space-y-0.5 text-destructive">
                              {pr.errors.map((err, ei) => (
                                <div key={ei} className="flex items-start gap-1">
                                  <StatusBadge value="rejected" label="Error" />
                                  <span>{err}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          {hasWarn && (
                            <div className="space-y-0.5 text-warning">
                              {pr.warnings.map((w, wi) => (
                                <div key={wi} className="flex items-start gap-1">
                                  <StatusBadge value="warning" label="Note" />
                                  <span>{w}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2.5 align-top text-right">
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        onClick={() => removeRow(idx)}
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        title="Remove row"
                        aria-label={`Remove row ${idx + 1}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardTable>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 break-words text-xs text-muted-foreground">
            CSV columns:{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono">
              sku, barcode, location_code, qty, unit_cost, lot_no, supplier_lot, width_in, shade
            </code>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={runPreview} disabled={previewing || posting}>
              {previewing ? "Checking…" : "Check preview"}
            </Button>
            {can("stock.adjust") && (
              <Button
                onClick={postOpeningStock}
                disabled={
                  posting ||
                  previewing ||
                  !preview ||
                  preview.totals.ok === 0 ||
                  preview.totals.errors > 0 ||
                  postedBatch !== null
                }
              >
                <Send className="h-4 w-4" />
                {posting
                  ? "Posting…"
                  : preview && preview.totals.ok > 0
                    ? `Post ${preview.totals.ok} ${preview.totals.ok === 1 ? "line" : "lines"} (${inr(preview.totals.value)})`
                    : "Post opening stock"}
              </Button>
            )}
          </div>
        </div>
      </FormSection>
      </div>

      <Checks
        items={[
          "Every line needs an SKU or barcode, a location in use, a quantity above zero and a cost.",
          "Fabric needs a lot or roll number, so each roll can be followed from the first day.",
          "If one line has a mistake, nothing is posted.",
        ]}
      />
      </>}
    </Screen>
  );
}
