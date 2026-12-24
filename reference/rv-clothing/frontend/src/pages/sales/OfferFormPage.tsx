import { useParams } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useFetch } from "@/hooks/useRecord";
import { OfferForm, type OfferDetail } from "./Offers";

/** Offers — New offer (/sales/offers/new) and Edit (/sales/offers/:id/edit) on a page of their own. */
export default function OfferFormPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const nav = useFormRouteNav("/sales/prices?tab=offers");
  const d = useFetch<OfferDetail>(id ? `/promotions/${id}` : null);
  if (id && !d.data) return <FormPageLoading error={d.error} what="the offer" />;
  return (
    <FormRoute backTo="/sales/prices?tab=offers" backLabel="Pricing · Offers" code="SL-11">
      <OfferForm init={id ? d.data : null} onClose={nav.close} onDone={(saved) => nav.saved(saved)} />
    </FormRoute>
  );
}
