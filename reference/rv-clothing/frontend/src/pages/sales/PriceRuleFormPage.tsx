import { FormPageLoading, FormRoute, useFormRouteNav, useRouteForm } from "@/components/erp/formSurface";
import { api } from "@/lib/api/admin";
import { blankRule, RuleForm, ruleToForm } from "./PriceRules";

/** MD-05 — New price (/sales/prices/new) and Edit (/sales/prices/:id/edit) on a page of their own. */
export default function PriceRuleFormPage() {
  const nav = useFormRouteNav("/sales/prices");
  const { form, setForm, error, dirty } = useRouteForm({
    blank: blankRule,
    load: async (id) => ruleToForm((await api.get<Record<string, any>>(`/price-rules/${id}`)).data),
  });
  if (!form) return <FormPageLoading error={error} what="the price" />;
  return (
    <FormRoute backTo="/sales/prices" backLabel="Pricing" code="MD-05" dirty={dirty}>
      <RuleForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={() => nav.saved(null)} />
    </FormRoute>
  );
}
