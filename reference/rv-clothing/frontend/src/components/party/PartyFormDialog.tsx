import { useState } from "react";
import { UsersRound } from "lucide-react";
import { FormDialog } from "@/components/erp/FormDialog";
import { Field } from "@/components/raymond/Field";
import { ChoiceChips, FieldGroup, MoneyInput, NumberStepper, PhoneInput, SwitchRow } from "@/components/forms";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GstinField, PartyKycFields, kycPayload, type PartyKyc } from "@/components/party/PartyKycFields";
import { api } from "@/lib/api/admin";

/** What the API returns for a saved contact (the parts a picker needs). */
export interface SavedParty { id: number; code: string; name: string; mobile: string | null; city: string | null; gstin: string | null; lead_days: number | null; credit_days: number | null; credit_limit?: number | null; payment_terms: string | null }

const ROLES: [string, string][] = [["supplier", "Supplier"], ["customer", "Customer"], ["school", "School"], ["institution", "Hospital / B2B"], ["job_worker", "Job worker"]];

/** An empty contact form; `roles` ticked in advance (["supplier"] from a supplier dropdown). */
// eslint-disable-next-line react-refresh/only-export-components
export const blankParty = (roles: string[] = [], name = ""): Record<string, any> => ({
  name, roles, mobile: "", email: "", gstin: "", address: "", city: "", pin: "", contact_person: "", credit_days: "", credit_limit: "", payment_terms: "", lead_days: "", is_active: true, gst_registration: "unregistered",
});

const ROLE_FLAGS: [string, string][] = [["is_supplier", "supplier"], ["is_customer", "customer"], ["is_school", "school"], ["is_institution", "institution"], ["is_job_worker", "job_worker"]];

/** A saved contact (GET /parties/{id} → party) as the form edits it. */
// eslint-disable-next-line react-refresh/only-export-components
export const partyToForm = (p: Record<string, any>): Record<string, any> => ({
  ...p, roles: ROLE_FLAGS.filter(([flag]) => p[flag]).map(([, role]) => role), credit_days: p.credit_days ?? "", credit_limit: p.credit_limit ?? "", lead_days: p.lead_days ?? "",
});

/** Always in view; an error on any other field opens "More details". */
const FIRST_FIELDS = ["roles", "name", "mobile", "gstin", "city", "credit_days"];
const CREDIT_FROM_US = ["customer", "school", "institution"];

/** "Add customer" / "Add supplier": the word of the role that is ticked, "contact" when there are several. */
const nounOf = (roles: string[]) => (roles.length === 1 ? { supplier: "supplier", customer: "customer", school: "school", institution: "customer", job_worker: "job worker" }[roles[0]] ?? "contact" : "contact");

/** Add or edit a contact (Sales → Customers, and "+ New customer" in a dropdown). onDone gets the saved contact. */
export function PartyFormDialog({ form, setForm, onDone, title }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (party: SavedParty) => void; title?: string }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const roles: string[] = form.roles ?? [];
  const noun = nounOf(roles);
  const pays = roles.includes("supplier") || roles.includes("job_worker");
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={title ?? (form.id ? `Edit ${form.name}` : `Add ${noun}`)} size="lg" submitLabel={form.id ? `Save ${noun}` : `Add ${noun}`} onFieldErrors={setErrors}
      onSubmit={async ({ confirmed }) => {
        const body = { ...form, ...kycPayload(form), confirm_duplicate: confirmed };
        const r = form.id ? await api.put<SavedParty>(`/parties/${form.id}`, body) : await api.post<SavedParty>("/parties", body);
        onDone(r.data);
        return r;
      }}>
      <FieldGroup title="Contact" icon={UsersRound}>
        <Field label="Role" required error={errors.roles} className="sm:col-span-2">
          <ChoiceChips multiple ariaLabel="Role" value={roles} onChange={(v) => set("roles", v)} options={ROLES.map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label="Name" required error={errors.name}><Input value={form.name} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label="Mobile" required error={errors.mobile}><PhoneInput value={form.mobile ?? ""} onChange={(v) => set("mobile", v)} /></Field>
        <GstinField value={form as PartyKyc} onChange={(patch) => setForm({ ...form, ...patch })} error={errors.gstin} />
        <Field label="City"><Input value={form.city ?? ""} onChange={(e) => set("city", e.target.value)} /></Field>
        <Field label="Credit days" hint="Days until a bill is due" error={errors.credit_days}><NumberStepper uom="days" min={0} max={365} value={String(form.credit_days ?? "")} onChange={(v) => set("credit_days", v)} /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary={`Address, credit limit, tax details${pays ? ", bank" : ""} and notes`} forceOpen={Object.keys(errors).some((k) => !FIRST_FIELDS.includes(k))}>
        <Field label="Address" className="sm:col-span-2" error={errors.address}><Textarea rows={2} value={form.address ?? ""} onChange={(e) => set("address", e.target.value)} placeholder="12, Main Road, Karur" /></Field>
        <Field label="PIN" error={errors.pin}><Input className="max-w-[8rem]" inputMode="numeric" maxLength={6} value={form.pin ?? ""} onChange={(e) => set("pin", e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="639001" /></Field>
        <Field label="Email" error={errors.email}><Input type="email" value={form.email ?? ""} onChange={(e) => set("email", e.target.value)} /></Field>
        <Field label="Contact person"><Input value={form.contact_person ?? ""} onChange={(e) => set("contact_person", e.target.value)} /></Field>
        <Field label="Credit limit" error={errors.credit_limit} hint={roles.includes("supplier") && !roles.some((r) => CREDIT_FROM_US.includes(r)) ? "Credit the supplier gives us" : undefined}><MoneyInput value={String(form.credit_limit ?? "")} onChange={(v) => set("credit_limit", v)} /></Field>
        <Field label="Payment terms" className="sm:col-span-2"><Textarea rows={2} value={form.payment_terms ?? ""} onChange={(e) => set("payment_terms", e.target.value)} placeholder="30 days from bill" /></Field>
        {roles.includes("supplier") && <Field label="Delivery time" hint="Northern fabric mills take about 60 days" error={errors.lead_days}><NumberStepper uom="days" min={0} max={365} value={String(form.lead_days ?? "")} onChange={(v) => set("lead_days", v)} /></Field>}
        <div className="sm:col-span-2">
          <PartyKycFields value={form as PartyKyc} onChange={(patch) => setForm({ ...form, ...patch })} errors={errors} hideGstin showMsme={pays} showBank={pays} showTds={pays} />
        </div>
      </FieldGroup>
      {form.id && <p className="text-xs text-muted-foreground">Contact people are added from the contact's page after saving.</p>}
      {form.id && <SwitchRow label="Active" hint="An inactive contact is not offered in lists" checked={!!form.is_active} onChange={(v) => set("is_active", v)} />}
    </FormDialog>
  );
}
