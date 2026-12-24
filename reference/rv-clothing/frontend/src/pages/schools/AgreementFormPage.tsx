import { useEffect, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { AgreementForm, agreementToForm, newAgreementForm, type AgreementDetail } from "./Agreements";

/**
 * SC-02 — New school agreement (/schools/agreements/new) and editing one
 * (/schools/agreements/:id/edit) on pages of their own. Saving returns to the list with the
 * saved agreement drawer open.
 */
export default function AgreementFormPage() {
  const params = useParams();
  const [searchParams] = useSearchParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const state = (location.state as { school_id?: number | null } | null) ?? null;
  const initialSchoolId = state?.school_id ?? (Number(searchParams.get("school_id")) > 0 ? Number(searchParams.get("school_id")) : null);
  const nav = useFormRouteNav("/schools/agreements");
  const [form, setForm] = useState<Record<string, any> | null>(() => (editId ? null : newAgreementForm(initialSchoolId)));
  const start = useRef<string | null>(form ? JSON.stringify(form) : null);
  const { data, loading, error } = useRecord<AgreementDetail>("/school-agreements", editId);

  useEffect(() => {
    if (!data) return;
    const f = agreementToForm(data);
    start.current = JSON.stringify(f);
    setForm(f);
  }, [data]);
  useEffect(() => {
    if (data?.agreement_no) setTabTitle(location.pathname, `Edit ${data.agreement_no}`);
  }, [location.pathname, data?.agreement_no]);

  if (!form) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading the agreement…</p>;
  }
  return (
    <FormRoute backTo="/schools/agreements" backLabel="School Agreements" code="SC-02" dirty={start.current !== null && JSON.stringify(form) !== start.current}>
      <AgreementForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id ?? editId)} />
    </FormRoute>
  );
}
