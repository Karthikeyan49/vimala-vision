import { useRef } from "react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { NewJobCards } from "./NewJobCards";

/** PR-02 — New job cards for one school batch (/production/work-orders/batch/new) on a page of its own. */
export default function NewJobCardsPage() {
  const nav = useFormRouteNav("/production/work-orders");
  // The form closes itself after saving: it then goes to the batch just made, whose cards wait for material.
  const made = useRef<number | null>(null);
  return (
    <FormRoute backTo="/production/work-orders" backLabel="Work Cards" code="PR-02">
      <NewJobCards
        onClose={() => (made.current ? nav.goTo(`/production/work-orders?batch_id=${made.current}`) : nav.close())}
        onDone={(batchId) => { made.current = batchId; }}
      />
    </FormRoute>
  );
}
