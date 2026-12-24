import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useFetch } from "@/hooks/useRecord";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { addDaysIso } from "@/lib/format";
import { blankWo, WoForm, type WoPrefill } from "./WorkOrders";

/**
 * PR-02 — New work order (/production/work-orders/new) on a page of its own.
 * Saving returns to the list with the saved job card drawer open.
 */
export default function WorkOrderFormPage() {
  const location = useLocation();
  const { stockLocations } = useReference();
  const [school] = useScopedFilter("school_id");
  const options = useFetch<{ return_days: number; extra_days?: number }>("/work-orders/options");
  const warehouse = stockLocations.find((l) => l.type === "warehouse")?.id ?? null;
  const nav = useFormRouteNav("/production/work-orders");
  const pre = (location.state as { prefillWo?: WoPrefill } | null)?.prefillWo ?? null;
  const preSchool = Number(pre?.school_id) > 0 ? Number(pre?.school_id) : null;
  const [form, setForm] = useState<Record<string, any>>(() => ({ ...blankWo(warehouse, pre), school_id: preSchool ?? (Number(school) || null) }));
  const start = useRef<string>(JSON.stringify(form));

  useEffect(() => {
    if (!options.data || start.current !== JSON.stringify(form)) return;
    const promise = addDaysIso(form.start_date, options.data.return_days);
    const extra = options.data.extra_days ?? 5;
    const next = { ...form, expected_return_date: promise, buffer_days: String(extra), due_date: addDaysIso(promise, extra) };
    start.current = JSON.stringify(next);
    setForm(next);
    // Only initialize the untouched form; a late response must not replace a user's date.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.data]);

  useEffect(() => {
    if (!warehouse) return;
    const next = {
      ...form,
      fabric_source_location_id: form.fabric_source_location_id ?? warehouse,
      receipt_location_id: form.receipt_location_id ?? warehouse,
    };
    if (
      next.fabric_source_location_id !== form.fabric_source_location_id ||
      next.receipt_location_id !== form.receipt_location_id
    ) {
      if (start.current === JSON.stringify(form)) start.current = JSON.stringify(next);
      setForm(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warehouse]);

  return (
    <FormRoute backTo="/production/work-orders" backLabel="Work Cards" code="PR-02" dirty={JSON.stringify(form) !== start.current}>
      <WoForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
