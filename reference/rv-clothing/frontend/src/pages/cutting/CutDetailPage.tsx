import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { CutDrawer } from "./Cutting";

export default function CutDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/production/cutting" backLabel="Cutting" code="PR-03">
      <CutDrawer key={id} id={id} onClose={() => navigate("/production/cutting")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
