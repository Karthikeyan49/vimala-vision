import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { ChallanDrawer } from "./Challans";

export default function ChallanDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/production/challans" backLabel="Job-Work Challans" code="PR-06">
      <ChallanDrawer key={id} id={id} onClose={() => navigate("/production/challans")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
