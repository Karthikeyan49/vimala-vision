import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeftRight, UserPlus } from "lucide-react";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordPicker, StaffPair, type LookupOption } from "@/components/erp/Pickers";
import { ChoiceChips, DateInput, FieldGroup, LocationInput, MoneyInput, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { formatDate, inr } from "@/lib/format";
import { serviceOptions, useService, type ServiceName } from "@/lib/service";
import { PAY_BY } from "@/lib/money";
import type { JobDetail } from "./jobTypes";

const place = { address: "", hub_id: null as number | null, latitude: null as number | null, longitude: null as number | null };

/** The application: customer, service, plan, offer, address, area, staff, visit date. */
export function NewConnectionForm() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const service = useService();
  const [form, setForm] = useState({ customer_id: Number(params.get("customer")) || null as number | null, service: service as ServiceName | "", plan_id: null as number | null, plan: "", amount: "", months: "1", offer: "", ...place, staff: [] as number[], visit_on: "", advance: "", method: "cash", reference: "", note: "" });
  const [customer, setCustomer] = useState<LookupOption | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  useEffect(() => { if (form.customer_id && !customer) api.get<LookupOption | null>("/admin/lookup/customer", { id: form.customer_id }).then((r) => setCustomer(r.data)).catch(() => undefined); }, [form.customer_id, customer]);
  return (
    <FormPage title="New connection" icon={UserPlus} backTo="/new-connections" backLabel="New connections" submitLabel="Save application" onCancel={() => navigate("/new-connections")} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post<JobDetail>("/admin/new-connections", { ...form, plan: undefined, confirm: confirmed }, { idempotencyKey }); setTimeout(() => navigate(`/new-connections/${r.data.id}`, { replace: true }), 0); return r; }}
      summary={<FormSummary rows={[{ label: "Customer", value: customer?.label ?? "—" }, { label: "Service", value: form.service || "—" }, { label: "Plan", value: form.plan || "—" }, { label: "Visit date", value: form.visit_on ? formatDate(form.visit_on) : "—" }, { label: "Advance", value: inr(form.advance || 0) }, { label: "Plan amount", value: inr(form.amount || 0), strong: true }]} />}>
      <FieldGroup title="Customer and plan">
        <Field label="Customer" required error={errors.customer_id} className="sm:col-span-2"><RecordPicker kind="customer" params={{ person_only: 1 }} value={form.customer_id} selected={customer} placeholder="Name, mobile or user ID" onChange={(o) => { setCustomer(o); set({ customer_id: o ? Number(o.value) : null }); }} /></Field>
        <Field label="Service" required error={errors.service} className="sm:col-span-2"><SegmentedControl ariaLabel="Service" value={form.service || null} onChange={(v) => set({ service: v, plan_id: null, plan: "", amount: "" })} options={serviceOptions} /></Field>
        <Field label="Plan" required error={errors.plan_id}><RecordPicker kind="plan" params={{ service: form.service }} value={form.plan_id} disabled={!form.service} placeholder={form.service ? "Choose a plan" : "Choose the service first"} onChange={(o) => set(o ? { plan_id: Number(o.value), plan: o.label, amount: String(o.amount), months: String(o.months) } : { plan_id: null, plan: "" })} /></Field>
        <Field label="Offer" error={errors.offer}><Input value={form.offer} onChange={(e) => set({ offer: e.target.value })} placeholder="Free installation" /></Field>
      </FieldGroup>
      <FieldGroup title="Installation address">
        <Field label="Installation address" required error={errors.address} className="sm:col-span-2"><Textarea rows={2} value={form.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <Field label="Area" error={errors.hub_id}><RecordPicker kind="area" value={form.hub_id} clearLabel={form.hub_id ? "No area" : undefined} placeholder="Choose an area" onChange={(o) => set({ hub_id: o ? Number(o.value) : null })} /></Field>
        <Field label="Map location" error={errors.latitude} hint="Needed at the latest when it is installed"><LocationInput value={form} onChange={set} /></Field>
      </FieldGroup>
      <FieldGroup title="Staff and visit">
        <Field label="Staff" error={errors.staff} className="sm:col-span-2"><StaffPair value={form.staff} onChange={(staff) => set({ staff })} /></Field>
        <Field label="Visit date" error={errors.visit_on}><DateInput value={form.visit_on} onChange={(visit_on) => set({ visit_on })} presets={["today", "tomorrow"]} /></Field>
      </FieldGroup>
      <FieldGroup title="Advance" hint="A bill is made for it. It pays the first month; the rest is the installation charge.">
        <Field label="Advance paid" error={errors.advance}><MoneyInput value={form.advance} onChange={(advance) => set({ advance })} /></Field>
        {Number(form.advance) > 0 && <><Field label="Paid by" required error={errors.method}><SegmentedControl ariaLabel="Paid by" value={form.method} onChange={(method) => set({ method })} options={PAY_BY} /></Field>
          {form.method !== "cash" && <Field label="Reference"><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field>}</>}
      </FieldGroup>
      <FieldGroup title="Note" cols={1}><Field label="Note"><Textarea rows={2} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field></FieldGroup>
    </FormPage>
  );
}

/** Shifting: customer, old address, new address, map location, what is used again, staff. */
export function ShiftingForm() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const service = useService();
  const words = useFetch<string[]>("/admin/options/recovery_item").data ?? [];
  const [form, setForm] = useState({ connection_id: Number(params.get("connection")) || null as number | null, ...place, reused: [] as string[], staff: [] as number[], visit_on: "", note: "" });
  const [customer, setCustomer] = useState<LookupOption | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  useEffect(() => { if (form.connection_id && !customer) api.get<LookupOption | null>("/admin/lookup/connection", { id: form.connection_id }).then((r) => setCustomer(r.data)).catch(() => undefined); }, [form.connection_id, customer]);
  return (
    <FormPage title="New shifting" icon={ArrowLeftRight} backTo="/shifting" backLabel="Shifting" submitLabel="Save shifting" onCancel={() => navigate("/shifting")} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<JobDetail>("/admin/shifting", form, { idempotencyKey }); setTimeout(() => navigate(`/shifting/${r.data.id}`, { replace: true }), 0); return r; }}
      summary={<FormSummary title="Customer" rows={[{ label: "Name", value: customer?.label ?? "—" }, { label: "Mobile", value: customer?.phone ?? "—" }, { label: "Service", value: customer ? `${customer.service} ${customer.hint ?? ""}` : "—" }, { label: "ONT", value: customer?.mac || "—" }, { label: "Visit date", value: form.visit_on ? formatDate(form.visit_on) : "—" }]} />}>
      <FieldGroup title="Customer">
        <Field label="Customer" required error={errors.connection_id} className="sm:col-span-2"><RecordPicker kind="connection" create={false} params={{ service: service || undefined }} value={form.connection_id} selected={customer} placeholder="User ID, landline, mobile or name" onChange={(o) => { setCustomer(o); set({ connection_id: o ? Number(o.value) : null }); }} /></Field>
        {customer && <Field label="Old address" className="sm:col-span-2"><p className="rounded-md border bg-muted/50 px-3 py-2 text-sm">{customer.address || "Not saved"}{customer.area ? `, ${customer.area}` : ""}</p></Field>}
      </FieldGroup>
      <FieldGroup title="New address">
        <Field label="New address" required error={errors.address} className="sm:col-span-2"><Textarea rows={2} value={form.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <Field label="Area" error={errors.hub_id}><RecordPicker kind="area" value={form.hub_id} clearLabel={form.hub_id ? "No area" : undefined} placeholder="Choose an area" onChange={(o) => set({ hub_id: o ? Number(o.value) : null })} /></Field>
        <Field label="Map location" error={errors.latitude} hint="Needed at the latest when it is moved"><LocationInput value={form} onChange={set} /></Field>
      </FieldGroup>
      <FieldGroup title="Items and staff">
        <Field label="Used again from the old address" className="sm:col-span-2" hint="Extra items are asked from the store on the next page"><ChoiceChips ariaLabel="Used again" multiple value={form.reused} onChange={(v) => set({ reused: Array.isArray(v) ? v : [v] })} options={words.map((w) => ({ value: w, label: w }))} /></Field>
        <Field label="Staff" error={errors.staff} className="sm:col-span-2"><StaffPair value={form.staff} onChange={(staff) => set({ staff })} /></Field>
        <Field label="Visit date" error={errors.visit_on}><DateInput value={form.visit_on} onChange={(visit_on) => set({ visit_on })} presets={["today", "tomorrow"]} /></Field>
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
    </FormPage>
  );
}
