import { useRef } from "react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { DebitNoteForm } from "./PurchaseReturns";

/** PU-05 — New debit note without a return (/purchase/returns/debit-notes/new) on a page of its own. */
export default function DebitNoteFormPage() {
  const saved = useRef<number | null>(null);
  const nav = useFormRouteNav("/purchase/returns?tab=debit_notes");
  const close = () => saved.current ? nav.goTo(`/purchase/returns/debit-notes/${saved.current}`) : nav.close();
  return (
    <FormRoute backTo="/purchase/returns?tab=debit_notes" backLabel="Debit notes" code="PU-05">
      <DebitNoteForm onClose={close} onDone={(id) => { saved.current = id ?? null; }} />
    </FormRoute>
  );
}
