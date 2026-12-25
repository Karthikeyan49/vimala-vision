import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { IndianRupee } from "lucide-react";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { FormRoute } from "@/components/erp/formSurface";
import { MiniTable } from "@/components/erp/MiniTable";
import { RecordPicker } from "@/components/erp/Pickers";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { useServerList, type ServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, inr, todayIso } from "@/lib/format";
import { AccountSelect, cancelEntry } from "./shared";

interface Payment { id: number; paid_on: string; supplier_id: number; supplier: string; supplier_code: string; amount: number; account_name: string; method: string; reference: string; note: string; order_id: number | null; order_no: string | null; bill_no: string; status: "posted" | "cancelled"; cancel_reason: string; made_by: string | null }
interface Owing { owed: number; suppliers: number }
interface ToPay { id: number; name: string; code: string; phone: string; payment_terms: string; owed: number; oldest: string | null }
interface Supplier { id: number; name: string; code: string; owed: number; orders: { id: number; order_no: string; bill_no: string; date: string; total: number; left: number }[] }

const fetchPayments = listFetcher<Payment, Owing & { posted: number; cancelled: number; amount: number }>("/admin/supplier-payments");
const fetchToPay = listFetcher<ToPay, Owing>("/admin/supplier-payments/to-pay");

/** What we owe suppliers and what was paid. The figures are the supplier ledger's own: the Suppliers page shows the same. */
export default function SupplierPayments() {
  const [params] = useSearchParams();
  return (params.get("status") ?? "to_pay") === "to_pay" ? <ToPayList /> : <PaidList />;
}

function Frame<T>({ tab, owing, counts, list, spec, children }: { tab: string; owing: Owing | null; counts?: { posted: number; cancelled: number }; list: ServerList<T, unknown>; spec: Parameters<typeof ListExport<T>>[0]["spec"]; children: React.ReactNode }) {
  const { canEdit } = useAuth(); const navigate = useNavigate();
  return (
    <Screen code="AC-05" title="Supplier payments" description="Payments for goods bought. A payment is set against the oldest unpaid orders first; what is left over is an advance. The balance is the same one the Suppliers page shows." subtitle={owing ? `We owe ${inr(owing.owed)} to ${owing.suppliers} supplier${owing.suppliers === 1 ? "" : "s"}` : undefined}
      actions={<>{canEdit("supplier_payments") && <Button asChild><Link to="/supplier-payments/new"><IndianRupee className="h-4 w-4" /> Pay supplier</Link></Button>}<ListExport<T> list={list} spec={spec} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Status" value={tab} onValueChange={(v) => navigate(v === "to_pay" ? "/supplier-payments" : `/supplier-payments?status=${v}`, { replace: true })} tabs={[{ value: "to_pay", label: "To pay", count: owing?.suppliers }, { value: "posted", label: "Paid", count: counts?.posted }, { value: "cancelled", label: "Cancelled", count: counts?.cancelled }]} />
        {children}
      </TabbedList>
    </Screen>
  );
}

function ToPayList() {
  const { canEdit } = useAuth(); const edit = canEdit("supplier_payments");
  const list = useServerList(fetchToPay, { defaultSort: "owed", defaultDir: "desc", byService: false });
  return (
    <Frame tab="to_pay" owing={list.summary} list={list} spec={{ key: "suppliers-to-pay", title: "Suppliers to pay", columns: [["code", "Code", (v) => v.code], ["name", "Supplier", (v) => v.name], ["phone", "Mobile", (v) => v.phone], ["oldest", "Oldest unpaid order", (v) => (v.oldest ? formatDate(v.oldest) : "")], ["owed", "We owe", (v) => v.owed]] }}>
      <ListShell list={list} searchPlaceholder="Supplier, code or mobile…" itemLabel="suppliers" empty="Nothing to pay. Every supplier is paid." rowLabel={(v) => v.name} rowHref={edit ? (v) => `/supplier-payments/new?supplier=${v.id}` : undefined}
        columns={[
          { key: "name", label: "Supplier", sortKey: "name", render: (v) => <><span className="font-medium text-foreground">{v.name}</span><small className="block text-xs text-muted-foreground">{v.code}</small></> }, { key: "phone", label: "Mobile", render: (v) => v.phone || "—" },
          { key: "terms", label: "Payment terms", minor: true, render: (v) => v.payment_terms || "—" }, { key: "oldest", label: "Oldest unpaid order", sortKey: "oldest", render: (v) => (v.oldest ? formatDate(v.oldest) : "—") },
          { key: "owed", label: "We owe", sortKey: "owed", align: "right", render: (v) => <span className="font-medium text-warning">{inr(v.owed)}</span> },
        ]} />
    </Frame>
  );
}

function PaidList() {
  const { canEdit } = useAuth(); const edit = canEdit("supplier_payments");
  const list = useServerList(fetchPayments, { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "vendor_id", "from", "to"], defaultFilters: { status: "posted" }, tabKeys: ["status"], byService: false });
  return (
    <Frame tab={list.filters.status} owing={list.summary} counts={list.summary ?? undefined} list={list} spec={{ key: "supplier-payments", title: "Supplier payments", columns: [["date", "Date", (p) => formatDate(p.paid_on)], ["supplier", "Supplier", (p) => p.supplier], ["order", "Order", (p) => p.order_no], ["bill", "Supplier's bill", (p) => p.bill_no], ["from", "Paid from", (p) => p.account_name], ["ref", "Reference", (p) => p.reference], ["note", "Note", (p) => p.note], ["amount", "Amount", (p) => p.amount], ["status", "Status", (p) => (p.status === "posted" ? "Saved" : "Cancelled")]] }}>
      <ListShell list={list} searchPlaceholder="Supplier, order, bill or reference…" itemLabel="payments" empty="No payments here" rowLabel={(p) => `${p.supplier} ${formatDate(p.paid_on)}`}
        mainFilter={<><RecordPicker kind="supplier" value={list.filters.vendor_id} clearLabel="All suppliers" create={false} aria-label="Supplier" onChange={(o) => list.setFilter("vendor_id", o?.value ?? "")} />
          <DateRangeInput from={list.filters.from} to={list.filters.to} presets={["month", "lastMonth"]} onChange={(from, to) => list.setFilters({ from, to })} /></>}
        rowActions={edit ? (p) => p.status === "posted" ? <DropdownMenuItem onClick={async () => { if (await cancelEntry(`/admin/supplier-payments/${p.id}`, `Cancel ${inr(p.amount)} to ${p.supplier}?`)) list.reload(); }}>Cancel payment</DropdownMenuItem> : null : undefined}
        columns={[
          { key: "date", label: "Date", sortKey: "date", render: (p) => formatDate(p.paid_on) }, { key: "supplier", label: "Supplier", sortKey: "supplier", render: (p) => <><span className="font-medium text-foreground">{p.supplier}</span><small className="block text-xs text-muted-foreground">{p.supplier_code}</small></> },
          { key: "order", label: "For order", render: (p) => p.order_no ? <>{p.order_no}{p.bill_no && <small className="block text-xs text-muted-foreground">Bill {p.bill_no}</small>}</> : "Advance" }, { key: "from", label: "Paid from", render: (p) => p.account_name },
          { key: "ref", label: "Reference", render: (p) => <>{p.reference || "—"}{p.status === "cancelled" ? <small className="block text-xs text-muted-foreground">Cancelled: {p.cancel_reason}</small> : p.note && <small className="block text-xs text-muted-foreground">{p.note}</small>}</> },
          { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (p) => <span className={p.status === "cancelled" ? "text-muted-foreground line-through" : "font-medium"}>{inr(p.amount)}</span> },
        ]} />
    </Frame>
  );
}

export function SupplierPaymentFormPage() {
  const navigate = useNavigate(); const [params] = useSearchParams();
  return <FormRoute backTo="/supplier-payments" backLabel="Supplier payments"><PayForm supplierId={params.get("supplier") ?? ""} orderId={params.get("order") ?? ""} onClose={() => navigate("/supplier-payments")} onSaved={() => setTimeout(() => navigate("/supplier-payments?status=posted", { replace: true }), 0)} /></FormRoute>;
}

function PayForm({ supplierId, orderId, onClose, onSaved }: { supplierId: string; /** Opened from an order: that one first, with what is left on it. */ orderId: string; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ supplier_id: supplierId, order_id: orderId, amount: "", paid_on: todayIso(), account_id: "", reference: "", note: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const { data: s } = useFetch<Supplier>(form.supplier_id ? `/admin/supplier-payments/supplier/${form.supplier_id}` : null);
  const known = s && String(s.id) === form.supplier_id ? s : null;
  // The whole amount we owe, until something else is typed.
  useEffect(() => { if (known) setForm((f) => { const all = known.orders.find((o) => String(o.id) === orderId && f.order_id === orderId)?.left ?? known.owed; return f.amount === "" && all > 0 ? { ...f, amount: String(all) } : f; }); }, [known, orderId]);
  let left = Number(form.amount) || 0;
  const split = [...(known?.orders ?? [])].sort((a, b) => Number(String(b.id) === form.order_id) - Number(String(a.id) === form.order_id))
    .map((o) => { const now = Math.round(Math.min(left, o.left) * 100) / 100; left = Math.round((left - now) * 100) / 100; return { ...o, now }; });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Pay supplier" submitLabel="Save payment" size="lg" onFieldErrors={setErrors}
      summary={<FormSummary rows={[{ label: "We owe", value: known ? inr(known.owed) : "—" }, { label: "Left after this", value: known ? inr(known.owed - (Number(form.amount) || 0)) : "—" }, { label: "This payment", value: inr(Number(form.amount) || 0), strong: true }]} />}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post("/admin/supplier-payments", { ...form, confirm: confirmed }, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup title="Payment">
        <Field label="Supplier" required error={errors.supplier_id} className="sm:col-span-2"><RecordPicker kind="supplier" create={false} value={form.supplier_id} onChange={(o) => set({ supplier_id: o?.value ?? "", order_id: "", amount: "" })} /></Field>
        <Field label="Amount" required error={errors.amount}><MoneyInput value={form.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Date" required error={errors.paid_on}><DateInput value={form.paid_on} max={todayIso()} presets={["today", "yesterday"]} onChange={(paid_on) => set({ paid_on })} /></Field>
        <Field label="Paid from" required error={errors.account_id}><AccountSelect page="supplier-payments" aria-label="Paid from" value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>
        <Field label="Order" error={errors.order_id}><NativeSelect aria-label="Order" value={form.order_id} placeholder="Oldest unpaid first" onChange={(order_id) => set({ order_id })} options={[...(form.order_id ? [{ value: "", label: "Oldest unpaid first" }] : []), ...(known?.orders ?? []).map((o) => ({ value: o.id, label: `${o.order_no}${o.bill_no ? `, bill ${o.bill_no}` : ""}` }))]} /></Field>
        <Field label="Reference" error={errors.reference}><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field>
        <Field label="Note" error={errors.note}><Input value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
      {known && <FieldGroup title="What it pays" cols={1}>
        <MiniTable rows={split} empty="No unpaid order. The payment is kept as an advance." columns={[{ label: "Order", render: (o) => <>{o.order_no}<small className="block text-xs text-muted-foreground">{formatDate(o.date)}</small></> }, { label: "Supplier's bill", render: (o) => o.bill_no || "—" }, { label: "Left to pay", align: "right", render: (o) => inr(o.left) }, { label: "This payment", align: "right", render: (o) => <span className={o.now ? "font-medium" : "text-muted-foreground"}>{inr(o.now)}</span> }]}
          footer={left > 0 && split.length ? [{ label: "Kept as an advance", value: inr(left) }] : undefined} />
      </FieldGroup>}
    </FormDialog>
  );
}
