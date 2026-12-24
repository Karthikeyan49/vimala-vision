import { useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { addDaysIso } from "@/lib/format";
import { BillForm, newSupplierBill } from "./Invoices";

interface BillPrefillState {
  prefillBill?: Record<string, unknown>;
  prefill?: Record<string, unknown>;
  prefillSupplier?: { id: number; name: string };
  supplier_id?: number;
  supplier_name?: string;
  po_id?: number | string | null;
  grn_id?: number | string | null;
  bill_no?: string;
  bill_date?: string;
  due_days?: number | null;
}

function billFromState(state: unknown): Record<string, any> {
  const st = (state ?? {}) as BillPrefillState;
  const pre = st.prefillBill ?? st.prefill ?? (st.supplier_id || st.po_id || st.grn_id ? st : {});
  const over: Record<string, unknown> = { ...pre };
  if (st.prefillSupplier) {
    over.supplier_id = st.prefillSupplier.id;
    over.supplier_name = st.prefillSupplier.name;
  }
  if (over.po_id !== undefined && over.po_id !== null) over.po_id = String(over.po_id);
  else if (over.po_id === null) delete over.po_id;
  if (over.grn_id !== undefined && over.grn_id !== null) over.grn_id = String(over.grn_id);
  else if (over.grn_id === null) delete over.grn_id;
  if (over.bill_date && over.due_days != null && !over.due_date) {
    over.due_date = addDaysIso(String(over.bill_date), Number(over.due_days)) ?? "";
  }
  return newSupplierBill(over);
}

/** AC-01 — Record a supplier bill (/accounts/invoices/bills/new) on a page of its own. */
export default function SupplierBillFormPage() {
  const location = useLocation();
  const nav = useFormRouteNav("/accounts/invoices?tab=bills");
  const [form, setForm] = useState<Record<string, any>>(() => billFromState(location.state));
  const start = useRef<string>(JSON.stringify(form));

  return (
    <FormRoute
      backTo="/accounts/invoices?tab=bills"
      backLabel="Invoices & Supplier Bills"
      code="AC-01"
      dirty={JSON.stringify(form) !== start.current}
    >
      <BillForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
