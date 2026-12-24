import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { KitDrawer } from "./SampleKits";

export default function SampleKitDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/teams/sample-kits" backLabel="Sample Kits & Stock" code="TM-10">
      <KitDrawer key={id} id={id} onClose={() => navigate("/teams/sample-kits")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
