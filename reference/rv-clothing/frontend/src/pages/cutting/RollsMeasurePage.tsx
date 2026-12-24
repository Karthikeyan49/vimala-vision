import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { SplitDialog } from "./Rolls";

/** IN-04 — Measure fabric into rolls (/inventory/rolls/new) on a page of its own; back to the list after saving. */
export default function RollsMeasurePage() {
  const nav = useFormRouteNav("/inventory/rolls");
  return (
    <FormRoute backTo="/inventory/rolls" backLabel="Fabric Rolls" code="IN-04">
      <SplitDialog onClose={nav.close} onDone={() => nav.saved(null)} />
    </FormRoute>
  );
}
