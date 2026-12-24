import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { CountDrawer } from "./StockCounts";

export default function StockCountDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/inventory/counts" backLabel="Stock Counts" code="IN-06">
      <CountDrawer key={id} id={id} onClose={() => navigate("/inventory/counts")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
