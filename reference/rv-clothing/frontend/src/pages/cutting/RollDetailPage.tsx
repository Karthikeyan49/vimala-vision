import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RollDrawer } from "./Rolls";

export default function RollDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/inventory/rolls" backLabel="Fabric Rolls" code="IN-04">
      <RollDrawer key={id} id={id} onClose={() => navigate("/inventory/rolls")} onCut={(r) => navigate(`/production/cutting/new?roll=${r.id}${r.location_id ? `&location=${r.location_id}` : ""}`)} />
    </RecordRoute>
  );
}
