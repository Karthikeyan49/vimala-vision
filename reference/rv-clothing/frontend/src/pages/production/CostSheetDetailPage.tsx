import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { CostSheetDrawer } from "./Costing";

export default function CostSheetDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/production/costing" backLabel="Garment Costing" code="PR-07">
      <CostSheetDrawer key={id} id={id} onClose={() => navigate("/production/costing")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
