import { useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { NewStallForm, newStallForm, type StallFormState } from "./Stalls";

/**
 * SC-03 — New school stall (/schools/stalls/new) on a page of its own.
 * Saving returns to the list with the saved stall drawer open.
 */
export default function StallFormPage() {
  const location = useLocation();
  const state = (location.state as { school_id?: number | null } | null) ?? null;
  const nav = useFormRouteNav("/schools/stalls");
  const [form, setForm] = useState<StallFormState>(() => newStallForm(state?.school_id ?? null));
  const start = useRef<string>(JSON.stringify(form));

  return (
    <FormRoute backTo="/schools/stalls" backLabel="Stalls & Live Counters" code="SC-03" dirty={JSON.stringify(form) !== start.current}>
      <NewStallForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
