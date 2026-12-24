import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { SchoolDrawer } from "./Schools";

export default function SchoolDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/schools/setup" backLabel="Schools & Uniforms" code="MD-02">
      <SchoolDrawer id={id} onClose={() => navigate("/schools/setup")} />
    </RecordRoute>
  );
}
