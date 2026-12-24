import { useState } from "react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { NewKitDialog } from "./SampleKits";

const BACK_TO = "/teams/sample-kits";

/** TM-10 — Create a new sample kit (/teams/sample-kits/new) on a page of its own. */
export default function SampleKitFormPage() {
  const nav = useFormRouteNav(BACK_TO);
  const [dirty, setDirty] = useState(false);

  return (
    <FormRoute backTo={BACK_TO} backLabel="Sample Kits & Stock" code="TM-10" dirty={dirty}>
      <NewKitDialog
        onClose={() => nav.close()}
        onCreated={(k) => nav.saved(k?.id)}
        onDirtyChange={setDirty}
      />
    </FormRoute>
  );
}
