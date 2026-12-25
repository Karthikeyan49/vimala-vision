import { FieldGroup, LocationInput, MoneyInput, NumberStepper, PhoneInput, SegmentedControl, CodeInput } from "@/components/forms";
import { DateInput } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { RecordPicker } from "@/components/erp/Pickers";
import { FormSummary } from "@/components/erp/FormSections";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, inr } from "@/lib/format";
import { serviceOptions, userRefLabel, type ServiceName } from "@/lib/service";
import type { Connection, CustomerCard } from "@/types/vv";

/** The connection part of a form. Numbers are text while they are typed. */
export interface ConnForm {
  id?: number; service: ServiceName | ""; user_ref: string; plan_id: number | null; amount: string; months: string; plan_start: string; plan_end: string;
  address: string; hub_id: number | null; latitude: number | null; longitude: number | null; technology: string; make: string; mac: string; power_level: string; connected_on: string;
}
export interface CustomerForm { name: string; phone: string; phone2: string; email: string; gstin: string; permanent_address: string; locality: string; notes: string; connection: ConnForm }

export const blankConnection = (service: ServiceName | "" = ""): ConnForm => ({
  service, user_ref: "", plan_id: null, amount: "", months: "1", plan_start: "", plan_end: "", address: "", hub_id: null, latitude: null, longitude: null, technology: "", make: "", mac: "", power_level: "", connected_on: "",
});
export const blankCustomer = (service: ServiceName | "" = "", name = ""): CustomerForm => ({ name, phone: "", phone2: "", email: "", gstin: "", permanent_address: "", locality: "", notes: "", connection: blankConnection(service) });

export const connectionToForm = (k: Connection): ConnForm => ({
  id: k.id, service: k.service, user_ref: k.user_ref ?? "", plan_id: k.plan_id, amount: String(k.amount), months: String(k.months), plan_start: k.plan_start ?? "", plan_end: k.plan_end ?? "", address: k.address ?? "", hub_id: k.hub_id,
  latitude: k.latitude, longitude: k.longitude, technology: k.technology, make: k.make, mac: k.mac, power_level: k.power_level, connected_on: k.connected_on ?? "",
});
export const customerToForm = (c: CustomerCard, connectionId?: number): CustomerForm => {
  const k = c.connections.find((x) => x.id === connectionId) ?? c.connections[0];
  return { name: c.name, phone: c.phone, phone2: c.phone2, email: c.email ?? "", gstin: c.gstin, permanent_address: c.permanent_address ?? "", locality: c.locality, notes: c.notes ?? "", connection: k ? connectionToForm(k) : blankConnection() };
};

type Errors = Record<string, string>;
type Set<T> = (patch: Partial<T>) => void;

/**
 * Service, number, plan and place: the same boxes for a new customer, one more connection and an edit. Called as a
 * function, so each group becomes a card of its own on a form page.
 */
export function connectionFields({ form, set, errors, person }: { form: ConnForm; set: Set<ConnForm>; errors: Errors; person?: React.ReactNode }) {
  return (
    <>
      <FieldGroup title="Connection">
        <Field label="Service" required error={errors.service} className="sm:col-span-2">
          <SegmentedControl ariaLabel="Service" value={form.service || null} onChange={(service) => set({ service, plan_id: null })} options={serviceOptions} />
        </Field>
        <Field label={userRefLabel(form.service)} required error={errors.user_ref}><Input value={form.user_ref} onChange={(e) => set({ user_ref: e.target.value })} autoComplete="off" /></Field>
        {person}
      </FieldGroup>
      <FieldGroup title="Installation address">
        <Field label="Installation address" error={errors.address} className="sm:col-span-2"><Textarea rows={2} value={form.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <Field label="Area" error={errors.hub_id}><RecordPicker kind="area" value={form.hub_id} onChange={(o) => set({ hub_id: o ? Number(o.value) : null })} clearLabel={form.hub_id ? "No area" : undefined} placeholder="Choose an area" /></Field>
        <Field label="Map location" error={errors.latitude} hint="Can be saved later, when the installation is finished"><LocationInput value={form} onChange={(p) => set(p)} /></Field>
      </FieldGroup>
      <FieldGroup title="Plan">
        <Field label="Plan" error={errors.plan_id}>
          <RecordPicker kind="plan" params={{ service: form.service }} value={form.plan_id} placeholder={form.service ? "Choose a plan" : "Choose the service first"} disabled={!form.service} clearLabel={form.plan_id ? "No plan" : undefined}
            onChange={(o) => set(o ? { plan_id: Number(o.value), amount: String(o.amount), months: String(o.months) } : { plan_id: null })} />
        </Field>
        <Field label="Amount" error={errors.amount}><MoneyInput value={form.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Plan ends" error={errors.plan_end}><DateInput value={form.plan_end} onChange={(plan_end) => set({ plan_end })} /></Field>
        <Field label="Paid for" error={errors.months}><NumberStepper value={form.months} onChange={(months) => set({ months })} uom="months" min={1} max={36} /></Field>
      </FieldGroup>
      <FieldGroup title="Installation record" collapsible summary={[form.make, form.mac, form.power_level].filter(Boolean).join(" · ") || "Make, MAC and power level"} forceOpen={!!(errors.mac || errors.make || errors.power_level)}>
        <Field label="Make" error={errors.make}><Input value={form.make} onChange={(e) => set({ make: e.target.value })} /></Field>
        <Field label="MAC" error={errors.mac}><Input value={form.mac} onChange={(e) => set({ mac: e.target.value.toUpperCase() })} placeholder="A0:B1:C2:D3:E4:F5" autoComplete="off" /></Field>
        <Field label="EPON or GPON"><SegmentedControl ariaLabel="EPON or GPON" value={form.technology || null} onChange={(technology) => set({ technology })} options={[{ value: "EPON", label: "EPON" }, { value: "GPON", label: "GPON" }]} /></Field>
        <Field label="Power level" error={errors.power_level}><Input value={form.power_level} onChange={(e) => set({ power_level: e.target.value })} placeholder="-21" className="max-w-[9rem]" /></Field>
        <Field label="Connected on" error={errors.connected_on}><DateInput value={form.connected_on} onChange={(connected_on) => set({ connected_on })} /></Field>
      </FieldGroup>
    </>
  );
}

/** The customer form, on its page and in the "New customer" popup. */
export function customerFields({ form, set, errors }: { form: CustomerForm; set: Set<CustomerForm>; errors: Errors }) {
  const setConn = (patch: Partial<ConnForm>) => set({ connection: { ...form.connection, ...patch } });
  return (
    <>
      {connectionFields({ form: form.connection, set: setConn, errors, person: (
        <>
          <Field label="Mobile" required error={errors.phone}><PhoneInput value={form.phone} onChange={(phone) => set({ phone })} /></Field>
          <Field label="Name" required error={errors.name} className="sm:col-span-2"><Input value={form.name} onChange={(e) => set({ name: e.target.value })} autoComplete="off" /></Field>
        </>
      ) })}
      <FieldGroup title="More details" collapsible summary={[form.permanent_address && "Permanent address", form.phone2 && "Second mobile", form.gstin && "GSTIN", form.email && "Email"].filter(Boolean).join(", ") || "Permanent address, second mobile, email, GSTIN"} forceOpen={!!(errors.phone2 || errors.email || errors.gstin || errors.permanent_address)}>
        <Field label="Permanent address" error={errors.permanent_address} className="sm:col-span-2"><Textarea rows={2} value={form.permanent_address} onChange={(e) => set({ permanent_address: e.target.value })} /></Field>
        <Field label="Second mobile" error={errors.phone2}><PhoneInput value={form.phone2} onChange={(phone2) => set({ phone2 })} /></Field>
        <Field label="Email" error={errors.email}><Input type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label="GSTIN" error={errors.gstin}><CodeInput value={form.gstin} onChange={(gstin) => set({ gstin })} length={15} kind="gstin" /></Field>
        <Field label="Locality" error={errors.locality}><Input value={form.locality} onChange={(e) => set({ locality: e.target.value })} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      </FieldGroup>
    </>
  );
}

export function CustomerSummary({ form }: { form: CustomerForm }) {
  const k = form.connection;
  return (
    <FormSummary rows={[
      { label: "Name", value: form.name || "—" },
      { label: "Mobile", value: form.phone || "—" },
      { label: "Service", value: k.service || "—" },
      { label: userRefLabel(k.service), value: k.user_ref || "—" },
      { label: "Plan ends", value: k.plan_end ? formatDate(k.plan_end) : "—" },
      { label: "Map location", value: k.latitude !== null ? "Saved" : "Not yet" },
      { label: "Amount", value: inr(k.amount || 0), strong: true },
    ]} />
  );
}
