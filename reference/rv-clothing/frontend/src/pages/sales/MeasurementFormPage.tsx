import { useNavigate, useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { FindPerson, MeasureDialog } from "./Measurements";

/**
 * SL-09 — Measure someone on a page of its own: /sales/measurements/new finds the person, then
 * /sales/measurements/new?customer=ID measures them garment by garment. Back to the list after saving.
 */
export default function MeasurementFormPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const customer = Number(params.get("customer")) || null;
  const nav = useFormRouteNav("/sales/measurements");
  return (
    <FormRoute backTo="/sales/measurements" backLabel="Measurements" code="SL-09">
      {customer
        ? <MeasureDialog key={customer} customerId={customer} onClose={nav.close} onDone={() => nav.saved(null)} />
        : <FindPerson onClose={nav.close} onPick={(id) => navigate(`/sales/measurements/new?customer=${id}`)} />}
    </FormRoute>
  );
}
