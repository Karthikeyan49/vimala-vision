import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RfqDrawer } from "./Rfqs";

/** PU-04 — one RFQ on a page of its own (/purchase/rfqs/:id). */
export default function RfqDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/purchase/rfqs" backLabel="RFQs & Quotes" code="PU-04">
      <RfqDrawer
        id={id}
        onClose={() => navigate("/purchase/rfqs")}
        onChanged={() => undefined}
        onEdit={(r) => navigate(`/purchase/rfqs/${r.id}/edit`)}
      />
    </RecordRoute>
  );
}
