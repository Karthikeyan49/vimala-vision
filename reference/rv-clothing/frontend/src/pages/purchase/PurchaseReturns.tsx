import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Ban, Banknote, FilePlus2, Pencil, Plus, Printer, Truck, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { FormSummary } from "@/components/erp/FormSections";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LineEditor } from "@/components/erp/LineEditor";
import { PartyPicker, VariantPicker, LocationSelect, pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, CodeInput, DateInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { RecordCombobox } from "@/components/RecordCombobox";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { lineQuantity, purchaseSteps, SupplierFilter } from "./shared";
import { AttachmentsPanel } from "./AttachmentsPanel";

const REASONS = [{ value: "defect", label: "Defect" }, { value: "wrong_item", label: "Wrong item" }, { value: "excess", label: "Excess supplied" }, { value: "quality", label: "Quality" }, { value: "other", label: "Other" }] as const;
const DN_REASON: Record<string, string> = { purchase_return: "Goods returned", rate_difference: "Rate difference", shortage: "Shortage", quality_claim: "Quality claim", other: "Other" };
const METHODS = [{ value: "bank", label: "Bank" }, { value: "upi", label: "UPI" }, { value: "cash", label: "Cash" }, { value: "cheque", label: "Cheque" }] as const;

interface RetRow { id: number; return_no: string; return_date: string; supplier_name: string; grn_no: string | null; reason: string; settlement: "credit" | "replacement"; status: string; line_count: number; uoms?: string | null; total_qty?: number; replaced_qty?: number; value: number; dn_no: string | null; dn_total: number | null; dn_adjusted: number | null; transporter: string | null }
interface RetLine { id: number; label: string; uom: string; lot_no: string; qty: number; replaced_qty: number; outstanding: number; rate: number; tax_rate: number; from_bucket: string; taxable: number; tax_amount: number; total: number; hsn_code: string | null }
interface Ret {
  id: number; return_no: string; supplier_id: number; supplier_name: string; grn_id: number | null; grn_no: string | null; location_name: string; return_date: string; reason: string; settlement: "credit" | "replacement"; status: string; transporter: string | null; lr_no: string | null; vehicle_no: string | null; ewb_no: string | null;
  notes: string | null; cancel_reason: string | null; lines: RetLine[]; taxable: number; tax_amount: number; total: number; place_of_supply_label: string; gst: { cgst: number; sgst: number; igst: number }; warnings: string[];
  debit_note: { id: number; dn_no: string; total: number; adjusted: number; status: string } | null;
  replacement_grns: { id: number; grn_no: string; receipt_date: string; status: string; location_name: string; replaced_qty: number }[];
  money_summary: { total: number; refunded: number; adjusted: number; pending: number } | null;
}
interface DnRow { id: number; dn_no: string; dn_date: string; supplier_name: string; reason: string; total: number; adjusted: number; status: string; supplier_bill_no: string | null; return_no: string | null }
interface Dn {
  id: number; dn_no: string; dn_date: string; supplier_id: number; supplier_name: string; supplier_gstin: string | null; reason: string; status: string; taxable: number; tax_amount: number; total: number; adjusted: number; remaining: number;
  supplier_bill_no: string | null; supplier_bill_date: string | null; place_of_supply_label: string; gst: { cgst: number; sgst: number; igst: number }; remarks: string | null; return_no: string | null; purchase_return_id: number | null; cancel_reason: string | null;
  lines: { id: number; description: string; hsn_code: string | null; qty: number | null; rate: number | null; tax_rate: number; taxable: number; tax_amount: number }[];
  adjustments: { id: number; amount: number; status?: string; created_at: string; reversed_on?: string | null; bill_id: number; bill_no: string }[];
  refunds: { id: number; refund_date: string; amount: number; method: string; reference: string | null; account_name: string | null; status?: string; reversed_on?: string | null; reverse_reason?: string | null }[];
}

const TABS = [
  ["draft", "Draft", "draft"],
  ["awaiting_replacement", "Awaiting replacement", "awaiting_replacement"],
  ["awaiting_money", "Awaiting money", "awaiting_money"],
  ["settled", "Settled", "settled"],
  ["", "All", "all"],
  ["debit_notes", "Debit notes", "debit_notes"],
];

/** PU-05 Purchase Returns & Debit Notes - goods back to a vendor, and what lowers the bill. */
export default function PurchaseReturns() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "";
  const { can } = useAuth();
  const [counts, setCounts] = useState<Record<string, number>>({});
  const navigate = useNavigate();
  useOpenRedirect((id) => (tab === "debit_notes" ? `/purchase/returns/debit-notes/${id}` : `/purchase/returns/${id}`));
  const setTab = (v: string) => { const n = new URLSearchParams(params); if (v) n.set("tab", v); else n.delete("tab"); n.delete("page"); n.delete("q"); setParams(n); };
  // Older links (?new=1&grn_id=… / &supplier_id=…) open the New return page with the context filled in.
  useEffect(() => {
    if (params.get("new") !== "1") return;
    const n = new URLSearchParams();
    if (params.get("grn_id")) n.set("grn_id", params.get("grn_id")!);
    if (params.get("supplier_id")) n.set("supplier_id", params.get("supplier_id")!);
    navigate(`/purchase/returns/new${n.toString() ? `?${n}` : ""}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.get("new")]);
  const saveCounts = useCallback((next: Record<string, number>) => setCounts((prev) => ({ ...prev, ...next })), []);
  const tabs = TABS.map(([v, l, k]) => ({ value: v, label: l, count: counts[k] }));
  const strip = <ListTabs ariaLabel="Returns and debit notes" value={tab} onValueChange={setTab} tabs={tabs} />;
  const canReturn = can(["purchase.receive", "purchase.manage"]);
  return (
    <Screen code="PU-05" title="Purchase Returns" description="Send goods back to the supplier and raise debit notes against their bills."
      actions={<>
        {can("purchase.manage") && <Button variant={tab === "debit_notes" ? "default" : "outline"} onClick={() => navigate("/purchase/returns/debit-notes/new")}><FilePlus2 className="h-4 w-4" /> New debit note</Button>}
        {canReturn && <Button variant={tab === "debit_notes" ? "outline" : "default"} onClick={() => navigate("/purchase/returns/new")}><Plus className="h-4 w-4" /> New return</Button>}
      </>}>
      {tab === "debit_notes"
        ? <DebitNotes strip={strip} onCounts={saveCounts} />
        : <Returns key={tab} strip={strip} tab={tab} onCounts={saveCounts} />}
    </Screen>
  );
}

function Returns({ strip, tab, onCounts }: { strip: React.ReactNode; tab: string; onCounts: (c: Record<string, number>) => void }) {
  const fetcher = useMemo(() => (p: Record<string, string>) => listFetcher<RetRow, CountsSummary & { counts: Record<string, number> }>("/purchase-returns")({ ...p, tab: tab || "any" }), [tab]);
  const list = useServerList<RetRow, CountsSummary>(fetcher, { defaultSort: "date", defaultDir: "desc", filterKeys: ["tab", "supplier_id"], tabKeys: ["tab"] });
  const { can } = useAuth();
  const navigate = useNavigate();
  const counts = list.summary?.counts;
  useEffect(() => { if (counts) onCounts(counts as Record<string, number>); }, [counts, onCounts]);
  const columns: Column<RetRow>[] = [
    { key: "no", label: "Return", sortKey: "return_no", render: (r) => <div data-list-cell=""><p><strong>{r.return_no}</strong><small>{r.grn_no ? `From ${r.grn_no}` : "From stock"}</small><small>{REASONS.find((x) => x.value === r.reason)?.label ?? r.reason} · {r.settlement === "replacement" ? "Replacement" : "Debit note"}</small></p></div> },
    { key: "supplier", label: "Supplier", sortKey: "supplier", render: (r) => r.supplier_name },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.return_date) },
    { key: "lines", minor: true, label: "Items", align: "right", render: (r) => r.line_count },
    { key: "value", label: "Value (with GST)", sortKey: "value", align: "right", render: (r) => inr(r.value) },
    { key: "dn", label: "Settlement progress", render: (r) => (r.dn_no ? <span>{r.dn_no}<span className="block text-[11px] text-muted-foreground">{inr(r.dn_adjusted ?? 0)} of {inr(r.dn_total ?? 0)} adjusted</span></span> : r.settlement === "replacement" ? <span className="text-xs text-muted-foreground">{r.replaced_qty ?? 0} of {r.total_qty ?? 0} replaced</span> : "-") },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StatusBadge value={r.status} label={r.status === "dispatched" ? "Sent to supplier" : undefined} /> },
  ];
  return (
    <div>{strip}<ListShell list={list} columns={columns} searchPlaceholder="Search return, supplier, GRN, debit note or LR no…" rowHref={(r) => `/purchase/returns/${r.id}`} itemLabel="returns"
      rowLabel={(r) => r.return_no} rowActions={(r) => <>
        {r.status === "draft" && can(["purchase.receive", "purchase.manage"]) && <DropdownMenuItem onSelect={() => navigate(`/purchase/returns/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => openPrintPreview(`/print/purchase-returns/${r.id}`, r.return_no)}><Printer className="h-4 w-4" /> Print challan</DropdownMenuItem>
      </>} mainFilter={<SupplierFilter value={list.filters.supplier_id} onChange={(v) => list.setFilter("supplier_id", v)} />} /></div>
  );
}

function DebitNotes({ strip, onCounts }: { strip: React.ReactNode; onCounts: (c: Record<string, number>) => void }) {
  const list = useServerList<DnRow, CountsSummary>(listFetcher("/debit-notes"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "supplier_id"], tabKeys: ["status"] });
  const c = (list.summary?.counts ?? {}) as Record<string, number>;
  const all = list.summary?.counts?.all;
  useEffect(() => { if (all !== undefined) onCounts({ debit_notes: all }); }, [all, onCounts]);
  const columns: Column<DnRow>[] = [
    { key: "no", label: "Debit note", sortKey: "dn_no", render: (r) => <div data-list-cell=""><p><strong>{r.dn_no}</strong><small>{DN_REASON[r.reason] ?? r.reason}{r.return_no ? ` · ${r.return_no}` : ""}</small></p></div> },
    { key: "supplier", label: "Supplier", sortKey: "supplier", render: (r) => r.supplier_name },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.dn_date) },
    { key: "bill", label: "Against bill", render: (r) => r.supplier_bill_no ?? "-" },
    { key: "total", label: "Amount", sortKey: "total", align: "right", render: (r) => inr(r.total) },
    { key: "left", label: "To adjust", align: "right", render: (r) => (r.status === "cancelled" ? "-" : inr(Math.max(0, r.total - r.adjusted))) },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return (
    <div>
      {strip}
      <ListTabs ariaLabel="Debit note status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
        tabs={[{ value: "", label: "All", count: c.all }, { value: "open", label: "Open", count: c.open }, { value: "adjusted", label: "Adjusted", count: c.adjusted }, { value: "cancelled", label: "Cancelled", count: c.cancelled }]} />
      <ListShell list={list} columns={columns} searchPlaceholder="Debit note, supplier, bill or return…" rowHref={(r) => `/purchase/returns/debit-notes/${r.id}`} itemLabel="debit notes"
        rowLabel={(r) => r.dn_no} rowActions={(r) => <DropdownMenuItem onSelect={() => openPrintPreview(`/print/debit-notes/${r.id}`, r.dn_no)}><Printer className="h-4 w-4" /> Print</DropdownMenuItem>}
        mainFilter={<SupplierFilter value={list.filters.supplier_id} onChange={(v) => list.setFilter("supplier_id", v)} />} />
    </div>
  );
}

// ── Return drawer ─────────────────────────────────────────────────────────────

export function ReturnDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged?: () => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { data: r, loading, error, reload } = useRecord<Ret>("/purchase-returns", id);
  const [cancel, setCancel] = useState(false);
  const [convertDn, setConvertDn] = useState(false);
  const refresh = () => { void reload(); onChanged?.(); };
  const manage = can(["purchase.receive", "purchase.manage"]);
  const dispatch = async () => {
    const isRep = r!.settlement === "replacement";
    if (!(await confirmAction({ title: `Send ${r!.return_no} to ${r!.supplier_name}?`, body: isRep ? "The stock goes out and the PO is reopened for the replacement." : "The stock goes out and a debit note is raised.", confirmLabel: "Send return" }))) return;
    try { const x = await api.post(`/purchase-returns/${r!.id}/dispatch`, {}, { idempotencyKey: newIdempotencyKey() }); toast.success(x.message ?? "Dispatched"); refresh(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const showRepCols = !!r && (r.settlement === "replacement" || r.lines.some((l) => l.replaced_qty > 0));
  const sendLabel = r?.settlement === "replacement" ? "Send for replacement" : "Send and raise debit note";
  const next = r?.status === "draft"
    ? { title: sendLabel, action: manage && <Button size="sm" onClick={dispatch}><Truck className="h-4 w-4" /> {sendLabel}</Button> }
    : r?.status === "awaiting_replacement" ? { title: "Waiting for replacement goods" }
    : r?.debit_note && (r.money_summary?.pending ?? 0) > 0
      ? { title: "Settle the debit note", action: <Button size="sm" asChild><Link to={`/purchase/returns/debit-notes/${r.debit_note.id}`}>Open debit note</Link></Button> }
      : null;
  return (
    <RecordDrawer next={next && <NextStepBanner step={{ title: next.title, detail: "", action: null }} action={next.action} />}
      figures={r ? [
        { label: r.status === "draft" ? "To return" : "Returned", value: lineQuantity(r.lines, (l) => l.qty) },
        { label: "Value with GST", value: inr(r.total) },
        { label: r.settlement === "replacement" ? "Replaced" : "Refunded", value: r.settlement === "replacement" ? lineQuantity(r.lines, (l) => l.replaced_qty) : inr(r.money_summary?.refunded ?? 0) },
        { label: r.settlement === "replacement" ? "Still due" : "Credit left", value: r.settlement === "replacement" ? lineQuantity(r.lines, (l) => l.outstanding) : inr(r.money_summary?.pending ?? 0) },
      ] : undefined} open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide title={r?.return_no ?? "Purchase return"} badge={r && <StatusBadge value={r.status} label={r.status === "dispatched" ? "Sent to supplier" : undefined} />}
      subtitle={r && `${r.supplier_name} · from ${r.location_name}${r.grn_no ? ` · ${r.grn_no}` : ""}`}
      actions={r && <>
        {manage && <Button size="sm" variant="outline" disabled={r.status !== "draft"} title={r.status !== "draft" ? "Dispatched returns cannot be edited or cancelled; adjust or reverse settlements on the debit note." : undefined} onClick={() => navigate(`/purchase/returns/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
        {r.status === "awaiting_replacement" && r.settlement === "replacement" && can("purchase.manage") && <Button size="sm" variant="outline" onClick={() => setConvertDn(true)}><FilePlus2 className="h-4 w-4" /> Convert rest to debit note</Button>}
        {r.status === "draft" && manage && <Button size="sm" variant="destructiveOutline" onClick={() => setCancel(true)}><Ban className="h-4 w-4" /> Cancel</Button>}
        <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/purchase-returns/${r.id}`, r.return_no)}><Printer className="h-4 w-4" /> Return challan</Button>
        {r.debit_note && <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/debit-notes/${r.debit_note!.id}`, r.debit_note!.dn_no)}><Printer className="h-4 w-4" /> Debit note</Button>}
      </>}>
      {r && <>
        {r.warnings.map((w) => <p key={w} className="flex items-start gap-2 rounded border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{w}</p>)}
        {r.cancel_reason && <p className="rounded bg-muted px-3 py-2 text-sm">Cancelled: {r.cancel_reason}</p>}
        <Pipeline label="Return progress" steps={purchaseSteps(["Draft", "Sent to supplier", "Settled"], ["draft", "cancelled"].includes(r.status) ? 0 : r.status === "settled" || (r.debit_note && r.money_summary?.pending === 0) || (r.settlement === "replacement" && r.lines.every((l) => l.outstanding <= 0)) ? 3 : 1, r.status === "cancelled")} />
        <Facts cols={4} items={[["Date", formatDate(r.return_date)], ["Location", r.location_name], ["Receipt", r.grn_id && r.grn_no ? <Link className="text-primary hover:underline" to={`/purchase/receipts/${r.grn_id}`}>{r.grn_no}</Link> : null], ["What we want", r.settlement === "replacement" ? "Replace the goods" : "Money back / debit note"], ["Reason", REASONS.find((x) => x.value === r.reason)?.label], ["Transporter", r.transporter], ["LR no.", r.lr_no], ["Vehicle", r.vehicle_no], ["E-way bill", r.ewb_no], ["Place of supply", r.place_of_supply_label],
          ["Debit note", r.debit_note ? <Link key="d" className="text-primary hover:underline" to={`/purchase/returns/debit-notes/${r.debit_note.id}`}>{r.debit_note.dn_no} · {inr(r.debit_note.adjusted)} of {inr(r.debit_note.total)} adjusted</Link> : (r.settlement === "replacement" ? "None (replacement return)" : "Raised when it is sent")]]} />
        <DrawerSection title="Items going back">
          <MiniTable rows={r.lines} columns={[
            { label: "Item", render: (l) => <span>{l.label}{l.lot_no && <span className="block text-[11px] text-muted-foreground">lot {l.lot_no}</span>}</span> },
            { label: "From", render: (l) => (l.from_bucket === "rejected" ? "Rejected stock" : l.from_bucket === "preparation" ? "Preparation (unlabelled)" : "Usable stock") },
            { label: "Returned", align: "right", render: (l) => qty(l.qty, l.uom) },
            ...(showRepCols ? [
              { label: "Replaced", align: "right" as const, render: (l: RetLine) => qty(l.replaced_qty, l.uom) },
              { label: "Outstanding", align: "right" as const, render: (l: RetLine) => <span className={l.outstanding > 0 ? "font-medium text-warning" : "text-success"}>{qty(l.outstanding, l.uom)}</span> },
            ] : []),
            { label: "Rate", align: "right", render: (l) => inr(l.rate) }, { label: "GST", align: "right", render: (l) => `${l.tax_rate}%` }, { label: "Total", align: "right", render: (l) => inr(l.total) }]} />
          <div className="ml-auto w-64 space-y-0.5 text-right text-sm">
            <p>Before GST {inr(r.taxable)}</p>
            {r.gst.igst > 0 ? <p>IGST {inr(r.gst.igst)}</p> : <><p>CGST {inr(r.gst.cgst)}</p><p>SGST {inr(r.gst.sgst)}</p></>}
            <p className="text-base font-semibold">Total {inr(r.total)}</p>
          </div>
        </DrawerSection>
        {(r.settlement === "replacement" || r.replacement_grns.length > 0) && (
          <DrawerSection title="Replacement receipts">
            <MiniTable rows={r.replacement_grns} empty="No replacement goods received yet. Receive against the reopened PO." columns={[
              { label: "GRN", render: (g) => <Link className="font-medium text-primary hover:underline" to={`/purchase/receipts/${g.id}`}>{g.grn_no}</Link> },
              { label: "Date", render: (g) => formatDate(g.receipt_date) },
              { label: "Location", render: (g) => g.location_name },
              { label: "Qty replaced", align: "right", render: (g) => g.replaced_qty },
              { label: "Status", render: (g) => <StatusBadge value={g.status} /> },
            ]} />
          </DrawerSection>
        )}
        {r.money_summary && (
          <DrawerSection title="Money back (debit note)">
            <Facts cols={4} items={[
              ["Debit note total", inr(r.money_summary.total)],
              ["Refunded", inr(r.money_summary.refunded)],
              ["Adjusted on bills", inr(r.money_summary.adjusted)],
              ["Pending", inr(r.money_summary.pending)],
            ]} />
          </DrawerSection>
        )}
        {r.notes && <DrawerSection title="Notes"><p className="whitespace-pre-line text-sm">{r.notes}</p></DrawerSection>}
        <DrawerSection title="Files">
          <AttachmentsPanel entityType="purchase_return" entityId={r.id} compact />
        </DrawerSection>
      </>}
      {cancel && r && <ReasonDialog title={`Cancel ${r.return_no}`} submit="Cancel return" onClose={() => setCancel(false)} onSubmit={async (reason) => { const x = await api.post(`/purchase-returns/${r.id}/cancel`, { reason }); refresh(); return x; }} />}
      {convertDn && r && <ReasonDialog title={`Convert ${r.return_no} to debit note`} submit="Create debit note" destructive={false}
        description="Raise a GST debit note for the quantity not yet replaced and close the open replacement balance on the PO."
        onClose={() => setConvertDn(false)}
        onSubmit={async (reason, key) => { const x = await api.post(`/purchase-returns/${r.id}/convert-to-debit-note`, { reason }, { idempotencyKey: key }); refresh(); return x; }} />}
    </RecordDrawer>
  );
}

// ── New return ────────────────────────────────────────────────────────────────

interface Cand { key: string; on: boolean; grn_line_id?: number; variant_id: number; label: string; uom: string; lot_no: string; rate: string; tax_rate: string; from: "rejected" | "accepted" | "preparation"; max: number; qty: string }
type DraftReturnLine = Pick<RetLine, "label" | "uom" | "lot_no" | "qty" | "rate" | "tax_rate"> & {
  grn_line_id: number | null;
  variant_id: number;
  from_bucket: Cand["from"];
};

/** PU-05 purchase return form — on its own page (PurchaseReturnFormPage). */
export function ReturnForm({ init, onClose, onDone }: { init: Record<string, any>; onClose: () => void; onDone: (id?: number) => void }) {
  const [mode, setMode] = useState<"grn" | "vendor">(init.mode ?? "grn");
  const [grnId, setGrnId] = useState<number | null>(init.grn_id ?? null);
  const [supplier, setSupplier] = useState<{ id: number; name: string } | null>(init.supplier_id ? { id: init.supplier_id, name: init.supplier_name ?? "" } : null);
  const [loc, setLoc] = useState<number | null>(init.location_id ?? null);
  const [settlement, setSettlement] = useState<"credit" | "replacement">(init.settlement ?? "credit");
  const [rows, setRows] = useState<Cand[]>([]);
  const [head, setHead] = useState({ reason: init.reason ?? "defect", return_date: init.return_date ?? todayIso(), transporter: init.transporter ?? "", lr_no: init.lr_no ?? "", vehicle_no: init.vehicle_no ?? "", ewb_no: init.ewb_no ?? "", notes: init.notes ?? "" });
  useEffect(() => {
    if (mode !== "grn" || !grnId) setSettlement("credit");
  }, [mode, grnId]);
  const [dispatch, setDispatch] = useState(!init.id);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const grns = useAsyncOptions<{ id: number; grn_no: string; supplier_name: string; receipt_date: string; status: string }>(
    (search, page) => pickerPage("/goods-receipts", { exclude_cancelled: 1, search }, page), [],
  );
  const [pickedGrn, setPickedGrn] = useState<import("@/components/RecordCombobox").ComboOption | null>(init.grn_id ? { value: String(init.grn_id), label: init.grn_no ?? `Receipt #${init.grn_id}` } : null);
  const grnOptions = grns.rows.map((g) => ({ value: String(g.id), label: g.grn_no, hint: g.supplier_name, meta: formatDate(g.receipt_date) }));

  useEffect(() => {
    setRows([]);
    let live = true;
    const restore = (out: Cand[]) => {
      if (!live) return;
      const sameSource = init.id && grnId === (init.grn_id ?? null) && (mode === "grn" || (supplier?.id === init.supplier_id && loc === init.location_id));
      const savedLines: DraftReturnLine[] = sameSource ? init.lines ?? [] : [];
      for (const saved of savedLines) {
        const index = out.findIndex((row) => row.from === saved.from_bucket && (row.grn_line_id
          ? saved.grn_line_id === row.grn_line_id
          : saved.variant_id === row.variant_id && (saved.lot_no ?? "") === (row.lot_no ?? "")));
        const values = { on: true, qty: String(saved.qty), rate: String(saved.rate), tax_rate: String(saved.tax_rate) };
        // Receipt candidates exclude quantities already reserved by this draft.
        const reserved = mode === "grn" ? Number(saved.qty) : 0;
        if (index >= 0) {
          const candidate = out[index];
          out[index] = { ...candidate, ...values, max: candidate.max + reserved };
        } else {
          // Nothing of it is left to choose any more: the draft's own line still has to be seen, to change or untick it.
          out.push({
            ...values, key: `${saved.grn_line_id ?? `${saved.variant_id}|${saved.lot_no ?? ""}`}-${saved.from_bucket}`, grn_line_id: mode === "grn" ? saved.grn_line_id : undefined,
            variant_id: saved.variant_id, label: saved.label, uom: saved.uom, lot_no: saved.lot_no ?? "",
            from: saved.from_bucket, max: reserved,
          });
        }
      }
      setRows(init.id || mode !== "grn" ? out : out.map((row) => ({ ...row, on: row.from === "rejected" })));
    };
    if (mode === "grn" && grnId) {
      api.get<{ grn: { grn_no?: string }; lines: { grn_line_id: number; variant_id: number; label: string; uom: string; lot_no: string; rate: number; tax_rate: number; rejected_left: number; accepted_left: number; preparation_left?: number; usable_left?: number }[] }>("/purchase-returns/candidates", { grn_id: grnId })
        .then((res) => {
          const receiptNo = res.data.grn.grn_no;
          if (live && receiptNo) {
            setPickedGrn((previous) => ({ ...previous, value: String(grnId), label: receiptNo }));
          }
          const out: Cand[] = [];
          for (const l of res.data.lines) {
            if (l.rejected_left > 0) out.push({ key: `${l.grn_line_id}r`, on: false, grn_line_id: l.grn_line_id, variant_id: l.variant_id, label: l.label, uom: l.uom, lot_no: l.lot_no, rate: String(l.rate), tax_rate: String(l.tax_rate), from: "rejected", max: l.rejected_left, qty: String(l.rejected_left) });
            const prepLeft = l.preparation_left ?? 0;
            const usableLeft = l.usable_left ?? Math.max(0, +(l.accepted_left - prepLeft).toFixed(3));
            if (prepLeft > 0) out.push({ key: `${l.grn_line_id}p`, on: false, grn_line_id: l.grn_line_id, variant_id: l.variant_id, label: l.label, uom: l.uom, lot_no: l.lot_no, rate: String(l.rate), tax_rate: String(l.tax_rate), from: "preparation", max: prepLeft, qty: "" });
            if (usableLeft > 0) out.push({ key: `${l.grn_line_id}a`, on: false, grn_line_id: l.grn_line_id, variant_id: l.variant_id, label: l.label, uom: l.uom, lot_no: l.lot_no, rate: String(l.rate), tax_rate: String(l.tax_rate), from: "accepted", max: usableLeft, qty: "" });
          }
          // The rejected stock held is what is usually sent back: tick it.
          restore(out);
        }).catch((e) => toast.error(errorMessage(e)));
    } else if (mode === "vendor" && supplier && loc) {
      api.get<{ lines: { variant_id: number; lot_no: string; label: string; uom: string; on_hand: number; quarantine: number; preparation?: number; rate: number | null; tax_rate: number }[] }>("/purchase-returns/candidates", { supplier_id: supplier.id, location_id: loc })
        .then((res) => {
          const out: Cand[] = [];
          for (const l of res.data.lines) {
            if (l.quarantine > 0) out.push({ key: `${l.variant_id}|${l.lot_no}|r`, on: false, variant_id: l.variant_id, label: l.label, uom: l.uom, lot_no: l.lot_no, rate: l.rate !== null ? String(l.rate) : "", tax_rate: String(l.tax_rate), from: "rejected", max: l.quarantine, qty: "" });
            if (l.on_hand > 0) out.push({ key: `${l.variant_id}|${l.lot_no}|a`, on: false, variant_id: l.variant_id, label: l.label, uom: l.uom, lot_no: l.lot_no, rate: l.rate !== null ? String(l.rate) : "", tax_rate: String(l.tax_rate), from: "accepted", max: l.on_hand, qty: "" });
            if ((l.preparation ?? 0) > 0) out.push({ key: `${l.variant_id}|${l.lot_no}|p`, on: false, variant_id: l.variant_id, label: l.label, uom: l.uom, lot_no: l.lot_no, rate: l.rate !== null ? String(l.rate) : "", tax_rate: String(l.tax_rate), from: "preparation", max: l.preparation!, qty: "" });
          }
          restore(out);
        }).catch((e) => toast.error(errorMessage(e)));
    }
    return () => { live = false; };
    // The initial record is stable for the lifetime of this form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, grnId, supplier?.id, loc]);

  const chosen = rows.filter((x) => x.on && Number(x.qty) > 0);
  const total = chosen.reduce((s, x) => s + Number(x.qty) * Number(x.rate || 0) * (1 + Number(x.tax_rate || 0) / 100), 0);
  const patch = (x: Cand, p: Partial<Cand>) => setRows(rows.map((y) => (y === x ? { ...y, ...p } : y)));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={init.id ? `Edit ${init.return_no}` : "New purchase return"} confirmSubmit={() => (dispatch) ? { title: (dispatch ? (settlement === "replacement" ? "Send for replacement" : "Send and raise debit note") : "Save draft") + "?", body: `${chosen.length} return lines totalling ${inr(total)} will leave stock for ${supplier?.name || "the receipt supplier"}.`, confirmLabel: dispatch ? (settlement === "replacement" ? "Send for replacement" : "Send and raise debit note") : "Save draft" } : null} size="2xl"
      submitLabel={init.id ? "Save changes" : dispatch ? (settlement === "replacement" ? "Send for replacement" : "Send and raise debit note") : "Save draft"}
      summary={<FormSummary rows={[
        { label: "Items to return", value: chosen.length },
        { label: "Value with GST", value: inr(total), strong: true },
      ]} />} onFieldErrors={setErrors} disabled={!chosen.length}
      onSubmit={async ({ idempotencyKey }) => {
        const lines = chosen.map((x) => ({ grn_line_id: x.grn_line_id, variant_id: x.grn_line_id ? undefined : x.variant_id, lot_no: x.lot_no, qty: x.qty, from_bucket: x.from, rate: x.rate || undefined, tax_rate: x.tax_rate || undefined }));
        const body = { ...(mode === "grn" ? { grn_id: grnId } : { supplier_id: supplier!.id, location_id: loc }), settlement, ...head, transporter: head.transporter || null, lr_no: head.lr_no || null, vehicle_no: head.vehicle_no || null, ewb_no: head.ewb_no || null, notes: head.notes || null, dispatch: init.id ? false : dispatch, lines, version: init.version };
        const r = init.id ? await api.put<{ id: number }>(`/purchase-returns/${init.id}`, body, { idempotencyKey }) : await api.post<{ id: number }>("/purchase-returns", body, { idempotencyKey });
        onDone(r.data?.id);
        return r;
      }}>
      <FieldGroup title="Return details" cols={1}>
      <SegmentedControl value={mode} onChange={(m) => { setMode(m); setErrors({}); }} options={[{ value: "grn", label: "From a goods receipt" }, { value: "vendor", label: "By supplier, from stock" }]} />
      {mode === "grn" ? (
        <Field label="Goods receipt" required error={errors.grn_id}><RecordCombobox value={grnId ? String(grnId) : ""} onChange={(v) => { setGrnId(v ? Number(v) : null); setPickedGrn(grnOptions.find((o) => o.value === v) ?? null); }} options={grnOptions}
          selectedOption={pickedGrn} onSearch={grns.search} loading={grns.loading} onLoadMore={grns.loadMore} hasMore={grns.hasMore} total={grns.total} placeholder="Choose the receipt the goods came in on…" /></Field>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Supplier" required error={errors.supplier_id}><PartyPicker role="supplier" value={supplier?.id} selectedLabel={supplier?.name || undefined} onChange={(p) => setSupplier(p ? { id: p.id, name: p.name } : null)} /></Field>
          <Field label="Send from" required error={errors.location_id}><LocationSelect value={loc} onChange={setLoc} types={["warehouse", "shop", "school", "stall"]} mine /></Field>
        </div>
      )}
      <Field label="What we want from the supplier" error={errors.settlement}
        hint={mode !== "grn" || !grnId ? "Replacement returns require a goods receipt so the replacement can arrive on the same PO." : undefined}>
        <ChoiceChips value={settlement} onChange={(v) => setSettlement(v as "credit" | "replacement")} options={[
          { value: "credit", label: "Money back / adjust bill (debit note)" },
          { value: "replacement", label: "Replace the goods", disabled: mode !== "grn" || !grnId, hint: mode !== "grn" || !grnId ? "Pick a goods receipt first" : "Reopens the PO without a debit note" },
        ]} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Reason" required error={errors.reason}><ChoiceChips value={head.reason} onChange={(v) => setHead({ ...head, reason: String(v) })} options={REASONS.map((x) => ({ value: x.value, label: x.label }))} /></Field>
        <Field label="Return date" error={errors.return_date}><DateInput value={head.return_date} onChange={(v) => setHead({ ...head, return_date: v })} presets={["today", "yesterday"]} /></Field>
      </div>
      </FieldGroup>
      <DrawerLike title="Items to send back" hint={mode === "grn" ? "Rejected stock still held is ticked. Tick usable stock too if it is going back." : "Items this supplier supplied that are in stock at the location."}>
        <MiniTable rows={rows} empty={mode === "grn" ? (grnId ? "Nothing on this receipt can still be returned." : "Choose a goods receipt.") : (supplier && loc ? "No stock of this supplier's items here." : "Choose the supplier and the location.")} columns={[
          { label: "", render: (x) => <Checkbox checked={x.on} onCheckedChange={(v) => patch(x, { on: !!v, qty: !!v && !x.qty ? String(x.max) : x.qty })} aria-label="Return this" /> },
          { label: "Item", render: (x) => <span>{x.label}{x.lot_no && <span className="block text-[11px] text-muted-foreground">lot {x.lot_no}</span>}</span> },
          { label: "From", render: (x) => (x.from === "rejected" ? "Rejected" : x.from === "preparation" ? "Preparation" : "Usable") },
          { label: "Available", align: "right", render: (x) => qty(x.max, x.uom) },
          { label: "Return qty", width: "w-36 min-w-[9rem]", align: "right", render: (x) => (
            <div>
              <NumberStepper uom={x.uom} min={0} value={x.qty} onChange={(v) => patch(x, { qty: v, on: Number(v) > 0 })} />
              {Number(x.qty) > x.max + 0.0004 && <span className="mt-0.5 block text-[11px] text-destructive">Only {qty(x.max, x.uom)} available</span>}
            </div>
          ) },
          { label: "Rate ₹", width: "w-36 min-w-[9rem]", align: "right", render: (x) => <MoneyInput value={x.rate} onChange={(v) => patch(x, { rate: v })} /> },
          { label: "GST %", width: "w-24 min-w-[6rem]", align: "right", render: (x) => <PercentInput value={x.tax_rate} onChange={(v) => patch(x, { tax_rate: v })} /> },
        ]} />
      </DrawerLike>
      {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
      <FieldGroup title="More details" collapsible summary={head.transporter || head.ewb_no || "Transport and notes"} forceOpen={!!errors.ewb_no || !!errors.vehicle_no || !!errors.lr_no || !!errors.transporter}>
        <Field label="Transporter"><Input value={head.transporter} onChange={(e) => setHead({ ...head, transporter: e.target.value })} /></Field>
        <Field label="LR no."><Input className="max-w-xs" value={head.lr_no} onChange={(e) => setHead({ ...head, lr_no: e.target.value })} /></Field>
        <Field label="Vehicle no."><CodeInput extra=" -" value={head.vehicle_no} onChange={(v) => setHead({ ...head, vehicle_no: v })} placeholder="TN 01 AB 1234" /></Field>
        <Field label="E-way bill no." error={errors.ewb_no} hint="12 digits; needed above ₹50,000"><CodeInput digitsOnly length={12} value={head.ewb_no} onChange={(v) => setHead({ ...head, ewb_no: v })} placeholder="331012345678" /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={head.notes} onChange={(e) => setHead({ ...head, notes: e.target.value })} placeholder="Shade does not match the sample" /></Field>
      </FieldGroup>
      {!init.id && <SwitchRow label="Send now" hint={settlement === "replacement" ? "The stock goes out and the PO is reopened for replacement" : "The stock goes out and the debit note is raised"} checked={dispatch} onChange={setDispatch} />}
      <p className="text-sm">{chosen.length} item{chosen.length === 1 ? "" : "s"} · {settlement === "replacement" ? "replacement challan value" : "debit note value"} <strong>{inr(total)}</strong> with GST{total > 50000 ? " - above ₹50,000, so an e-way bill is needed to move the goods" : ""}</p>
    </FormDialog>
  );
}

function DrawerLike({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}{hint && <span className="ml-2 font-normal normal-case tracking-normal">{hint}</span>}</h3>
      {children}
    </section>
  );
}

// ── Debit notes ───────────────────────────────────────────────────────────────

export function DnDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged?: () => void }) {
  const { can } = useAuth();
  const { data: d, loading, error, reload } = useRecord<Dn>("/debit-notes", id);
  const [dlg, setDlg] = useState<null | "adjust" | "refund" | "cancel" | { reverseAdj: number; billNo: string } | { reverseRefund: number; amount: number }>(null);
  const refresh = () => { void reload(); onChanged?.(); };
  const manage = can(["purchase.manage", "accounts.manage"]);
  const live = !!d && ["open", "part_adjusted"].includes(d.status);
  return (
    <RecordDrawer
      next={live && manage && <NextStepBanner step={{ title: "Settle the debit note", detail: "", action: null }} action={<Button size="sm" onClick={() => setDlg("adjust")}>Adjust against a bill</Button>} />}
      figures={d ? [
        { label: "Before GST", value: inr(d.taxable) },
        { label: "Debit note total", value: inr(d.total) },
        { label: "Adjusted or refunded", value: inr(d.adjusted) },
        { label: "Still to adjust", value: inr(d.remaining) },
      ] : undefined} open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide title={d?.dn_no ?? "Debit note"} badge={d && <StatusBadge value={d.status} />}
      subtitle={d && `${d.supplier_name} · ${DN_REASON[d.reason]}${d.return_no ? ` · ${d.return_no}` : ""}`}
      actions={d && <>
        {live && manage && <Button size="sm" variant="outline" onClick={() => setDlg("refund")}><Banknote className="h-4 w-4" /> Supplier refunded</Button>}
        {d.status === "open" && can("purchase.manage") && d.purchase_return_id == null && <Button size="sm" variant="destructiveOutline" onClick={() => setDlg("cancel")}><Ban className="h-4 w-4" /> Cancel</Button>}
        <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/debit-notes/${d.id}`, d.dn_no)}><Printer className="h-4 w-4" /> Print</Button>
      </>}>
      {d && <>
        {d.cancel_reason && <p className="rounded bg-muted px-3 py-2 text-sm">Cancelled: {d.cancel_reason}</p>}
        <Pipeline label="Debit note progress" steps={purchaseSteps(["Raised", "Adjust or refund", "Settled"], d.status === "cancelled" ? 0 : live ? 1 : 3, d.status === "cancelled")} />
        <Facts cols={4} items={[["Date", formatDate(d.dn_date)], ["Supplier GSTIN", d.supplier_gstin], ["Original bill", d.supplier_bill_no ? `${d.supplier_bill_no}${d.supplier_bill_date ? ` · ${formatDate(d.supplier_bill_date)}` : ""}` : null], ["Place of supply", d.place_of_supply_label],
          ["Return", d.purchase_return_id ? <Link key="p" className="text-primary hover:underline" to={`/purchase/returns/${d.purchase_return_id}`}>{d.return_no}</Link> : null]]} />
        <DrawerSection title="Lines">
          <MiniTable rows={d.lines} columns={[{ label: "Description", render: (l) => l.description }, { label: "HSN", render: (l) => l.hsn_code ?? "-" }, { label: "Qty", align: "right", render: (l) => (l.qty ?? "-") }, { label: "Rate", align: "right", render: (l) => (l.rate !== null ? inr(l.rate) : "-") },
            { label: "Taxable", align: "right", render: (l) => inr(l.taxable) }, { label: "GST", align: "right", render: (l) => `${l.tax_rate}% · ${inr(l.tax_amount)}` }]} />
          <div className="ml-auto w-64 space-y-0.5 text-right text-sm">
            <p>Taxable {inr(d.taxable)}</p>{d.gst.igst > 0 ? <p>IGST {inr(d.gst.igst)}</p> : <><p>CGST {inr(d.gst.cgst)}</p><p>SGST {inr(d.gst.sgst)}</p></>}<p className="text-base font-semibold">Total {inr(d.total)}</p>
          </div>
        </DrawerSection>
        <DrawerSection title="Bill adjustment history" aside>
          <MiniTable rows={d.adjustments} empty="Not adjusted against any bill yet" columns={[
            { label: "Bill", render: (a) => a.bill_no },
            { label: "On", render: (a) => formatDate(a.created_at) },
            { label: "Status", render: (a) => (a.status === "reversed" ? <span className="text-xs text-muted-foreground">Reversed{a.reversed_on ? ` on ${formatDate(a.reversed_on)}` : ""}</span> : <StatusBadge value="active" label="Active" />) },
            { label: "Amount", align: "right", render: (a) => <span className={a.status === "reversed" ? "line-through text-muted-foreground" : ""}>{inr(a.amount)}</span> },
            ...(manage ? [{ label: "", align: "right" as const, render: (a: Dn["adjustments"][number]) => (a.status !== "reversed" ? <Button size="sm" variant="outline" onClick={() => setDlg({ reverseAdj: a.id, billNo: a.bill_no })}><Undo2 className="h-3.5 w-3.5" /> Reverse</Button> : null) }] : []),
          ]} />
        </DrawerSection>
        {!!d.refunds.length && (
          <DrawerSection title="Refund history" aside>
            <MiniTable rows={d.refunds} columns={[
              { label: "Date", render: (x) => formatDate(x.refund_date) },
              { label: "Method", render: (x) => <span>{x.method}{x.account_name ? ` · ${x.account_name}` : ""}</span> },
              { label: "Reference", render: (x) => x.reference ?? "-" },
              { label: "Status", render: (x) => (x.status === "reversed" ? <span className="text-xs text-muted-foreground">Reversed{x.reversed_on ? ` on ${formatDate(x.reversed_on)}` : ""}</span> : <StatusBadge value="active" label="Active" />) },
              { label: "Amount", align: "right", render: (x) => <span className={x.status === "reversed" ? "line-through text-muted-foreground" : ""}>{inr(x.amount)}</span> },
              ...(manage ? [{ label: "", align: "right" as const, render: (x: Dn["refunds"][number]) => (x.status !== "reversed" ? <Button size="sm" variant="outline" onClick={() => setDlg({ reverseRefund: x.id, amount: x.amount })}><Undo2 className="h-3.5 w-3.5" /> Reverse</Button> : null) }] : []),
            ]} />
          </DrawerSection>
        )}
        {d.remarks && <DrawerSection title="Remarks"><p className="whitespace-pre-line text-sm">{d.remarks}</p></DrawerSection>}
        <DrawerSection title="Files">
          <AttachmentsPanel entityType="debit_note" entityId={d.id} compact />
        </DrawerSection>
      </>}
      {dlg === "adjust" && d && <AdjustDialog dn={d} onClose={() => setDlg(null)} onDone={refresh} />}
      {dlg === "refund" && d && <RefundDialog dn={d} onClose={() => setDlg(null)} onDone={refresh} />}
      {dlg === "cancel" && d && <ReasonDialog title={`Cancel ${d.dn_no}`} submit="Cancel debit note" onClose={() => setDlg(null)} onSubmit={async (reason) => { const x = await api.post(`/debit-notes/${d.id}/cancel`, { reason }); refresh(); return x; }} />}
      {typeof dlg === "object" && dlg && "reverseAdj" in dlg && d && (
        <ReasonDialog title={`Reverse adjustment on ${dlg.billNo}`} submit="Reverse adjustment" onClose={() => setDlg(null)}
          description="Restores the open balance on both the supplier bill and this debit note."
          onSubmit={async (reason) => { const x = await api.post(`/debit-notes/${d.id}/adjustments/${dlg.reverseAdj}/reverse`, { reason }); refresh(); return x; }} />
      )}
      {typeof dlg === "object" && dlg && "reverseRefund" in dlg && d && (
        <ReasonDialog title={`Reverse refund of ${inr(dlg.reverseRefund ? dlg.amount : 0)}`} submit="Reverse refund" onClose={() => setDlg(null)}
          description="Reverses the cash/bank refund entry and reopens this debit note balance."
          onSubmit={async (reason) => { const x = await api.post(`/debit-notes/${d.id}/refunds/${dlg.reverseRefund}/reverse`, { reason }); refresh(); return x; }} />
      )}
    </RecordDrawer>
  );
}

function AdjustDialog({ dn, onClose, onDone }: { dn: Dn; onClose: () => void; onDone: () => void }) {
  const bills = useFetch<{ id: number; bill_no: string; bill_date: string; due_date: string | null; outstanding: number }[]>(`/debit-notes/${dn.id}/bills`);
  const [billId, setBillId] = useState("");
  const [amount, setAmount] = useState("");
  const bill = bills.data?.find((b) => String(b.id) === billId);
  useEffect(() => { if (bill) setAmount(String(Math.min(dn.remaining, bill.outstanding))); }, [bill?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Adjust ${dn.dn_no} against a bill`} confirmSubmit={{ title: (`Adjust ${dn.dn_no} against a bill`) + "?", body: `${inr(Number(amount || 0))} from ${dn.dn_no} will reduce the selected bill balance.`, confirmLabel: "Adjust" }} size="sm" submitLabel="Adjust" disabled={!bill}
      description={`${inr(dn.remaining)} of this debit note is still to adjust. The bill's balance goes down by the same amount.`}
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post(`/debit-notes/${dn.id}/adjust`, { bill_id: Number(billId), amount }, { idempotencyKey }); onDone(); return r; }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Bill" required className="sm:col-span-2" hint={bills.data && !bills.data.length ? "This supplier has no open bills. Record a refund instead." : undefined}>
          <NativeSelect value={billId} onChange={setBillId} placeholder="Choose a bill…" options={(bills.data ?? []).map((b) => ({ value: b.id, label: `${b.bill_no} · ${formatDate(b.bill_date)} · ${inr(b.outstanding)} to pay` }))} />
        </Field>
        <Field label="Amount" required><MoneyInput value={amount} onChange={setAmount} /></Field>
      </div>
    </FormDialog>
  );
}

function RefundDialog({ dn, onClose, onDone }: { dn: Dn; onClose: () => void; onDone: () => void }) {
  const accounts = useFetch<{ id: number; name: string; kind: string; is_active?: boolean }[]>("/money-accounts");
  const [f, setF] = useState({ amount: String(dn.remaining), method: "bank", account_id: "", reference: "", refund_date: todayIso() });
  const acctOptions = (accounts.data ?? []).filter((a) => a.is_active !== false).map((a) => ({ value: String(a.id), label: `${a.name} (${a.kind})` }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Supplier refunded ${dn.dn_no}`} confirmSubmit={{ title: (`Supplier refunded ${dn.dn_no}`) + "?", body: `${inr(Number(f.amount || 0))} will be received from the supplier against ${dn.dn_no}.`, confirmLabel: "Record refund" }} size="sm" submitLabel="Record refund" description="The supplier paid us back instead of lowering a bill. The money goes into the cash or bank book."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/debit-notes/${dn.id}/refund`, {
          amount: f.amount,
          method: f.method,
          account_id: f.account_id ? Number(f.account_id) : null,
          reference: f.reference || null,
          refund_date: f.refund_date,
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount received" required><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
        <Field label="Date"><DateInput value={f.refund_date} onChange={(v) => setF({ ...f, refund_date: v })} presets={["today", "yesterday"]} /></Field>
      </div>
      <Field label="How was it paid?"><SegmentedControl value={f.method} onChange={(v) => setF({ ...f, method: v })} options={METHODS.map((m) => ({ value: m.value, label: m.label }))} /></Field>
      {acctOptions.length > 0 && (
        <Field label="Cash / bank account" hint="Choose which account received the money">
          <NativeSelect value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} placeholder="Default account…" options={acctOptions} />
        </Field>
      )}
      <Field label="Reference"><Input className="max-w-xs" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="UTR / cheque no." /></Field>
    </FormDialog>
  );
}

interface DLine { variant_id: number | null; label?: string; uom?: string; description: string; qty: string; rate: string; taxable: string; tax_rate: string }

/** A debit note without a return — on its own page (DebitNoteFormPage). */
export function DebitNoteForm({ onClose, onDone }: { onClose: () => void; onDone: (id?: number) => void }) {
  const [supplier, setSupplier] = useState<{ id: number; name: string } | null>(null);
  const [reason, setReason] = useState("rate_difference");
  const [date, setDate] = useState(todayIso());
  const [billId, setBillId] = useState("");
  const [pickedBill, setPickedBill] = useState<import("@/components/RecordCombobox").ComboOption | null>(null);
  const [remarks, setRemarks] = useState("");
  const [lines, setLines] = useState<DLine[]>([{ variant_id: null, description: "", qty: "", rate: "", taxable: "", tax_rate: "5" }]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const bills = useAsyncOptions<{ id: number; bill_no: string; bill_date: string; total: number; status: string }>(
    (search, page) => (supplier ? pickerPage("/supplier-bills", { supplier_id: supplier.id, search }, page) : Promise.resolve({ rows: [], total: 0, page: 1, hasMore: false })),
    [supplier?.id],
  );
  const billOptions = bills.rows.filter((b) => b.status !== "cancelled").map((b) => ({
    value: String(b.id), label: b.bill_no, hint: inr(b.total), meta: formatDate(b.bill_date),
  }));
  const amount = (l: DLine) => (l.taxable !== "" ? Number(l.taxable) : Number(l.qty || 0) * Number(l.rate || 0));
  const total = lines.reduce((s, l) => s + amount(l) * (1 + Number(l.tax_rate || 0) / 100), 0);
  return (
    <FormDialog summary={<FormSummary rows={[
      { label: "Before GST", value: inr(lines.reduce((sum, l) => sum + amount(l), 0)) },
      { label: "Total with GST", value: inr(total), strong: true },
    ]} />} open onOpenChange={(o) => !o && onClose()} title="New debit note" confirmSubmit={{ title: ("Raise debit note") + "?", body: `${inr(total)} will be raised against ${supplier?.name ?? "the selected supplier"}, changing the outstanding balance.`, confirmLabel: "Raise debit note" }} size="2xl" submitLabel="Raise debit note" onFieldErrors={setErrors}
      description="For a rate charged above the PO, a shortage or a quality claim. Goods sent back get their debit note from the purchase return."
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          supplier_id: supplier?.id, reason, dn_date: date, bill_id: billId ? Number(billId) : null, remarks: remarks || null,
          lines: lines.filter((l) => l.description || l.variant_id).map((l) => ({ variant_id: l.variant_id, description: l.description || undefined, qty: l.taxable === "" ? l.qty || undefined : undefined, rate: l.taxable === "" ? l.rate || undefined : undefined, taxable: l.taxable || undefined, tax_rate: l.tax_rate })),
        };
        const r = await api.post<{ id: number }>("/debit-notes", body, { idempotencyKey });
        onDone(r.data?.id);
        return r;
      }}>
      <FieldGroup title="Debit note details">
        <Field label="Supplier" required error={errors.supplier_id} className="sm:col-span-2"><PartyPicker role="supplier" value={supplier?.id} selectedLabel={supplier?.name} onChange={(p) => { setSupplier(p ? { id: p.id, name: p.name } : null); setBillId(""); setPickedBill(null); }} /></Field>
        <Field label="Date"><DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} /></Field>
        <Field label="Bill it corrects" hint="Printed on the note">
          <RecordCombobox value={billId} onChange={(v) => { setBillId(v); setPickedBill(billOptions.find((o) => o.value === v) ?? null); }}
            options={billOptions} selectedOption={pickedBill} onSearch={bills.search} loading={bills.loading} onLoadMore={bills.loadMore} hasMore={bills.hasMore} total={bills.total} placeholder={supplier ? "Search bill…" : "Pick a supplier first"} />
        </Field>
      <Field label="Reason" required className="sm:col-span-2" error={errors.reason}><ChoiceChips value={reason} onChange={(v) => setReason(String(v))} options={[{ value: "rate_difference", label: "Rate difference" }, { value: "shortage", label: "Shortage" }, { value: "quality_claim", label: "Quality claim" }, { value: "other", label: "Other" }]} /></Field>
      </FieldGroup>
      <LineEditor<DLine> lines={lines} onChange={setLines} blank={() => ({ variant_id: null, description: "", qty: "", rate: "", taxable: "", tax_rate: "5" })} addLabel="Add line"
        columns={[
          { label: "Item (optional)", width: "min-w-[13rem]", render: (l, u) => <VariantPicker value={l.variant_id} selectedLabel={l.label} onChange={(v) => u({ variant_id: v?.id ?? null, label: v?.label, uom: v?.uom, description: l.description || v?.label || "", tax_rate: v?.tax_rate != null ? String(v.tax_rate) : l.tax_rate })} /> },
          { label: "Description", width: "min-w-[12rem]", render: (l, u) => <Input className="h-9" value={l.description} onChange={(e) => u({ description: e.target.value })} placeholder="Rate charged 110 against PO 100" /> },
          { label: "Qty", width: "w-36 min-w-[9rem]", align: "right", render: (l, u) => <NumberStepper uom={l.uom} value={l.qty} disabled={l.taxable !== ""} onChange={(v) => u({ qty: v })} /> },
          { label: "Rate ₹", width: "w-36 min-w-[9rem]", align: "right", render: (l, u) => <MoneyInput className="h-9" value={l.rate} disabled={l.taxable !== ""} onChange={(v) => u({ rate: v })} /> },
          { label: "or amount ₹", width: "w-36 min-w-[9rem]", align: "right", render: (l, u) => <MoneyInput className="h-9" value={l.taxable} onChange={(v) => u({ taxable: v })} /> },
          { label: "GST %", width: "w-24 min-w-[6rem]", align: "right", render: (l, u) => <PercentInput value={l.tax_rate} onChange={(v) => u({ tax_rate: v })} /> },
        ]}
        footer={<p className="text-sm">Total with GST <strong>{inr(total)}</strong></p>} />
      {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
      <FieldGroup title="More details" cols={1} collapsible summary={remarks || undefined} forceOpen={!!errors.remarks}>
        <Field label="Notes" error={errors.remarks}><Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
