import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { toast } from "sonner";
import { MrpRunDrawer } from "./Mrp";

export default function MrpRunDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/production/mrp?tab=runs" backLabel="Material Planning" code="PR-05">
      <MrpRunDrawer key={id} id={id} onClose={() => navigate("/production/mrp?tab=runs")} onLoad={(run) => { toast.success(`Loaded ${run.run_no} into planner`); navigate("/production/mrp", { state: { mrpRun: run } }); }} />
    </RecordRoute>
  );
}
