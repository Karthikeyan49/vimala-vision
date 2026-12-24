import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { todayIso } from "@/lib/format";
import { AgentDayDrawer } from "./Field";

export default function FieldDayDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const [search] = useSearchParams();
  const date = search.get("date") || todayIso();
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/teams/field" backLabel="Field Marketing" code="TM-02">
      <AgentDayDrawer key={`${id}-${date}`} target={id ? { staffId: id, date } : null} onClose={() => navigate("/teams/field")} />
    </RecordRoute>
  );
}
