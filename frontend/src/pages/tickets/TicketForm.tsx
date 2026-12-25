import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Ticket } from "lucide-react";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { FormPageLoading, useRouteForm } from "@/components/erp/formSurface";
import { RecordPicker, StaffPair, WordSelect, type LookupOption } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, MoneyInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api/admin";
import { formatDate, inr, todayIso } from "@/lib/format";
import { useService } from "@/lib/service";
import type { TicketDetail, TicketKind } from "@/types/vv";

interface Form { kind: TicketKind; connection_id: number | null; problem: string; title: string; staff: number[]; due_on: string; urgent: boolean; note: string; hub_id: number | null;
  /** Recharge now, pay later. */ asked_by: string; ask_plan_id: number | null; ask_amount: string; pay_when: "date" | "next"; pay_on: string }

const KINDS: { value: TicketKind; label: string; hint: string }[] = [
  { value: "issue", label: "Issue", hint: "Something does not work at the customer's house" }, { value: "collection", label: "Collection", hint: "Collect a payment" },
  { value: "recovery", label: "Recovery", hint: "Bring our items back" }, { value: "recharge", label: "Recharge", hint: "Recharge now, the customer pays later" }, { value: "office", label: "Office", hint: "Work for staff, no customer needed" },
];
const NO_RECHARGE = { asked_by: "", ask_plan_id: null, ask_amount: "", pay_when: "date", pay_on: "" } as const;

/** New ticket (/tickets/new?kind=&connection=) and edit. */
export default function TicketForm() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const service = useService();
  const { editId, form: raw, setForm, error, dirty } = useRouteForm({
    blank: () => ({ kind: (KINDS.some((k) => k.value === params.get("kind")) ? params.get("kind") : "issue") as TicketKind, connection_id: Number(params.get("connection")) || null, problem: "", title: "", staff: [], due_on: "", urgent: false, note: "", hub_id: null, ...NO_RECHARGE } satisfies Form),
    load: async (id) => { const t = (await api.get<TicketDetail>(`/admin/tickets/${id}`)).data; return { kind: t.kind, connection_id: t.connection_id, problem: t.problem, title: t.title, staff: t.staff.map((s) => s.id), due_on: t.due_on ?? "", urgent: t.urgent, note: t.note ?? "", hub_id: t.hub_id, ...(t.recharge ? { asked_by: t.recharge.asked_by, ask_plan_id: t.recharge.plan_id, ask_amount: String(t.recharge.amount), pay_when: t.recharge.pay_on ? "date" : "next", pay_on: t.recharge.pay_on ?? "" } : NO_RECHARGE) } satisfies Form; },
  });
  const [customer, setCustomer] = useState<LookupOption | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const kid = raw?.connection_id as number | null | undefined;
  // The customer handed over in the address: shown in the summary as well as in the box.
  useEffect(() => { if (kid && Number(customer?.value) !== kid) api.get<LookupOption | null>("/admin/lookup/connection", { id: kid, all: 1 }).then((r) => setCustomer(r.data)).catch(() => undefined); }, [kid, customer]);
  // A Recharge ticket starts with the customer's own plan and price.
  const filled = useRef<string | null>(null);
  const fresh = !editId && raw?.kind === "recharge" && !!customer && filled.current !== customer.value;
  useEffect(() => { if (!fresh) return; filled.current = customer!.value; setForm((f) => ({ ...f!, ask_plan_id: customer!.plan_id ? Number(customer!.plan_id) : null, ask_amount: Number(customer!.amount) ? String(customer!.amount) : "" })); }, [fresh, customer, setForm]);
  if (!raw) return <FormPageLoading error={error} what="the ticket" />;
  const form = raw as unknown as Form;
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f!, ...patch }));
  const back = editId ? `/tickets/${editId}` : "/tickets";
  return (
    <FormPage title={editId ? "Edit ticket" : "New ticket"} icon={Ticket} backTo={back} backLabel={editId ? "Ticket" : "All tickets"} dirty={dirty} submitLabel="Save ticket" onCancel={() => navigate(back)} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        setErrors({});
        const { asked_by, ask_plan_id, ask_amount, pay_when, pay_on, ...plain } = form;
        const body = { ...plain, ...(form.kind === "recharge" ? { asked_by, ask_plan_id, ask_amount, pay_when, pay_on: pay_when === "date" ? pay_on : "", staff: [] } : {}), confirm: confirmed };
        const r = editId ? await api.put<TicketDetail>(`/admin/tickets/${editId}`, body, { idempotencyKey }) : await api.post<TicketDetail>("/admin/tickets", body, { idempotencyKey });
        setTimeout(() => navigate(`/tickets/${r.data.id}`, { replace: true }), 0);
        return r;
      }}
      summary={customer && form.kind !== "office" ? (
        <FormSummary title="Customer" rows={[
          { label: "Name", value: customer.label }, { label: "Mobile", value: customer.phone ?? "—" }, { label: "Service", value: `${customer.service} ${customer.hint ?? ""}` }, { label: "Area", value: customer.area ?? "—" },
          { label: "Plan ends", value: customer.plan_end ? formatDate(customer.plan_end) : "—" }, ...(form.kind === "recharge" ? [{ label: "To be paid", value: `${inr(Number(form.ask_amount) || 0)}${form.pay_when === "next" ? ", with next month" : form.pay_on ? `, on ${formatDate(form.pay_on)}` : ""}`, strong: true }] : [{ label: "Map location", value: customer.latitude ? "Saved" : "Not saved" }]),
        ]}><div className="pt-3"><StatusBadge value={customer.state} /></div></FormSummary>
      ) : <FormSummary rows={[{ label: "Kind", value: KINDS.find((k) => k.value === form.kind)?.label ?? "" }, { label: "Staff", value: form.staff.length || "Nobody yet" }, { label: "Date", value: form.due_on ? formatDate(form.due_on) : "—" }]} />}>
      <FieldGroup title="Ticket">
        <Field label="Kind" required error={errors.kind} className="sm:col-span-2"><SegmentedControl ariaLabel="Kind" value={form.kind} onChange={(kind) => set({ kind })} options={KINDS.map((k) => ({ ...k, disabled: !!editId && k.value !== form.kind }))} /></Field>
        {form.kind !== "office" && (
          <Field label="Customer" required error={errors.connection_id} className="sm:col-span-2">
            <RecordPicker kind="connection" params={{ service: service || undefined, all: form.kind === "recovery" ? 1 : undefined }} value={form.connection_id} selected={customer} disabled={!!editId} placeholder="User ID, landline, mobile or name" onChange={(o) => { setCustomer(o); set({ connection_id: o ? Number(o.value) : null, ask_plan_id: null, ask_amount: "" }); }} />
          </Field>
        )}
        {form.kind === "issue" && <Field label="Problem" required error={errors.problem}><WordSelect list="problem" value={form.problem} onChange={(problem) => set({ problem })} /></Field>}
        {form.kind === "office" && <Field label="Work" required error={errors.title} className="sm:col-span-2"><Input value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>}
        {form.kind === "office" && <Field label="Area" error={errors.hub_id}><RecordPicker kind="area" value={form.hub_id} clearLabel={form.hub_id ? "No area" : undefined} placeholder="No area" onChange={(o) => set({ hub_id: o ? Number(o.value) : null })} /></Field>}
      </FieldGroup>
      {form.kind === "recharge" && (
        <FieldGroup title="Recharge now, pay later">
          <Field label="Who asked" error={errors.asked_by} hint="Left empty: the customer"><Input value={form.asked_by} onChange={(e) => set({ asked_by: e.target.value })} /></Field>
          <Field label="Plan" required error={errors.ask_plan_id}><RecordPicker kind="plan" create={false} params={{ service: customer?.service || service || undefined }} value={form.ask_plan_id} placeholder={customer?.plan_name || "Choose the plan"} onChange={(o) => set({ ask_plan_id: o ? Number(o.value) : null, ...(o && Number(o.amount) ? { ask_amount: String(o.amount) } : {}) })} /></Field>
          <Field label="Amount" required error={errors.ask_amount}><MoneyInput value={form.ask_amount} onChange={(ask_amount) => set({ ask_amount })} /></Field>
          <Field label="Pays" required error={errors.pay_when}><SegmentedControl ariaLabel="Pays" value={form.pay_when} onChange={(pay_when) => set({ pay_when })} options={[{ value: "date", label: "On a day" }, { value: "next", label: "With next month" }]} /></Field>
          {form.pay_when === "date" && <Field label="Pays on" required error={errors.pay_on}><DateInput value={form.pay_on} onChange={(pay_on) => set({ pay_on })} min={todayIso()} presets={["tomorrow", "+7", "+15"]} /></Field>}
        </FieldGroup>
      )}
      <FieldGroup title={form.kind === "recharge" ? "Date and note" : "Staff and date"}>
        {form.kind !== "recharge" && <Field label="Staff" error={errors.staff} hint="One or two people. Both see the ticket." className="sm:col-span-2"><StaffPair value={form.staff} onChange={(staff) => set({ staff })} /></Field>}
        <Field label={form.kind === "recharge" ? "Recharge on" : "Date"} error={errors.due_on}><DateInput value={form.due_on} onChange={(due_on) => set({ due_on })} presets={["today", "tomorrow"]} /></Field>
        <div className="self-end"><SwitchRow label="Urgent" checked={form.urgent} onChange={(urgent) => set({ urgent })} /></div>
        <Field label="Note" error={errors.note} className="sm:col-span-2"><Textarea rows={3} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
    </FormPage>
  );
}
