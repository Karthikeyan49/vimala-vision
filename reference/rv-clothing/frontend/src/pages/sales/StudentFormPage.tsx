import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav, useRouteForm } from "@/components/erp/formSurface";
import { api } from "@/lib/api/admin";
import { setTabTitle } from "@/lib/workspaceTabs";
import { StudentForm, type StudentRow } from "./Students";

/**
 * MD-07 — New customer / student (/sales/students/new) and Edit (/sales/students/:id/edit) on a page of their own.
 * The same form is the pop-up behind "+ New student / customer" in student pickers.
 */
export default function StudentFormPage() {
  const location = useLocation();
  const nav = useFormRouteNav("/sales/customers?view=people");
  const { form, error } = useRouteForm({
    blank: () => ({ kind: "student", gender: null }),
    load: async (id) => (await api.get<Record<string, any>>(`/students/${id}`)).data,
  });
  useEffect(() => { if (form?.id && form.name) setTabTitle(location.pathname, `Edit ${form.name}`); }, [location.pathname, form?.id, form?.name]);
  if (!form) return <FormPageLoading error={error} what="the customer" />;
  return (
    <FormRoute backTo="/sales/customers?view=people" backLabel="Customers · Students & people" code="MD-07">
      <StudentForm start={form as Partial<StudentRow>} onClose={nav.close} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
