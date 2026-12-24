import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { MaterialIssueDrawer } from "./StockOverview";

export default function MaterialIssueDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/inventory/stock?tab=issues" backLabel="Material Issues" code="IN-01">
      <MaterialIssueDrawer key={id} id={id} onClose={() => navigate("/inventory/stock?tab=issues")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
