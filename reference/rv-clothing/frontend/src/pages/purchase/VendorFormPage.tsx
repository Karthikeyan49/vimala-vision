import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav, useRouteForm } from "@/components/erp/formSurface";
import { api } from "@/lib/api/admin";
import { setTabTitle } from "@/lib/workspaceTabs";
import { blankVendor, VendorForm, vendorToForm, type Detail } from "./Vendors";

/** PU-06 — Add vendor (/purchase/vendors/new) and Edit (/purchase/vendors/:id/edit) on a page of their own. */
export default function VendorFormPage() {
  const location = useLocation();
  const savedId = useRef<number | null>(null);
  const { editId, form, setForm, error, dirty } = useRouteForm({
    blank: blankVendor,
    load: async (id) => vendorToForm((await api.get<Detail>(`/vendors/${id}`)).data.party),
  });
  const back = editId ? `/purchase/vendors/${editId}` : "/purchase/vendors";
  const nav = useFormRouteNav(back);
  useEffect(() => { if (form?.id && form.name) setTabTitle(location.pathname, `Edit ${form.name}`); }, [location.pathname, form?.id, form?.name]);
  if (!form) return <FormPageLoading error={error} what="the supplier" />;
  return (
    <FormRoute backTo={back} backLabel={editId ? form.name : "Suppliers"} code="PU-06" dirty={dirty}>
      <VendorForm form={form} setForm={(f) => { if (f) setForm(f); else if (savedId.current) nav.goTo(`/purchase/vendors/${savedId.current}`); else nav.close(); }} onDone={(id) => { savedId.current = id ?? form.id; }} />
    </FormRoute>
  );
}
