import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { NewPlanForm, newProductionPlanForm, type ProductionPlanFormState } from "./ProductionPlans";

/**
 * PR-09 — New school production plan (/production/plans/new) on a page of its own.
 * Saving opens the created plan's own page (/production/plans/:id).
 */
export default function ProductionPlanFormPage() {
  const { stockLocations } = useReference();
  const [school] = useScopedFilter("school_id");
  const defaultLocs = stockLocations.filter((l) => l.type === "warehouse").map((l) => String(l.id));
  const nav = useFormRouteNav("/production/plans");
  // Student Strength's "Create School Job Card" passes the season it shows (e.g. ?season=2029-30).
  const [params] = useSearchParams();
  const season = params.get("season")?.trim() ?? "";
  const [form, setForm] = useState<ProductionPlanFormState>(() => {
    const blank = newProductionPlanForm(defaultLocs);
    return { ...blank, school: Number(school) || null, season: /^\d{4}-\d{2}$/.test(season) ? season : blank.season };
  });
  const start = useRef<string>(JSON.stringify(form));
  const savedId = useRef<number | null>(null);

  useEffect(() => {
    if (defaultLocs.length > 0 && form.locs.length === 0) {
      const next = { ...form, locs: defaultLocs };
      if (start.current === JSON.stringify(form)) start.current = JSON.stringify(next);
      setForm(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultLocs.join(",")]);

  const close = () => {
    if (savedId.current !== null) nav.goTo(`/production/plans/${savedId.current}`);
    else nav.close();
  };

  return (
    <FormRoute backTo="/production/plans" backLabel="School Job Cards" code="PR-09" dirty={JSON.stringify(form) !== start.current}>
      <NewPlanForm
        form={form}
        setForm={(f) => (f ? setForm(f) : close())}
        onDone={(id) => { savedId.current = id; }}
      />
    </FormRoute>
  );
}
