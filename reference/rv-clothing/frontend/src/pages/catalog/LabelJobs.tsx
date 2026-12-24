import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { Link, useNavigate } from "react-router-dom";
import { DetailTabs } from "@/components/DetailTabs";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { FormSummary } from "@/components/erp/FormSections";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Textarea } from "@/components/ui/textarea";
import { Ban, Boxes, CheckCheck, Clock3, MapPin, Pencil, Plus, Printer, RotateCcw, Tag, Trash2, Truck, UserRound } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PartyPicker, SchoolSelect, VariantPicker, pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { Field } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { CodeInput, DateRangeInput, FieldGroup, NumberStepper, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import type { BasketEntry, LabelSize } from "@/lib/barcode/labels";
import type { Basket } from "./LabelTabs";
import { formatDate, formatDateTime } from "@/lib/format";
import { qty } from "@/lib/units";
import { LabelPrintPreviewDialog } from "./LabelPrintPreviewDialog";

/*
 * Label print requests, the print queue, the print log, bundle tags and supplier barcodes (developer brief v2 I7, I8;
 * backend/controllers/LabelJobController.php, BarcodeController.php). Printing, attaching and reprinting never move stock.
 */

export interface LabelJobRow {
  id: number; job_no: string; status: string; source_type: string; source_id?: number | null; source_ref: string | null;
  work_order_id?: number | null; work_order_no?: string | null; note: string | null; created_at: string;
  print_location_id: number; print_location_name: string; goods_location_name: string; dest_location_name: string | null;
  requested_by_name: string | null; printed_by_name: string | null; printed_at: string | null; attached_by_name: string | null; attached_at: string | null;
  checked_by_name: string | null; checked_at: string | null; labels: number; printed: number; line_count: number; cancel_reason: string | null;
}
interface JobPieceCode {
  id: number; code: string; status: string; printed_at: string | null;
  sale_rate: number | null; cost_code: string | null; design_no: string | null; supplier_code: string | null;
}
interface LabelJob extends LabelJobRow {
  cost_code_enabled?: boolean;
  lines: { id: number; variant_id: number; qty: number; printed_qty: number; variant_sku: string; barcode: string | null; size: string | null; item_name: string; print_name?: string | null; short_name?: string | null; brand: string | null; school_name?: string | null; barcode_per_piece?: boolean; piece_codes?: JobPieceCode[]; unprinted_piece_count?: number; label: string; price: number | null; cost_code?: string | null; design_no?: string | null; supplier_code?: string | null; preparation_qty?: number }[];
  prints: { id: number; qty: number; reprint: boolean; reason: string | null; source_kind?: string | null; piece_code?: string | null; printed_at: string; printed_by_name: string | null; location_name: string | null; label: string }[];
  preparation_summary?: { waiting_qty: number; uom: string; can_mark_ready: boolean };
}
interface WorkCardOption {
  id: number; wo_no: string; status: string; style_name: string; style_sku: string;
  school_name: string | null; unit_name: string; unit_location_id: number; receipt_location_id: number;
  planned_pcs: number; good_pcs: number; size_mix: string | null; due_date: string;
}
interface WorkCardDetail extends WorkCardOption {
  lines: { variant_id: number; variant_sku: string; size: string | null; label: string; planned_qty: number; good_qty: number; qty: number }[];
}
/** The job whose labels are in the print basket: printing it is recorded on the job. */
export interface JobRef { id: number; job_no: string; reprint: boolean; reason: string | null }

const SOURCE: Record<string, string> = { manual: "Request", receipt: "Goods receipt", job_card: "Work card", transfer: "Transfer" };

interface PrepWaitingRow {
  variant_id: number; location_id: number; lot_no: string; qty: number; location_name: string; item_name: string;
  brand: string | null; uom: string; label: string; waiting_since: string | null;
  supplier_name: string | null; source_label?: string | null;
  source_type?: string | null; source_id?: number | null; source_ref?: string | null;
  label_job?: { id: number; job_no: string; status: string; labels: number } | null;
}

/** The queue: waiting preparation stock + print queue jobs. */
export function QueueTab({ openJob }: { onLoad?: (entries: BasketEntry[], job: JobRef) => void; openJob?: number | null }) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const list = useServerList<LabelJobRow, { counts: Record<string, number> }>(listFetcher("/label-jobs"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "print_location_id"], tabKeys: ["status"], scopeAliases: { print_location_id: "location_id" }, defaultFilters: { status: "open" } });
  const prep = useFetch<{ waiting: PrepWaitingRow[]; total: number }>("/stock/preparation", { location_id: list.filters.print_location_id || undefined });
  const navigate = useNavigate();
  useEffect(() => { if (openJob && openJob > 0) navigate(`/inventory/labels/jobs/${openJob}`, { replace: true }); }, [openJob, navigate]);
  useEffect(() => {
    const refresh = () => { list.reload(); void prep.reload(); };
    window.addEventListener("rv:label-jobs-changed", refresh);
    return () => window.removeEventListener("rv:label-jobs-changed", refresh);
  }, [list, prep]);
  const c = list.summary?.counts ?? {};
  const canRequest = can(["labels.print", "purchase.receive", "stock.transfer", "production.manage"]);
  const waitingRows = prep.data?.waiting ?? [];

  const queueFromPrep = async (r: PrepWaitingRow) => {
    try {
      if (r.source_type === "goods_receipt" && r.source_id) {
        const res = await api.post<{ id: number; job_no: string }>(`/label-jobs/from-receipt/${r.source_id}`, {}, { idempotencyKey: newIdempotencyKey() });
        toast.success(`Label job ${res.data.job_no} queued`);
        void prep.reload();
        list.reload();
        navigate(`/inventory/labels/jobs/${res.data.id}`);
        return;
      }
      // Group all waiting rows sharing the same source (e.g. same work card) into one label job.
      const siblings = r.source_type && r.source_id
        ? waitingRows.filter((x) => !x.label_job && x.location_id === r.location_id && x.source_type === r.source_type && x.source_id === r.source_id)
        : [r];
      const jobLines = (siblings.length ? siblings : [r]).map((x) => ({ variant_id: x.variant_id, qty: Math.max(1, Math.ceil(x.qty)) }));
      const body: Record<string, unknown> = {
        print_location_id: r.location_id,
        goods_location_id: r.location_id,
        lines: jobLines,
        note: r.source_ref ? `Labels for ${r.source_ref}` : `Preparation stock at ${r.location_name}`,
      };
      if ((r.source_type === "work_order" || r.source_type === "wo_receipt") && r.source_id) {
        body.work_order_id = r.source_id;
        body.source_type = "job_card";
        body.source_id = r.source_id;
      }
      const res = await api.post<{ id: number; job_no: string }>("/label-jobs", body, { idempotencyKey: newIdempotencyKey() });
      toast.success(`Label job ${res.data.job_no} queued`);
      void prep.reload();
      list.reload();
      navigate(`/inventory/labels/jobs/${res.data.id}`);
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const prepSourceLink = (r: PrepWaitingRow) => {
    if (r.source_type === "goods_receipt" && r.source_id && r.source_ref) {
      return <Link className="text-primary hover:underline" to={`/purchase/receipts/${r.source_id}`}>from {r.source_ref}</Link>;
    }
    if ((r.source_type === "work_order" || r.source_type === "wo_receipt") && r.source_id && r.source_ref) {
      return <Link className="text-primary hover:underline" to={`/production/work-orders/${r.source_id}`}>from work card {r.source_ref}</Link>;
    }
    if (r.supplier_name) return `from ${r.supplier_name}`;
    if (r.source_label) return `from ${r.source_label}`;
    return null;
  };

  const columns: Column<LabelJobRow>[] = [
    { key: "no", label: "Job", sortKey: "date", render: (j) => {
      const ref = j.source_ref ?? j.work_order_no;
      const srcType = j.work_order_id ? "job_card" : j.source_type;
      return <span><strong>{j.job_no}</strong><span className="block text-xs text-muted-foreground">{formatDate(j.created_at)} · {SOURCE[srcType] ?? srcType}{ref ? ` ${ref}` : ""}</span></span>;
    } },
    { key: "at", label: "Print at", sortKey: "print_at", render: (j) => j.print_location_name },
    { key: "goods", label: "Goods", render: (j) => <span>{j.goods_location_name}{j.dest_location_name && <span className="block text-xs text-muted-foreground">→ {j.dest_location_name}</span>}</span> },
    { key: "labels", label: "Labels", align: "right", render: (j) => <span className="tabular-nums">{j.printed}/{j.labels}<span className="block text-xs text-muted-foreground">{j.line_count} item{j.line_count === 1 ? "" : "s"}</span></span> },
    { key: "by", label: "Asked by", render: (j) => j.requested_by_name ?? "—" },
    { key: "status", label: "Status", render: (j) => <StatusBadge value={j.status} /> },
  ];
  return (
    <div className="space-y-4 pt-3">
      {waitingRows.length > 0 && (
        <Panel title={`Waiting to prepare (${waitingRows.length})`} subtitle="Goods received for our label: Print → Labels on → Checked → Ready stock." flush>
          <MiniTable rows={waitingRows} columns={[
            { label: "Item", render: (r) => (
              <span>
                <strong>{r.label}</strong>
                <span className="block text-xs text-muted-foreground">
                  {r.brand ? `sold as ${r.brand} · ` : ""}{prepSourceLink(r)}
                </span>
              </span>
            ) },
            { label: "Location", render: (r) => r.location_name },
            { label: "To label", align: "right", render: (r) => <strong>{qty(r.qty, r.uom)}</strong> },
            { label: "Status", render: (r) => r.label_job ? (
              <Link className="text-xs font-medium text-primary hover:underline" to={`/inventory/labels/jobs/${r.label_job.id}`}>
                {r.label_job.job_no} ({r.label_job.status})
              </Link>
            ) : <span className="text-xs text-muted-foreground">Not queued yet</span> },
            { label: "", align: "right", render: (r) => (
              <div className="flex justify-end gap-1.5">
                {canRequest && !r.label_job && <Button size="sm" variant="outline" onClick={() => void queueFromPrep(r)}>Queue labels</Button>}
                {r.label_job && <Button size="sm" variant="outline" onClick={() => navigate(`/inventory/labels/jobs/${r.label_job!.id}`)}>{r.label_job.status === "checked" ? "Open checked job" : "Open job"}</Button>}
              </div>
            ) },
          ]} />
        </Panel>
      )}
      <div>
        <ListTabs ariaLabel="Label job status" value={list.filters.status || "open"} onValueChange={(value) => list.setFilter("status", value)}
          tabs={[
            { value: "open", label: "To print", count: c.open }, { value: "printed", label: "Printed", count: c.printed },
            { value: "attached", label: "Labels on", count: c.attached }, { value: "done", label: "Checked" }, { value: "any", label: "All" },
          ]}
          action={canRequest && <Button size="sm" onClick={() => navigate("/inventory/labels/jobs/new")}><Plus className="h-4 w-4" /> Request labels</Button>} />
        <ListShell list={list} columns={columns} searchPlaceholder="Job number, work card, item or note…" rowHref={(j) => `/inventory/labels/jobs/${j.id}`} rowLabel={(j) => j.job_no}
          mainFilter={<FilterSelect icon={MapPin} value={list.filters.print_location_id} onChange={(v) => list.setFilter("print_location_id", v)} allLabel="All print locations" options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))} />}
          rowActions={(j) => <>
            <DropdownMenuItem onSelect={() => navigate(`/inventory/labels/jobs/${j.id}`)}>Open</DropdownMenuItem>
            {canRequest && j.status === "requested" && Number(j.printed) === 0 && <DropdownMenuItem onSelect={() => navigate(`/inventory/labels/jobs/${j.id}/edit`)}>Edit</DropdownMenuItem>}
          </>}
          itemLabel={list.pagination?.total === 1 ? "label job" : "label jobs"} />
      </div>
    </div>
  );
}

function jobPipeline(d: LabelJob): Step[] {
  const cancelled = d.status === "cancelled";
  const order = ["requested", "printed", "attached", "checked"];
  const idx = order.indexOf(d.status);
  const st = (stepIdx: number): Step["state"] => {
    if (cancelled) return stepIdx === 0 ? "done" : stepIdx === 1 ? "stopped" : "todo";
    if (idx > stepIdx) return "done";
    if (idx === stepIdx) return "current";
    return "todo";
  };
  const waiting = d.preparation_summary?.waiting_qty ?? 0;
  const readyState: Step["state"] = cancelled
    ? "todo"
    : d.status !== "checked"
      ? "todo"
      : d.preparation_summary?.can_mark_ready
        ? "current"
        : "done";
  return [
    {
      key: "requested",
      title: "Requested",
      state: "done",
      detail: `${d.requested_by_name ?? "Staff"} · ${formatDate(d.created_at)}`,
    },
    {
      key: "printed",
      title: "Print",
      state: st(0) === "current" ? "current" : (cancelled ? "stopped" : "done"),
      detail: d.printed_at ? `${d.printed}/${d.labels} · ${d.printed_by_name ?? ""}` : `${d.labels} label${d.labels === 1 ? "" : "s"} to print at ${d.print_location_name}`,
    },
    {
      key: "attached",
      title: "Labels on",
      state: cancelled ? "todo" : idx >= 2 ? "done" : idx === 1 ? "current" : "todo",
      detail: d.attached_at ? `${d.attached_by_name ?? ""} · ${formatDateTime(d.attached_at)}` : `Goods at ${d.goods_location_name}`,
    },
    {
      key: "checked",
      title: "Checked",
      state: cancelled ? "todo" : idx >= 3 ? "done" : idx === 2 ? "current" : "todo",
      detail: d.checked_at ? `${d.checked_by_name ?? ""} · ${formatDateTime(d.checked_at)}` : "Second person check",
    },
    {
      key: "ready",
      title: "Ready stock",
      state: readyState,
      detail: d.status === "checked"
        ? (waiting > 0 ? `${qty(waiting, d.preparation_summary?.uom ?? "pc")} waiting to release` : "Ready to sell")
        : "After check",
    },
  ];
}

export function JobDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void; onLoad?: (entries: BasketEntry[], job: JobRef) => void }) {
  const { can } = useAuth();
  const j = useFetch<LabelJob>(id ? `/label-jobs/${id}` : null);
  const [reprint, setReprint] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [printPreview, setPrintPreview] = useState<{ entries: BasketEntry[]; asReprint: boolean; reason: string } | null>(null);
  const [labelSize, setLabelSize] = useState<LabelSize>("38x25");
  const [showCostCode, setShowCostCode] = useState(false);
  const [printBusy, setPrintBusy] = useState(false);
  const d = j.data;
  const sourceId = d?.work_order_id ?? d?.source_id ?? null;
  const sourceType = d?.work_order_id ? "job_card" : (d?.source_type ?? "manual");
  const sourceRef = d?.source_ref ?? d?.work_order_no ?? null;
  const sourcePath = sourceId ? ({ receipt: "/purchase/receipts", job_card: "/production/work-orders", transfer: "/inventory/transfers" } as Record<string, string>)[sourceType] : null;
  const [tab, setTab] = useState("summary");
  const notifyChanged = () => {
    window.dispatchEvent(new Event("rv:label-jobs-changed"));
    onChanged();
  };
  const step = async (to: "attached" | "checked") => {
    if (!d) return;
    try { const r = await api.post(`/label-jobs/${d.id}/${to}`, {}, { idempotencyKey: newIdempotencyKey() }); toast.success(r.message ?? "Saved"); void j.reload(); notifyChanged(); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const markReady = async () => {
    if (!d) return;
    try { const r = await api.post(`/label-jobs/${d.id}/mark-ready`, {}, { idempotencyKey: newIdempotencyKey() }); toast.success(r.message ?? "Moved to ready stock"); void j.reload(); notifyChanged(); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const openJobPrint = async (asReprint: boolean, reason: string | null) => {
    if (!d) return;
    setPrintBusy(true);
    try {
      const assignedCodes: Record<string, string> = {};
      const needV = d.lines.filter((l) => !l.barcode_per_piece && !l.barcode).map((l) => l.variant_id);
      if (needV.length) {
        const res = await api.post<{ count: number; codes: Record<string, string> }>("/labels/assign-barcodes", { variant_ids: needV });
        Object.assign(assignedCodes, res.data.codes ?? {});
        if (res.data.count) toast.success(`${res.data.count} new barcode${res.data.count === 1 ? "" : "s"} given`);
      }
      const entries: BasketEntry[] = [];
      for (const l of d.lines) {
        const displayName = l.print_name || l.item_name;
        const brand = l.brand;
        const copiesNeeded = asReprint ? l.qty : Math.max(0, l.qty - l.printed_qty);
        if (copiesNeeded <= 0) continue;
        if (l.barcode_per_piece) {
          const pieces = (l.piece_codes ?? []).slice(0, copiesNeeded);
          if (!pieces.length) {
            toast.error(`No printable piece codes available for ${l.label}.`);
            return;
          }
          for (const p of pieces) {
            entries.push({
              key: `pc${p.code}`,
              pieceCode: p.code,
              copies: 1,
              label: {
                title: brand ? `${brand} · ${displayName}` : displayName,
                detail: l.size ? `Size ${l.size}` : l.variant_sku,
                school: l.school_name ?? null,
                price: p.sale_rate ?? l.price,
                barcode: p.code,
                costCode: p.cost_code ?? l.cost_code ?? null,
                designNo: p.design_no ?? l.design_no ?? null,
                supplierCode: p.supplier_code ?? l.supplier_code ?? null,
              },
            });
          }
        } else {
          entries.push({
            key: `v${l.variant_id}`,
            variantId: l.variant_id,
            copies: copiesNeeded,
            label: {
              title: brand ? `${brand} · ${displayName}` : displayName,
              detail: l.size ? `Size ${l.size}` : l.variant_sku,
              school: l.school_name ?? null,
              price: l.price,
              barcode: l.barcode || assignedCodes[String(l.variant_id)] || "",
              costCode: l.cost_code ?? null,
              designNo: l.design_no ?? null,
              supplierCode: l.supplier_code ?? null,
            },
          });
        }
      }
      if (!entries.length) {
        toast.info("Nothing left to print on this job.");
        return;
      }
      setPrintPreview({ entries, asReprint, reason: reason ?? "" });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPrintBusy(false);
    }
  };
  const handlePrintNow = async () => {
    if (!d || !printPreview || printBusy) return;
    setPrintBusy(true);
    try {
      const pieceCodes = printPreview.entries.filter((e) => e.pieceCode).map((e) => e.pieceCode!);
      const r = await api.post(
        `/label-jobs/${d.id}/print`,
        {
          reprint: printPreview.asReprint,
          reason: printPreview.reason.trim() || null,
          lines: [],
          ...(pieceCodes.length ? { piece_codes: pieceCodes } : {}),
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      toast.success(r.message ?? "Labels printed");
      setPrintPreview(null);
      void j.reload();
      notifyChanged();
    } catch (e) {
      toast.error(`Printed, but the print log was not saved: ${errorMessage(e)}`);
    } finally {
      setPrintBusy(false);
    }
  };
  const nextAction = d && (
    d.status === "requested" && can("labels.print") ? <Button size="sm" disabled={printBusy} onClick={() => void openJobPrint(false, null)}><Printer className="h-4 w-4" /> Print</Button>
    : d.status === "printed" && can(["labels.print", "stock.receive"]) ? <Button size="sm" onClick={() => void step("attached")}><Tag className="h-4 w-4" /> Labels on</Button>
    : d.status === "attached" && can(["labels.print", "stock.receive", "stock.approve"]) ? <Button size="sm" onClick={() => void step("checked")}><CheckCheck className="h-4 w-4" /> Checked</Button>
    : d.status === "checked" && d.preparation_summary?.can_mark_ready && can(["labels.print", "stock.adjust", "stock.receive"]) ? (
      <Button size="sm" onClick={() => void markReady()}>
        <CheckCheck className="h-4 w-4" /> Move {qty(d.preparation_summary.waiting_qty, d.preparation_summary.uom)} to ready stock
      </Button>
    ) : null
  );
  return (
    <RecordDrawer open={!!id} onOpenChange={(o) => !o && onClose()} loading={j.loading} error={j.error} wide title={d?.job_no ?? "Label job"} icon={Tag} badge={d && <StatusBadge value={d.status} />}
      eyebrow={d && "Label job"}
      facts={d ? [
        { icon: Printer, label: "Print at", value: d.print_location_name },
        { icon: MapPin, label: "Goods at", value: d.goods_location_name },
        ...(d.dest_location_name ? [{ icon: Truck, label: "Going to", value: d.dest_location_name }] : []),
        ...(d.requested_by_name ? [{ icon: UserRound, label: "Asked by", value: d.requested_by_name }] : []),
      ] : undefined}
      figures={d ? [
        { label: "Labels", value: qty(d.labels), sub: "asked for", icon: Tag },
        { label: "Printed", value: qty(d.printed), sub: Number(d.labels) > 0 ? `${Math.min(100, Math.round((Number(d.printed) / Number(d.labels)) * 100))}% done` : undefined, icon: Printer },
        { label: "Left to print", value: qty(Math.max(0, Number(d.labels) - Number(d.printed))), sub: Number(d.printed) >= Number(d.labels) ? "all printed" : "still to print", icon: Clock3 },
        { label: "Items", value: qty(d.line_count), sub: "sizes on this job", icon: Boxes },
      ] : undefined}
      next={d && nextAction && <NextStepBanner
        step={{ title: { requested: "Print labels", printed: "Put labels on", attached: "Check labels", checked: "Move to ready stock" }[d.status] ?? "Label job",
          detail: { requested: "The barcodes are given when you print.", printed: "Press when every piece has its label.", attached: "Someone other than the person who put them on checks the labels.", checked: "The goods can be sold after this." }[d.status] ?? "", action: d.status }}
        action={nextAction} />}
      side={d && <>
        <Facts cols={2} items={[
          ["From", sourcePath ? <Link className="text-primary hover:underline" to={`${sourcePath}/${sourceId}`}>{SOURCE[sourceType] ?? sourceType}{sourceRef ? ` ${sourceRef}` : ""}</Link> : `${SOURCE[sourceType] ?? sourceType}${sourceRef ? ` ${sourceRef}` : ""}`],
        ]} />
        {(d.note || d.cancel_reason) && <Facts title="Notes" cols={2} items={[["Note", d.note], ["Cancellation", d.cancel_reason]]} />}
        <Facts title="History" cols={2} items={[
          ["Requested", formatDateTime(d.created_at)],
          ["Printed", d.printed_at ? `${d.printed_by_name ?? ""} · ${formatDateTime(d.printed_at)}` : null],
          ["Labels on", d.attached_at ? `${d.attached_by_name ?? ""} · ${formatDateTime(d.attached_at)}` : null],
          ["Checked", d.checked_at ? `${d.checked_by_name ?? ""} · ${formatDateTime(d.checked_at)}` : null],
        ]} />
      </>}
      actions={<>
{d && can(["labels.print", "purchase.receive", "stock.transfer", "production.manage"]) && <Button size="sm" variant="outline" disabled={d.status !== "requested" || Number(d.printed) > 0} title={d.status !== "requested" || Number(d.printed) > 0 ? "Labels have already been printed. Cancel the job or reprint with a reason." : undefined} asChild={d.status === "requested" && Number(d.printed) === 0}>{d.status === "requested" && Number(d.printed) === 0 ? <Link to={`/inventory/labels/jobs/${d.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link> : <><Pencil className="h-4 w-4" /> Edit</>}</Button>}
{(d && can("labels.print") && d.status !== "cancelled") && <RowActionsMenu ariaLabel="Record actions">{d && can("labels.print") && d.status !== "cancelled" && <>{d.status !== "requested" && <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setReprint(true)}><RotateCcw className="h-4 w-4" /> Reprint</Button></DropdownMenuItem>}
{d.status !== "checked" && <DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setCancel(true)}><Ban className="h-4 w-4" /> Cancel</Button></DropdownMenuItem>}</>}</RowActionsMenu>}
</>}>
      {d && <>
        <Pipeline label="Label job stages" steps={jobPipeline(d)} />
        <DetailTabs value={tab} onValueChange={setTab} tabs={[{ value: "summary", label: "Summary & items", count: d.lines.length }, { value: "log", label: "Print log", count: d.prints.length }]} />
        {tab === "summary" && <>
          <DrawerSection title="What to print">
            <MiniTable rows={d.lines} columns={[
              { label: "Item", render: (l) => <span>{l.label}{l.brand && <span className="block text-xs text-muted-foreground">sold as {l.brand}</span>}</span> },
              { label: "Barcode", render: (l) => l.barcode_per_piece ? (
                <span className="font-mono text-xs">
                  <span className="mr-1.5 inline-flex items-center rounded bg-primary/10 px-1.5 py-0.5 font-sans text-xs font-medium text-primary ">Per-piece</span>
                  {l.piece_codes?.length ? l.piece_codes.slice(0, 4).map((p) => p.code).join(", ") + (l.piece_codes.length > 4 ? ` +${l.piece_codes.length - 4}` : "") : "No piece codes yet"}
                </span>
              ) : <span className="font-mono text-xs">{l.barcode ?? "given when printed"}</span> },
              { label: "Labels", align: "right", render: (l) => l.qty }, { label: "Printed", align: "right", render: (l) => l.printed_qty },
            ]} />
          </DrawerSection>
        </>}
        {tab === "log" && <DrawerSection title="Print log">
          <MiniTable rows={d.prints} empty="Not printed yet" columns={[
            { label: "When", render: (p) => formatDateTime(p.printed_at) }, { label: "Location", render: (p) => p.location_name ?? "—" }, { label: "By", render: (p) => p.printed_by_name ?? "—" },
            { label: "Item", render: (p) => <span>{p.label}{p.piece_code && <span className="block font-mono text-xs text-muted-foreground">{p.piece_code}</span>}</span> }, { label: "Labels", align: "right", render: (p) => p.qty },
            { label: "Note", render: (p) => (p.reprint ? <span className="whitespace-normal break-words text-xs text-warning">Reprint: {p.reason}</span> : null) },
          ]} />
        </DrawerSection>
        }
        <p className="text-xs text-muted-foreground">Printing and attaching labels never changes stock. The labels are checked by someone other than whoever attached them.</p>
      </>}
      {printPreview && d && (
        <LabelPrintPreviewDialog
          open
          onOpenChange={(o) => !o && setPrintPreview(null)}
          title={`${printPreview.asReprint ? "Reprint" : "Print"} ${d.job_no}`}
          entries={printPreview.entries}
          size={labelSize}
          onSizeChange={setLabelSize}
          printAtFixedName={d.print_location_name}
          showCopiesPerPiece={false}
          showCostCodeToggle
          showCostCode={showCostCode}
          onShowCostCodeChange={setShowCostCode}
          costCodeEnabled={Boolean(d.cost_code_enabled)}
          reprintMode={printPreview.asReprint}
          onReprintModeChange={(v) => setPrintPreview((prev) => (prev ? { ...prev, asReprint: v } : prev))}
          reprintLocked={printPreview.asReprint}
          reprintReason={printPreview.reason}
          onReprintReasonChange={(reason) => setPrintPreview((prev) => (prev ? { ...prev, reason } : prev))}
          busy={printBusy}
          onPrintNow={handlePrintNow}
        />
      )}
      {reprint && d && <ReasonDialog title={`Reprint ${d.job_no}`} submit="Open print preview" description="The reprint is logged with its reason." onClose={() => setReprint(false)}
        onSubmit={async (reason) => { setReprint(false); await openJobPrint(true, reason); return { message: "Print preview opened" }; }} />}
      {cancel && d && <ReasonDialog title={`Cancel ${d.job_no}`} submit="Cancel job" onClose={() => setCancel(false)}
        onSubmit={async (reason, key) => { const r = await api.post(`/label-jobs/${d.id}/cancel`, { reason }, { idempotencyKey: key }); void j.reload(); notifyChanged(); return r; }} />}
    </RecordDrawer>
  );
}

function WorkCardPicker({ value, selectedLabel, disabled, onChange }: {
  value: number | null;
  selectedLabel: string | null;
  disabled?: boolean;
  onChange: (card: WorkCardOption | null) => void;
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<WorkCardOption>(
    (term, page) => pickerPage<WorkCardOption>("/label-jobs/work-cards", { search: term }, page),
    [],
  );
  const [picked, setPicked] = useState<ComboOption | null>(null);
  const emptyOption: ComboOption = { value: "", label: "None (manual request)" };
  const options: ComboOption[] = [
    emptyOption,
    ...rows.map((w) => ({
      value: String(w.id),
      label: `${w.wo_no} · ${w.style_name}`,
      hint: w.school_name ?? w.unit_name,
      meta: [w.unit_name, w.size_mix, w.good_pcs > 0 ? `${w.good_pcs}/${w.planned_pcs} pcs made` : `${w.planned_pcs} pcs planned`].filter(Boolean).join(" · "),
      badge: w.status === "completed" || w.status === "closed" ? w.status : undefined,
    })),
  ];
  const current = value ? String(value) : "";
  const selectedOption = picked?.value === current
    ? picked
    : current && selectedLabel
      ? { value: current, label: selectedLabel }
      : null;
  return (
    <RecordCombobox
      value={current}
      options={options}
      onSearch={search}
      onLoadMore={loadMore}
      hasMore={hasMore}
      total={total}
      loadedCount={rows.length}
      loading={loading}
      selectedOption={selectedOption}
      placeholder="Pick a work card (optional)…"
      searchPlaceholder="Search work card no., garment, school or unit…"
      disabled={disabled}
      onChange={(v) => {
        if (!v) { setPicked(null); onChange(null); return; }
        const hit = rows.find((r) => String(r.id) === v) ?? null;
        if (hit) setPicked({ value: v, label: `${hit.wo_no} · ${hit.style_name}`, hint: hit.school_name ?? hit.unit_name });
        onChange(hit);
      }}
    />
  );
}

export function NewJobDialog({ onClose, onDone, initial }: { onClose: () => void; onDone: (id: number) => void; initial?: Record<string, any> }) {
  const [print, setPrint] = useState<number | null>(initial?.print_location_id ?? null);
  const [goods, setGoods] = useState<number | null>(initial?.goods_location_id ?? null);
  const [dest, setDest] = useState<number | null>(initial?.dest_location_id ?? null);
  const [note, setNote] = useState(initial?.note ?? "");
  const [lines, setLines] = useState<{ variant_id: number | null; label: string | null; qty: string }[]>(initial ? initial.lines.map((l: Record<string, any>) => ({ ...l, qty: String(l.qty) })) : [{ variant_id: null, label: null, qty: "1" }]);
  const canPickWorkCard = !initial || initial.source_type === "manual" || initial.source_type === "job_card" || !initial.source_type;
  const [workOrderId, setWorkOrderId] = useState<number | null>(initial?.work_order_id ?? (initial?.source_type === "job_card" ? (initial?.source_id ?? null) : null));
  const [workOrderLabel, setWorkOrderLabel] = useState<string | null>(initial?.work_order_no ?? (initial?.source_type === "job_card" ? (initial?.source_ref ?? null) : null));
  const [loadingCard, setLoadingCard] = useState(false);

  const pickWorkCard = async (card: WorkCardOption | null) => {
    if (!card) {
      setWorkOrderId(null);
      setWorkOrderLabel(null);
      return;
    }
    setWorkOrderId(card.id);
    setWorkOrderLabel(`${card.wo_no} · ${card.style_name}`);
    setLoadingCard(true);
    try {
      const res = await api.get<WorkCardDetail>(`/label-jobs/work-cards/${card.id}`);
      const d = res.data;
      if (d.lines?.length) {
        setLines(d.lines.map((l) => ({ variant_id: l.variant_id, label: l.label, qty: String(l.qty) })));
      }
      if (!goods && d.receipt_location_id) setGoods(d.receipt_location_id);
      if (!print && d.receipt_location_id) setPrint(d.receipt_location_id);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingCard(false);
    }
  };

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={initial ? `Edit ${initial.job_no}` : "Request labels"} confirmSubmit={{ title: initial ? "Save changes?" : "Request labels?", body: "The entered label quantities will be sent to the selected print location's queue.", confirmLabel: initial ? "Save changes" : "Send to the print queue" }} size="lg" submitLabel={initial ? "Save changes" : "Send to the print queue"} disabled={loadingCard || !print || !goods || !lines.some((l) => l.variant_id && Number(l.qty) > 0)}
      summary={<FormSummary rows={[
        { label: "Items", value: lines.filter((line) => line.variant_id && Number(line.qty) > 0).length },
        { label: "Labels", value: qty(lines.reduce((total, line) => total + (line.variant_id ? Number(line.qty) || 0 : 0), 0)), strong: true },
      ]} />}
      onSubmit={async ({ idempotencyKey }) => {
        const body: Record<string, unknown> = {
          print_location_id: print,
          goods_location_id: goods,
          dest_location_id: dest,
          note: note || null,
          lines: lines.filter((l) => l.variant_id && Number(l.qty) > 0).map((l) => ({ variant_id: l.variant_id, qty: Number(l.qty) })),
        };
        if (canPickWorkCard) {
          body.work_order_id = workOrderId;
          if (workOrderId) {
            body.source_type = "job_card";
            body.source_id = workOrderId;
          }
        }
        const r = initial ? await api.put<{ id: number }>(`/label-jobs/${initial.id}`, body, { idempotencyKey }) : await api.post<{ id: number }>("/label-jobs", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}>
      <FieldGroup title="Print and stock locations" icon={MapPin} cols={2}>
      {canPickWorkCard && (
        <Field label="Work card" className="sm:col-span-2" hint="Optional — fills garment sizes and quantities from an open or recently closed work card">
          <WorkCardPicker value={workOrderId} selectedLabel={workOrderLabel} disabled={loadingCard} onChange={(c) => void pickWorkCard(c)} />
        </Field>
      )}
        <Field label="Print at" required><LocationSelect value={print} onChange={setPrint} types={["warehouse", "shop", "stall", "school", "unit"]} /></Field>
        <Field label="Goods are at" required><LocationSelect value={goods} onChange={(v) => { setGoods(v); if (dest && dest === v) setDest(null); }} types={["warehouse", "shop", "stall", "school", "unit"]} /></Field>
      </FieldGroup>
      <FieldGroup title="Items" cols={1}>
      <Field label="Labels" required>
        <div className="space-y-2">{lines.map((l, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_9rem_2rem] sm:items-center">
            <div className="min-w-0">
              <VariantPicker value={l.variant_id} selectedLabel={l.label} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, variant_id: v?.id ?? null, label: v?.label ?? null } : x)))} />
            </div>
            <div className="flex items-center gap-2 sm:contents">
              <NumberStepper value={l.qty} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: v } : x)))} min={1} uom="pc" />
              <Button data-form-edit="" type="button" size="icon" variant="destructiveOutline" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
            </div>
          </div>
        ))}
          <Button data-form-edit="" type="button" size="sm" variant="outline" onClick={() => setLines([...lines, { variant_id: null, label: null, qty: "1" }])}><Plus className="h-4 w-4" /> Add item</Button>
        </div>
      </Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible cols={2} summary="Destination and note">
        <Field label="Going to"><LocationSelect value={dest} onChange={setDest} excludeIds={goods ? [goods] : undefined} types={["warehouse", "shop", "stall", "school"]} placeholder="Staying there" /></Field>
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

interface PrintRow {
  id: number; job_id?: number | null; job_no: string | null; label: string; qty: number; reprint: boolean;
  reason: string | null; printed_at: string; location_name: string | null; printed_by_name: string | null;
  piece_code?: string | null; roll_no?: string | null; tag_no: string | null; source_kind?: string | null;
}

export function PrintLogTab() {
  const list = useServerList<PrintRow>(listFetcher("/label-prints"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["reprints", "location_id", "from", "to"] });
  const { stockLocations } = useReference();
  const columns: Column<PrintRow>[] = [
    { key: "when", label: "When", sortKey: "date", render: (p) => <>{formatDateTime(p.printed_at)}{p.printed_by_name && <small className="block text-xs text-muted-foreground">{p.printed_by_name}</small>}</> },
    { key: "where", label: "Printed at", render: (p) => p.location_name ?? "—" },
    { key: "what", label: "What", render: (p) => {
      const code = p.piece_code || p.roll_no || p.tag_no;
      return (
        <span>
          {p.label}
          {code && <span className="block font-mono text-xs text-muted-foreground">{code}</span>}
          {p.job_no && (
            <span className="block text-xs">
              {p.job_id ? <Link to={`/inventory/labels/jobs/${p.job_id}`} className="font-medium text-primary hover:underline">{p.job_no}</Link> : <span className="text-muted-foreground">{p.job_no}</span>}
            </span>
          )}
        </span>
      );
    } },
    { key: "qty", label: "Labels", sortKey: "qty", align: "right", render: (p) => p.qty },
    { key: "note", label: "Note", render: (p) => (
      p.reprint ? (
        <span className="block max-w-xs whitespace-normal break-words text-xs text-warning ">Reprint: {p.reason}</span>
      ) : p.reason ? (
        <span className="block max-w-xs whitespace-normal break-words text-xs text-muted-foreground">{p.reason}</span>
      ) : "—"
    ) },
  ];
  return (
    <div className="pt-3">
      <ListShell list={list} columns={columns} itemLabel={list.pagination?.total === 1 ? "print" : "prints"} searchPlaceholder="Search job, piece, roll, tag, item or note…"
        mainFilter={<FilterSelect icon={MapPin} value={list.filters.location_id} onChange={(v) => list.setFilter("location_id", v)} allLabel="All locations" options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))} />}
        moreFilters={<>
          <DateRangeInput from={list.filters.from || ""} to={list.filters.to || ""} onChange={(from, to) => list.setFilters({ from, to })} />
          <label className="flex items-center gap-2 text-sm"><Switch checked={list.filters.reprints === "1"} onCheckedChange={(v) => list.setFilter("reprints", v ? "1" : "")} /> Reprints only</label>
        </>} />
    </div>
  );
}

interface TagRow { id: number; tag_no: string; variant_id: number; label: string; uom: string; qty: number; school_name: string | null; location_name: string | null; source_type?: string | null; source_ref: string | null; source_id?: number | null; dispatch_ref: string | null; status: string; handwritten: boolean; created_at: string; prints: number }

/** Bundle tags: "20 shirts, size 30, for Green Park" — counted on a receipt or transfer, never sold as such. */
export function BundleTagsTab({ basket, setBasket, onPrint }: { basket?: Basket; setBasket?: Dispatch<SetStateAction<Basket>>; onPrint?: (entries: BasketEntry[]) => void }) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const list = useServerList<TagRow, { counts: Record<string, number> }>(listFetcher("/bundle-tags"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "location_id"], tabKeys: ["status"], defaultFilters: { status: "open" } });
  const [add, setAdd] = useState(false);
  const c = list.summary?.counts ?? {};
  const tagEntry = (t: TagRow): BasketEntry => ({
    key: `t${t.id}`,
    copies: 1,
    tagId: t.id,
    label: {
      title: `BUNDLE · ${t.label}`,
      detail: `${qty(t.qty, t.uom)}${t.source_ref ? ` · ${t.source_ref}` : ""}`,
      school: t.school_name,
      barcode: t.tag_no,
    },
  });
  const toggleTag = (t: TagRow) => {
    if (t.handwritten || t.status === "cancelled" || !setBasket) return;
    const k = `t${t.id}`;
    setBasket((prev) => {
      const next = { ...prev };
      if (next[k]) delete next[k]; else next[k] = tagEntry(t);
      return next;
    });
  };
  const changeStatus = async (t: TagRow, status: "received" | "opened" | "cancelled") => {
    if (status === "cancelled") {
      const ok = await confirmAction({
        title: `Cancel bundle tag ${t.tag_no}?`,
        body: "Cancelled bundle tags cannot be scanned on receipts, transfers, or stock counts.",
        confirmLabel: "Cancel tag",
        destructive: true,
      });
      if (!ok) return;
    }
    try {
      await api.post(`/bundle-tags/${t.id}/status`, { status });
      if (status === "cancelled" && setBasket) {
        setBasket((prev) => { const next = { ...prev }; delete next[`t${t.id}`]; return next; });
      }
      list.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const renderSource = (t: TagRow) => {
    const parts: React.ReactNode[] = [];
    if (t.source_ref) {
      if (t.source_type === "cut" && t.source_id) {
        parts.push(<Link key="src" to={`/production/cutting/${t.source_id}`} onClick={(e) => e.stopPropagation()} className="text-primary hover:underline">{t.source_ref}</Link>);
      } else if ((t.source_type === "work_order" || t.source_type === "job_card") && t.source_id) {
        parts.push(<Link key="src" to={`/production/work-orders/${t.source_id}`} onClick={(e) => e.stopPropagation()} className="text-primary hover:underline">{t.source_ref}</Link>);
      } else {
        parts.push(<span key="src">{t.source_ref}</span>);
      }
    }
    if (t.dispatch_ref) {
      if (parts.length) parts.push(<span key="arrow"> → </span>);
      parts.push(<span key="dsp">{t.dispatch_ref}</span>);
    }
    return parts.length ? <>{parts}</> : "—";
  };
  const columns: Column<TagRow>[] = [
    ...(setBasket ? [{
      key: "pick",
      label: "",
      render: (t: TagRow) => (!t.handwritten && t.status !== "cancelled" ? (
        <span onClick={(e) => e.stopPropagation()} className="inline-flex">
          <Checkbox checked={Boolean(basket?.[`t${t.id}`])} onCheckedChange={() => toggleTag(t)} aria-label={`Pick tag ${t.tag_no}`} />
        </span>
      ) : <span className="text-xs text-muted-foreground">—</span>),
    }] : []),
    { key: "tag", label: "Tag", sortKey: "tag", render: (t) => <span className="font-mono font-semibold">{t.tag_no}{t.handwritten && <span className="block font-sans text-xs font-normal text-muted-foreground">hand-written</span>}</span> },
    { key: "what", label: "In the bundle", render: (t) => <span>{qty(t.qty, t.uom)} · {t.label}{t.school_name && <span className="block text-xs text-muted-foreground">{t.school_name}</span>}</span> },
    { key: "where", label: "Location", render: (t) => t.location_name ?? "—" },
    { key: "ref", label: "From / to", render: renderSource },
    { key: "date", label: "Made", sortKey: "date", render: (t) => formatDate(t.created_at) },
    { key: "status", label: "Status", render: (t) => <StatusBadge value={t.status === "open" ? "pending" : t.status} label={t.status === "open" ? "In transit / on shelf" : undefined} /> },

  ];
  const pickShown = () => {
    const entries = list.rows.filter((t) => !t.handwritten && t.status !== "cancelled").map(tagEntry);
    if (!entries.length) { toast.info("No printable tags shown."); return; }
    if (setBasket) {
      setBasket((prev) => ({ ...prev, ...Object.fromEntries(entries.map((e) => [e.key, e])) }));
    } else if (onPrint) {
      onPrint(entries);
    }
  };
  return (
    <div className="space-y-2 pt-3">
      <div>
        <ListTabs ariaLabel="Bundle tag status" value={list.filters.status || "open"} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[
            { value: "open", label: "Open", count: c.open }, { value: "received", label: "Received", count: c.received },
            { value: "opened", label: "Opened", count: c.opened }, { value: "any", label: "All" },
          ]}
          action={can(["labels.print", "stock.transfer", "production.manage"]) && <Button size="sm" onClick={() => setAdd(true)}><Plus className="h-4 w-4" /> New bundle tags</Button>} />
        <ListShell list={list} columns={columns} itemLabel={list.pagination?.total === 1 ? "bundle tag" : "bundle tags"} onRowClick={toggleTag} rowLabel={(r) => r.tag_no} searchPlaceholder="Tag, item, work card or dispatch…"
          mainFilter={<FilterSelect icon={MapPin} value={list.filters.location_id} onChange={(v) => list.setFilter("location_id", v)}
            allLabel="All locations" options={(stockLocations ?? []).map((l) => ({ value: String(l.id), label: l.name }))} />}
          rowActions={(t) => (t.status === "open" || t.status === "received") && can(["stock.receive", "labels.print", "stock.transfer"]) ? <>
            {t.status === "open" && <DropdownMenuItem onSelect={() => void changeStatus(t, "received")}>Received</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => void changeStatus(t, "opened")}>Opened</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void changeStatus(t, "cancelled")}>Cancel</DropdownMenuItem>
          </> : null}
          toolbar={<Button size="sm" variant="outline" className="max-sm:min-w-[10rem]" disabled={!list.rows.length} onClick={pickShown}><CheckCheck className="h-4 w-4" /> Pick shown</Button>} />
      </div>
      {add && <NewTagsDialog onClose={() => setAdd(false)} onDone={() => { setAdd(false); list.reload(); }} />}
    </div>
  );
}

interface TagPrefillLine { variant_id: number; label: string; qty: number }

export function NewTagsDialog({ onClose, onDone, prefill, suppressToast }: { onClose: () => void; onDone: (res?: { message?: string }) => void; prefill?: { variant_id?: number; variant_label?: string; qty?: number; count?: number; lines?: TagPrefillLine[]; school_id?: number | null; location_id?: number | null; source_type?: string; source_ref?: string }; suppressToast?: boolean }) {
  const prefillLines = prefill?.lines ?? [];
  const hasMultiLines = prefillLines.length > 1;
  const [allCutSizes, setAllCutSizes] = useState(hasMultiLines);
  const [bulkRows, setBulkRows] = useState(() => prefillLines.map((l) => ({ variant_id: l.variant_id, label: l.label, checked: true, qty: String(Math.max(1, l.qty)), count: "1" })));
  const [v, setV] = useState<{ id: number; label: string } | null>(prefill?.variant_id && prefill?.variant_label ? { id: prefill.variant_id, label: prefill.variant_label } : null);
  const [n, setN] = useState(prefill?.qty ? String(prefill.qty) : "20");
  const [count, setCount] = useState(prefill?.count ? String(prefill.count) : "1");
  const [school, setSchool] = useState<number | null>(prefill?.school_id ?? null);
  const [loc, setLoc] = useState<number | null>(prefill?.location_id ?? null);
  const [source, setSource] = useState(prefill?.source_ref ?? "");
  const [dispatch, setDispatch] = useState("");
  const [hand, setHand] = useState(false);
  const [tagNo, setTagNo] = useState("");
  const activeBulk = allCutSizes ? bulkRows.filter((r) => r.checked) : [];
  const bulkCount = activeBulk.reduce((s, r) => s + Math.max(1, Number(r.count) || 1), 0);
  const tagCount = allCutSizes ? bulkCount : (hand ? 1 : Math.max(1, Number(count) || 1));
  const invalid = allCutSizes
    ? activeBulk.length === 0 || activeBulk.some((r) => !(Number(r.qty) > 0) || !(Number(r.count) > 0))
    : !v || !(Number(n) > 0) || (hand && !tagNo.trim());
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="New bundle tags" confirmSubmit={{ title: "Make bundle tags?", body: allCutSizes ? `${bulkCount} permanent bundle tag${bulkCount === 1 ? "" : "s"} will be made across ${activeBulk.length} sizes.` : `${tagCount} permanent bundle tag${tagCount === 1 ? "" : "s"} (${n} ${Number(n) === 1 ? "pc" : "pcs"} each) will be made for the selected item.`, confirmLabel: "Make tags" }} submitLabel="Make tags" disabled={invalid}
      description="One tag per bundle of pieces of one size. Printed here, or a number written by hand."
      onSubmit={async ({ idempotencyKey }) => {
        if (allCutSizes) {
          let lastRes: { message?: string } | undefined;
          for (const row of activeBulk) {
            lastRes = await api.post("/bundle-tags", {
              variant_id: row.variant_id, qty: Number(row.qty), count: Math.max(1, Number(row.count) || 1), tag_no: null,
              school_id: school, location_id: loc, source_type: prefill?.source_type ?? null, source_ref: source || null, dispatch_ref: dispatch || null,
            }, { idempotencyKey: `${idempotencyKey}-${row.variant_id}` });
          }
          const res = { message: `${bulkCount} bundle tag${bulkCount === 1 ? "" : "s"} created across ${activeBulk.length} sizes` };
          onDone(res ?? lastRes);
          return suppressToast ? null : res;
        }
        const r = await api.post("/bundle-tags", { variant_id: v?.id, qty: Number(n), count: hand ? 1 : Number(count) || 1, tag_no: hand ? tagNo.trim() : null, school_id: school, location_id: loc,
          source_type: prefill?.source_type ?? null, source_ref: source || null, dispatch_ref: dispatch || null }, { idempotencyKey });
        onDone(r);
        return suppressToast ? null : r;
      }}>
      {hasMultiLines && (
        <SwitchRow label={`All sizes from cut (${bulkRows.length} sizes)`} hint="Turn off to tag a single size only" checked={allCutSizes} onChange={setAllCutSizes} />
      )}
      {allCutSizes ? (
        <div className="space-y-2 rounded-md border p-3">
          <div className="grid grid-cols-[auto_1fr_7rem_6rem] items-center gap-2 text-xs font-medium text-muted-foreground">
            <span />
            <span>Size</span>
            <span>Pieces / bundle</span>
            <span>Bundles</span>
          </div>
          {bulkRows.map((row, idx) => (
            <div key={row.variant_id} className="grid grid-cols-[auto_1fr_7rem_6rem] items-center gap-2">
              <Checkbox
                aria-label={`Include ${row.label}`}
                checked={row.checked}
                onCheckedChange={(checked) => setBulkRows((prev) => prev.map((x, i) => i === idx ? { ...x, checked: Boolean(checked) } : x))}
              />
              <span className="truncate text-sm">{row.label}</span>
              <NumberStepper value={row.qty} onChange={(val) => setBulkRows((prev) => prev.map((x, i) => i === idx ? { ...x, qty: val } : x))} min={1} uom="pc" disabled={!row.checked} />
              <NumberStepper value={row.count} onChange={(val) => setBulkRows((prev) => prev.map((x, i) => i === idx ? { ...x, count: val } : x))} min={1} disabled={!row.checked} />
            </div>
          ))}
        </div>
      ) : (
        <>
          <FieldGroup title="Bundle" cols={2}>
          <Field label="Item and size" required className="sm:col-span-2"><VariantPicker value={v?.id ?? null} selectedLabel={v?.label} schoolId={school} onChange={(x) => setV(x ? { id: x.id, label: x.label } : null)} /></Field>
            <Field label="Pieces in each bundle" required><NumberStepper value={n} onChange={setN} min={1} uom="pc" /></Field>
            <Field label="Bundles"><NumberStepper value={hand ? "1" : count} onChange={setCount} min={1} disabled={hand} /></Field>
          </FieldGroup>
        </>
      )}
      <FieldGroup title="Where it is and where it goes" cols={2}>
        <Field label="Location"><LocationSelect value={loc} onChange={setLoc} types={["warehouse", "shop", "stall", "unit"]} mine placeholder="Any location" /></Field>
        <Field label="For school"><SchoolSelect value={school} onChange={(id) => { setSchool(id); if (!allCutSizes) setV(null); }} /></Field>
        <Field label="From (work card / cut / receipt)"><Input className="max-w-xs" value={source} onChange={(e) => setSource(e.target.value)} placeholder="WO-00012" /></Field>
        <Field label="Dispatch / transfer"><Input className="max-w-xs" value={dispatch} onChange={(e) => setDispatch(e.target.value)} placeholder="TR-00031" /></Field>
      </FieldGroup>
      {!allCutSizes && (
        <>
          <SwitchRow label="A number written by hand" hint="For a bundle tied without a printer" checked={hand} onChange={setHand} />
          {hand && <Field label="The number on the tag" required><CodeInput value={tagNo} onChange={setTagNo} extra="-_" placeholder="GP-30-07" /></Field>}
        </>
      )}
    </FormDialog>
  );
}

interface CodeRow { id: number; variant_id: number; label: string; barcode: string; kind: string; supplier_name: string | null; pack_qty: number }

/** A variant's other barcodes: the supplier's, or a pack's (a box of 3 sold as a box). A scan of either finds it. */
export function SupplierCodesTab() {
  const { can } = useAuth();
  const list = useServerList<CodeRow>(listFetcher("/variant-barcodes"), { defaultSort: "id", defaultDir: "desc", defaultPerPage: 25 });
  const [add, setAdd] = useState(false);
  const remove = async (c: CodeRow) => {
    if (!(await confirmAction({ title: "Remove supplier barcode?", body: `Remove ${c.barcode} from ${c.label}?`, confirmLabel: "Remove", destructive: true }))) return;
    try { await api.delete(`/variant-barcodes/${c.id}`); list.reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const columns: Column<CodeRow>[] = [
    { key: "barcode", label: "Barcode", sortKey: "barcode", render: (c) => <span className="font-mono">{c.barcode}</span> },
    { key: "item", label: "Item", sortKey: "item", render: (c) => c.label },
    { key: "whose", label: "Whose", render: (c) => (c.kind === "own" ? "Ours" : c.supplier_name ?? "Supplier") },
    { key: "pack", label: "One scan is", sortKey: "pack_qty", align: "right", render: (c) => (c.pack_qty > 1 ? `${c.pack_qty} units (a pack)` : "1 unit") },
    { key: "act", label: "", render: (c) => (can(["masters.manage", "labels.print"]) ? <Button size="icon" variant="destructiveOutline" className="h-7 w-7" aria-label="Remove" onClick={() => void remove(c)}><Trash2 className="h-4 w-4" /></Button> : null) },
  ];
  return (
    <div className="space-y-2 pt-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">The supplier's own barcode on a bought item finds our variant at the counter, at receipt and in stock counts.</p>
        {can(["masters.manage", "labels.print"]) && <Button size="sm" onClick={() => setAdd(true)}><Plus className="h-4 w-4" /> Add a barcode</Button>}
      </div>
      <ListShell list={list} columns={columns} itemLabel={list.pagination?.total === 1 ? "supplier barcode" : "supplier barcodes"} searchPlaceholder="Search barcode, item, SKU or supplier…" empty="No supplier barcodes yet" />
      {add && <NewCodeDialog onClose={() => setAdd(false)} onDone={() => { setAdd(false); list.reload(); }} />}
    </div>
  );
}

function NewCodeDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState<{ id: number; label: string } | null>(null);
  const [code, setCode] = useState("");
  const [sup, setSup] = useState<{ id: number; name: string } | null>(null);
  const [pack, setPack] = useState("1");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Add a barcode to an item" size="sm" submitLabel="Add barcode" disabled={!v || !code.trim()}
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post("/variant-barcodes", { variant_id: v?.id, barcode: code.trim(), kind: "supplier", supplier_id: sup?.id ?? null, pack_qty: Number(pack) || 1 }, { idempotencyKey }); onDone(); return r; }}>
      <Field label="Item and size" required><VariantPicker value={v?.id ?? null} selectedLabel={v?.label} onChange={(x) => setV(x ? { id: x.id, label: x.label } : null)} /></Field>
      <Field label="Barcode" required hint="Scan it from the supplier's label"><Input autoFocus value={code} onChange={(e) => setCode(e.target.value)} className="max-w-xs font-mono" /></Field>
      <Field label="Supplier"><PartyPicker role="supplier" value={sup?.id} selectedLabel={sup?.name} onChange={(p) => setSup(p ? { id: p.id, name: p.name } : null)} /></Field>
      <Field label="One scan stands for" hint="More than 1 for a pack sold as a pack"><NumberStepper value={pack} onChange={setPack} min={1} uom="pc" /></Field>
    </FormDialog>
  );
}
