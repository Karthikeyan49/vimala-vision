import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { todayIso } from "@/lib/format";
import { VariantValuationDrawer } from "./StockValuation";

export default function StockValuationDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const [search] = useSearchParams();
  const asOf = search.get("as_of") || todayIso();
  const locationId = Number(search.get("location_id")) || undefined;
  const back = `/inventory/valuation?as_of=${asOf}${locationId ? `&location_id=${locationId}` : ""}`;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo={back} backLabel="Stock Valuation" code="IN-07">
      <VariantValuationDrawer key={id} variantId={id} asOf={asOf} locationId={locationId} onClose={() => navigate(back)} />
    </RecordRoute>
  );
}
