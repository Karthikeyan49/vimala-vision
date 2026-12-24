import { useRef, useState } from "react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { AdvanceDialog } from "./Payroll";

const BACK_TO = "/teams/payroll?tab=advances";

/** TM-07 — Give a salary advance (/teams/payroll/advances/new). */
export default function SalaryAdvanceFormPage() {
  const nav = useFormRouteNav(BACK_TO);
  const [dirty, setDirty] = useState(false);
  const savedIdRef = useRef<number | null>(null);
  const savedRef = useRef(false);

  return (
    <FormRoute backTo={BACK_TO} backLabel="Payroll" code="TM-07" dirty={dirty}>
      <AdvanceDialog
        onClose={() => {
          // Leave the form after saving: staying here let a second click save it twice.
          if (savedRef.current) nav.goTo(savedIdRef.current ? `/teams/payroll/advances/${savedIdRef.current}` : BACK_TO);
          else nav.close();
        }}
        onDone={(id) => {
          savedRef.current = true;
          savedIdRef.current = id;
        }}
        onDirtyChange={setDirty}
      />
    </FormRoute>
  );
}
