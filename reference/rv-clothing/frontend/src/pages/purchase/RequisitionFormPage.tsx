import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav, useRouteForm } from "@/components/erp/formSurface";
import { api } from "@/lib/api/admin";
import { setTabTitle } from "@/lib/workspaceTabs";
import { newReq, ReqForm, reqToForm, type Req } from "./Requisitions";

/** PU-03 — New (/purchase/requisitions/new) and Edit (/purchase/requisitions/:id/edit) on a page of their own. */
export default function RequisitionFormPage() {
  const location = useLocation();
  const nav = useFormRouteNav("/purchase/requisitions");
  const { form, setForm, error, dirty } = useRouteForm({
    blank: newReq,
    load: async (id) => reqToForm((await api.get<Req>(`/requisitions/${id}`)).data),
  });
  useEffect(() => { if (form?.id && form.req_no) setTabTitle(location.pathname, `Edit ${form.req_no}`); }, [location.pathname, form?.id, form?.req_no]);
  if (!form) return <FormPageLoading error={error} what="the requisition" />;
  return (
    <FormRoute backTo="/purchase/requisitions" backLabel="Requisitions" code="PU-03" dirty={dirty}>
      <ReqForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
