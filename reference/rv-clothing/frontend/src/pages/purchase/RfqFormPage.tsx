import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav, useRouteForm } from "@/components/erp/formSurface";
import { api } from "@/lib/api/admin";
import { setTabTitle } from "@/lib/workspaceTabs";
import { newRfq, RfqForm, rfqToForm, type Rfq } from "./Rfqs";

/** PU-04 — New (/purchase/rfqs/new) and Edit (/purchase/rfqs/:id/edit) on a page of their own. */
export default function RfqFormPage() {
  const location = useLocation();
  const nav = useFormRouteNav("/purchase/rfqs");
  const { form, setForm, error, dirty } = useRouteForm({
    blank: newRfq,
    load: async (id) => rfqToForm((await api.get<Rfq>(`/rfqs/${id}`)).data),
  });
  useEffect(() => { if (form?.id && form.rfq_no) setTabTitle(location.pathname, `Edit ${form.rfq_no}`); }, [location.pathname, form?.id, form?.rfq_no]);
  if (!form) return <FormPageLoading error={error} what="the RFQ" />;
  return (
    <FormRoute backTo="/purchase/rfqs" backLabel="RFQs & Quotes" code="PU-04" dirty={dirty}>
      <RfqForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
