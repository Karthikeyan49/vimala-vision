import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { reqNextStep } from "@/lib/nextSteps";
import { useEffect, useMemo, useRef, useState } from "react";
import { confirmAction } from "@/lib/confirm";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Ban, CheckCircle2, Grid3X3, Lock, Pencil, Plus, Scale, Send, ShoppingCart, ThumbsDown, ThumbsUp, Truck } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormSummary } from "@/components/erp/FormSections";
import { FormRoute } from "@/components/erp/formSurface";
import { useRecordSurface } from "@/components/erp/recordSurface";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { Pipeline } from "@/components/erp/Pipeline";
import { LineEditor } from "@/components/erp/LineEditor";
import { ItemPicker, LocationSelect, PartyPicker, VariantPicker, type ItemHit } from "@/components/erp/Pickers";
import { PurchaseLocationSelect } from "./PurchaseLocations";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { DateInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SizeQtyGrid, SwitchRow } from "@/components/forms";
import { RecordCombobox } from "@/components/RecordCombobox";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, formatDate, inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { lineQuantity, purchaseSteps } from "./shared";
import { AttachmentsPanel } from "./AttachmentsPanel";

interface ReqRow { id: number; req_no: string; location_name: string; needed_by: string | null; priority: string; status: string; requested_by_name: string | null; line_count: number; uoms?: string | null; asked_qty: number; ordered_qty: number; pending_qty: number; overdue: boolean; created_at: string }
interface ReqLine { id: number; variant_id: number; label: string; uom: string; qty: number; ordered_qty: number; closed_qty: number; covered_qty: number; pending_qty: number; covered_by_transfer_no: string | null; transfer_links?: { id: number; transfer_id: number; transfer_no: string; status: string; qty: number }[]; notes: string | null; est_rate: number; stock_elsewhere: { location_id: number; location_name: string; available: number }[] }
export interface Req {
  id: number; req_no: string; location_id: number; location_name: string; location_type?: string; needed_by: string | null; priority: string; notes: string | null; status: string; approval_id: number | null; reject_note: string | null; close_reason: string | null;
  created_by: number; requested_by_name: string | null; version: number; est_value: number; lines: ReqLine[]; pos: { id: number; po_no: string; status: string; total: number; supplier_name: string }[]; rfqs: { id: number; rfq_no: string; status: string }[];
  approval: { id: number; status: string; decision_note: string | null; decided_by_name: string | null } | null;
}
interface FormLine { variant_id: number | null; label?: string; uom?: string; qty: string; notes: string; model?: ItemHit | null; sizes?: Record<string, string>; sizeList?: { id: number; label: string; line: string }[] }

const TABS = [["", "All", "all"], ["approval", "To approve", "approval"], ["approved", "Approved (to order)", "approved"], ["ordered", "Ordered", "ordered"], ["draft", "Drafts", "draft"], ["closed", "Closed / Cancelled", "closed"]];

function fmtReqQty(n: number, uoms?: string | null): string {
  const parts = (uoms ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 1) return qty(n, parts[0]);
  return qty(n);
}

/** PU-03 Requisitions - a shop, the warehouse or a unit asks for items; approved requests become POs, quote requests or transfers. */
export default function Requisitions() {
  const { can } = useAuth();
  const ask = can(["purchase.requisition", "purchase.manage"]);
  const list = useServerList<ReqRow, CountsSummary>(listFetcher("/requisitions"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "location_id"], tabKeys: ["status"] });
  const navigate = useNavigate();
  const counts = list.summary?.counts ?? {};
  useOpenRedirect((id) => `/purchase/requisitions/${id}`);   // an old ?open= link

  const columns: Column<ReqRow>[] = [
    { key: "no", label: "Requisition", sortKey: "req_no", render: (r) => <div data-list-cell=""><p><strong>{r.req_no}</strong></p></div> },
    { key: "loc", label: "Location", sortKey: "location", render: (r) => r.location_name },
    { key: "needed", label: "Needed by", sortKey: "needed", render: (r) => <span className={r.overdue ? "font-semibold text-destructive" : ""}>{r.needed_by ? formatDate(r.needed_by) : "-"}</span> },
    { key: "created", label: "Created", sortKey: "date", render: (r) => <span>{formatDate(r.created_at)}<small className="block text-muted-foreground">{r.requested_by_name}</small></span> },
    { key: "asked", minor: true, label: "Asked / ordered", align: "right", render: (r) => <span>{fmtReqQty(r.asked_qty, r.uoms)} / {fmtReqQty(r.ordered_qty, r.uoms)}<small className="block text-muted-foreground">{r.line_count} {r.line_count === 1 ? "item" : "items"}</small></span> },
    { key: "pending", label: "Pending", align: "right", render: (r) => (r.pending_qty > 0 && !["draft", "rejected", "cancelled", "closed"].includes(r.status) ? <strong>{fmtReqQty(r.pending_qty, r.uoms)}</strong> : "-") },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <span><StatusBadge value={r.status} /><small className="mt-1 block"><StatusBadge value={r.priority} /></small></span> },
  ];
  return (
    <Screen code="PU-03" title="Requisitions" description="Request items, approve them, then order them or cover them from stock."
      actions={ask ? <Button onClick={() => navigate("/purchase/requisitions/new")}><Plus className="h-4 w-4" /> New requisition</Button> : undefined}>
      <div>
        <ListTabs ariaLabel="Requisition status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)} tabs={TABS.map(([v, l, k]) => ({ value: v, label: l, count: counts[k] }))} />
        <ListShell list={list} columns={columns} searchPlaceholder="Search requisition, location or item…" rowHref={(r) => `/purchase/requisitions/${r.id}`}
          rowLabel={(r) => r.req_no} rowActions={can("purchase.manage") ? (r) => ["draft", "rejected"].includes(r.status) &&
            <DropdownMenuItem onSelect={() => navigate(`/purchase/requisitions/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem> : undefined}
          mainFilter={<LocationSelect aria-label="Location" placeholder="All locations" create={false} mine includeInactive
            value={Number(list.filters.location_id) || null} onChange={(v) => list.setFilter("location_id", v ? String(v) : "")} />} itemLabel="requisitions" rowClassName={(r) => (r.overdue ? "bg-destructive/5" : undefined)} />
      </div>
    </Screen>
  );
}

const blankLine = (): FormLine => ({ variant_id: null, qty: "", notes: "" });
/** A new requisition as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newReq = (): Record<string, any> => ({ location_id: null as number | null, needed_by: "", priority: "normal", notes: "", lines: [blankLine()] });

/** A saved requisition (GET /requisitions/{id}) as the form edits it. */
// eslint-disable-next-line react-refresh/only-export-components
export const reqToForm = (r: Req): Record<string, any> => ({ ...r, lines: r.lines.map((l) => ({ variant_id: l.variant_id, label: l.label, uom: l.uom, qty: String(l.qty), notes: l.notes ?? "" })) });

/** PU-03 requisition form — on its own page (RequisitionFormPage). Supports size-grid entry & free-stock context (GA2-09). */
export function ReqForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id: number) => void }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [send, setSend] = useState(true);
  const [stockHere, setStockHere] = useState<Record<string, { available: number; on_hand: number; reserved: number }>>({});
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const lines: FormLine[] = form.lines;
  const variantIds = lines.map((l) => l.variant_id).filter(Boolean).join(",");
  useEffect(() => {
    if (!form.location_id || !variantIds) { setStockHere({}); return; }
    api.get<{ stock: Record<string, { available: number; on_hand: number; reserved: number }> }>("/requisitions/stock-context", { location_id: form.location_id, variant_ids: variantIds })
      .then((r) => setStockHere(r.data.stock ?? {}))
      .catch(() => setStockHere({}));
  }, [form.location_id, variantIds]);

  const expandModel = (l: FormLine): FormLine[] => {
    if (!l.model || !l.sizeList) return [];
    return l.sizeList.filter((z) => Number(l.sizes?.[String(z.id)]) > 0).map((z) => ({
      variant_id: z.id, label: z.line, uom: l.model!.uom, qty: l.sizes![String(z.id)], notes: l.notes,
    }));
  };
  const applyModel = (idx: number) => {
    const added = expandModel(lines[idx]);
    if (!added.length) return;
    const next = lines.filter((_, j) => j !== idx);
    next.splice(Math.min(idx, next.length), 0, ...added);
    set("lines", next);
  };
  const itemCount = lines.flatMap((l) => l.model ? expandModel(l) : [l]).filter((l) => l.variant_id).length;
  return (
    <FormDialog summary={<FormSummary rows={[
      { label: "Items", value: itemCount },
      { label: "Priority", value: form.priority === "urgent" ? "Urgent" : "Normal" },
    ]}>
      <SwitchRow label="Send for approval now" hint="Off saves a draft" checked={send} onChange={setSend} />
    </FormSummary>} open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.req_no}` : "New requisition"} size="xl" submitLabel={send ? "Send for approval" : "Save draft"} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const all = lines.flatMap((l) => (l.model ? expandModel(l) : [l]));
        const body = {
          location_id: form.location_id, needed_by: form.needed_by || null, priority: form.priority, notes: form.notes || null, submit: send, version: form.version,
          lines: all.filter((l) => l.variant_id).map((l) => ({ variant_id: l.variant_id, qty: l.qty, notes: l.notes || null })),
        };
        const r = form.id ? await api.put<{ id: number }>(`/requisitions/${form.id}`, body) : await api.post<{ id: number }>("/requisitions", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}>
      <FieldGroup title="Request details">
        <Field label="Needed at" required error={errors.location_id}><LocationSelect value={form.location_id} onChange={(v) => set("location_id", v)} mine /></Field>
        <Field label="Needed by" error={errors.needed_by}><DateInput min={todayIso()} value={form.needed_by ?? ""} onChange={(v) => set("needed_by", v)} presets={["today", "+7", "+30"]} /></Field>
      </FieldGroup>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="w-full sm:w-64">
          <ItemPicker value={null} types={["garment", "cut_kit", "essential"]} placeholder="+ Add sized model…" onChange={(it) => {
            if (!it) return;
            set("lines", [...lines.filter((l) => l.variant_id || l.model), { variant_id: null, qty: "", notes: "", model: it, sizes: {}, sizeList: undefined }]);
          }} />
        </div>
      </div>
      <LineEditor<FormLine> lines={lines} onChange={(l) => set("lines", l)} blank={blankLine} addLabel="Add item"
        below={(l, u, i) => (l.model ? <ReqSizeRow line={l} update={u} onApply={() => applyModel(i)} /> : null)}
        columns={[
          { label: "Item", width: "min-w-[14rem]", render: (l, u) => (l.model
            ? <span className="block py-2 text-sm font-medium">{l.model.name} <span className="text-xs font-normal text-muted-foreground">(by size ↓)</span></span>
            : <VariantPicker value={l.variant_id} selectedLabel={l.label} onChange={(v) => u({ variant_id: v?.id ?? null, label: v?.label, uom: v?.uom })} />) },
          { label: "Free here", width: "w-28 min-w-[6.5rem]", align: "right", render: (l) => {
            if (!l.variant_id || !form.location_id) return <span className="text-muted-foreground">—</span>;
            const st = stockHere[String(l.variant_id)];
            return <span className="text-xs tabular-nums text-muted-foreground">{qty(st?.available ?? 0, l.uom)}</span>;
          } },
          { label: "Qty (m / pc)", width: "w-36 min-w-[9rem]", align: "right", render: (l, u) => (l.model ? <span className="text-xs text-muted-foreground">by size ↓</span> : <NumberStepper uom={l.uom} min={0} value={l.qty} onChange={(v) => u({ qty: v })} />) },
          { label: "Note", width: "w-56 min-w-[11rem]", render: (l, u) => <Input className="h-9" value={l.notes} onChange={(e) => u({ notes: e.target.value })} placeholder="Shade, school, size…" /> },
        ]} />
      {errors.lines && <p className="text-sm text-destructive">{errors.lines}</p>}
      <FieldGroup title="More details" collapsible summary={form.notes || (form.priority === "urgent" ? "Urgent" : undefined)} forceOpen={!!errors.notes || !!errors.priority}>
        <Field label="Priority" error={errors.priority}><SegmentedControl value={form.priority} onChange={(v) => set("priority", v)} options={[{ value: "normal", label: "Normal" }, { value: "urgent", label: "Urgent" }]} /></Field>
        <Field label="Notes" className="sm:col-span-2" error={errors.notes}><Textarea rows={2} value={form.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

function ReqSizeRow({ line, update, onApply }: { line: FormLine; update: (p: Partial<FormLine>) => void; onApply: () => void }) {
  const m = line.model!;
  const detail = useFetch<{ variants: { id: number; variant_sku: string; size: string | null; colour: string | null; tier: string | null; is_active: boolean }[] }>(`/items/${m.id}`);
  const variants = useMemo(() => (detail.data?.variants ?? []).filter((v) => v.is_active), [detail.data]);
  useEffect(() => {
    if (!detail.data) return;
    update({
      sizeList: variants.map((v) => ({
        id: v.id,
        label: v.size || v.tier || v.colour || v.variant_sku,
        line: [m.name, v.size, v.colour, v.tier].filter(Boolean).join(" · "),
      })),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);
  const cells = line.sizeList ?? [];
  const chosen = cells.filter((z) => Number(line.sizes?.[String(z.id)]) > 0);
  return (
    <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
      <p className="text-xs font-medium">{m.name} — enter quantities by size</p>
      {!cells.length ? <p className="text-xs text-muted-foreground">Loading sizes…</p>
        : <SizeQtyGrid uom={m.uom} sizes={cells.map((z) => ({ key: String(z.id), label: z.label }))} values={line.sizes ?? {}} onChange={(v) => update({ sizes: v })} onEnter={onApply} autoFocus />}
      <Button type="button" size="sm" disabled={!chosen.length} onClick={onApply}><Grid3X3 className="h-4 w-4" /> Add {chosen.length} size line{chosen.length === 1 ? "" : "s"}</Button>
    </div>
  );
}

/** The requisition's details: a full page at /purchase/requisitions/:id (RequisitionDetailPage). */
export function ReqDrawer({ id, onClose, onChanged, onEdit }: { id: number | null; onClose: () => void; onChanged: () => void; onEdit: (r: Req) => void }) {
  const { can, user, role } = useAuth();
  const navigate = useNavigate();
  const { data: r, loading, error, reload } = useRecord<Req>("/requisitions", id);
  const page = useRecordSurface();
  const [params, setParams] = useSearchParams();
  const [dlg, setDlg] = useState<null | "po" | "rfq" | "close" | "cancel" | "reject" | { cover: ReqLine }>(null);
  const refresh = () => { void reload(); onChanged(); };
  const mine = !!r && r.created_by === user?.user_id;
  // The owner may approve a requisition they raised themselves; anyone else needs a second person.
  const selfApprove = mine && ownerSelfApproves(role ?? user?.role);
  const canChange = !!r && (mine || can("purchase.manage"));
  const orderable = !!r && ["approved", "part_converted"].includes(r.status) && r.lines.some((l) => l.pending_qty > 0);
  const act = async (fn: () => Promise<{ message?: string }>) => { try { const x = await fn(); toast.success(x.message ?? "Done"); refresh(); } catch (e) { toast.error(errorMessage(e)); } };
  const step = r ? reqNextStep(r) : null;
  const draftPo = r?.pos.find((p) => p.status === "draft");
  const createOrder = (trigger: HTMLElement) => {
    if (!page) { setDlg("po"); return; }
    const next = new URLSearchParams(params);
    next.set("action", "order");
    setParams(next);
    const main = trigger.closest("main");
    if (main) main.scrollTop = 0;
  };
  const finishOrder = (poId?: number) => {
    refresh();
    if (poId) navigate(`/purchase/orders/${poId}?confirm=place`);
  };
  if (page && r && params.get("action") === "order" && orderable && can("purchase.manage")) {
    return <FormRoute backTo={`/purchase/requisitions/${r.id}`} backLabel={r.req_no} code="PU-03">
      <ToPoDialog req={r} onClose={() => navigate(`/purchase/requisitions/${r.id}`, { replace: true })} onDone={finishOrder} />
    </FormRoute>;
  }
  const stepButton = !r || !step ? null
    : step.action === "submit" && canChange ? <Button size="sm" onClick={() => act(() => api.post(`/requisitions/${r.id}/submit`, {}))}><Send className="h-4 w-4" /> Send for approval</Button>
    : step.action === "approve" && r.approval_id && can("purchase.approve") && (!mine || selfApprove) ? <Button size="sm" onClick={async () => { if (await confirmAction({ title: `Approve ${r.req_no}?`, body: "This requisition will be approved for purchasing or stock fulfilment.", confirmLabel: "Approve" })) await act(() => api.post(`/approvals/${r.approval_id}/approve`, {})); }}><ThumbsUp className="h-4 w-4" /> Approve</Button>
    : step.action === "po" && can("purchase.manage") ? <Button size="sm" onClick={(event) => createOrder(event.currentTarget)}><ShoppingCart className="h-4 w-4" /> Create PO</Button>
    : step.action === "open_po" && draftPo ? <Button size="sm" onClick={() => navigate(`/purchase/orders/${draftPo.id}?confirm=place`)}>Open {draftPo.po_no}</Button> : null;
  const stopped = !!r && ["rejected", "cancelled", "closed"].includes(r.status);
  const stage = !r ? 0 : r.status === "draft" ? 0 : ["pending_approval", "rejected"].includes(r.status) ? 1
    : r.status === "approved" ? 2 : ["part_converted", "closed"].includes(r.status) ? 3
    : r.status === "cancelled" ? 0 : 4;
  return (
    <RecordDrawer figures={r ? [
      { label: "Requested", value: lineQuantity(r.lines, (l) => l.qty) },
      { label: "Ordered", value: lineQuantity(r.lines, (l) => l.ordered_qty) },
      { label: "Covered by stock", value: lineQuantity(r.lines, (l) => l.covered_qty) },
      { label: "Still needed", value: lineQuantity(r.lines, (l) => l.pending_qty) },
    ] : undefined} next={step && <NextStepBanner step={step} action={stepButton} />} open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide title={r?.req_no ?? "Requisition"} badge={r && <StatusBadge value={r.status} />}
      subtitle={r?.location_name}
      actions={r && <>
        {["draft", "rejected"].includes(r.status) && canChange && <>
          <Button size="sm" variant="outline" onClick={() => onEdit(r)}><Pencil className="h-4 w-4" /> Edit</Button>
        </>}
        {r.status === "pending_approval" && r.approval_id && can("purchase.approve") && (!mine || selfApprove) && <>
          <Button data-keep="" size="sm" variant="outline" onClick={() => setDlg("reject")}><ThumbsDown className="h-4 w-4" /> Reject</Button>
        </>}
        {orderable && can("purchase.manage") && <>
          <Button size="sm" variant="outline" onClick={() => setDlg("rfq")}><Scale className="h-4 w-4" /> Ask for quotes</Button>
          <Button size="sm" variant="outline" onClick={() => setDlg("close")}><Lock className="h-4 w-4" /> Close the rest</Button>
        </>}
        {["draft", "rejected", "pending_approval", "approved"].includes(r.status) && canChange && !r.lines.some((l) => l.ordered_qty > 0 || l.closed_qty > 0 || l.covered_qty > 0) &&
          <Button size="sm" variant="destructiveOutline" onClick={() => setDlg("cancel")}><Ban className="h-4 w-4" /> Cancel</Button>}
      </>}>
      {r && <>
        {r.status === "rejected" && <p className="rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">Not approved{r.reject_note ? `: ${r.reject_note}` : ""}. Change it and send it again, or cancel it.</p>}
        {r.status === "pending_approval" && <p className="flex items-center gap-2 rounded border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground"><CheckCircle2 className="h-4 w-4" /> {selfApprove ? "Waiting for approval - as the owner you can approve your own request." : `Waiting for someone other than ${r.requested_by_name ?? "the asker"} to approve.`} Estimated value {inr(r.est_value, 0)}. <Link className="underline" to="/settings/approvals">Approvals inbox</Link></p>}
        {r.close_reason && <p className="rounded bg-muted px-3 py-2 text-sm">Closed: {r.close_reason}</p>}
        <Pipeline label="Requisition progress" steps={purchaseSteps(["Draft", "Approval", "Ready to order", "Ordering"], stage, stopped)} />
        <Facts items={[["Location", r.location_name], ["Needed by", formatDate(r.needed_by)], ["Requested by", r.requested_by_name], ["Priority", <StatusBadge value={r.priority} />], ["Estimated value", inr(r.est_value)]]} />
        {r.approval?.decided_by_name && <DrawerSection title="Approval history" aside><Facts items={[["Decided by", r.approval.decided_by_name], ["Decision", r.approval.status], ["Note", r.approval.decision_note]]} /></DrawerSection>}
        <DrawerSection title="Items">
          <MiniTable rows={r.lines} columns={[
            { label: "Item", render: (l) => <span>{l.label}{l.notes && <span className="block text-[11px] text-muted-foreground">{l.notes}</span>}</span> },
            { label: "Asked", align: "right", render: (l) => qty(l.qty, l.uom) },
            { label: "On POs", align: "right", render: (l) => (l.ordered_qty ? qty(l.ordered_qty, l.uom) : "-") },
            { label: "By transfer", align: "right", render: (l) => (l.covered_qty ? <span title={l.covered_by_transfer_no ?? ""}>{qty(l.covered_qty, l.uom)}</span> : "-") },
            { label: "Closed", align: "right", render: (l) => (l.closed_qty ? qty(l.closed_qty, l.uom) : "-") },
            { label: "Pending", align: "right", render: (l) => <strong className={l.pending_qty > 0 ? "" : "text-muted-foreground"}>{qty(l.pending_qty, l.uom)}</strong> },
            { label: "In stock elsewhere", render: (l) => (l.stock_elsewhere.length ? <span className="text-xs">{l.stock_elsewhere.slice(0, 3).map((e) => `${e.location_name}: ${qty(e.available, l.uom)}`).join(" · ")}</span> : <span className="text-muted-foreground">-</span>) },
            ...(orderable && can(["purchase.manage", "stock.transfer"]) ? [{ label: "", align: "right" as const, render: (l: ReqLine) => (l.pending_qty > 0 ? <Button size="sm" variant="outline" onClick={() => setDlg({ cover: l })}><Truck className="h-4 w-4" /> Covered by transfer</Button> : null) }] : []),
          ]} />
          <p className="text-xs text-muted-foreground">A line can be met by a stock transfer from the location that has the stock: make the transfer in Inventory, then mark the line as covered with its number.</p>
        </DrawerSection>
        {(!!r.pos.length || !!r.rfqs.length) && (
          <DrawerSection title="Made from this requisition">
            <div className="flex flex-wrap gap-2 text-sm">
              {r.pos.map((p) => <Link key={p.id} className="rounded border px-2 py-1 hover:bg-muted" to={`/purchase/orders/${p.id}`}>{p.po_no} · {p.supplier_name} · <StatusBadge value={p.status} /></Link>)}
              {r.rfqs.map((q) => <Link key={q.id} className="rounded border px-2 py-1 hover:bg-muted" to={`/purchase/rfqs?open=${q.id}`}>{q.rfq_no} · <StatusBadge value={q.status} /></Link>)}
            </div>
          </DrawerSection>
        )}
        {r.notes && <DrawerSection title="Notes"><p className="whitespace-pre-line text-sm">{r.notes}</p></DrawerSection>}
        <DrawerSection title="Files">
          <AttachmentsPanel entityType="requisition" entityId={r.id} compact />
        </DrawerSection>
      </>}
      {dlg === "po" && r && <ToPoDialog req={r} onClose={() => setDlg(null)} onDone={finishOrder} />}
      {dlg === "rfq" && r && <AskQuotesDialog req={r} onClose={() => setDlg(null)} onDone={(rfqId) => { refresh(); navigate(`/purchase/rfqs?open=${rfqId}`); }} />}
      {dlg === "close" && r && <ReasonDialog title={`Close ${r.req_no}`} submit="Close" destructive={false} description="What is still pending is dropped. What was ordered stays ordered." onClose={() => setDlg(null)} onSubmit={async (reason) => { const x = await api.post(`/requisitions/${r.id}/close`, { reason }); refresh(); return x; }} />}
      {dlg === "cancel" && r && <ReasonDialog title={`Cancel ${r.req_no}`} submit="Cancel requisition" onClose={() => setDlg(null)} onSubmit={async (reason) => { const x = await api.post(`/requisitions/${r.id}/cancel`, { reason }); refresh(); return x; }} />}
      {dlg === "reject" && r && r.approval_id && <ReasonDialog title={`Reject ${r.req_no}`} submit="Reject" label="Why is it not approved?" onClose={() => setDlg(null)} onSubmit={async (note) => { const x = await api.post(`/approvals/${r.approval_id}/reject`, { note }); refresh(); return x; }} />}
      {typeof dlg === "object" && dlg && "cover" in dlg && r && <CoverDialog req={r} line={dlg.cover} onClose={() => setDlg(null)} onDone={refresh} />}
    </RecordDrawer>
  );
}

function ToPoDialog({ req, onClose, onDone }: { req: Req; onClose: () => void; onDone: (poId?: number) => void }) {
  const [supplier, setSupplier] = useState<{ id: number; name: string; lead_days?: number | null } | null>(null);
  const [loc, setLoc] = useState<number | null>(["warehouse", "shop", "school"].includes(req.location_type ?? "warehouse") ? req.location_id : null);
  const [eta, setEta] = useState("");
  const open = useMemo(() => req.lines.filter((l) => l.pending_qty > 0), [req]);
  const [rows, setRows] = useState(open.map((l) => ({ line_id: l.id, label: l.label, uom: l.uom, on: true, qty: String(l.pending_qty), rate: "", discount_pct: "", tax_rate: "", hint: "" })));
  useEffect(() => {
    if (!supplier) return;
    let current = true;
    api.get<{ rates: Record<string, { suggested: { rate: number | null; discount_pct?: number; tax_rate?: number | null; source: string | null }; last_po: { po_no: string } | null; last_direct_grn?: { grn_no: string } | null; best_quote: { rfq_no: string } | null; vendor_item?: { moq: number | null; pack_name: string | null; pack_qty: number | null } | null }> }>("/vendor-rates", { supplier_id: supplier.id, variant_ids: open.map((l) => l.variant_id).join(",") })
      .then((res) => {
        if (!current) return;
        setRows((cur) => cur.map((x) => {
          const info = res.data.rates[String(open.find((l) => l.id === x.line_id)?.variant_id)];
          const hints: string[] = [];
          if (info?.suggested.source === "quote") hints.push(`quote ${info.best_quote?.rfq_no ?? ""}`);
          else if (info?.suggested.source === "last_po") hints.push(`last PO ${info.last_po?.po_no ?? ""}`);
          else if (info?.suggested.source === "direct_grn") hints.push(`direct GRN ${info.last_direct_grn?.grn_no ?? ""}`);
          else hints.push("no earlier rate");
          if (info?.vendor_item?.moq) hints.push(`Minimum ${info.vendor_item.moq}`);
          if (info?.vendor_item?.pack_qty) hints.push(`${info.vendor_item.pack_name ?? "Pack"} × ${info.vendor_item.pack_qty}`);
          return {
            ...x,
            rate: x.rate || (info?.suggested.rate != null ? String(info.suggested.rate) : ""),
            discount_pct: x.discount_pct || (info?.suggested.discount_pct ? String(info.suggested.discount_pct) : ""),
            tax_rate: x.tax_rate || (info?.suggested.tax_rate != null ? String(info.suggested.tax_rate) : ""),
            hint: hints.join(" · "),
          };
        }));
      })
      .catch(() => undefined);
    return () => { current = false; };
  }, [supplier, open]);
  const savedId = useRef<number | null>(null);
  return (
    <FormDialog summary={<FormSummary rows={[
      { label: "Items to order", value: rows.filter((row) => row.on && Number(row.qty) > 0).length },
      { label: "Supplier", value: supplier?.name ?? "—" },
    ]} />} open onOpenChange={(o) => { if (!o) { if (savedId.current) onDone(savedId.current); else onClose(); } }} title={`Create PO from ${req.req_no}`} size="xl" submitLabel="Create draft PO" disabled={!supplier}
      description="Uses the supplier’s best valid quote or last purchase. You can change the rates before saving."
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          supplier_id: supplier!.id,
          location_id: loc,
          expected_date: eta || undefined,
          lines: rows.filter((x) => x.on && Number(x.qty) > 0).map((x) => ({
            line_id: x.line_id,
            qty: x.qty,
            rate: x.rate || undefined,
            discount_pct: x.discount_pct !== "" ? Number(x.discount_pct) : undefined,
            tax_rate: x.tax_rate !== "" ? Number(x.tax_rate) : undefined,
          })),
        };
        const r = await api.post<{ po: { id: number } }>(`/requisitions/${req.id}/to-po`, body, { idempotencyKey });
        savedId.current = r.data.po.id;
        return r;
      }}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Supplier" required><PartyPicker role="supplier" value={supplier?.id} selectedLabel={supplier?.name} onChange={(p) => {
          const oldEta = supplier?.lead_days == null ? "" : addDaysIso(todayIso(), supplier.lead_days);
          if ((p?.id ?? null) !== (supplier?.id ?? null)) setRows((cur) => cur.map((row) => ({ ...row, rate: "", discount_pct: "", tax_rate: "", hint: "" })));
          setSupplier(p ? { id: p.id, name: p.name, lead_days: p.lead_days } : null);
          if (!eta || eta === oldEta) setEta(p?.lead_days == null ? "" : addDaysIso(todayIso(), p.lead_days));
        }} /></Field>
        <Field label="Deliver to"><PurchaseLocationSelect value={loc} onChange={setLoc} /></Field>
        <Field label="Expected arrival" hint="Defaults to supplier lead time"><DateInput value={eta} onChange={setEta} presets={["+7", "+30"]} /></Field>
      </div>
      <MiniTable rows={rows} columns={[
        { label: "", render: (x) => <Checkbox checked={x.on} onCheckedChange={(v) => setRows(rows.map((y) => (y === x ? { ...y, on: !!v } : y)))} aria-label="Include" /> },
        { label: "Item", render: (x) => <span>{x.label}{x.hint && <span className="block text-[11px] text-muted-foreground">{x.hint}</span>}</span> },
        { label: "Qty", width: "w-32 min-w-[8rem]", align: "right", render: (x) => <NumberStepper uom={x.uom} value={x.qty} onChange={(v) => setRows(rows.map((y) => (y === x ? { ...y, qty: v } : y)))} /> },
        { label: "Rate ₹", width: "w-32 min-w-[8rem]", align: "right", render: (x) => <MoneyInput value={x.rate} onChange={(v) => setRows(rows.map((y) => (y === x ? { ...y, rate: v } : y)))} /> },
        { label: "Disc %", width: "w-24 min-w-[6rem]", align: "right", render: (x) => <PercentInput value={x.discount_pct} onChange={(v) => setRows(rows.map((y) => (y === x ? { ...y, discount_pct: v } : y)))} /> },
        { label: "GST %", width: "w-24 min-w-[6rem]", align: "right", render: (x) => <PercentInput value={x.tax_rate} placeholder="item" onChange={(v) => setRows(rows.map((y) => (y === x ? { ...y, tax_rate: v } : y)))} /> },
      ]} />
    </FormDialog>
  );
}

function AskQuotesDialog({ req, onClose, onDone }: { req: Req; onClose: () => void; onDone: (rfqId: number) => void }) {
  const [vendors, setVendors] = useState<{ id: number; name: string }[]>([]);
  const [pick, setPick] = useState<number | null>(null);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Ask for quotes - ${req.req_no}`} size="sm" submitLabel="Create RFQ" disabled={!vendors.length}
      description="The pending items go into a new RFQ. You can send it to the suppliers by WhatsApp or print it from the RFQ."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id: number }>("/rfqs", { requisition_id: req.id, supplier_ids: vendors.map((v) => v.id) }, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}>
      <Field label="Add suppliers" hint="Two or three, so the rates can be compared"><PartyPicker role="supplier" value={pick} onChange={(p) => { if (p && !vendors.some((v) => v.id === p.id)) setVendors([...vendors, { id: p.id, name: p.name }]); setPick(null); }} /></Field>
      <ul className="space-y-1">{vendors.map((v) => <li key={v.id} className="flex items-center justify-between rounded border px-3 py-1.5 text-sm">{v.name}<Button type="button" size="sm" variant="destructiveOutline" onClick={() => setVendors(vendors.filter((x) => x.id !== v.id))}>Remove</Button></li>)}</ul>
    </FormDialog>
  );
}

interface EligibleTransfer { id: number; transfer_no: string; status: string; from_location_name: string; transfer_qty: number; linked_qty: number; available_qty: number; created_at: string }

function CoverDialog({ req, line, onClose, onDone }: { req: Req; line: ReqLine; onClose: () => void; onDone: () => void }) {
  const eligible = useFetch<EligibleTransfer[]>(`/requisitions/${req.id}/lines/${line.id}/transfers`);
  const [transferId, setTransferId] = useState("");
  const [no, setNo] = useState("");
  const [q, setQ] = useState(String(line.pending_qty));
  const options = (eligible.data ?? []).map((t) => ({
    value: String(t.id),
    label: t.transfer_no,
    hint: `from ${t.from_location_name} · ${qty(t.available_qty, line.uom)} avail`,
    meta: t.status,
  }));
  const picked = (eligible.data ?? []).find((t) => String(t.id) === transferId) ?? null;
  const maxCover = picked ? Math.min(line.pending_qty, picked.available_qty) : line.pending_qty;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Covered by a transfer - ${line.label}`} size="sm" submitLabel="Mark as covered"
      disabled={!transferId && !no.trim()}
      description={`Select a non-cancelled transfer going to ${req.location_name}.`}
      onSubmit={async () => {
        const body = transferId ? { transfer_id: Number(transferId), qty: q } : { transfer_no: no.trim(), qty: q };
        const r = await api.post(`/requisitions/${req.id}/lines/${line.id}/covered`, body);
        onDone();
        return r;
      }}>
      <Field label="Eligible stock transfer" hint={options.length ? "Transfers into this location with unlinked quantity" : "No eligible transfers found yet — you can also type a TR- number below"}>
        <RecordCombobox value={transferId} onChange={(v) => {
          setTransferId(v);
          const t = (eligible.data ?? []).find((x) => String(x.id) === v);
          if (t) {
            setNo(t.transfer_no);
            setQ(String(Math.min(line.pending_qty, t.available_qty)));
          }
        }} options={options} loading={eligible.loading} placeholder="Choose a transfer…" />
      </Field>
      {!options.length && (
        <Field label="Or enter transfer number"><Input value={no} onChange={(e) => setNo(e.target.value)} placeholder="TR-00012" className="max-w-xs font-mono" /></Field>
      )}
      <Field label={`Quantity covered (${line.uom})`} required hint={`${qty(maxCover, line.uom)} max coverable`}><NumberStepper uom={line.uom} max={maxCover} value={q} onChange={setQ} /></Field>
    </FormDialog>
  );
}
