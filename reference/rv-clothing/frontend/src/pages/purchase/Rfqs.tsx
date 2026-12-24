import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Ban, CheckCircle2, Clock, FlaskConical, Lock, MessageCircle, Pencil, Plus, Printer, Scale, Send, Trophy, UserPlus, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { CardTable } from "@/components/erp/CardTable";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { FormSummary } from "@/components/erp/FormSections";
import { FormRoute } from "@/components/erp/formSurface";
import { useRecordSurface } from "@/components/erp/recordSurface";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LineEditor } from "@/components/erp/LineEditor";
import { PartyPicker, VariantPicker } from "@/components/erp/Pickers";
import { PurchaseLocationSelect } from "./PurchaseLocations";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { useServerList } from "@/hooks/useServerList";
import { useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CountsSummary } from "@/types/common";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { purchaseSteps, waLink } from "./shared";
import { confirmAction } from "@/lib/confirm";
import { SampleMarks, type SampleCheckEntry, type SampleCriterion } from "./rfq/SampleMarks";

interface RfqSample {
  id: number; rfq_id: number; rfq_vendor_id: number; rfq_line_id: number; supplier_id: number;
  round_no?: number; sample_no: string; status: "requested" | "received" | "approved" | "rejected";
  sample_ref: string | null; requested_on: string | null; received_on: string | null;
  score: number | null; checks: SampleCheckEntry[]; notes: string | null; checked_by_name?: string | null; checked_at?: string | null;
  photo_id?: number | null; photo_count?: number;
}
interface RfqRow { id: number; rfq_no: string; title: string; needed_by: string | null; created_at: string; samples_needed: boolean; status: string; req_no: string | null; line_count: number; vendor_count: number; quoted_count: number; awarded_lines: number }
interface RfqLine { id: number; variant_id: number; label: string; uom: string; item_type?: string; qty: number; awarded_supplier_id: number | null; awarded_supplier_name: string | null; award_reason?: string | null; po_no: string | null; sample_criteria?: SampleCriterion[] }
interface Quote { rfq_line_id: number; rate: number; discount_pct: number; tax_rate: number; remarks: string | null }
interface RfqVendor { id: number; supplier_id: number; supplier_name: string; mobile: string | null; status: string; quoted_at: string | null; valid_until: string | null; lead_days: number | null; freight: number; payment_mode?: "credit" | "advance" | "on_delivery" | null; credit_days?: number | null; advance_pct?: number | null; payment_terms: string | null; notes: string | null; expired: boolean; quotes: Quote[] }
export interface Rfq {
  id: number; rfq_no: string; title: string; needed_by: string | null; samples_needed: boolean; status: string; notes: string | null; close_reason: string | null; req_no: string | null; requisition_id: number | null; location_id: number | null; location_name: string | null;
  version: number; lines: RfqLine[]; vendors: RfqVendor[]; samples: RfqSample[]; pos: { id: number; po_no: string; status: string; total: number; supplier_id: number }[];
}
interface CompareQuote {
  rfq_vendor_id: number; supplier_id: number; supplier_name: string; rate: number; discount_pct: number; net_rate: number; tax_rate: number; gst_per_unit?: number; freight_per_unit: number; landed_rate: number; amount: number;
  lead_days: number | null; payment_terms: string | null; expired: boolean; lowest: boolean; lowest_price: boolean; best_quality: boolean; recommended: boolean; fastest: boolean; awarded: boolean;
  sample: { id: number; sample_no: string; round_no?: number; status: string; score: number | null; sample_ref: string | null; notes: string | null; checks?: SampleCheckEntry[] | null; checked_by_name?: string | null; checked_at?: string | null; received_on?: string | null; photo_id?: number | null; photo_count?: number } | null;
}
interface Compare {
  samples_needed: boolean;
  lines: { rfq_line_id: number; label: string; uom: string; qty: number; awarded_supplier_id: number | null; awarded_supplier_name: string | null; award_reason: string | null; recommended_supplier_id: number | null; po_no: string | null; sample_criteria?: SampleCriterion[]; quotes: CompareQuote[] }[];
  vendors: { rfq_vendor_id: number; supplier_id: number; name: string; status: string; lead_days: number | null; valid_until: string | null; expired: boolean; freight: number; payment_terms: string | null; lines_quoted: number; goods: number; tax: number; total: number; lowest_lines: number; covers_all: boolean }[];
}

const TABS = [["", "All", "all"], ["draft", "Draft", "draft"], ["sent", "Out for quotes", "sent"], ["part_awarded", "Part awarded", "part_awarded"], ["awarded", "Awarded", "awarded"], ["closed", "Closed", "closed"]];

/** PU-04 RFQs & Quotes - ask several suppliers for rates, compare them side by side, award the PO. */
export default function Rfqs() {
  const { can } = useAuth();
  const manage = can("purchase.manage");
  const list = useServerList<RfqRow, CountsSummary>(listFetcher("/rfqs"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status"], tabKeys: ["status"] });
  const navigate = useNavigate();
  const counts = list.summary?.counts ?? {};
  useOpenRedirect((id) => `/purchase/rfqs/${id}`);
  const columns: Column<RfqRow>[] = [
    { key: "no", label: "RFQ", sortKey: "rfq_no", render: (r) => <div data-list-cell=""><p><strong>{r.rfq_no}</strong><small>{r.title}</small>{r.req_no && <small>{r.req_no}</small>}</p></div> },
    { key: "created", minor: true, label: "Created", sortKey: "date", render: (r) => formatDate(r.created_at) },
    { key: "needed", label: "Needed by", sortKey: "needed", render: (r) => (r.needed_by ? formatDate(r.needed_by) : "-") },
    { key: "items", label: "Items", align: "right", render: (r) => <span>{r.line_count}<small className="block text-muted-foreground">{r.samples_needed ? "Samples requested" : "No samples"}</small></span> },
    { key: "vendors", label: "Quotes in", align: "right", render: (r) => <span className={r.status === "sent" && r.quoted_count === r.vendor_count && r.vendor_count > 0 ? "font-semibold text-success" : ""}>{r.quoted_count} of {r.vendor_count}</span> },
    { key: "awarded", label: "Awarded", align: "right", render: (r) => (r.awarded_lines ? `${r.awarded_lines} of ${r.line_count}` : "-") },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return (
    <Screen code="PU-04" title="RFQs & Quotes" description="Ask several suppliers for rates, compare them side by side and award the PO at the quoted rates."
      actions={manage ? <Button onClick={() => navigate("/purchase/rfqs/new")}><Plus className="h-4 w-4" /> New RFQ</Button> : undefined}>
      <div>
        <ListTabs ariaLabel="RFQ status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)} tabs={TABS.map(([v, l, k]) => ({ value: v, label: l, count: counts[k] }))} />
        <ListShell list={list} columns={columns} searchPlaceholder="Search RFQ, title or supplier…" rowHref={(r) => `/purchase/rfqs/${r.id}`} itemLabel="RFQs"
          rowLabel={(r) => r.rfq_no} rowActions={(r) => r.status === "draft"
            ? (manage ? <DropdownMenuItem onSelect={() => navigate(`/purchase/rfqs/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem> : null)
            : r.vendor_count > 0 ? <DropdownMenuItem onSelect={() => openPrintPreview(`/print/rfqs/${r.id}`, r.rfq_no)}><Printer className="h-4 w-4" /> Print</DropdownMenuItem> : null} />
      </div>
    </Screen>
  );
}

interface FLine { variant_id: number | null; label?: string; uom?: string; qty: string }
/** A new RFQ as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newRfq = (): Record<string, any> => ({ title: "", needed_by: "", location_id: null as number | null, samples_needed: true, notes: "", supplier_ids: [] as { id: number; name: string }[], lines: [{ variant_id: null, qty: "" }] as FLine[] });

/** A saved RFQ (GET /rfqs/{id}) as the form edits it. */
// eslint-disable-next-line react-refresh/only-export-components
export const rfqToForm = (r: Rfq): Record<string, any> => ({ ...r, samples_needed: r.samples_needed, supplier_ids: r.vendors.map((v) => ({ id: v.supplier_id, name: v.supplier_name })), lines: r.lines.map((l) => ({ variant_id: l.variant_id, label: l.label, uom: l.uom, qty: String(l.qty) })) });

/** PU-04 RFQ form — on its own page (RfqFormPage). */
export function RfqForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id: number) => void }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pick, setPick] = useState<number | null>(null);
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const vendors: { id: number; name: string }[] = form.supplier_ids;
  return (
    <FormDialog summary={<FormSummary rows={[
      { label: "Items", value: (form.lines as FLine[]).filter((l) => l.variant_id).length },
      { label: "Suppliers", value: vendors.length },
      { label: "Samples", value: form.samples_needed === false ? "No" : "Yes" },
    ]} />} open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.rfq_no}` : "New RFQ"} size="xl" submitLabel="Save draft" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          title: form.title, needed_by: form.needed_by || null, location_id: form.location_id, samples_needed: form.samples_needed !== false, notes: form.notes || null, supplier_ids: vendors.map((v) => v.id), version: form.version,
          lines: (form.lines as FLine[]).filter((l) => l.variant_id).map((l) => ({ variant_id: l.variant_id, qty: l.qty })),
        };
        const r = form.id ? await api.put<{ id: number }>(`/rfqs/${form.id}`, body) : await api.post<{ id: number }>("/rfqs", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}>
      <FieldGroup title="Quote request">
        <Field label="Title" required error={errors.title} className="sm:col-span-2"><Input autoFocus value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Cotton shirting for the new season" /></Field>
      <Field label="Suppliers to ask" className="sm:col-span-2" error={errors.supplier_ids}>
        <div className="space-y-2">
          <PartyPicker role="supplier" value={pick} onChange={(p) => { if (p && !vendors.some((v) => v.id === p.id)) set("supplier_ids", [...vendors, { id: p.id, name: p.name }]); setPick(null); }} placeholder="Search a supplier to add…" />
          <div className="flex flex-wrap gap-2">{vendors.map((v) => <Badge key={v.id} variant="outline" className="gap-2 py-1 text-sm">{v.name}<button type="button" className="cursor-pointer rounded-full transition-colors hover:text-destructive" aria-label={`Remove ${v.name}`} onClick={() => set("supplier_ids", vendors.filter((x) => x.id !== v.id))}><XCircle className="h-3.5 w-3.5" /></button></Badge>)}</div>
        </div>
      </Field>
      </FieldGroup>
      <LineEditor<FLine> lines={form.lines} onChange={(l) => set("lines", l)} blank={() => ({ variant_id: null, qty: "" })} addLabel="Add item"
        columns={[
          { label: "Item", render: (l, u) => <VariantPicker value={l.variant_id} selectedLabel={l.label} onChange={(v) => u({ variant_id: v?.id ?? null, label: v?.label, uom: v?.uom })} /> },
          { label: "Quantity", width: "w-36 min-w-[9rem]", align: "right", render: (l, u) => <NumberStepper uom={l.uom} min={0} value={l.qty} onChange={(v) => u({ qty: v })} /> },
        ]} />
      {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
      <FieldGroup title="More details" collapsible summary={form.notes || undefined} forceOpen={!!errors.needed_by || !!errors.location_id}>
        <Field label="Needed by" error={errors.needed_by}><DateInput min={todayIso()} value={form.needed_by ?? ""} onChange={(v) => set("needed_by", v)} presets={["today", "+7", "+30"]} /></Field>
        <Field label="Deliver to" error={errors.location_id}><PurchaseLocationSelect value={form.location_id} onChange={(v) => set("location_id", v)} /></Field>
        <div className="sm:col-span-2"><SwitchRow label="Ask suppliers for a sample" hint="Ask for samples for new fabrics or trims." checked={form.samples_needed !== false} onChange={(v) => set("samples_needed", v)} /></div>
        <Field label="Notes for suppliers" className="sm:col-span-2"><Textarea rows={2} value={form.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

function rfqText(r: Rfq, v: RfqVendor): string {
  const items = r.lines.map((l, i) => `${i + 1}. ${l.label} - ${qty(l.qty, l.uom)}`).join("\n");
  return `Hello ${v.supplier_name},\nRequest for quotation ${r.rfq_no}.\n${items}${r.needed_by ? `\nNeeded by: ${formatDate(r.needed_by)}` : ""}\nPlease send your rate, GST, lead time, freight and how long the rate is valid.${r.samples_needed ? "\nPlease send a sample / swatch of each item with your quote." : ""} Thank you.`;
}

export function RfqDrawer({ id, onClose, onChanged, manage: manageProp, onEdit }: { id: number | null; onClose: () => void; onChanged?: () => void; manage?: boolean; onEdit: (r: Rfq) => void }) {
  const { can } = useAuth();
  const manage = manageProp ?? can("purchase.manage");
  const { data: r, loading, error, reload } = useRecord<Rfq>("/rfqs", id);
  const navigate = useNavigate();
  const page = useRecordSurface();
  const [params, setParams] = useSearchParams();
  const [dlg, setDlg] = useState<null | "compare" | "close" | "cancel" | "vendor" | { quote: RfqVendor } | { decline: RfqVendor } | { receiveSample: RfqSample } | { checkSample: { sample: RfqSample; line: RfqLine } }>(null);
  const [reqKey, setReqKey] = useState<string | null>(null);
  const refresh = () => { void reload(); onChanged?.(); };
  const send = async () => {
    if (!(await confirmAction({ title: `Send ${r!.rfq_no} to ${r!.vendors.length} supplier${r!.vendors.length === 1 ? "" : "s"}?`, body: "The RFQ is fixed once sent; its items can no longer be edited.", confirmLabel: "Send" }))) return;
    try { await api.post(`/rfqs/${r!.id}/send`, {}); toast.success("RFQ sent. Use the WhatsApp buttons to message each supplier."); refresh(); } catch (e) { toast.error(errorMessage(e)); } };
  const requestSample = async (vendor: RfqVendor, line: RfqLine) => {
    const k = `${vendor.id}-${line.id}`;
    setReqKey(k);
    try {
      const res = await api.post(`/rfqs/${r!.id}/samples`, { rfq_vendor_id: vendor.id, rfq_line_id: line.id }, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message ?? "Sample requested");
      refresh();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setReqKey(null); }
  };
  const quoted = r?.vendors.filter((v) => v.status === "quoted").length ?? 0;
  const open = !!r && ["sent", "part_awarded"].includes(r.status);
  const activeVendors = r?.vendors.filter((v) => v.status !== "declined") ?? [];
  const sampleMap = new Map<string, RfqSample>();
  for (const s of r?.samples ?? []) sampleMap.set(`${s.rfq_vendor_id}-${s.rfq_line_id}`, s);
  const quoteSupplier = open && manage && page ? r.vendors.find((v) => v.id === Number(params.get("quote"))) : null;
  const closeQuote = () => {
    const next = new URLSearchParams(params);
    next.delete("quote");
    setParams(next, { replace: true });
  };
  const enterQuote = (v: RfqVendor, trigger: HTMLElement) => {
    if (!page) { setDlg({ quote: v }); return; }
    const next = new URLSearchParams(params);
    next.set("quote", String(v.id));
    setParams(next);
    const main = trigger.closest("main");
    if (main) main.scrollTop = 0;
  };
  if (r && quoteSupplier) {
    return <FormRoute backTo={`/purchase/rfqs/${r.id}`} backLabel={r.rfq_no} code="PU-04">
      <QuoteDialog key={quoteSupplier.id} rfq={r} vendor={quoteSupplier} onClose={closeQuote} onDone={refresh} />
    </FormRoute>;
  }
  const awarded = r?.lines.filter((l) => l.awarded_supplier_id).length ?? 0;
  const stage = r?.status === "draft" ? 0 : r?.status === "sent" && !quoted ? 1 : open ? 2 : r?.status === "awarded" ? 4 : awarded > 0 ? 3 : 1;
  const stopped = !!r && ["closed", "cancelled"].includes(r.status);
  const next = r?.status === "draft"
    ? { title: "Send to suppliers", action: manage && <Button size="sm" onClick={send}><Send className="h-4 w-4" /> Send to suppliers</Button> }
    : open && quoted > 0
      ? { title: "Review the quotes", action: manage && <Button size="sm" onClick={() => setDlg("compare")}><Scale className="h-4 w-4" /> Compare and award</Button> }
      : open ? { title: "Waiting for quotes" } : null;
  return (
    <RecordDrawer next={next && <NextStepBanner step={{ title: next.title, detail: "", action: null }} action={next.action} />}
      figures={r ? [
        { label: "Items", value: r.lines.length },
        { label: "Suppliers", value: r.vendors.length },
        { label: "Quotes in", value: quoted },
        { label: "Items awarded", value: awarded },
      ] : undefined} open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide title={r?.rfq_no ?? "RFQ"} badge={r && <StatusBadge value={r.status} />}
      subtitle={r && <>{r.title}{r.needed_by ? ` · needed by ${formatDate(r.needed_by)}` : ""}{r.req_no ? ` · for ${r.req_no}` : ""}</>}
      actions={r && manage && <>
        {r.status === "draft" && <Button size="sm" variant="outline" onClick={() => onEdit(r)}><Pencil className="h-4 w-4" /> Edit</Button>}
        {(r.status === "draft" || open) && <Button size="sm" variant="outline" onClick={() => setDlg("vendor")}><UserPlus className="h-4 w-4" /> Add supplier</Button>}
        {r.status === "awarded" && quoted > 0 && <Button size="sm" onClick={() => setDlg("compare")}><Scale className="h-4 w-4" /> Compare quotes</Button>}
        {open && <Button size="sm" variant="outline" onClick={() => setDlg("close")}><Lock className="h-4 w-4" /> {r.status === "part_awarded" ? "Close remainder" : "Close without awarding"}</Button>}
        {["draft", "sent"].includes(r.status) && !r.lines.some((l) => l.awarded_supplier_id) && <Button size="sm" variant="destructiveOutline" onClick={() => setDlg("cancel")}><Ban className="h-4 w-4" /> Cancel</Button>}
      </>}>
      {r && <>
        {r.close_reason && <p className="rounded bg-muted px-3 py-2 text-sm">{r.status === "cancelled" ? "Cancelled" : "Closed"}: {r.close_reason}</p>}
        <Pipeline label="Quote request progress" steps={purchaseSteps(["Draft", "Sent", "Compare and award", "Orders made"], stage, stopped)} />
        <Facts cols={4} items={[["Needed by", r.needed_by ? formatDate(r.needed_by) : null], ["Deliver to", r.location_name], ["Samples", r.samples_needed ? "Required before award" : "Not needed (repeat)"], ["Requisition", r.req_no ? <Link key="q" className="text-primary hover:underline" to={`/purchase/requisitions/${r.requisition_id}`}>{r.req_no}</Link> : null], ["Quotes in", `${quoted} of ${r.vendors.length}`]]} />
        <DrawerSection title="Items">
          <MiniTable rows={r.lines} columns={[{ label: "Item", render: (l) => l.label }, { label: "Quantity", align: "right", render: (l) => qty(l.qty, l.uom) },
            { label: "Awarded to", render: (l) => (l.awarded_supplier_name ? <span>{l.awarded_supplier_name}{l.po_no && <> · <span className="text-muted-foreground">{l.po_no}</span></>}{l.award_reason && <span className="block text-[11px] text-muted-foreground">Reason: {l.award_reason}</span>}</span> : "-") }]} />
        </DrawerSection>
        {r.status !== "draft" && activeVendors.length > 0 && (
          <DrawerSection title="Samples & quality checks">
            <MiniTable rows={r.lines} columns={[
              { label: "Item", render: (l) => <span className="font-medium">{l.label}</span> },
              ...activeVendors.map((v) => ({ label: v.supplier_name, render: (l: RfqLine) => {
                const s = sampleMap.get(`${v.id}-${l.id}`);
                const canAct = manage && ["sent", "part_awarded", "awarded"].includes(r.status);
                if (!s) {
                  return canAct ? <Button size="sm" variant="outline" className="h-7 text-xs" disabled={reqKey === `${v.id}-${l.id}`} onClick={() => void requestSample(v, l)}><FlaskConical className="h-3 w-3" /> Request sample</Button>
                    : <span className="text-muted-foreground">No sample</span>;
                }
                return (
                  <div className="min-w-[11rem] space-y-1.5 text-xs">
                    <SampleMarks sample={s} criteria={l.sample_criteria} size="full" />
                    {canAct && s.status === "requested" && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setDlg({ receiveSample: s })}>Mark received</Button>}
                    {canAct && s.status === "received" && <Button size="sm" className="h-7 text-xs" onClick={() => setDlg({ checkSample: { sample: s, line: l } })}><CheckCircle2 className="h-3 w-3" /> Check</Button>}
                    {canAct && s.status === "rejected" && (
                      <Button size="sm" variant="outline" className="h-7 text-xs" disabled={reqKey === `${v.id}-${l.id}`} onClick={() => void requestSample(v, l)}>
                        <FlaskConical className="h-3 w-3" /> Request replacement
                      </Button>
                    )}
                  </div>
                );
              } })),
            ]} />
          </DrawerSection>
        )}
        <DrawerSection title="Suppliers" action={r.status !== "draft" && r.vendors.length > 0 ? <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/rfqs/${r.id}`, r.rfq_no)}><Printer className="h-4 w-4" /> Print for all</Button> : undefined}>
          <div className="space-y-2">
            {r.vendors.map((v) => {
              const approvedSamples = r.samples.filter((s) => s.rfq_vendor_id === v.id && s.status === "approved");
              return (
              <div key={v.id} className="flex flex-wrap items-center gap-3 rounded border px-3 py-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium">{v.supplier_name} <StatusBadge value={v.status} /></p>
                  <p className="text-xs text-muted-foreground">
                    {v.status === "quoted" ? [v.lead_days !== null && `${v.lead_days} days`, v.freight ? `freight ${inr(v.freight, 0)}` : null, v.valid_until ? `valid till ${formatDate(v.valid_until)}${v.expired ? " (expired)" : ""}` : null, v.payment_terms].filter(Boolean).join(" · ")
                      : v.status === "declined" ? v.notes ?? "Declined" : "Waiting for their rate"}
                  </p>
                  {approvedSamples.length > 0 && (
                    <div className="space-y-1 pt-0.5">
                      {approvedSamples.map((sp) => {
                        const line = r.lines.find((l) => l.id === sp.rfq_line_id);
                        return (
                          <div key={sp.id}>
                            {r.lines.length > 1 && line && <span className="text-[11px] font-medium text-muted-foreground">{line.label}:</span>}
                            <SampleMarks sample={sp} criteria={line?.sample_criteria} size="compact" />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  {r.status !== "draft" && <Button size="sm" variant="outline" asChild><a href={waLink(v.mobile, rfqText(r, v))} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" /> WhatsApp</a></Button>}
                  {r.status !== "draft" && <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/rfqs/${r.id}?vendor=${v.supplier_id}`, `${r.rfq_no} - ${v.supplier_name}`)}><Printer className="h-4 w-4" /> Letter</Button>}
                  {manage && open && <Button size="sm" variant="outline" onClick={(event) => enterQuote(v, event.currentTarget)}>{v.status === "quoted" ? "Revise quote" : "Enter quote"}</Button>}
                  {manage && open && v.status === "invited" && <Button size="sm" variant="outline" onClick={() => setDlg({ decline: v })}>Declined</Button>}
                </div>
              </div>
              );
            })}
            {!r.vendors.length && <p className="rounded border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">No suppliers yet. Edit the RFQ or use Add supplier.</p>}
          </div>
        </DrawerSection>
        {!!r.pos.length && <DrawerSection title="Purchase orders made"><div className="flex flex-wrap gap-2 text-sm">{r.pos.map((p) => <Link key={p.id} className="rounded border px-2 py-1 hover:bg-muted" to={`/purchase/orders/${p.id}`}>{p.po_no} · {inr(p.total, 0)} · <StatusBadge value={p.status} /></Link>)}</div></DrawerSection>}
        {r.notes && <DrawerSection title="Notes"><p className="whitespace-pre-line text-sm">{r.notes}</p></DrawerSection>}
        {r.vendors.some((v) => v.quoted_at) && <DrawerSection title="Quote history" aside>
          <Facts items={r.vendors.filter((v) => v.quoted_at).map((v) => [v.supplier_name, formatDate(v.quoted_at)])} />
        </DrawerSection>}
        <DrawerSection title="Files">
          <AttachmentsPanel entityType="rfq" entityId={r.id} compact />
        </DrawerSection>
      </>}
      {r && dlg === "compare" && <CompareDialog rfq={r} onClose={() => setDlg(null)} onDone={(poId) => { refresh(); if (poId) navigate(`/purchase/orders/${poId}`); }} />}
      {r && dlg === "vendor" && <AddVendorDialog rfq={r} onClose={() => setDlg(null)} onDone={refresh} />}
      {r && typeof dlg === "object" && dlg && "quote" in dlg && <QuoteDialog rfq={r} vendor={dlg.quote} onClose={() => setDlg(null)} onDone={refresh} />}
      {r && typeof dlg === "object" && dlg && "receiveSample" in dlg && <SampleReceiveDialog sample={dlg.receiveSample} onClose={() => setDlg(null)} onDone={refresh} />}
      {r && typeof dlg === "object" && dlg && "checkSample" in dlg && <SampleCheckDialog sample={dlg.checkSample.sample} line={dlg.checkSample.line} onClose={() => setDlg(null)} onDone={refresh} />}
      {r && typeof dlg === "object" && dlg && "decline" in dlg && <ReasonDialog title={`${dlg.decline.supplier_name} declined`} submit="Mark as declined" optional destructive={false} label="What did they say?" onClose={() => setDlg(null)}
        onSubmit={async (reason) => { const x = await api.post(`/rfqs/${r.id}/vendors/${dlg.decline.id}/decline`, { reason: reason || null }); refresh(); return x; }} />}
      {r && dlg === "close" && <ReasonDialog title={`Close ${r.rfq_no}`} submit="Close RFQ" destructive={false} description="Nobody is chosen. The quotes stay for reference." onClose={() => setDlg(null)} onSubmit={async (reason) => { const x = await api.post(`/rfqs/${r.id}/close`, { reason }); refresh(); return x; }} />}
      {r && dlg === "cancel" && <ReasonDialog title={`Cancel ${r.rfq_no}`} submit="Cancel RFQ" onClose={() => setDlg(null)} onSubmit={async (reason) => { const x = await api.post(`/rfqs/${r.id}/cancel`, { reason }); refresh(); return x; }} />}
    </RecordDrawer>
  );
}

function AddVendorDialog({ rfq, onClose, onDone }: { rfq: Rfq; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState<{ id: number; name: string } | null>(null);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Add a supplier to ${rfq.rfq_no}`} size="sm" submitLabel="Add supplier" disabled={!v}
      onSubmit={async () => { const r = await api.post(`/rfqs/${rfq.id}/vendors`, { supplier_id: v!.id }); onDone(); return r; }}>
      <Field label="Supplier" required><PartyPicker role="supplier" value={v?.id} selectedLabel={v?.name} onChange={(p) => setV(p ? { id: p.id, name: p.name } : null)} /></Field>
    </FormDialog>
  );
}

export function QuoteDialog({ rfq, vendor, onClose, onDone }: { rfq: Rfq; vendor: RfqVendor; onClose: () => void; onDone: () => void }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const existing = new Map(vendor.quotes.map((q) => [q.rfq_line_id, q]));
  const [rows, setRows] = useState(rfq.lines.map((l) => {
    const q = existing.get(l.id);
    return { rfq_line_id: l.id, label: l.label, uom: l.uom, qty: l.qty, awarded: l.awarded_supplier_id !== null, rate: q ? String(q.rate) : "", discount_pct: q ? String(q.discount_pct || "") : "", tax_rate: q ? String(q.tax_rate) : "" };
  }));
  const [head, setHead] = useState({
    lead_days: vendor.lead_days !== null ? String(vendor.lead_days) : "",
    valid_until: vendor.valid_until ?? "",
    freight: vendor.freight ? String(vendor.freight) : "",
    payment_mode: (vendor.payment_mode ?? "credit") as "credit" | "advance" | "on_delivery",
    credit_days: vendor.credit_days !== null && vendor.credit_days !== undefined ? String(vendor.credit_days) : "",
    advance_pct: vendor.advance_pct !== null && vendor.advance_pct !== undefined ? String(vendor.advance_pct) : "",
    payment_terms: vendor.payment_terms ?? "",
    notes: vendor.notes ?? "",
  });
  const total = rows.reduce((s, x) => s + (Number(x.rate) > 0 ? x.qty * Number(x.rate) * (1 - Number(x.discount_pct || 0) / 100) : 0), 0);
  return (
    <FormDialog summary={<FormSummary rows={[
      { label: "Goods before GST", value: inr(total) },
      { label: "Freight", value: inr(Number(head.freight) || 0) },
    ]} />} open onOpenChange={(o) => !o && onClose()} title={`Quote from ${vendor.supplier_name}`} size="xl" submitLabel="Save quote" onFieldErrors={setErrors}
      description="Enter a rate only for the items they quoted; leave the others blank."
      onSubmit={async () => {
        const lines = rows.filter((x) => Number(x.rate) > 0).map((x) => ({ rfq_line_id: x.rfq_line_id, rate: x.rate, discount_pct: x.discount_pct || 0, tax_rate: x.tax_rate === "" ? undefined : x.tax_rate }));
        const r = await api.post(`/rfqs/${rfq.id}/vendors/${vendor.id}/quote`, {
          lead_days: head.lead_days || null,
          valid_until: head.valid_until || null,
          freight: head.freight || 0,
          payment_mode: head.payment_mode,
          credit_days: head.payment_mode === "on_delivery" ? 0 : (head.credit_days !== "" ? Number(head.credit_days) : null),
          advance_pct: head.payment_mode === "advance" && head.advance_pct !== "" ? Number(head.advance_pct) : null,
          payment_terms: head.payment_terms || null,
          notes: head.notes || null,
          lines,
        });
        onDone();
        return r;
      }}>
      <MiniTable rows={rows} columns={[
        { label: "Item", render: (x) => <span>{x.label}{x.awarded && <Badge variant="secondary" className="ml-2 text-[10px]">Awarded</Badge>}</span> },
        { label: "Qty", align: "right", render: (x) => qty(x.qty, x.uom) },
        { label: "Rate ₹", width: "w-36 min-w-[9rem]", align: "right", render: (x) => <MoneyInput value={x.rate} disabled={x.awarded} onChange={(v) => setRows(rows.map((y) => (y === x ? { ...y, rate: v } : y)))} /> },
        { label: "Disc %", width: "w-24 min-w-[6rem]", align: "right", render: (x) => <PercentInput value={x.discount_pct} disabled={x.awarded} onChange={(v) => setRows(rows.map((y) => (y === x ? { ...y, discount_pct: v } : y)))} /> },
        { label: "GST %", width: "w-24 min-w-[6rem]", align: "right", render: (x) => <PercentInput value={x.tax_rate} disabled={x.awarded} placeholder="item" onChange={(v) => setRows(rows.map((y) => (y === x ? { ...y, tax_rate: v } : y)))} /> },
      ]} />
      {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
      <FieldGroup title="Delivery and payment">
        <Field label="Lead time (days)" error={errors.lead_days}><NumberStepper uom="days" value={head.lead_days} onChange={(v) => setHead({ ...head, lead_days: v })} /></Field>
        <Field label="Rate valid until" error={errors.valid_until}><DateInput value={head.valid_until} onChange={(v) => setHead({ ...head, valid_until: v })} presets={["today", "+7", "+30"]} /></Field>
        <Field label="Freight ₹" error={errors.freight}><MoneyInput value={head.freight} onChange={(v) => setHead({ ...head, freight: v })} /></Field>
        <Field label="Payment mode" className="sm:col-span-2">
          <SegmentedControl
            size="sm"
            ariaLabel="Payment mode"
            value={head.payment_mode}
            onChange={(v) => setHead({ ...head, payment_mode: v as typeof head.payment_mode })}
            options={[
              { value: "credit", label: "Credit" },
              { value: "advance", label: "Advance" },
              { value: "on_delivery", label: "On delivery" },
            ]}
          />
        </Field>
        {head.payment_mode !== "on_delivery" && (
          <Field label="Credit days" error={errors.credit_days}><NumberStepper uom="days" min={0} max={365} value={head.credit_days} onChange={(v) => setHead({ ...head, credit_days: v })} /></Field>
        )}
        {head.payment_mode === "advance" && (
          <Field label="Advance %" error={errors.advance_pct}><PercentInput max={100} value={head.advance_pct} onChange={(v) => setHead({ ...head, advance_pct: v })} /></Field>
        )}
      </FieldGroup>
      <FieldGroup title="More details" cols={1} collapsible summary={head.payment_terms || head.notes || undefined}>
        <Field label="Payment terms"><Textarea rows={2} value={head.payment_terms} onChange={(e) => setHead({ ...head, payment_terms: e.target.value })} placeholder="30 days credit from the bill" /></Field>
        <Field label="Remarks"><Textarea rows={2} value={head.notes} onChange={(e) => setHead({ ...head, notes: e.target.value })} placeholder="Rates hold for orders above 500 m" /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

function SampleReceiveDialog({ sample, onClose, onDone }: { sample: RfqSample; onClose: () => void; onDone: () => void }) {
  const [sampleRef, setSampleRef] = useState(sample.sample_ref ?? "");
  const [receivedOn, setReceivedOn] = useState(todayIso());
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Sample received · ${sample.sample_no}`} size="sm" submitLabel="Mark received"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/rfq-samples/${sample.id}/receive`, { sample_ref: sampleRef.trim() || null, received_on: receivedOn }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Swatch / sample tag ref" hint="Tag or sticker code on the sample"><Input autoFocus className="max-w-xs" value={sampleRef} onChange={(e) => setSampleRef(e.target.value)} placeholder="SW-01" /></Field>
        <Field label="Received on"><DateInput value={receivedOn} onChange={setReceivedOn} presets={["today", "yesterday"]} /></Field>
      </div>
    </FormDialog>
  );
}

function SampleCheckDialog({ sample, line, onClose, onDone }: { sample: RfqSample; line: RfqLine; onClose: () => void; onDone: () => void }) {
  const criteria = line.sample_criteria ?? [{ key: "quality", label: "Quality" }];
  const [rows, setRows] = useState(() => criteria.map((c) => {
    const prev = sample.checks.find((x) => x.criterion === c.key);
    return { criterion: c.key, label: c.label, needs_value: !!c.needs_value, placeholder: c.placeholder, value: prev?.value ?? "", ok: prev ? prev.ok : true };
  }));
  const [score, setScore] = useState(String(sample.score ?? 4));
  const [decision, setDecision] = useState<"approved" | "rejected">("approved");
  const [notes, setNotes] = useState(sample.notes ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Check sample · ${sample.sample_no}`} confirmSubmit={{ title: (`Check sample · ${sample.sample_no}`) + "?", body: "This records the sample decision for this supplier and makes it available for awarding.", confirmLabel: decision === "approved" ? "Approve sample" : "Reject sample" }} size="md"
      description={`${line.label}${sample.sample_ref ? ` · ref ${sample.sample_ref}` : ""}`} submitLabel={decision === "approved" ? "Approve sample" : "Reject sample"}
      disabled={decision === "rejected" && !notes.trim()} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/rfq-samples/${sample.id}/check`, {
          checks: rows.map((x) => ({ criterion: x.criterion, value: x.value.trim() || null, ok: x.ok })),
          score: Number(score), decision, notes: notes.trim() || null,
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="space-y-2">
        {rows.map((row, idx) => (
          <div key={row.criterion} className="flex flex-wrap items-center gap-3 rounded border px-3 py-2">
            <label className="flex min-w-[10rem] items-center gap-2 text-sm font-medium">
              <Checkbox checked={row.ok} onCheckedChange={(v) => setRows(rows.map((x, i) => (i === idx ? { ...x, ok: !!v } : x)))} />
              {row.label}
            </label>
            {row.needs_value && (
              <Input className="h-8 max-w-[12rem]" aria-label={`${row.label} — value`} value={row.value} placeholder={row.placeholder ?? "Value"}
                onChange={(e) => setRows(rows.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))} />
            )}
            <span className="ml-auto text-xs text-muted-foreground">{row.ok ? "OK" : "Issue"}</span>
          </div>
        ))}
      </div>
      <Field label="Score (1 to 5)" required><ChoiceChips value={score} onChange={(v) => setScore(String(v))} options={["1", "2", "3", "4", "5"].map((n) => ({ value: n, label: `${n}/5` }))} /></Field>
      <Field label="Decision" required><ChoiceChips value={decision} onChange={(v) => setDecision(v as "approved" | "rejected")} options={[{ value: "approved", label: "Approve" }, { value: "rejected", label: "Reject" }]} /></Field>
      <Field label={decision === "rejected" ? "Reason for rejecting" : "Notes"} required={decision === "rejected"} error={errors.notes}>
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={decision === "rejected" ? "Explain why this sample failed" : "Shade, hand feel or QC remarks"} />
      </Field>
      <div className="rounded-lg border bg-muted/20 p-3">
        <AttachmentsPanel entityType="rfq_sample" entityId={sample.id} kind="photo" accept="image/*" title="Swatch photo" compact />
      </div>
    </FormDialog>
  );
}

/** The comparison grid: landed cost includes GST + freight share; samples, badges and override reasons guide awarding. */
export function CompareDialog({ rfq, onClose, onDone }: { rfq: Rfq; onClose: () => void; onDone: (poId?: number) => void }) {
  const { can } = useAuth();
  const canApproveOverride = can("purchase.approve");
  const [cmp, setCmp] = useState<Compare | null>(null);
  const [loc, setLoc] = useState<number | null>(rfq.location_id);
  const [choice, setChoice] = useState<Record<number, number | null>>({});
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [confirmExpired, setConfirmExpired] = useState(false);
  useEffect(() => {
    api.get<Compare>(`/rfqs/${rfq.id}/compare`).then((r) => {
      setCmp(r.data);
      const init: Record<number, number | null> = {};
      for (const l of r.data.lines) init[l.rfq_line_id] = l.awarded_supplier_id ?? l.recommended_supplier_id ?? l.quotes.find((q) => q.sample?.status !== "rejected" && q.lowest_price)?.supplier_id ?? null;
      setChoice(init);
    }).catch((e) => toast.error(errorMessage(e)));
  }, [rfq.id]);
  if (!cmp) return null;
  const quoted = cmp.vendors.filter((v) => v.status === "quoted");
  const todo = cmp.lines.filter((l) => !l.awarded_supplier_id);
  const picked = todo.filter((l) => choice[l.rfq_line_id]);
  const chosenValue = picked.reduce((s, l) => s + (l.quotes.find((q) => q.supplier_id === choice[l.rfq_line_id])?.amount ?? 0), 0);
  const hasExpiredChoice = picked.some((l) => l.quotes.find((q) => q.supplier_id === choice[l.rfq_line_id])?.expired);
  const reasonNeededFor = (l: Compare["lines"][number]) => {
    const sid = choice[l.rfq_line_id];
    if (!sid) return { needed: false, needsPerm: false, label: "" };
    const q = l.quotes.find((x) => x.supplier_id === sid);
    const notApproved = cmp.samples_needed && q?.sample?.status !== "approved";
    const notRec = l.recommended_supplier_id !== null && l.recommended_supplier_id !== sid;
    if (!notApproved && !notRec) return { needed: false, needsPerm: false, label: "" };
    const label = notApproved ? "Awarding without an approved sample" : "Choosing a supplier other than the recommended one";
    return { needed: true, needsPerm: notApproved && !canApproveOverride, label };
  };
  const missingReason = picked.some((l) => { const n = reasonNeededFor(l); return n.needed && !(reasons[l.rfq_line_id] ?? "").trim(); });
  const missingPerm = picked.some((l) => reasonNeededFor(l).needsPerm);
  const allTo = (supplierId: number) => {
    const next = { ...choice };
    for (const l of todo) {
      const q = l.quotes.find((x) => x.supplier_id === supplierId);
      if (q && q.sample?.status !== "rejected") next[l.rfq_line_id] = supplierId;
    }
    setChoice(next);
  };
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Compare quotes - ${rfq.rfq_no}`} confirmSubmit={{ title: `Award ${picked.length} item${picked.length === 1 ? "" : "s"} · ${rfq.rfq_no}?`, body: "The selected items will be awarded to the chosen suppliers and purchase orders will be created.", confirmLabel: todo.length ? `Award ${picked.length} item${picked.length === 1 ? "" : "s"}` : "Nothing left to award" }} size="xl"
      submitLabel={todo.length ? `Award ${picked.length} item${picked.length === 1 ? "" : "s"}` : "Nothing left to award"}
      disabled={!picked.length || missingReason || missingPerm || (hasExpiredChoice && !confirmExpired)}
      description="Landed rate = net rate + GST + freight share per unit. Recommended follows quality approval first, then lowest landed cost."
      footerNote={<span>Chosen goods value {inr(chosenValue)} before GST</span>}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ purchase_orders: { id: number }[] }>(`/rfqs/${rfq.id}/award`, {
          location_id: loc,
          confirm_expired: confirmExpired,
          awards: picked.map((l) => ({ rfq_line_id: l.rfq_line_id, supplier_id: choice[l.rfq_line_id], reason: reasons[l.rfq_line_id]?.trim() || null })),
        }, { idempotencyKey });
        onDone(r.data.purchase_orders[0]?.id);
        return r;
      }}>
      {!rfq.location_id && <Field label="Deliver the POs to" required><PurchaseLocationSelect value={loc} onChange={setLoc} /></Field>}
      {missingPerm && <p className="rounded border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">Awarding a line without an approved sample needs someone with Purchase Approval permission.</p>}
      {hasExpiredChoice && (
        <label className="flex cursor-pointer items-start gap-2 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <Checkbox className="mt-0.5" checked={confirmExpired} onCheckedChange={(v) => setConfirmExpired(v === true)} />
          <span>One or more selected quotes are past their validity date. Confirm awarding an expired quote anyway, or revise the quote first.</span>
        </label>
      )}
      <CardTable>
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr><th className="px-3 py-2 text-left">Item</th>{quoted.map((v) => (
              <th key={v.rfq_vendor_id} className="min-w-[11rem] px-3 py-2 text-left align-bottom">
                <span className="block text-sm font-semibold text-foreground">{v.name}</span>
                {v.lead_days !== null ? `${v.lead_days} days` : "lead ?"}{v.payment_terms ? ` · ${v.payment_terms}` : ""}{v.valid_until ? ` · till ${formatDate(v.valid_until)}` : ""}{v.expired && <span className="ml-1 font-semibold text-destructive">expired</span>}
              </th>))}</tr>
          </thead>
          <tbody>
            {cmp.lines.map((l) => {
              const reqReason = !l.awarded_supplier_id ? reasonNeededFor(l) : { needed: false, needsPerm: false, label: "" };
              return (
              <tr key={l.rfq_line_id} className="border-t align-top">
                <td className="px-3 py-2">
                  <span className="font-medium">{l.label}</span>
                  <span className="block text-xs text-muted-foreground">{qty(l.qty, l.uom)}</span>
                  {l.awarded_supplier_name && <Badge className="mt-1 bg-success/10 text-success hover:bg-success/10">Awarded to {l.awarded_supplier_name}</Badge>}
                  {l.award_reason && <span className="mt-1 block text-[11px] text-muted-foreground">Reason: {l.award_reason}</span>}
                  {!l.awarded_supplier_id && choice[l.rfq_line_id] !== null && choice[l.rfq_line_id] !== undefined && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="mt-1.5 h-7 px-2 text-xs"
                      onClick={() => setChoice({ ...choice, [l.rfq_line_id]: null })}
                    >
                      Leave open
                    </Button>
                  )}
                  {reqReason.needed && (
                    <div className="mt-2 space-y-1">
                      <span className="block text-[11px] font-medium text-warning">{reqReason.label}</span>
                      <Input className="h-8 text-xs" aria-label={`Reason — ${l.label}`} value={reasons[l.rfq_line_id] ?? ""} placeholder="e.g. Better shade match"
                        onChange={(e) => setReasons({ ...reasons, [l.rfq_line_id]: e.target.value })} />
                    </div>
                  )}
                </td>
                {quoted.map((v) => {
                  const q = l.quotes.find((x) => x.supplier_id === v.supplier_id);
                  if (!q) return <td key={v.rfq_vendor_id} className="px-3 py-2 text-muted-foreground">-</td>;
                  const on = choice[l.rfq_line_id] === v.supplier_id;
                  const rejected = q.sample?.status === "rejected";
                  return (
                    <td key={v.rfq_vendor_id} className={cn("px-3 py-2", q.recommended && "bg-success/10", on && "ring-2 ring-inset ring-primary/50", (q.expired || rejected) && "opacity-60")}>
                      <div className="space-y-1.5">
                        {!l.awarded_supplier_id && (
                          <Button
                            type="button"
                            size="sm"
                            role="radio"
                            aria-checked={on}
                            variant={on ? "default" : "outline"}
                            disabled={rejected}
                            title={rejected ? "Sample was rejected" : on ? "Click to leave this line open" : undefined}
                            onClick={() => setChoice({ ...choice, [l.rfq_line_id]: on ? null : v.supplier_id })}
                          >
                            {on ? "Selected" : "Pick quote"}
                          </Button>
                        )}
                        <div className="space-y-0.5">
                          <span className={cn("block text-base font-semibold tabular-nums", q.recommended && "text-success")}>{inr(q.landed_rate)} <span className="text-[11px] font-normal text-muted-foreground">landed</span></span>
                          <span className="block text-[11px] text-muted-foreground">Net {inr(q.net_rate)} · GST {q.tax_rate}%{q.freight_per_unit > 0 ? ` · + ${inr(q.freight_per_unit)} frt` : ""}</span>
                          {q.sample ? (
                            <SampleMarks sample={q.sample} criteria={l.sample_criteria} size="compact" />
                          ) : (cmp.samples_needed && <span className="block text-[11px] text-muted-foreground">No sample</span>)}
                          <span className="flex flex-wrap gap-1 pt-0.5">
                            {q.recommended && <Badge className="bg-success/10 text-success hover:bg-success/10">Recommended</Badge>}
                            {q.lowest_price && <Badge variant="secondary">Lowest price</Badge>}
                            {q.best_quality && <Badge variant="secondary">Best quality</Badge>}
                            {q.fastest && <Badge variant="outline" className="gap-1"><Clock className="h-3 w-3" /> Fastest</Badge>}
                          </span>
                        </div>
                      </div>
                    </td>
                  );
                })}
              </tr>
              );
            })}
          </tbody>
          <tfoot className="border-t bg-muted/30 text-xs">
            <tr><td className="px-3 py-2 font-semibold">Total (goods + GST + freight)</td>{quoted.map((v) => (
              <td key={v.rfq_vendor_id} className="px-3 py-2"><span className="block text-sm font-semibold tabular-nums">{inr(v.total)}</span>{v.covers_all ? "quoted every item" : `${v.lines_quoted} of ${cmp.lines.length} items`}{v.freight ? ` · freight ${inr(v.freight, 0)}` : ""}
                {v.covers_all && todo.length === cmp.lines.length && <Button type="button" size="sm" variant="outline" className="mt-1 w-full" onClick={() => allTo(v.supplier_id)}><Trophy className="h-3.5 w-3.5" /> Award all to {v.name.split(" ")[0]}</Button>}</td>))}</tr>
          </tfoot>
        </table>
      </CardTable>
    </FormDialog>
  );
}
