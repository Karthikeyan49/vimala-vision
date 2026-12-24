import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { ReqDrawer } from "./Requisitions";

/** PU-03 — one requisition on a page of its own (/purchase/requisitions/:id). */
export default function RequisitionDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/purchase/requisitions" backLabel="Requisitions" code="PU-03">
      <ReqDrawer id={id} onClose={() => navigate("/purchase/requisitions")} onChanged={() => undefined} onEdit={(r) => navigate(`/purchase/requisitions/${r.id}/edit`)} />
    </RecordRoute>
  );
}
