import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { FormRoute } from "@/components/erp/formSurface";
import { useReference } from "@/contexts/ReferenceDataContext";
import { MaterialIssueForm, newMaterialIssueForm, type MaterialIssueFormState } from "./StockOverview";

/**
 * IN-01 — New material issue (/inventory/stock/issue/new) on a page of its own.
 * Saving returns to Stock Overview on the Material Issues tab with the new issue open.
 */
export default function MaterialIssueFormPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { stockLocations } = useReference();
  const defaultLoc = stockLocations[0]?.id ?? null;
  const fromIssues = (location.state as { fromTab?: string } | null)?.fromTab === "issues";
  const backTo = fromIssues ? "/inventory/stock?tab=issues" : "/inventory/stock";
  const backLabel = fromIssues ? "Material Issues" : "Stock Overview";
  const [form, setForm] = useState<MaterialIssueFormState>(() => newMaterialIssueForm(defaultLoc));
  const start = useRef<string>(JSON.stringify(form));
  const savedId = useRef<number | null>(null);

  useEffect(() => {
    if (defaultLoc && !form.location_id) {
      const next = { ...form, location_id: defaultLoc };
      if (start.current === JSON.stringify(form)) start.current = JSON.stringify(next);
      setForm(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultLoc]);

  const close = () => {
    const id = savedId.current;
    navigate(id !== null ? `/inventory/stock?tab=issues&open=${id}` : backTo, { replace: id !== null });
  };

  return (
    <FormRoute backTo={backTo} backLabel={backLabel} code="IN-01" dirty={JSON.stringify(form) !== start.current}>
      <MaterialIssueForm
        form={form}
        setForm={(f) => (f ? setForm(f) : close())}
        onDone={(id) => { savedId.current = id; }}
      />
    </FormRoute>
  );
}
