import RecordEditPage from "../RecordEditPage";
import { FormDialog } from "@/components/erp/FormDialog";
import { api } from "@/lib/api/admin";
import { PaymentReferenceFields } from "./Payments";

export default function PaymentEditPage() {
  return <RecordEditPage base="/accounts/payments" code="AC-02" permission="payments.record"
    title={(r) => r.payment_no} locked={(r) => r.status === "posted" ? null : "Voided payments cannot be edited. Re-enter the payment."}
    load={async (id) => { const r = (await api.get<Record<string, any>>(`/payments/${id}`)).data; return { ...r, reference: r.reference ?? "", notes: r.notes ?? "" }; }}>
    {({ form, setForm, onClose, onDone }) => <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Edit ${form.payment_no}`} submitLabel="Save changes" description="Correct reference and narration. Amount, party, method, account and date remain on the posted payment."
      onSubmit={async ({ idempotencyKey }) => { const r = await api.put(`/payments/${form.id}`, { reference: form.reference.trim() || null, notes: form.notes.trim() || null, edit_token: form.edit_token }, { idempotencyKey }); onDone(); return r; }}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2"><PaymentReferenceFields form={form} setForm={setForm} readonlyReference={["advance", "cheque"].includes(form.method)} /></div>
    </FormDialog>}
  </RecordEditPage>;
}
