import { useNavigate } from "react-router-dom";
import { FormRoute } from "@/components/erp/formSurface";
import { NewJobDialog } from "./LabelJobs";

export default function LabelJobNewPage() {
  const navigate = useNavigate();
  return (
    <FormRoute backTo="/inventory/labels?tab=queue" backLabel="To prepare & queue" code="IN-05">
      <NewJobDialog
        onClose={() => navigate("/inventory/labels?tab=queue")}
        onDone={(id) => navigate(`/inventory/labels/jobs/${id}`, { replace: true })}
      />
    </FormRoute>
  );
}
