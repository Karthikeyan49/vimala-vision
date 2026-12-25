import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { FileText, IndianRupee, MapPin, Pencil, Phone, Plus, Truck } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordPicker } from "@/components/erp/Pickers";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPageLoading, FormRoute, useRouteForm } from "@/components/erp/formSurface";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordRoute } from "@/components/erp/recordSurface";
import { CodeInput, DateInput, FieldGroup, MoneyInput, PhoneInput, SegmentedControl, SwitchRow } from "@/components/forms";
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
import { formatDate, inr, todayIso } from "@/lib/format";
import type { Vendor, VendorDetail } from "@/types/mptv/vendors";

const fetchSuppliers = listFetcher<Vendor>("/admin/mptv-vendors");
export const PAY_METHODS = [{ value: "Cash", label: "Cash" }, { value: "Google Pay", label: "Google Pay" }, { value: "Bank", label: "Bank" }] as const;

export default function Suppliers() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchSuppliers, { defaultSort: "name", filterKeys: ["status"], defaultFilters: { status: "active" }, byService: false });
  return (
    <Screen code="SR-07" title="Suppliers" description="Who we buy from, what was bought and what we still owe them."
      actions={<>{canEdit("vendors") && <Button asChild><Link to="/vendors/new"><Plus className="h-4 w-4" /> Add supplier</Link></Button>}
        <ListExport list={list} spec={{ key: "suppliers", title: "Suppliers", columns: [["code", "Code", (v) => v.vendor_code], ["name", "Supplier", (v) => v.name], ["contact", "Contact person", (v) => v.contact_person], ["phone", "Mobile", (v) => v.phone], ["city", "City", (v) => v.city], ["gstin", "GSTIN", (v) => v.gstin], ["bought", "Bought", (v) => v.purchase_total], ["owed", "We owe", (v) => v.balance]] }} /></>}>
      <ListShell list={list} rowHref={(v) => `/vendors/${v.id}`} searchPlaceholder="Name, code, mobile or GSTIN…" itemLabel="suppliers" empty="No suppliers yet" rowLabel={(v) => v.name}
        mainFilter={<NativeSelect aria-label="Status" value={list.filters.status} onChange={(v) => list.setFilter("status", v)} options={[{ value: "active", label: "In use" }, { value: "inactive", label: "Not in use" }]} />}
        columns={[
          { key: "name", label: "Supplier", sortKey: "name", render: (v) => <><span className="font-medium text-foreground">{v.name}</span><small className="block text-xs text-muted-foreground">{v.vendor_code}</small></> },
          { key: "phone", label: "Mobile", render: (v) => <>{v.phone || "—"}{v.contact_person && <small className="block text-xs text-muted-foreground">{v.contact_person}</small>}</> },
          { key: "city", label: "City", sortKey: "city", minor: true, render: (v) => v.city || "—" }, { key: "gstin", label: "GSTIN", minor: true, render: (v) => v.gstin || "—" },
          { key: "last", label: "Last order", minor: true, render: (v) => formatDate(v.last_purchase_on) }, { key: "bought", label: "Bought", align: "right", render: (v) => inr(v.purchase_total) },
          { key: "owed", label: "We owe", align: "right", render: (v) => <span className={v.balance > 0 ? "font-medium text-warning" : ""}>{inr(v.balance)}</span> },
        ]} />
    </Screen>
  );
}

const blank = (name = "") => ({ name, contact_person: "", phone: "", email: "", gstin: "", address: "", city: "", district: "", state: "Tamil Nadu", pincode: "", payment_terms: "", credit_limit: "", status: "active", notes: "" });
type Form = ReturnType<typeof blank>;

/** The supplier's boxes, on the page and in the "New supplier" popup. */
export function SupplierDialog({ id, initial, onClose, onSaved }: { id?: number | null; initial: Form; onClose: () => void; onSaved: (v: Vendor) => void }) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={id ? "Edit supplier" : "New supplier"} submitLabel="Save supplier" size="lg" onFieldErrors={setErrors}
      summary={<FormSummary rows={[{ label: "Supplier", value: form.name || "—" }, { label: "Mobile", value: form.phone || "—" }, { label: "GSTIN", value: form.gstin || "Not given" }]} />}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = id ? await api.put<Vendor>(`/admin/mptv-vendors/${id}`, form, { idempotencyKey }) : await api.post<Vendor>("/admin/mptv-vendors", form, { idempotencyKey }); onSaved(r.data); return { ...r, message: "Supplier saved" }; }}>
      <FieldGroup title="Supplier">
        <Field label="Name" required error={errors.name}><Input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Mobile" required error={errors.phone}><PhoneInput value={form.phone} onChange={(phone) => set({ phone })} /></Field>
        <Field label="Contact person"><Input value={form.contact_person} onChange={(e) => set({ contact_person: e.target.value })} /></Field>
        <Field label="GSTIN" error={errors.gstin} hint="The first two digits decide between CGST with SGST and IGST"><CodeInput value={form.gstin} onChange={(gstin) => set({ gstin })} length={15} kind="gstin" /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary="Address, email, payment terms">
        <Field label="Address" className="sm:col-span-2"><Textarea rows={2} value={form.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <Field label="City"><Input value={form.city} onChange={(e) => set({ city: e.target.value })} /></Field>
        <Field label="Pincode"><CodeInput value={form.pincode} onChange={(pincode) => set({ pincode })} length={6} digitsOnly /></Field>
        <Field label="State"><Input value={form.state} onChange={(e) => set({ state: e.target.value })} /></Field>
        <Field label="Email" error={errors.email}><Input type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label="Payment terms"><Input value={form.payment_terms} onChange={(e) => set({ payment_terms: e.target.value })} placeholder="30 days" /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        {id ? <SwitchRow label="In use" checked={form.status === "active"} onChange={(v) => set({ status: v ? "active" : "inactive" })} /> : null}
      </FieldGroup>
    </FormDialog>
  );
}
export const blankSupplier = blank;

export function SupplierFormPage() {
  const navigate = useNavigate();
  const { editId, form, error } = useRouteForm({ blank: () => blank(), load: async (id) => { const v = (await api.get<VendorDetail>(`/admin/mptv-vendors/${id}`)).data; return Object.fromEntries(Object.keys(blank()).map((k) => [k, String((v as unknown as Record<string, unknown>)[k] ?? "")])); } });
  if (!form) return <FormPageLoading error={error} what="the supplier" />;
  const back = editId ? `/vendors/${editId}` : "/vendors";
  return <FormRoute backTo={back} backLabel={editId ? "Supplier" : "Suppliers"}><SupplierDialog id={editId} initial={form as Form} onClose={() => navigate(back)} onSaved={(v) => setTimeout(() => navigate(`/vendors/${v.id}`, { replace: true }), 0)} /></FormRoute>;
}

const LEDGER = { purchase: "Purchase", payment: "Payment", adjustment: "Correction" };

export function SupplierDetailPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { canEdit } = useAuth();
  const { data: v, loading, error, reload } = useRecord<VendorDetail>("/admin/mptv-vendors", id);
  const [pay, setPay] = useState(false);
  return (
    <RecordRoute backTo="/vendors" backLabel="Suppliers">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !v} error={error} icon={Truck} title={v?.name ?? "Supplier"} eyebrow={v?.vendor_code} badge={v && <StatusBadge value={v.status} label={v.status === "active" ? "In use" : "Not in use"} />} subtitle={v?.contact_person}
        facts={v ? [{ icon: Phone, label: "Mobile", value: v.phone, href: v.phone ? `tel:${v.phone}` : undefined }, { icon: MapPin, label: "City", value: v.city }, { icon: FileText, label: "GSTIN", value: v.gstin }, { icon: IndianRupee, label: "Payment terms", value: v.payment_terms }] : undefined}
        actions={v && <>{canEdit("vendors") && <Button variant="outline" asChild><Link to={`/vendors/${id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button>}{canEdit("supplier_payments") && <Button onClick={() => setPay(true)}><IndianRupee className="h-4 w-4" /> Pay supplier</Button>}</>}
        figures={v ? [{ label: "We owe", value: inr(v.balance), tone: v.balance > 0 ? "warn" : "default", sub: v.balance > 0 ? "Not paid yet" : "Nothing to pay", icon: IndianRupee }, { label: "Bought", value: inr(v.purchase_total), sub: `${v.purchase_count} order${v.purchase_count === 1 ? "" : "s"}` }, { label: "Paid", value: inr(v.paid_total), sub: "In all" }, { label: "Last order", value: v.last_purchase_on ? formatDate(v.last_purchase_on) : "None yet", sub: v.credit_limit ? `Limit ${inr(v.credit_limit)}` : "No limit set" }] : undefined}>
        {v && <>
          <DrawerSection title="Purchases" aside={false}>
            <MiniTable rows={v.purchases} empty="Nothing bought yet" onRowClick={(p) => navigate(`/inventory/purchases/${p.id}`)} columns={[
              { label: "Order", render: (p) => <>{p.pr_number}<small className="block text-xs text-muted-foreground">{formatDate(p.request_date)}</small></> }, { label: "Supplier's bill", render: (p) => p.bill_no || "—" },
              { label: "Total", align: "right", render: (p) => inr(p.total) }, { label: "Left to pay", align: "right", render: (p) => inr(p.outstanding) }, { label: "Status", render: (p) => <StatusBadge value={p.status} /> },
            ]} />
          </DrawerSection>
          <DrawerSection title="Account with this supplier" aside={false}>
            <MiniTable rows={v.ledger} empty="No entries yet" columns={[
              { label: "Date", render: (l) => formatDate(l.entry_date) }, { label: "Entry", render: (l) => <>{LEDGER[l.kind]}<small className="block text-xs text-muted-foreground">{[l.payment_method, l.reference, l.notes].filter(Boolean).join(" · ")}</small></> },
              { label: "Amount", align: "right", render: (l) => <span className={l.amount < 0 ? "text-success" : ""}>{inr(l.amount)}</span> }, { label: "We owe", align: "right", render: (l) => inr(l.balance_after) },
            ]} />
          </DrawerSection>
          <Facts title="Details" cols={2} items={[["Address", [v.address, v.city, v.state, v.pincode].filter(Boolean).join(", ")], ["Email", v.email], ["Credit limit", v.credit_limit ? inr(v.credit_limit) : null]]} />
          {v.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{v.notes}</p></DrawerSection>}
        </>}
      </RecordDrawer>
      {pay && v && <PaySupplierDialog supplier={v} onClose={() => setPay(false)} onSaved={() => void reload()} />}
    </RecordRoute>
  );
}

/** What the payment form needs to know about a supplier. */
export interface PayableSupplier { id: number; name: string; balance: number; purchases: { id: number; pr_number: string; outstanding: number }[] }

/** One payment, set against the orders it is for: the oldest unpaid ones first, unless changed. */
export function PaySupplierDialog({ supplier, onClose, onSaved }: { supplier: PayableSupplier; onClose: () => void; onSaved: () => void }) {
  const open = supplier.purchases.filter((p) => p.outstanding > 0).reverse();
  const [form, setForm] = useState({ amount: supplier.balance > 0 ? String(supplier.balance) : "", payment_method: "Bank" as string, account_id: "", reference: "", entry_date: todayIso(), notes: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  let left = Number(form.amount) || 0;
  const split = open.map((p) => { const amount = Math.round(Math.min(left, p.outstanding) * 100) / 100; left = Math.round((left - amount) * 100) / 100; return { ...p, amount }; });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Pay ${supplier.name}`} submitLabel="Save payment" size="md" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        setErrors({});
        const r = await api.post(`/admin/supplier-payments/${supplier.id}/pay`, { ...form, confirm: confirmed, kind: "payment", allocations: split.filter((s) => s.amount > 0).map((s) => ({ purchase_request_id: s.id, amount: s.amount })) }, { idempotencyKey });
        onSaved(); return { ...r, message: "Payment saved" };
      }}>
      <FieldGroup>
        <Field label="Amount" required error={errors.amount} hint={`We owe ${inr(supplier.balance)}`}><MoneyInput autoFocus value={form.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Date" required error={errors.entry_date}><DateInput value={form.entry_date} onChange={(entry_date) => set({ entry_date })} max={todayIso()} presets={["today", "yesterday"]} /></Field>
        <Field label="Paid by" required><SegmentedControl ariaLabel="Paid by" value={form.payment_method} onChange={(payment_method) => set({ payment_method, account_id: "" })} options={[...PAY_METHODS]} /></Field>
        <Field label="Paid from" error={errors.account_id}><RecordPicker kind="account" create={false} value={form.account_id} clearLabel={form.account_id ? "Main account" : undefined} placeholder={form.payment_method === "Cash" ? "Main cash account" : "Main bank account"} onChange={(o) => set({ account_id: String(o?.value ?? "") })} /></Field>
        <Field label="Reference"><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field>
        <Field label="Note"><Input value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      </FieldGroup>
      {split.length > 0 && <MiniTable rows={split} columns={[{ label: "Order", render: (p) => p.pr_number }, { label: "Left to pay", align: "right", render: (p) => inr(p.outstanding) }, { label: "This payment", align: "right", render: (p) => inr(p.amount) }]} />}
      {left > 0 && split.length > 0 && <p className="text-sm text-muted-foreground">{inr(left)} is kept as an advance.</p>}
    </FormDialog>
  );
}
