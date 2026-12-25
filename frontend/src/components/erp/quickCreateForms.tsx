import { useState } from "react";
import { AreaDialog, blankArea } from "@/pages/areas/Areas";
import { blankCustomer, customerFields, type CustomerForm } from "@/pages/customers/customerFields";
import { PlanDialog } from "@/pages/recharge/Plans";
import { ItemDialog, blankItem } from "@/pages/store/Items";
import { SupplierDialog, blankSupplier } from "@/pages/store/Suppliers";
import { api } from "@/lib/api/admin";
import type { ServiceName } from "@/lib/service";
import type { CustomerCard } from "@/types/vv";
import { PhoneInput, FieldGroup } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "./FormDialog";
import type { QuickCreateProps } from "./QuickCreate";

/** The popup behind each "New …" line: the same fields as the record's own page. */
export default function QuickCreateForms({ kind, typed, params, onClose, onCreated }: QuickCreateProps) {
  const service = (params?.service ?? "") as ServiceName | "";
  switch (kind) {
    case "area": return <AreaDialog initial={blankArea(typed)} onClose={onClose} onSaved={(a) => onCreated({ value: String(a.id), label: a.name, hint: a.hub_code })} />;
    case "plan": return <PlanDialog name={typed} service={service} onClose={onClose} onSaved={(p) => onCreated({ value: String(p.id), label: p.name, badge: p.service, amount: p.amount, months: p.months, service: p.service })} />;
    case "supplier": return <SupplierDialog initial={blankSupplier(typed)} onClose={onClose} onSaved={(v) => onCreated({ value: String(v.id), label: v.name, hint: v.vendor_code, meta: v.phone ?? "" })} />;
    case "item": return <ItemDialog initial={blankItem(typed)} onClose={onClose} onSaved={(i) => onCreated({ value: String(i.id), label: i.name, hint: i.sku, unit: i.unit, price: i.buy_price, sell_price: i.price, gst_rate: i.gst_rate, hsn_code: i.hsn_code, kind: i.kind })} />;
    case "customer": if (params?.person_only) return <NewPerson typed={typed} onClose={onClose} onCreated={(c) => onCreated({ value: String(c.id), label: c.name, hint: c.customer_code, meta: c.phone, phone: c.phone })} />;
    // falls through
    case "connection": return <NewCustomer typed={typed} service={service} onClose={onClose} onCreated={(c) => {
      const k = c.connections[0];
      onCreated(kind === "customer" ? { value: String(c.id), label: c.name, hint: c.customer_code, meta: c.phone, phone: c.phone }
        : { value: String(k.id), label: c.name, hint: k.user_ref, meta: c.phone, badge: k.service, service: k.service, customer_id: c.id, phone: c.phone, address: k.address, area: k.hub_name, plan_name: k.plan_name, plan_end: k.plan_end, amount: k.amount, latitude: k.latitude, longitude: k.longitude, state: k.state, make: k.make, mac: k.mac });
    }} />;
    default: return null;
  }
}

function NewCustomer({ typed, service, onClose, onCreated }: { typed: string; service: ServiceName | ""; onClose: () => void; onCreated: (c: CustomerCard) => void }) {
  const digits = typed.replace(/\D/g, "");
  const [form, setForm] = useState<CustomerForm>(() => ({ ...blankCustomer(service, /[a-z]/i.test(typed) ? typed : ""), phone: digits.length === 10 ? digits : "" }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="New customer" submitLabel="Save customer" size="lg" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post<CustomerCard>("/admin/customers", { ...form, confirm: confirmed }, { idempotencyKey }); onCreated(r.data); return r; }}>
      {customerFields({ form, set: (p) => setForm((f) => ({ ...f, ...p })), errors })}
    </FormDialog>
  );
}

/** Somebody who applies for a first connection: only the person, the application adds the rest. */
function NewPerson({ typed, onClose, onCreated }: { typed: string; onClose: () => void; onCreated: (c: CustomerCard) => void }) {
  const digits = typed.replace(/\D/g, "");
  const [form, setForm] = useState({ name: /[a-z]/i.test(typed) ? typed : "", phone: digits.length === 10 ? digits : "", phone2: "", permanent_address: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="New customer" submitLabel="Save customer" size="md" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post<CustomerCard>("/admin/customers", { ...form, person_only: true, confirm: confirmed }, { idempotencyKey }); onCreated(r.data); return r; }}>
      <FieldGroup>
        <Field label="Name" required error={errors.name}><Input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Mobile" required error={errors.phone}><PhoneInput value={form.phone} onChange={(phone) => set({ phone })} /></Field>
        <Field label="Second mobile" error={errors.phone2}><PhoneInput value={form.phone2} onChange={(phone2) => set({ phone2 })} /></Field>
        <Field label="Permanent address" className="sm:col-span-2"><Textarea rows={2} value={form.permanent_address} onChange={(e) => set({ permanent_address: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
