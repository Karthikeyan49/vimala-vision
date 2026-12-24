import RecordEditPage from "../RecordEditPage";
import { FormDialog } from "@/components/erp/FormDialog";
import { Field } from "@/components/raymond/Field";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api/admin";

export default function InvoiceEditPage() {
  return <RecordEditPage base="/accounts/invoices" code="AC-01" permission="accounts.manage"
    title={(r) => r.invoice_no} locked={(r) => r.status === "cancelled" ? "Cancelled invoices are retained as evidence. Use a new document." : null}
    load={async (id) => { const r = (await api.get<Record<string, any>>(`/invoices/${id}`)).data; return { ...r, remarks: r.remarks ?? "" }; }}>
    {({ form, setForm, onClose, onDone }) => <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Edit ${form.invoice_no}`} submitLabel="Save changes" description="Edit notes only. Posted amounts, tax, customer and dates are corrected with a credit note or return."
      onSubmit={async ({ idempotencyKey }) => { const r = await api.put(`/invoices/${form.id}`, { remarks: form.remarks.trim() || null, version: form.version }, { idempotencyKey }); onDone(); return r; }}>
      <Field label="Notes"><Textarea rows={4} maxLength={255} value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} /></Field>
    </FormDialog>}
  </RecordEditPage>;
}
