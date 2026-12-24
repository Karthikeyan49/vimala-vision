import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { MeetingDrawer } from "./TeamReports";

export default function MeetingDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/teams/reports?tab=meetings" backLabel="Meetings" code="TM-09">
      <MeetingDrawer key={id} meetingId={id} onClose={() => navigate("/teams/reports?tab=meetings")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
