import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Ticket } from "lucide-react";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { FormPageLoading, useRouteForm } from "@/components/erp/formSurface";
import { RecordPicker, StaffPair, WordSelect, type LookupOption } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, SegmentedControl, SwitchRow } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api/admin";
import { formatDate } from "@/lib/format";
import { useService } from "@/lib/service";
import type { TicketDetail, TicketKind } from "@/types/vv";

interface Form { kind: TicketKind; connection_id: number | null; problem: string; title: string; staff: number[]; due_on: string; urgent: boolean; note: string; hub_id: number | null }

const KINDS: { value: TicketKind; label: string; hint: string }[] = [
  { value: "issue", label: "Issue", hint: "Something does not work at the customer's house" }, { value: "collection", label: "Collection", hint: "Collect a payment" },
  { value: "recovery", label: "Recovery", hint: "Bring our items back" }, { value: "office", label: "Office", hint: "Work for staff, no customer needed" },
];

/** New ticket (/tickets/new?kind=&connection=) and edit. */
export default function TicketForm() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const service = useService();
  const { editId, form: raw, setForm, error, dirty } = useRouteForm({
    blank: () => ({ kind: (KINDS.some((k) => k.value === params.get("kind")) ? params.get("kind") : "issue") as TicketKind, connection_id: Number(params.get("connection")) || null, problem: "", title: "", staff: [], due_on: "", urgent: false, note: "", hub_id: null } satisfies Form),
    load: async (id) => { const t = (await api.get<TicketDetail>(`/admin/tickets/${id}`)).data; return { kind: t.kind, connection_id: t.connection_id, problem: t.problem, title: t.title, staff: t.staff.map((s) => s.id), due_on: t.due_on ?? "", urgent: t.urgent, note: t.note ?? "", hub_id: t.hub_id } satisfies Form; },
  });
  const [customer, setCustomer] = useState<LookupOption | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const kid = raw?.connection_id as number | null | undefined;
  // The customer handed over in the address: shown in the summary as well as in the box.
  useEffect(() => { if (kid && Number(customer?.value) !== kid) api.get<LookupOption | null>("/admin/lookup/connection", { id: kid, all: 1 }).then((r) => setCustomer(r.data)).catch(() => undefined); }, [kid, customer]);
  if (!raw) return <FormPageLoading error={error} what="the ticket" />;
  const form = raw as unknown as Form;
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f!, ...patch }));
  const back = editId ? `/tickets/${editId}` : "/tickets";
  return (
    <FormPage title={editId ? "Edit ticket" : "New ticket"} icon={Ticket} backTo={back} backLabel={editId ? "Ticket" : "All tickets"} dirty={dirty} submitLabel="Save ticket" onCancel={() => navigate(back)} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        setErrors({});
        const body = { ...form, confirm: confirmed };
        const r = editId ? await api.put<TicketDetail>(`/admin/tickets/${editId}`, body, { idempotencyKey }) : await api.post<TicketDetail>("/admin/tickets", body, { idempotencyKey });
        setTimeout(() => navigate(`/tickets/${r.data.id}`, { replace: true }), 0);
        return r;
      }}
      summary={customer && form.kind !== "office" ? (
        <FormSummary title="Customer" rows={[
          { label: "Name", value: customer.label }, { label: "Mobile", value: customer.phone ?? "—" }, { label: "Service", value: `${customer.service} ${customer.hint ?? ""}` }, { label: "Area", value: customer.area ?? "—" },
          { label: "Plan ends", value: customer.plan_end ? formatDate(customer.plan_end) : "—" }, { label: "Map location", value: customer.latitude ? "Saved" : "Not saved" },
        ]}><div className="pt-3"><StatusBadge value={customer.state} /></div></FormSummary>
      ) : <FormSummary rows={[{ label: "Kind", value: KINDS.find((k) => k.value === form.kind)?.label ?? "" }, { label: "Staff", value: form.staff.length || "Nobody yet" }, { label: "Date", value: form.due_on ? formatDate(form.due_on) : "—" }]} />}>
      <FieldGroup title="Ticket">
        <Field label="Kind" required error={errors.kind} className="sm:col-span-2"><SegmentedControl ariaLabel="Kind" value={form.kind} onChange={(kind) => set({ kind })} options={KINDS.map((k) => ({ ...k, disabled: !!editId && k.value !== form.kind }))} /></Field>
        {form.kind !== "office" && (
          <Field label="Customer" required error={errors.connection_id} className="sm:col-span-2">
            <RecordPicker kind="connection" params={{ service: service || undefined, all: form.kind === "recovery" ? 1 : undefined }} value={form.connection_id} selected={customer} disabled={!!editId} placeholder="User ID, landline, mobile or name" onChange={(o) => { setCustomer(o); set({ connection_id: o ? Number(o.value) : null }); }} />
          </Field>
        )}
        {form.kind === "issue" && <Field label="Problem" required error={errors.problem}><WordSelect list="problem" value={form.problem} onChange={(problem) => set({ problem })} /></Field>}
        {form.kind === "office" && <Field label="Work" required error={errors.title} className="sm:col-span-2"><Input value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>}
        {form.kind === "office" && <Field label="Area" error={errors.hub_id}><RecordPicker kind="area" value={form.hub_id} clearLabel={form.hub_id ? "No area" : undefined} placeholder="No area" onChange={(o) => set({ hub_id: o ? Number(o.value) : null })} /></Field>}
      </FieldGroup>
      <FieldGroup title="Staff and date">
        <Field label="Staff" error={errors.staff} hint="One or two people. Both see the ticket." className="sm:col-span-2"><StaffPair value={form.staff} onChange={(staff) => set({ staff })} /></Field>
        <Field label="Date" error={errors.due_on}><DateInput value={form.due_on} onChange={(due_on) => set({ due_on })} presets={["today", "tomorrow"]} /></Field>
        <div className="self-end"><SwitchRow label="Urgent" checked={form.urgent} onChange={(urgent) => set({ urgent })} /></div>
        <Field label="Note" error={errors.note} className="sm:col-span-2"><Textarea rows={3} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
    </FormPage>
  );
}
