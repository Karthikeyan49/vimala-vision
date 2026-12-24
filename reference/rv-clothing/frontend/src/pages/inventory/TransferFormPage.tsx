import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useReference } from "@/contexts/ReferenceDataContext";
import { newTransferForm, TransferForm, type TransferPrefill } from "./Transfers";

/**
 * IN-02 — New stock transfer (/inventory/transfers/new) on a page of its own.
 * Saving returns to the list with the saved transfer drawer open.
 */
export default function TransferFormPage() {
  const location = useLocation();
  const { stockLocations } = useReference();
  const warehouse = stockLocations.find((l) => l.type === "warehouse")?.id ?? null;
  const nav = useFormRouteNav("/inventory/transfers");
  const pre = location.state as TransferPrefill | null;
  const [form, setForm] = useState<Record<string, any>>(() => newTransferForm(warehouse, pre));
  const start = useRef<string>(JSON.stringify(form));

  useEffect(() => {
    if (!pre?.from && warehouse && !form.from_location_id) {
      const next = { ...form, from_location_id: warehouse };
      if (start.current === JSON.stringify(form)) start.current = JSON.stringify(next);
      setForm(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warehouse]);

  return (
    <FormRoute backTo="/inventory/transfers" backLabel="Stock Transfers" code="IN-02" dirty={JSON.stringify(form) !== start.current}>
      <TransferForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
