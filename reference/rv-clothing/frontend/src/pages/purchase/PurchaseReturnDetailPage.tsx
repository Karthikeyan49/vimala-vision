import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { ReturnDrawer } from "./PurchaseReturns";

/** PU-05 — one purchase return on a page of its own (/purchase/returns/:id). */
export default function PurchaseReturnDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/purchase/returns" backLabel="Purchase Returns" code="PU-05">
      <ReturnDrawer id={id} onClose={() => navigate("/purchase/returns")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
