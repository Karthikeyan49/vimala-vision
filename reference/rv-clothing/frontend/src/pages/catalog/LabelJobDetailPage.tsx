import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { JobDrawer } from "./LabelJobs";

export default function LabelJobDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/inventory/labels?tab=queue" backLabel="To prepare & queue" code="IN-05">
      <JobDrawer key={id} id={id} onClose={() => navigate("/inventory/labels?tab=queue")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
