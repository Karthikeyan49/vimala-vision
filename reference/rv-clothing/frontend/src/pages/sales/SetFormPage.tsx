import { useParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { SetForm } from "./Sets";

/** MD-06 — New set or package (/sales/sets/new) and Edit (/sales/sets/:id/edit) on a page of their own. */
export default function SetFormPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : undefined;
  const nav = useFormRouteNav("/sales/prices?tab=sets");
  return (
    <FormRoute backTo="/sales/prices?tab=sets" backLabel="Pricing · Sets & packages" code="MD-06">
      <SetForm id={id} onClose={nav.close} onDone={() => nav.saved(null)} />
    </FormRoute>
  );
}
