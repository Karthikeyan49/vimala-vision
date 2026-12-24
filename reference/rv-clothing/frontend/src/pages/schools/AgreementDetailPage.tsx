import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { AgreementDrawer } from "./Agreements";

export default function AgreementDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/schools/agreements" backLabel="School Agreements" code="SC-02">
      <AgreementDrawer id={id} onClose={() => navigate("/schools/agreements")} />
    </RecordRoute>
  );
}
