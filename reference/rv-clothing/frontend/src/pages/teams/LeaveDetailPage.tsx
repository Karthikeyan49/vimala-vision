import { useLocation, useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RequestDrawer } from "./Leave";

export default function LeaveDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const back = useLocation().pathname.startsWith("/staff-app/") ? "/staff-app/me" : "/teams/leave";

  return (
    <RecordRoute backTo={back} backLabel="Leave" code="TM-06">
      <RequestDrawer key={id} id={id} onClose={() => navigate(back)} onChanged={() => undefined} />
    </RecordRoute>
  );
}
