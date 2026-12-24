import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RunDrawer } from "./Checklists";
import { useFetch } from "@/hooks/useRecord";
import type { TodayData } from "./shared";
export default function ChecklistRunDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const today = useFetch<TodayData>("/checklists/today");
  return (
    <RecordRoute backTo="/teams/checklists" backLabel="Daily Checklists" code="TM-01">
      <RunDrawer key={id} id={id} onClose={() => navigate("/teams/checklists")} meId={today.data?.me?.id ?? null} onChanged={() => undefined} />
    </RecordRoute>
  );
}
