import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { UserRound } from "lucide-react";
import { FormPage } from "@/components/erp/FormPage";
import { FormPageLoading, useRouteForm } from "@/components/erp/formSurface";
import { api } from "@/lib/api/admin";
import { useService } from "@/lib/service";
import type { CustomerCard } from "@/types/vv";
import { blankCustomer, customerFields, CustomerSummary, customerToForm, type CustomerForm } from "./customerFields";

/** New customer, or edit: /customers/new and /customers/:id/edit (?connection= picks which line to edit). */
export default function CustomerFormPage() {
  const navigate = useNavigate();
  const service = useService();
  const [params] = useSearchParams();
  const { editId, form: raw, setForm, error, dirty } = useRouteForm({
    blank: () => blankCustomer(service),
    load: async (id) => customerToForm((await api.get<CustomerCard>(`/admin/customers/${id}`)).data, Number(params.get("connection")) || undefined),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!raw) return <FormPageLoading error={error} what="the customer" />;
  const form = raw as CustomerForm;
  const back = editId ? `/customers/${editId}` : "/customers";
  return (
    <FormPage title={editId ? "Edit customer" : "New customer"} icon={UserRound} backTo={back} backLabel={editId ? form.name || "Customer" : "Customers"} dirty={dirty}
      submitLabel="Save customer" onCancel={() => navigate(back)} onFieldErrors={setErrors} summary={<CustomerSummary form={form} />}
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        setErrors({});
        const body = { ...form, confirm: confirmed };
        const r = editId ? await api.put<CustomerCard>(`/admin/customers/${editId}`, body, { idempotencyKey }) : await api.post<CustomerCard>("/admin/customers", body, { idempotencyKey });
        setTimeout(() => navigate(`/customers/${r.data.id}`, { replace: true }), 0);
        return r;
      }}>
      {customerFields({ form, set: (patch) => setForm((f) => ({ ...f!, ...patch })), errors })}
    </FormPage>
  );
}
