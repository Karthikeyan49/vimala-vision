import { useEffect, useRef, useState } from "react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useReference } from "@/contexts/ReferenceDataContext";
import { NewCountForm, newStockCountForm, type StockCountFormState } from "./StockCounts";

/**
 * IN-06 — New stock count (/inventory/counts/new) on a page of its own.
 * Saving returns to the list with the saved count drawer open.
 */
export default function StockCountFormPage() {
  const { stockLocations } = useReference();
  const defaultLoc = stockLocations.find((l) => l.type === "warehouse")?.id ?? stockLocations[0]?.id ?? null;
  const nav = useFormRouteNav("/inventory/counts");
  const [form, setForm] = useState<StockCountFormState>(() => newStockCountForm(defaultLoc));
  const start = useRef<string>(JSON.stringify(form));

  useEffect(() => {
    if (defaultLoc && !form.locationId) {
      const next = { ...form, locationId: defaultLoc };
      if (start.current === JSON.stringify(form)) start.current = JSON.stringify(next);
      setForm(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultLoc]);

  return (
    <FormRoute backTo="/inventory/counts" backLabel="Stock Count" code="IN-06" dirty={JSON.stringify(form) !== start.current}>
      <NewCountForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
