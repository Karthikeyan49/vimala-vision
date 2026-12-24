import { useState } from "react";
import RecordEditPage from "../RecordEditPage";
import { FormSummary } from "@/components/erp/FormSections";
import { FormDialog } from "@/components/erp/FormDialog";
import { FieldGroup, ReadonlyValue } from "@/components/forms";
import { formatDate } from "@/lib/format";
import { Field } from "@/components/raymond/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api/admin";
import { emptyTransportAgent } from "./receiptHelpers";
import { ReceiptDocFields, TransportAgentFields } from "./ReceiveDialog";

export default function GoodsReceiptEditPage() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  return <RecordEditPage base="/purchase/receipts" code="PU-02" permission="purchase.receive"
    title={(r) => r.grn_no} locked={(r) => r.status === "cancelled" ? "Cancelled receipts cannot be edited. Make a new receipt." : null}
    load={async (id) => {
      const r = (await api.get<Record<string, any>>(`/goods-receipts/${id}`)).data;
      return {
        ...r,
        supplier_bill_no: r.supplier_bill_no ?? "",
        remarks: r.remarks ?? "",
        doc: { supplier_bill_date: r.supplier_bill_date ?? "", due_days: r.due_days == null ? "" : String(r.due_days), dc_no: r.dc_no ?? "", dc_date: r.dc_date ?? "" },
        transport: {
          ...emptyTransportAgent(),
          transporter: r.transporter ?? "",
          lr_no: r.lr_no ?? "",
          lr_date: r.lr_date ?? "",
          bundles: r.bundles == null ? "" : String(r.bundles),
          agent: r.agent_party_id ? { id: Number(r.agent_party_id), name: r.agent_name ?? `Agent #${r.agent_party_id}` } : null,
          agent_pct: r.agent_pct == null ? "" : String(r.agent_pct),
          cash_discount_days: r.cash_discount_days == null ? "" : String(r.cash_discount_days),
          cash_discount_pct: r.cash_discount_pct == null ? "" : String(r.cash_discount_pct),
        },
        _initRef: {
          agent_pct: r.agent_pct == null ? "" : String(r.agent_pct),
          cash_discount_days: r.cash_discount_days == null ? "" : String(r.cash_discount_days),
          cash_discount_pct: r.cash_discount_pct == null ? "" : String(r.cash_discount_pct),
        },
      };
    }}>
    {({ form, setForm, onClose, onDone }) => <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Edit ${form.grn_no}`} submitLabel="Save changes" onFieldErrors={setErrors}
      summary={<FormSummary rows={[
        { label: "Supplier", value: form.supplier_name },
        { label: "Lines", value: form.lines?.length ?? 0 },
      ]} />} description="Correct supplier document references, transport, reference-only broker/cash-discount notes and remarks. Receipt date, supplier, location, quantities, rates and payment terms stay on the posted receipt. Use Cancel or Return to correct stock or money."
      onSubmit={async ({ idempotencyKey }) => {
        const body: Record<string, unknown> = {
          edit_token: form.edit_token,
          supplier_bill_no: form.supplier_bill_no.trim() || null,
          supplier_bill_date: form.doc.supplier_bill_date || null,
          dc_no: form.doc.dc_no.trim() || null,
          dc_date: form.doc.dc_date || null,
          transporter: form.transport.transporter.trim() || null,
          lr_no: form.transport.lr_no.trim() || null,
          lr_date: form.transport.lr_date || null,
          bundles: form.transport.bundles === "" ? null : Number(form.transport.bundles),
          agent_party_id: form.transport.agent?.id ?? null,
          remarks: form.remarks.trim() || null,
        };
        if (form.transport.agent_pct !== form._initRef.agent_pct) {
          body.agent_pct = form.transport.agent_pct === "" ? null : Number(form.transport.agent_pct);
        }
        if (form.transport.cash_discount_days !== form._initRef.cash_discount_days) {
          body.cash_discount_days = form.transport.cash_discount_days === "" ? null : Number(form.transport.cash_discount_days);
        }
        if (form.transport.cash_discount_pct !== form._initRef.cash_discount_pct) {
          body.cash_discount_pct = form.transport.cash_discount_pct === "" ? null : Number(form.transport.cash_discount_pct);
        }
        const r = await api.put(`/goods-receipts/${form.id}`, body, { idempotencyKey });
        onDone();
        return r;
      }}>
      <FieldGroup title="Order and delivery">
        <Field label="Purchase order"><ReadonlyValue>{form.po_no ?? "Without PO"}</ReadonlyValue></Field>
        <Field label="Supplier bill no." error={errors.supplier_bill_no}><Input value={form.supplier_bill_no} onChange={(e) => setForm({ ...form, supplier_bill_no: e.target.value })} /></Field>
        <Field label="Receipt date"><ReadonlyValue>{formatDate(form.receipt_date)}</ReadonlyValue></Field>
        <Field label="Receiving location"><ReadonlyValue>{form.location_name ?? "—"}</ReadonlyValue></Field>
        <ReceiptDocFields referencesOnly part="bill" errors={errors} value={form.doc} onChange={(patch) => setForm({ ...form, doc: { ...form.doc, ...patch } })} />
      </FieldGroup>
      <FieldGroup title="More details" cols={1} collapsible summary="Challan, transport and notes" forceOpen={Object.keys(errors).some((k) => !["supplier_bill_no", "supplier_bill_date"].includes(k))}>
        <ReceiptDocFields referencesOnly part="details" errors={errors} value={form.doc} onChange={(patch) => setForm({ ...form, doc: { ...form.doc, ...patch } })} />
        <TransportAgentFields collapsible errors={errors} value={form.transport} onChange={(patch) => setForm({ ...form, transport: { ...form.transport, ...patch } })} transporters={[]} />
        <Field label="Remarks" error={errors.remarks}><Textarea rows={3} value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>}
  </RecordEditPage>;
}
