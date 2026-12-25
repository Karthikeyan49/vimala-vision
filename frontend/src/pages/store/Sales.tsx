import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CalendarDays, FileText, IndianRupee, Package, Pencil, Phone, Plus, ShoppingCart, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { FormPageLoading, useRouteForm } from "@/components/erp/formSurface";
import { LineEditor } from "@/components/erp/LineEditor";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { RecordPicker } from "@/components/erp/Pickers";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason, confirmAction } from "@/lib/confirm";
import { formatDate, formatDateTime, formatQty, inr, todayIso } from "@/lib/format";
import type { Sale } from "@/types/mptv/sales";
import { PAY_METHODS } from "./Suppliers";

const fetchSales = listFetcher<Sale>("/admin/mptv-sales");
const STAGE = { draft: "Draft", confirmed: "Confirmed", invoiced: "Billed", closed: "Closed", void: "Cancelled" } as const;
const TONE = { draft: "draft", confirmed: "issued", invoiced: "approved", closed: "closed", void: "cancelled" } as const;

export default function Sales() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchSales, { defaultSort: "sold_on", defaultDir: "desc", filterKeys: ["status", "payment_status", "from", "to"], byService: false });
  return (
    <Screen code="SR-11" title="Sales" description="ONTs, routers and other items sold to customers. Items given free on a job are not here; they are on the customer's card."
      actions={<>{canEdit("sales") && <Button asChild><Link to="/sales/new"><Plus className="h-4 w-4" /> New sale</Link></Button>}<ListExport list={list} spec={{ key: "sales", title: "Sales", columns: [["code", "Sale", (s) => s.sale_code], ["date", "Date", (s) => formatDate(s.sold_on)], ["customer", "Customer", (s) => s.party_name], ["total", "Total", (s) => s.total_amount], ["paid", "Paid", (s) => s.paid_amount], ["due", "Left to pay", (s) => s.amount_due], ["stage", "Stage", (s) => STAGE[s.status]]] }} /></>}>
      <ListShell list={list} rowHref={(s) => `/sales/${s.id}`} searchPlaceholder="Sale, bill or customer…" itemLabel="sales" empty="No sales yet" rowLabel={(s) => s.sale_code}
        mainFilter={<NativeSelect aria-label="Payment" value={list.filters.payment_status} placeholder="All payments" onChange={(v) => list.setFilter("payment_status", v)} options={[{ value: "unpaid", label: "Unpaid" }, { value: "part", label: "Part paid" }, { value: "paid", label: "Paid" }]} />}
        moreFilters={<><NativeSelect aria-label="Stage" value={list.filters.status} placeholder="All stages" onChange={(v) => list.setFilter("status", v)} options={Object.entries(STAGE).map(([value, label]) => ({ value, label }))} /><DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(from, to) => list.setFilters({ from, to })} /></>}
        columns={[
          { key: "code", label: "Sale", sortKey: "sale_code", render: (s) => <><span className="font-medium text-foreground">{s.sale_code}</span><small className="block text-xs text-muted-foreground">{s.invoice_no ?? ""}</small></> }, { key: "customer", label: "Customer", render: (s) => <>{s.party_name}<small className="block text-xs text-muted-foreground">{s.party_code}</small></> },
          { key: "date", label: "Date", sortKey: "sold_on", render: (s) => formatDate(s.sold_on) }, { key: "total", label: "Total", align: "right", render: (s) => inr(s.total_amount) }, { key: "paid", label: "Paid", align: "right", minor: true, render: (s) => inr(s.paid_amount) },
          { key: "due", label: "Left to pay", align: "right", render: (s) => <span className={s.amount_due > 0 ? "font-medium text-warning" : ""}>{inr(s.amount_due)}</span> }, { key: "stage", label: "Stage", render: (s) => <StatusBadge value={TONE[s.status]} label={STAGE[s.status]} /> },
        ]} />
    </Screen>
  );
}

interface Line { product_id: number | null; name: string; serialised: boolean; unit_id: number | null; mac: string; quantity: string; unit: string; price: string; gst_rate: string }
interface Form { customer_id: number | null; customer: string; sold_on: string; payment_mode: "cash" | "credit"; discount_amount: string; notes: string; lines: Line[] }
const blankLine = (): Line => ({ product_id: null, name: "", serialised: false, unit_id: null, mac: "", quantity: "1", unit: "", price: "", gst_rate: "" });

export function SaleForm() {
  const navigate = useNavigate();
  const { editId, form: raw, setForm, error, dirty } = useRouteForm({
    blank: () => ({ customer_id: null, customer: "", sold_on: todayIso(), payment_mode: "cash", discount_amount: "", notes: "", lines: [blankLine()] } satisfies Form),
    load: async (id) => { const s = (await api.get<Sale>(`/admin/mptv-sales/${id}`)).data; return { customer_id: s.customer_id ?? null, customer: s.party_name ?? "", sold_on: s.sold_on, payment_mode: s.payment_mode, discount_amount: s.discount_amount ? String(s.discount_amount) : "", notes: s.notes ?? "", lines: s.items.map((i) => ({ product_id: i.product_id, name: i.product_name ?? i.item_type ?? i.model ?? "", serialised: !!i.unit_id, unit_id: i.unit_id, mac: i.mac_address ?? i.serial_no ?? "", quantity: String(i.quantity), unit: "", price: String(i.unit_price), gst_rate: i.gst_rate === null ? "" : String(i.gst_rate) })) } satisfies Form; },
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!raw) return <FormPageLoading error={error} what="the sale" />;
  const form = raw as unknown as Form;
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f!, ...p }));
  const gross = form.lines.reduce((t, l) => t + (Number(l.quantity) || 0) * (Number(l.price) || 0), 0);
  const back = editId ? `/sales/${editId}` : "/sales";
  return (
    <FormPage title={editId ? "Edit sale" : "New sale"} icon={ShoppingCart} backTo={back} backLabel={editId ? "Sale" : "Sales"} dirty={dirty} submitLabel="Save sale" onCancel={() => navigate(back)} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        setErrors({});
        const lines = form.lines.filter((l) => l.product_id || l.unit_id);
        const missing = lines.find((l) => l.serialised && !l.unit_id);
        if (missing) throw new Error(`Choose the MAC of ${missing.name}`);
        const body = { party_type: "customer", customer_id: form.customer_id, sold_on: form.sold_on, payment_mode: form.payment_mode, discount_amount: Number(form.discount_amount) || 0, notes: form.notes, items: lines.map((l) => ({ unit_id: l.unit_id, product_id: l.unit_id ? null : l.product_id, quantity: l.unit_id ? 1 : Number(l.quantity) || 0, unit_price: Number(l.price) || 0, gst_rate: l.gst_rate === "" ? null : Number(l.gst_rate) })) };
        const r = editId ? await api.put<Sale>(`/admin/mptv-sales/${editId}`, body, { idempotencyKey }) : await api.post<Sale>("/admin/mptv-sales", body, { idempotencyKey });
        setTimeout(() => navigate(`/sales/${r.data.id}`, { replace: true }), 0);
        return { ...r, message: "Sale saved" };
      }}
      summary={<FormSummary rows={[{ label: "Items", value: form.lines.filter((l) => l.product_id || l.unit_id).length }, { label: "Before discount", value: inr(gross) }, { label: "Discount", value: inr(Number(form.discount_amount) || 0) }, { label: "Total", value: inr(Math.max(0, gross - (Number(form.discount_amount) || 0))), strong: true }]}><p className="pt-2 text-xs text-muted-foreground">Prices include GST. The bill shows how much of the total is GST.</p></FormSummary>}>
      <FieldGroup title="Customer and date">
        <Field label="Customer" required error={errors.customer_id} className="sm:col-span-2"><RecordPicker kind="customer" value={form.customer_id} selected={form.customer_id ? { value: String(form.customer_id), label: form.customer } : null} placeholder="Name, mobile or user ID" onChange={(o) => set({ customer_id: o ? Number(o.value) : null, customer: o?.label ?? "" })} /></Field>
        <Field label="Date" required><DateInput value={form.sold_on} onChange={(sold_on) => set({ sold_on })} max={todayIso()} presets={["today", "yesterday"]} /></Field>
        <Field label="Payment" required><SegmentedControl ariaLabel="Payment" value={form.payment_mode} onChange={(payment_mode) => set({ payment_mode })} options={[{ value: "cash", label: "Paid now" }, { value: "credit", label: "Pays later" }]} /></Field>
      </FieldGroup>
      <FieldGroup title="Items" cols={1}>
        <LineEditor<Line> lines={form.lines} onChange={(lines) => set({ lines })} blank={blankLine} addLabel="Add item" columns={[
          { label: "Item", render: (l, up) => <div className="space-y-1.5"><RecordPicker kind="item" value={l.product_id} selected={l.product_id || l.unit_id ? { value: String(l.product_id ?? ""), label: l.name } : null} placeholder={l.unit_id && !l.product_id ? l.name : "Choose an item"} onChange={(o) => up(o ? { product_id: Number(o.value), name: o.label, serialised: !!Number(o.serialised), unit_id: null, mac: "", unit: o.unit ?? "", price: o.sell_price ? String(o.sell_price) : "", gst_rate: o.gst_rate === null || o.gst_rate === undefined ? "" : String(Number(o.gst_rate)) } : blankLine())} />
            {l.serialised && <RecordPicker kind="unit" params={{ product_id: l.product_id }} value={l.unit_id} selected={l.unit_id ? { value: String(l.unit_id), label: l.mac } : null} placeholder="Choose the MAC" aria-label="MAC" onChange={(o) => up({ unit_id: o ? Number(o.value) : null, mac: o?.label ?? "", quantity: "1" })} />}</div> },
          { label: "Quantity", width: "w-32", render: (l, up) => <NumberStepper value={l.quantity} onChange={(quantity) => up({ quantity })} uom={l.unit || null} disabled={l.serialised} min={0} /> },
          { label: "Price", width: "w-32", align: "right", render: (l, up) => <MoneyInput value={l.price} onChange={(price) => up({ price })} /> },
          { label: "GST", width: "w-24", align: "right", render: (l, up) => <PercentInput value={l.gst_rate} onChange={(gst_rate) => up({ gst_rate })} max={100} /> },
          { label: "Amount", width: "w-28", align: "right", render: (l) => <span className="block py-2 font-medium tabular-nums">{inr((Number(l.quantity) || 0) * (Number(l.price) || 0))}</span> },
        ]} />
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary="Discount and note">
        <Field label="Discount"><MoneyInput value={form.discount_amount} onChange={(discount_amount) => set({ discount_amount })} max={gross} /></Field>
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      </FieldGroup>
    </FormPage>
  );
}

const ORDER = ["draft", "confirmed", "invoiced", "closed"] as const;

export function SaleDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { canEdit, modules } = useAuth();
  const { data: s, loading, error, setData, reload } = useRecord<Sale>("/admin/mptv-sales", id);
  const [dialog, setDialog] = useState<"bill" | "pay" | null>(null);
  const edit = canEdit("sales");
  const act = async (path: string, body: unknown = {}) => { try { const r = await api.post<Sale>(`/admin/mptv-sales/${id}/${path}`, body); if (r.data?.items) setData(r.data); else await reload(); if (r.message) toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); } };
  const print = async () => { if (!s) return; const { downloadSaleInvoicePdf } = await import("@/lib/mptvInvoicePdf"); await downloadSaleInvoicePdf(s, { kind: s.invoice_kind === "tax" ? "tax-invoice" : s.invoice_no ? "invoice" : "order", pricesIncludeGst: true }); };
  const at = s ? ORDER.indexOf(s.status as (typeof ORDER)[number]) : -1;
  const next = !s || !edit ? null
    : s.status === "draft" ? <NextStepBanner step={{ title: "Confirm the sale", detail: "The items leave the stock.", action: null }} action={<Button size="sm" onClick={() => void act("confirm")}>Confirm sale</Button>} />
    : s.status === "confirmed" ? <NextStepBanner step={{ title: "Make the bill", detail: "A tax bill shows the GST; a normal bill does not.", action: null }} action={<Button size="sm" onClick={() => setDialog("bill")}>Make bill</Button>} />
    : s.status === "invoiced" ? <NextStepBanner step={s.amount_due > 0 ? { title: `${inr(s.amount_due)} left to pay`, detail: "Close the sale when it is paid.", action: null } : { title: "Paid in full", detail: "Close the sale.", action: null }} action={<Button size="sm" variant={s.amount_due > 0 ? "outline" : "default"} onClick={() => void act("close")}>Close sale</Button>} />
    : null;
  return (
    <RecordRoute backTo="/sales" backLabel="Sales">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !s} error={error} icon={ShoppingCart} title={s?.sale_code ?? "Sale"} eyebrow={s?.invoice_no ? `Bill ${s.invoice_no}` : "No bill yet"} badge={s && <StatusBadge value={TONE[s.status]} label={STAGE[s.status]} />} subtitle={s?.party_name}
        facts={s ? [{ icon: UsersRound, label: "Customer", value: s.party_name, href: s.customer_id && (!modules || modules.includes("customers")) ? `/customers/${s.customer_id}` : undefined }, { icon: Phone, label: "Mobile", value: s.party_phone, href: s.party_phone ? `tel:${s.party_phone}` : undefined }, { icon: CalendarDays, label: "Date", value: formatDate(s.sold_on) }, { icon: IndianRupee, label: "Payment", value: s.payment_mode === "cash" ? "Paid now" : "Pays later" }] : undefined}
        actions={s && <>
          <Button variant="outline" onClick={() => void print()}><FileText className="h-4 w-4" /> {s.invoice_no ? "Download bill" : "Download order"}</Button>
          {edit && s.status !== "void" && <Button variant="outline" onClick={async () => { const void_reason = await askReason({ title: "Cancel this sale?", submit: "Cancel sale", destructive: true, body: "Its items go back to the stock." }); if (void_reason) void act("void", { void_reason }); }}>Cancel sale</Button>}
          {edit && ["confirmed", "invoiced", "closed"].includes(s.status) && <Button variant="outline" onClick={async () => { if (await confirmAction({ title: "Go one step back?", body: "To correct a mistake.", confirmLabel: "Go back" })) void act("revert"); }}>One step back</Button>}
          {edit && ["draft", "confirmed"].includes(s.status) && <Button variant="outline" onClick={() => navigate(`/sales/${id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
          {edit && s.amount_due > 0 && !["draft", "void"].includes(s.status) && <Button onClick={() => setDialog("pay")}><IndianRupee className="h-4 w-4" /> Take payment</Button>}
        </>}
        figures={s ? [{ label: "Total", value: inr(s.total_amount), sub: `${inr(s.gst_amount)} GST inside` }, { label: "Paid", value: inr(s.paid_amount), sub: `${s.payments.length} payment${s.payments.length === 1 ? "" : "s"}` }, { label: "Left to pay", value: inr(s.amount_due), tone: s.amount_due > 0 ? "warn" : "default", sub: s.amount_due > 0 ? "Not paid yet" : "Nothing left" }, { label: "Items", value: s.items.length, sub: s.discount_amount ? `${inr(s.discount_amount)} discount` : "No discount", icon: Package }] : undefined} next={next}>
        {s && <>
          {s.status === "void" && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">Cancelled: {s.void_reason}</p>}
          <Pipeline title="Progress" label="Sale progress" steps={ORDER.map((k, i) => ({ key: k, title: STAGE[k], state: at < 0 ? (i === 0 ? "done" : "stopped") : i <= at ? "done" : i === at + 1 ? "current" : "todo", detail: i === 1 && s.confirmed_at ? formatDateTime(s.confirmed_at) : i === 2 && s.invoiced_at ? formatDateTime(s.invoiced_at) : i === 3 && s.closed_at ? formatDateTime(s.closed_at) : undefined }))} />
          <DrawerSection title="Items" aside={false}><MiniTable rows={s.items} columns={[{ label: "Item", render: (i) => <>{i.product_name ?? i.item_type ?? i.model}<small className="block text-xs text-muted-foreground">{i.mac_address || i.serial_no || i.sku}</small></> }, { label: "Quantity", align: "right", render: (i) => formatQty(i.quantity) }, { label: "Price", align: "right", render: (i) => inr(i.unit_price) }, { label: "GST", align: "right", render: (i) => (i.gst_rate === null ? "—" : `${i.gst_rate}%`) }, { label: "Amount", align: "right", render: (i) => inr(i.amount) }]}
            footer={[...(s.discount_amount ? [{ label: "Discount", value: inr(-s.discount_amount) }] : []), { label: "GST inside", value: inr(s.gst_amount) }, { label: "Total", value: inr(s.total_amount), strong: true }]} /></DrawerSection>
          <DrawerSection title="Payments" aside={false}><MiniTable rows={s.payments} empty="Nothing paid yet" columns={[{ label: "Date", render: (p) => formatDate(p.paid_on) }, { label: "Paid by", render: (p) => <>{p.method}{p.reference && <small className="block text-xs text-muted-foreground">{p.reference}</small>}</> }, { label: "Amount", align: "right", render: (p) => inr(p.amount) }]} /></DrawerSection>
          {s.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{s.notes}</p></DrawerSection>}
        </>}
      </RecordDrawer>
      {s && dialog === "bill" && <BillDialog onClose={() => setDialog(null)} onPick={async (kind) => { await act("invoice", { kind }); setDialog(null); }} />}
      {s && dialog === "pay" && <SalePayDialog id={id} due={s.amount_due} onClose={() => setDialog(null)} onSaved={() => void reload()} />}
    </RecordRoute>
  );
}

function BillDialog({ onClose, onPick }: { onClose: () => void; onPick: (kind: string) => Promise<void> }) {
  const [kind, setKind] = useState("tax");
  return <FormDialog open onOpenChange={(o) => !o && onClose()} title="Make the bill" size="sm" submitLabel="Make bill" onSubmit={async () => { await onPick(kind); return null; }}><Field label="Kind of bill" required><SegmentedControl ariaLabel="Kind of bill" value={kind} onChange={setKind} options={[{ value: "tax", label: "Tax bill" }, { value: "normal", label: "Normal bill" }]} /></Field></FormDialog>;
}

function SalePayDialog({ id, due, onClose, onSaved }: { id: number; due: number; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ amount: String(due), method: "Cash" as string, reference: "", paid_on: todayIso() });
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Take payment" submitLabel="Save payment" size="md" onSubmit={async ({ idempotencyKey }) => { const r = await api.post(`/admin/mptv-sales/${id}/payments`, { ...form, amount: Number(form.amount) }, { idempotencyKey }); onSaved(); return { ...r, message: "Payment saved" }; }}>
      <FieldGroup><Field label="Amount" required hint={`${inr(due)} left`}><MoneyInput autoFocus value={form.amount} max={due} onChange={(amount) => set({ amount })} /></Field><Field label="Date" required><DateInput value={form.paid_on} onChange={(paid_on) => set({ paid_on })} max={todayIso()} presets={["today", "yesterday"]} /></Field>
        <Field label="Paid by" required className="sm:col-span-2"><SegmentedControl ariaLabel="Paid by" value={form.method} onChange={(method) => set({ method })} options={[...PAY_METHODS]} /></Field><Field label="Reference"><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field></FieldGroup>
    </FormDialog>
  );
}
