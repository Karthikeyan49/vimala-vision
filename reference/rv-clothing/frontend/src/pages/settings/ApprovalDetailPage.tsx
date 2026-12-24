import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { ApprovalDrawer } from "./Approvals";

export default function ApprovalDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/settings/approvals" backLabel="Approvals" code="ST-08">
      <ApprovalDrawer id={id} onClose={() => navigate("/settings/approvals")} />
    </RecordRoute>
  );
}
