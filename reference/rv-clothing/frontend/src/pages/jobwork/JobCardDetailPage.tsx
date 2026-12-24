import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { JobCardDrawer } from "./JobCardDrawer";

export default function JobCardDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/production/work-orders" backLabel="Work Cards" code="PR-02">
      <JobCardDrawer key={id} id={id} onClose={() => navigate("/production/work-orders")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
