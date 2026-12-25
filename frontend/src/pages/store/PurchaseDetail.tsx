import { useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { CalendarDays, ClipboardList, FileText, PackageCheck, Pencil, Send, Truck } from "lucide-react";
import { toast } from "sonner";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormDialog } from "@/components/erp/FormDialog";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DateInput, FieldGroup, MoneyInput, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason, confirmAction } from "@/lib/confirm";
import { formatDate, formatDateTime, formatQty, inr, todayIso } from "@/lib/format";
import type { PurchaseRequestDetail } from "@/types/mptv/purchases";
import { PAY_METHODS } from "./Suppliers";
import { orderState } from "./purchaseState";

/** One purchase, as a request or as an order: the same record at two stages. */
export default function PurchaseDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const asOrder = useLocation().pathname.startsWith("/inventory/purchases");
  const base = asOrder ? "/admin/mptv-purchase-orders" : "/admin/mptv-purchase-requests";
  const { canEdit } = useAuth();
  const { data: p, loading, error, reload } = useRecord<PurchaseRequestDetail>(base, id);
  const [pay, setPay] = useState(false);
  const mayOrder = canEdit("purchase_orders");
  const mayPay = canEdit("supplier_payments");
  const act = async (work: Promise<{ message?: string }>, then?: () => void) => { try { const r = await work; if (r.message) toast.success(r.message); if (then) then(); else await reload(); } catch (e) { toast.error(errorMessage(e)); } };

  if (!p) return <RecordRoute backTo={asOrder ? "/inventory/purchases" : "/purchase-requests"} backLabel={asOrder ? "Purchase orders" : "Purchase requests"}><RecordDrawer open onOpenChange={() => undefined} title="Purchase" loading={loading} error={error} icon={ClipboardList} /></RecordRoute>;
  const state = orderState(p);
  const isOrder = !!p.po_number;
  const ordered = p.items.reduce((s, i) => s + i.quantity, 0);
  const received = p.items.reduce((s, i) => s + (i.qty_received ?? 0), 0);
  const paid = p.payment_phases?.paid_total ?? 0;
  const left = Math.max(0, Math.round((p.estimated_total - paid) * 100) / 100);
  const receipts = (p.receipts ?? []).filter((r) => r.status !== "void");
  const sendBack = async () => { const reason = await askReason({ title: isOrder ? "Cancel this order?" : "Send this request back?", submit: isOrder ? "Cancel order" : "Send back", destructive: true }); if (reason) void act(api.post(`/admin/mptv-purchase-orders/${id}/reject`, { reason })); };
  const pdf = async () => { const { buildPurchaseOrderPdf } = await import("@/lib/mptvPurchaseOrderPdf"); const url = URL.createObjectURL(await buildPurchaseOrderPdf(p)); window.open(url, "_blank"); setTimeout(() => URL.revokeObjectURL(url), 60_000); };

  const next = p.status === "draft" && canEdit("purchase_requests") ? <NextStepBanner step={{ title: "Send the request", detail: "Someone who may order will confirm it.", action: null }} action={<Button size="sm" onClick={() => void act(api.post(`/admin/mptv-purchase-requests/${id}/status`, { status: "submitted" }))}>Send request</Button>} />
    : p.status === "submitted" && mayOrder ? (p.raised_by_me
      ? <NextStepBanner step={{ title: "Someone else has to confirm it", detail: "You asked for these goods yourself.", action: null }} />
      : <NextStepBanner step={{ title: "Confirm it as an order", detail: "Choose the supplier and check the rates.", action: null }} action={<><Button size="sm" onClick={() => navigate(`/inventory/purchases/${id}/confirm`)}>Confirm order</Button><Button size="sm" variant="outline" onClick={() => void sendBack()}>Send back</Button></>} />)
    : ["approved", "partially_received"].includes(p.status) && canEdit("goods_receipt") ? <NextStepBanner step={{ title: "Receive the goods", detail: p.status === "approved" ? "Count what came and note the MAC of each ONT and router." : "Some goods are still to come.", action: null }} action={<Button size="sm" onClick={() => navigate(`/goods-receipt/new?order=${id}`)}><PackageCheck className="h-4 w-4" /> Receive goods</Button>} />
    : p.status === "purchased" && left > 0 && mayPay ? <NextStepBanner step={{ title: `${inr(left)} left to pay`, detail: "All goods are here.", action: null }} action={<Button size="sm" onClick={() => setPay(true)}>Pay supplier</Button>} />
    : null;

  return (
    <RecordRoute backTo={asOrder ? "/inventory/purchases" : "/purchase-requests"} backLabel={asOrder ? "Purchase orders" : "Purchase requests"}>
      <RecordDrawer open onOpenChange={() => undefined} icon={ClipboardList} title={p.po_number ?? p.pr_number} eyebrow={`Asked by ${p.requested_by_name ?? "the owner"}`} badge={<StatusBadge value={state.tone} label={state.label} />} subtitle={p.vendor_name ?? p.vendor ?? "Supplier not chosen yet"}
        facts={[{ icon: Truck, label: "Supplier", value: p.vendor_name ?? null, href: p.vendor_id && canEdit("vendors") ? `/vendors/${p.vendor_id}` : undefined }, { icon: CalendarDays, label: "Date", value: formatDate(p.request_date) }, { icon: CalendarDays, label: "Needed by", value: p.needed_by ? formatDate(p.needed_by) : null }, { icon: FileText, label: "Supplier's bill", value: p.bill_no || null }]}
        actions={<>
          {isOrder && <Button variant="outline" onClick={() => void pdf()}><FileText className="h-4 w-4" /> View order</Button>}
          {isOrder && !p.sent_at && mayOrder && ["approved"].includes(p.status) && <Button variant="outline" onClick={() => void act(api.post(`/admin/mptv-purchase-orders/${id}/send`))}><Send className="h-4 w-4" /> Mark as sent</Button>}
          {isOrder && p.status === "approved" && mayOrder && <Button variant="outline" onClick={() => void sendBack()}>Cancel order</Button>}
          {!isOrder && canEdit("purchase_requests") && p.status === "draft" && <Button variant="outline" onClick={async () => { if (await confirmAction({ title: `Delete ${p.pr_number}?`, confirmLabel: "Delete", destructive: true })) void act(api.delete(`/admin/mptv-purchase-requests/${id}`), () => navigate("/purchase-requests")); }}>Delete</Button>}
          {(isOrder ? mayOrder && p.status !== "purchased" && p.status !== "rejected" : canEdit("purchase_requests") && ["draft", "submitted", "rejected"].includes(p.status)) && <Button variant="outline" onClick={() => navigate(`${asOrder && isOrder ? "/inventory/purchases" : "/purchase-requests"}/${id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
          {isOrder && left > 0 && p.vendor_id && mayPay && <Button onClick={() => setPay(true)}>Pay supplier</Button>}
        </>}
        figures={[
          { label: "Total", value: inr(p.estimated_total), sub: `${inr(p.tax_total ?? 0)} GST inside` },
          { label: "Billed", value: p.bill_no ? inr(p.estimated_total) : "Not yet", sub: p.bill_no ? `Bill ${p.bill_no}` : "No supplier's bill saved", icon: FileText },
          { label: "Paid", value: inr(paid), sub: left > 0 ? `${inr(left)} left` : "Paid in full", tone: isOrder && left > 0 ? "warn" : "default" },
          { label: "Received", value: `${formatQty(received)} of ${formatQty(ordered)}`, sub: `${receipts.length} receipt${receipts.length === 1 ? "" : "s"}`, icon: PackageCheck },
        ]} next={next}>
        {p.review_note && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">{p.status === "rejected" ? "Reason: " : "Note: "}{p.review_note}</p>}
        {!!p.confirm_changes?.length && <p className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">Changed when it was ordered: {p.confirm_changes.join("; ")}</p>}
        <Pipeline title="Order progress" label="Order progress" steps={["Request", "Ordered", "Received", "Checked"].map((title, i) => ({ key: title, title, state: state.at < 0 ? (i === 0 ? "done" : "stopped") : p.status === "purchased" || i < state.at || (i === state.at && i < 2) ? "done" : i === (state.at < 2 ? state.at + 1 : 2) ? "current" : "todo", detail: i === 0 ? formatDate(p.request_date) : i === 1 && p.confirmed_at ? formatDateTime(p.confirmed_at) : i === 2 && receipts[0] ? formatDate(receipts[0].received_on) : undefined }))} />
        <DrawerSection title="Items" aside={false}>
          <MiniTable rows={p.items} columns={[
            { label: "Item", render: (i) => <>{i.product_name ?? "Item"}{i.sku && <small className="block text-xs text-muted-foreground">{i.sku}</small>}</> }, { label: "Ordered", align: "right", render: (i) => `${formatQty(i.quantity)} ${i.uom || i.unit || ""}` }, { label: "Received", align: "right", render: (i) => formatQty(i.qty_received ?? 0) },
            { label: "Rate", align: "right", render: (i) => inr(i.rate || (i.quantity ? i.amount / i.quantity : 0)) }, { label: "GST", align: "right", render: (i) => (i.gst_rate === null || i.gst_rate === undefined ? "—" : `${i.gst_rate}%`) }, { label: "Amount", align: "right", render: (i) => inr(i.amount + i.cgst + i.sgst + i.igst) },
          ]} footer={[{ label: "Before GST", value: inr(p.taxable_total ?? 0) }, { label: "GST", value: inr(p.tax_total ?? 0) }, { label: "Total", value: inr(p.estimated_total), strong: true }]} />
        </DrawerSection>
        <DrawerSection title="Goods receipts" icon={PackageCheck} aside={false}>
          <MiniTable rows={p.receipts ?? []} empty="Nothing received yet" onRowClick={(r) => navigate(`/goods-receipt/${r.id}`)} columns={[{ label: "Receipt", render: (r) => r.grn_number }, { label: "Date", render: (r) => formatDate(r.received_on) }, { label: "Received by", render: (r) => r.received_by_name ?? "Owner" }, { label: "Quantity", align: "right", render: (r) => formatQty(r.total_quantity ?? 0) }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> }]} />
        </DrawerSection>
        <DrawerSection title="Payments" aside={false}>
          <MiniTable rows={p.payment_phases?.payments ?? []} empty="Nothing paid yet" columns={[{ label: "Date", render: (x) => formatDate(x.date) }, { label: "Paid by", render: (x) => <>{x.method}{x.reference && <small className="block text-xs text-muted-foreground">{x.reference}</small>}</> }, { label: "Amount", align: "right", render: (x) => inr(Math.abs(x.amount)) }]} />
        </DrawerSection>
        <Facts title="Details" cols={2} items={[["Request", p.pr_number], ["Order", p.po_number], ["Confirmed by", p.confirmed_by_name], ["Sent to supplier", p.sent_at ? formatDateTime(p.sent_at) : null], ["GSTIN", p.vendor_gstin], ["Supplier's address", [p.vendor_address, p.vendor_city].filter(Boolean).join(", ")]]} />
        {p.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{p.notes}</p></DrawerSection>}
        {p.terms && <DrawerSection title="Terms" aside><p className="whitespace-pre-wrap text-sm">{p.terms}</p></DrawerSection>}
      </RecordDrawer>
      {pay && <PayOrderDialog id={id} left={left} onClose={() => setPay(false)} onSaved={() => void reload()} />}
    </RecordRoute>
  );
}

function PayOrderDialog({ id, left, onClose, onSaved }: { id: number; left: number; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ amount: String(left), payment_method: "Bank" as string, reference: "", paid_on: todayIso() });
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Pay supplier" submitLabel="Save payment" size="md" onSubmit={async ({ idempotencyKey, confirmed }) => { const r = await api.post(`/admin/mptv-purchase-orders/${id}/pay`, { ...form, confirm: confirmed }, { idempotencyKey }); onSaved(); return { ...r, message: "Payment saved" }; }}>
      <FieldGroup>
        <Field label="Amount" required hint={`${inr(left)} left on this order`}><MoneyInput autoFocus value={form.amount} max={left} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Date" required><DateInput value={form.paid_on} onChange={(paid_on) => set({ paid_on })} max={todayIso()} presets={["today", "yesterday"]} /></Field>
        <Field label="Paid by" required className="sm:col-span-2"><SegmentedControl ariaLabel="Paid by" value={form.payment_method} onChange={(payment_method) => set({ payment_method })} options={[...PAY_METHODS]} /></Field>
        <Field label="Reference"><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
