import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { TransferDrawer } from "./Transfers";

export default function TransferDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/inventory/transfers" backLabel="Stock Transfers" code="IN-02">
      <TransferDrawer key={id} id={id} onClose={() => navigate("/inventory/transfers")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
