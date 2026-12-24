import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { StallDrawer } from "./Stalls";

export default function StallDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/schools/stalls" backLabel="School Stalls" code="SC-03">
      <StallDrawer id={id} onClose={() => navigate("/schools/stalls")} />
    </RecordRoute>
  );
}
