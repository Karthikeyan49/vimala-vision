import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav, useRouteForm } from "@/components/erp/formSurface";
import { blankParty, PartyFormDialog, partyToForm } from "@/components/party/PartyFormDialog";
import { api } from "@/lib/api/admin";
import { setTabTitle } from "@/lib/workspaceTabs";

/**
 * SL-05 — Add customer (/sales/customers/new) and Edit (/sales/customers/:id/edit) on a page of their own. The same
 * contact form is the pop-up behind "+ New customer" in customer pickers.
 */
export default function CustomerFormPage() {
  const location = useLocation();
  const nav = useFormRouteNav("/sales/customers");
  const { form, setForm, error, dirty } = useRouteForm({
    blank: () => blankParty(["customer"]),
    load: async (id) => partyToForm((await api.get<{ party: Record<string, any> }>(`/parties/${id}`)).data.party),
  });
  useEffect(() => { if (form?.id && form.name) setTabTitle(location.pathname, `Edit ${form.name}`); }, [location.pathname, form?.id, form?.name]);
  if (!form) return <FormPageLoading error={error} what="the customer" />;
  return (
    <FormRoute backTo="/sales/customers" backLabel="Customers" code="SL-05" dirty={dirty}>
      <PartyFormDialog form={form} setForm={(f) => (f ? setForm(f) : nav.close())} title={form.id ? `Edit ${form.name}` : "Add customer"} onDone={(party) => nav.saved(party.id)} />
    </FormRoute>
  );
}
