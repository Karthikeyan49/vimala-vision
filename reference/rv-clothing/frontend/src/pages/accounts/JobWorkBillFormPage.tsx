import { useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { JobWorkBillForm, newJobWorkBill } from "./Invoices";

function jobWorkFromState(state: unknown): Record<string, any> {
  const st = (state ?? {}) as { prefillWorker?: { id: number; name: string }; worker?: { id: number; name: string } };
  const worker = st.prefillWorker ?? st.worker ?? null;
  return newJobWorkBill(worker ? { worker } : {});
}

/** AC-01 — Supplier bill from job-work receipts (/accounts/invoices/bills/job-work/new) on a page of its own. */
export default function JobWorkBillFormPage() {
  const location = useLocation();
  const nav = useFormRouteNav("/accounts/invoices?tab=bills");
  const [form, setForm] = useState<Record<string, any>>(() => jobWorkFromState(location.state));
  const start = useRef<string>(JSON.stringify(form));

  return (
    <FormRoute
      backTo="/accounts/invoices?tab=bills"
      backLabel="Invoices & Supplier Bills"
      code="AC-01"
      dirty={JSON.stringify(form) !== start.current}
    >
      <JobWorkBillForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
