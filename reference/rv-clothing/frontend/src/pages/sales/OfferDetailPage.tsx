import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { OfferDrawer } from "./Offers";

/** SL-11 — one offer / scheme on a page of its own (/sales/offers/:id). */
export default function OfferDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/prices?tab=offers" backLabel="Pricing · Offers" code="SL-11">
      <OfferDrawer
        id={id}
        onClose={() => navigate("/sales/prices?tab=offers")}
        onChanged={() => undefined}
        onEdit={(o) => navigate(`/sales/offers/${o.id}/edit`)}
      />
    </RecordRoute>
  );
}
